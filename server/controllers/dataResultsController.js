const prisma = require('../prisma');
const scopeGuard = require('../utils/scopeGuard');
const { hasPermission } = require('../config/roles');
const { measuredValue } = require('../services/reportedValueService');
const { readSampleReportedValues, reportedValueText } = require('../services/reportedValueReadService');
const resultProfiles = require('../services/resultProfileExport');
const spectralExport = require('../services/spectralResultExport');
const { historicalValues } = require('../services/historicalImportService');

const TABLE_SAMPLES = 500;       // the table on the page; it says when there are more
const DOWNLOAD_SAMPLES = 5000;   // the chemistry downloads hold every sample, or are refused
const PIECE = 500;               // samples loaded at once

const EXCLUDED_ANALYSES = new Set(['DRYING', 'PREPARATION', 'ARCHIVING', 'DISPOSAL', 'ARCH', 'DISP', 'DISPOSAL_PENDING']);
const SPECTRAL_ANALYSES = new Set(['SPEC_VIS_NIR', 'SPEC_MIR', 'Vis-NIR Soil Spectra', 'MIR Soil Spectra']);
const parseJson = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { return null; } };

// One download at a time: each may use a large part of the memory of the server.
let downloadQueue = Promise.resolve();
exports.getAnalyticalResults = (req, res) => {
    if (!['spectra', 'profiles'].includes(req.query.format)) return getResults(req, res);
    return downloadQueue = downloadQueue.then(() => (res.destroyed ? null : getResults(req, res)));
};

/** How many samples are in each result status, for the status dropdown; added to `counts`. */
async function addStageCounts(counts, where) {
    const lifecycleStage = require('../services/sampleLifecycleStage');
    const [statusGroups, startedAccepted, partlyAccepted] = await Promise.all([
        prisma.sample.groupBy({ by: ['status'], where, _count: true }),
        prisma.sample.count({ where: { AND: [where, lifecycleStage.startedAcceptedWhere()] } }),
        prisma.sample.count({ where: { AND: [where, lifecycleStage.partlyAcceptedWhere()] } })
    ]);
    const found = status => statusGroups.find(group => group.status === status)?._count || 0;
    for (const stage of lifecycleStage.RESULT_STAGES) {
        counts[stage] = (counts[stage] || 0) + (stage === 'PARTLY_ACCEPTED' ? partlyAccepted : stage === 'IN_PREPARATION' ? startedAccepted
            : stage === 'PROCESSING' ? Math.max(found('PROCESSING') - partlyAccepted, 0)
            : stage === 'WAITING_TO_START' ? Math.max(found('ACCEPTED') - startedAccepted, 0) : found(stage));
    }
}

async function getResults(req, res) {
    try {
        const { project, country, startDate, endDate, status } = req.query;
        // The spectra download holds the approved spectra with all the chemistry of their samples.
        const spectraDownload = req.query.format === 'spectra';
        const analysisType = spectraDownload ? 'ALL' : req.query.analysisType;
        if (!hasPermission(req.user, 'VIEW_ANALYTICAL_RESULTS')) {
            return res.status(403).json({ error: 'Access denied: Analytical results are outside your permissions.', code: 'PERMISSION_DENIED', data: [], columns: [] });
        }
        const filters = { status: { notIn: ['EXPECTED', 'RECEIVED', 'DRAFT', 'RECEIVED_REJECTED'] } };
        // Result status filter of the page (comma-separated), also applied to the CSV / Excel downloads.
        const lifecycleStage = require('../services/sampleLifecycleStage');
        const stages = String(status || '').split(',').map(value => value.trim().toUpperCase()).filter(Boolean);
        const stageWhere = stages.length ? lifecycleStage.resultStageWhere(stages) : null;
        if (stages.length && !stageWhere) return res.status(400).json({ error: 'Unknown result status.', code: 'INVALID_STATUS_FILTER' });
        if (project) filters.projectCode = { in: project.toUpperCase().split(',') };
        if (country) filters.countryName = country;
        // Where the results come from: measured in the LIMS, or historical data imported from a file.
        const historicalOrigin = { metadata: { contains: '"origin":"HISTORICAL"' } };
        if (req.query.origin === 'HISTORICAL') filters.AND = [historicalOrigin];
        if (req.query.origin === 'LIMS') filters.AND = [{ OR: [{ metadata: null }, { NOT: historicalOrigin }] }];
        if (startDate || endDate) {
            filters.receptionDate = {};
            if (startDate) filters.receptionDate.gte = new Date(startDate);
            if (endDate) filters.receptionDate.lte = new Date(endDate);
            if (Object.values(filters.receptionDate).some(date => Number.isNaN(date.getTime()))) {
                return res.status(400).json({ error: 'Invalid reception date filter.', code: 'INVALID_DATE_FILTER' });
            }
        }
        const scopedWhere = scopeGuard.buildScopedWhere(req.user, filters, { labField: 'labId', altLabField: 'assignedLab' });
        const definitions = await prisma.analysis.findMany({ select: { code: true, name: true, units: true, unitCode: true } });
        const defMap = Object.fromEntries(definitions.map(definition => [definition.code, definition]));
        const included = code => {
            if (EXCLUDED_ANALYSES.has(code)) return false;
            if (!analysisType || analysisType === 'ALL') return true;
            if (analysisType === 'SPECTRAL') return SPECTRAL_ANALYSES.has(code);
            if (analysisType === 'WET_CHEM') return !SPECTRAL_ANALYSES.has(code);
            if (analysisType === 'TEXTURE') return ['SAND', 'SILT', 'CLAY', 'TEXTURE'].includes(code);
            return code === analysisType;
        };
        const definitionMap = new Map(definitions.map(definition => [definition.code, definition]));
        const inProfiles = code => included(code) && !SPECTRAL_ANALYSES.has(code);
        const term = String(req.query.search || '').trim().toLowerCase();
        const where = stageWhere ? { AND: [scopedWhere, stageWhere] } : scopedWhere;
        // For the downloads the search is part of the query; the table searches on the page.
        const searched = term ? { AND: [where, { OR: [{ labId: { contains: term } }, { originalId: { contains: term } }] }] } : where;
        const profilesDownload = req.query.format === 'profiles';
        const newest = { orderBy: [{ receptionDate: 'desc' }, { originalId: 'asc' }], take: TABLE_SAMPLES };
        const stageCounts = {};
        let totalSamples = 0;
        let samples, chosenSpectra = null;
        if (spectraDownload) {
            // The number of spectra is checked first, with ids only. What is loaded afterwards is limited by it.
            const inProfile = async ids => {
                const matching = [];
                for (const sample of await prisma.sample.findMany({ where: { id: { in: ids } }, include: { workItems: true } })) {
                    const { values } = await readSampleReportedValues(prisma, sample, { partial: true });
                    if (resultProfiles.profileEntries(sample, values, definitionMap, inProfiles).key === req.query.profile) matching.push(sample.id);
                }
                return matching;
            };
            chosenSpectra = await spectralExport.chooseSpectra({ user: req.user, limit: req.query.limit, inProfile: req.query.profile ? inProfile : null,
                where: searched });
            samples = await prisma.sample.findMany({ where: { id: { in: [...chosenSpectra.keys()] } }, include: { workItems: true }, orderBy: newest.orderBy });
        } else if (analysisType === 'SPECTRAL') {
            // "Spectral only": only samples that have a spectrum.
            const ids = await spectralExport.newestSamplesWithSpectra({ where, take: newest.take, eachPiece: async piece => {
                await addStageCounts(stageCounts, { AND: [scopedWhere, piece] });
                totalSamples += await prisma.sample.count({ where: { AND: [where, piece] } });
            } });
            if (!Object.keys(stageCounts).length) for (const stage of lifecycleStage.RESULT_STAGES) stageCounts[stage] = 0;
            samples = await prisma.sample.findMany({ where: { id: { in: ids } }, include: { workItems: true }, orderBy: newest.orderBy });
        } else {
            await addStageCounts(stageCounts, scopedWhere);
            totalSamples = await prisma.sample.count({ where: profilesDownload ? searched : where });
            if (profilesDownload) {
                // Checked before anything is loaded; then every sample, in pieces.
                if (totalSamples > DOWNLOAD_SAMPLES) {
                    return res.status(413).json({ error: `Too many samples for one file: ${totalSamples} (at most ${DOWNLOAD_SAMPLES}). Use the filters to choose fewer samples.`,
                        code: 'TOO_MANY_SAMPLES', count: totalSamples, limit: DOWNLOAD_SAMPLES });
                }
                samples = [];
                const ids = (await prisma.sample.findMany({ where: searched, select: { id: true }, orderBy: newest.orderBy })).map(sample => sample.id);
                for (let start = 0; start < ids.length; start += PIECE) {
                    await spectralExport.letOthersIn();
                    samples.push(...await prisma.sample.findMany({ where: { id: { in: ids.slice(start, start + PIECE) } }, include: { workItems: true }, orderBy: newest.orderBy }));
                }
            } else samples = await prisma.sample.findMany({ where, include: { workItems: true }, ...newest });
        }
        const spectralIndex = await prisma.spectralData.findMany({
            where: { sampleId: { in: samples.map(sample => sample.id) }, isCurrent: true },
            select: { sampleId: true, modality: true }
        });
        const analysisKeys = new Set();
        const reportedBySample = new Map();
        const imported = await historicalValues(prisma, samples);
        for (const [index, sample] of samples.entries()) {
            if (index % 50 === 0) await spectralExport.letOthersIn();
            // Only accepted work has reported values; most samples of a long list have none.
            const reported = sample.workItems.some(item => item.status === 'ACCEPTED')
                ? await readSampleReportedValues(prisma, sample, { partial: true }) : { values: [], errors: [] };
            reportedBySample.set(sample.id, { ...reported, values: [...reported.values, ...(imported.get(sample.id) || [])] });
        }
        // The rows of the table; the downloads don't use them.
        const data = (spectraDownload || profilesDownload ? [] : samples).flatMap(sample => {
            const reported = reportedBySample.get(sample.id).values;
            const codes = [...new Set([...(parseJson(sample.requiredAnalyses) || []),
                ...sample.workItems.map(item => item.analysis), ...reported.map(result => result.param)])].filter(included);
            codes.forEach(code => analysisKeys.add(code));
            const base = {
                id: sample.id, sampleId: sample.id, labId: sample.labId || sample.originalId || 'N/A', originalId: sample.originalId,
                project: sample.projectCode, country: sample.countryName, status: sample.status, stage: lifecycleStage.resultStage(sample),
                historical: resultProfiles.originOf(sample) === 'Historical',
                submitter: sample.submitter || parseJson(sample.metadata)?.submitterName || '',
                ...resultProfiles.fieldLocation(sample), receptionDate: sample.receptionDate,
                reportedValueErrors:reportedBySample.get(sample.id).errors.filter(error=>included(error.analysisCode))
            };
            const pending = {};
            for (const code of codes) {
                const refusal=base.reportedValueErrors.find(error=>error.analysisCode===code);
                if(refusal) {pending[code]={status:'UNAVAILABLE',code:refusal.code,workItemId:refusal.workItemId};continue;}
                const items = sample.workItems.filter(item => item.analysis === code);
                const item = items[0];
                const modality = ['SPEC_MIR', 'MIR Soil Spectra'].includes(code) ? 'MIR' : 'NIR';
                const spectralExists = SPECTRAL_ANALYSES.has(code) && spectralIndex.some(scan => scan.sampleId === sample.id && scan.modality === modality);
                if (spectralExists && items.some(item => ['ACCEPTED', 'COMPLETED', 'APPROVED', 'SUBMITTED', 'SUBMITTED_PARTIAL'].includes(item.status))) {
                    pending[code] = 'Spectrum Uploaded';
                } else if (item && ['CANCELLED', 'N/A'].includes(item.status)) pending[code] = 'N/A';
                else pending[code] = { status: 'PENDING', assignedTo: item?.assignedTo || 'Pending Intake', lastUpdated: item?.updatedAt,
                    ...(spectralExists ? { note: 'Spectrum uploaded, awaiting review' } : {}) };
            }
            const results = reported.filter(result => included(result.param));
            if (!results.length) return [{ ...base, ...pending }];
            return results.map(result => {
                const value = measuredValue(result, defMap[result.param]?.units || '');
                const pLower = result.param.toLowerCase();
                const notReportable=result.mode==='NOT_REPORTABLE', text=reportedValueText(result,req.user.language);
                const row = { ...base, id: `${sample.id}:${result.selectionId || result.id}`, reportedValueSelectionId:result.selectionId,
                    sourceResultIds:result.sourceResultIds, attemptIds:result.attemptIds, batchIds:result.batchIds,
                    methodologyId: result.methodologyId,
                    [result.param]:notReportable?text:value.value,
                    [`${pLower}_as_measured`]:notReportable?text:value.asMeasured, [`${pLower}_unit`]:notReportable?'':value.unit,
                    [`${pLower}_normalized`]:notReportable?text:value.normalizedValue, [`${pLower}_controlled_unit`]:notReportable?'':value.controlledUnit,
                    [`${pLower}_selection_id`]:result.selectionId, [`${pLower}_attempt_ids`]:result.attemptIds.join(';'),
                    [`${pLower}_batch_ids`]:result.batchIds.join(';') };
                for (const code of codes.filter(code => SPECTRAL_ANALYSES.has(code))) row[code] = pending[code];
                return row;
            });
        });
        // Analytical profiles: samples with the same analyses, methods and units share one header.
        const methodIds = [...new Set(samples.flatMap(sample => [
            ...sample.workItems.map(item => item.methodologyId),
            ...reportedBySample.get(sample.id).values.map(result => result.methodologyId)]).filter(Boolean))];
        const [methodRows, groups, labs] = await Promise.all([
            methodIds.length ? prisma.methodology.findMany({ where: { id: { in: methodIds } }, select: { id: true, name: true, standard: true, lod: true, loq: true } }) : [],
            prisma.analysisGroup.findMany(),
            prisma.lab.findMany({ select: { id: true, name: true } })
        ]);
        const labNames = new Map(labs.map(lab => [lab.id, lab.name]));
        const profiles = resultProfiles.buildProfiles({
            samples, reported: reportedBySample, groups,
            analyses: definitionMap,
            methods: new Map(methodRows.map(method => [method.id, method])),
            labNames,
            included: inProfiles,
            valueOf: result => {
                if (result.mode === 'NOT_REPORTABLE') return reportedValueText(result, req.user.language);
                return measuredValue(result, '').value;
            }
        });
        const profileOfSample = new Map(profiles.flatMap(profile => profile.rows.map(row => [row.sampleId, profile.id])));
        for (const row of data) row.profileId = profileOfSample.get(row.sampleId) || null;
        if (spectraDownload) {
            const chosen = samples.filter(sample => (!req.query.profile || profileOfSample.get(sample.id) === req.query.profile) &&
                (!term || String(sample.labId || '').toLowerCase().includes(term) || String(sample.originalId || '').toLowerCase().includes(term)));
            const spectra = await spectralExport.buildSpectra({ samples: chosen, profiles, chosen: chosenSpectra,
                sampleValues: sample => resultProfiles.sampleValues(sample, labNames) });
            return res.json({ sampleColumns: resultProfiles.SAMPLE_COLUMNS.filter(column => column !== 'Results accepted'), ...spectra });
        }
        if (req.query.format === 'profiles') {
            const chosen = profiles.filter(profile => !req.query.profile || profile.id === req.query.profile).map(profile => ({
                ...profile,
                rows: term ? profile.rows.filter(row => row.labId.toLowerCase().includes(term) || row.originalId.toLowerCase().includes(term)) : profile.rows
            })).filter(profile => profile.rows.length);
            return res.json({ sampleColumns: resultProfiles.SAMPLE_COLUMNS, profiles: chosen, stageCounts });
        }
        const { getAnalysisName } = require('../services/analysisService');
        const resultColumns = await Promise.all([...analysisKeys].sort().map(async code => {
            const definition = defMap[code], name = definition?.name || await getAnalysisName(code);
            return { key: code, label: `${name}${definition?.units ? ` (${definition.units})` : ''}`,
                shortLabel: name, unit: definition?.units || null, isResult: true };
        }));
        res.json({ stageCounts, totalSamples, shownSamples: samples.length, profiles: profiles.map(({ id, name, sampleCount, columns }) => ({ id, name, sampleCount, analysisCodes: columns.map(column => column.analysisCode) })), data, reportedValueErrors:[...reportedBySample.values()].flatMap(proof=>proof.errors).filter(error=>included(error.analysisCode)), columns: [
            { key: 'labId', label: 'Lab ID', frozen: true }, { key: 'originalId', label: 'Original ID' },
            { key: 'project', label: 'Project' }, { key: 'country', label: 'Country' }, { key: 'stage', label: 'Status' },
            { key: 'latitude', label: 'Latitude' }, { key: 'longitude', label: 'Longitude' },
            { key: 'depth', label: 'Depth' }, { key: 'depthCm', label: 'Depth (cm)' },
            { key: 'collectionDate', label: 'Collected' }, { key: 'receptionDate', label: 'Received' },
            ...resultColumns
        ] });
    } catch (error) {
        if(error.statusCode) return res.status(error.statusCode).json({error:error.message,code:error.code,...(error.count&&{count:error.count,limit:error.limit})});
        console.error('Data Results Error:', error);
        res.status(500).json({ error: 'Failed to load analytical results.' });
    }
};
