const crypto = require('crypto');
const prisma = require('../prisma');
const { normalizeUnit } = require('../services/interpretationService');
const { readSampleReportedValues, reportedValueText, reportedExportValue } = require('../services/reportedValueReadService');
const { hasPermission } = require('../config/roles');
const sampleDownload = require('../services/sampleDownload');

// Helper: Scoping
// Note: Prisma 'where' clause usually handles scoping better than array filtering

// GET /api/exports/history
exports.getExportHistory = async (req, res) => {
    const user = req.user;
    try {
        const where = { entity: 'EXPORT' };
        if (user.role !== 'SUPER_ADMIN') {
            where.performedBy = user.username;
        }

        const logs = await prisma.auditLog.findMany({
            where,
            orderBy: { timestamp: 'desc' },
            take: 50 // Limit history
        });

        res.json(logs.map(log => {
            let details = {};
            try { details = JSON.parse(log.details || '{}'); } catch (_) { /* Retain historical rows without structured details. */ }
            return { id: log.id, timestamp: log.timestamp, user: log.performedBy, type: log.action,
                filters: details.filters || {}, recordCount: details.count || 0, signOff: details.signOff || {} };
        }));
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch export history' });
    }
};

// The exports with results are large: one at a time, together with the downloads of Data Results.
const WITH_RESULTS = ['WET_CHEM', 'SPECTRAL'];
exports.getExportData = (req, res) => (WITH_RESULTS.includes(req.body?.type)
    ? sampleDownload.oneAtATime(res, () => buildExport(req, res)) : buildExport(req, res));

async function buildExport(req, res) {
    try {
        const {
            type, // 'WET_CHEM', 'REGISTER', 'LIST'
            project,
            lab,
            startDate,
            endDate,
            includeUnapproved,
            signOffName,
            signOffReason,
            viewFilters // { search, ...filters } from client
        } = req.body;

        const user = req.user;

        // 0. Permission Check
        if (includeUnapproved && !hasPermission(user, 'EXPORT_UNAPPROVED_RESULTS')) {
            return res.status(403).json({ error: 'Permission denied: Cannot export unapproved data.' });
        }

        const exportId = `EXP-${Date.now()}`;
        const timestamp = new Date();

        // 1. Build Query (Scope + Filters)
        const scopeGuard = require('../utils/scopeGuard');
        // Resolve explicit private selectors before audit output can reflect
        // foreign identifiers. The sample query below still intersects scope.
        const policies = require('../services/policyService');
        const actorLab = user.labId ? await policies.resolveLab(user.labId, prisma) : null;
        const scopedActor = { ...user, labId: actorLab?.id || user.labId };
        const targetLab = lab ? await policies.resolveLab(lab, prisma) : null;
        if (targetLab && !scopeGuard.canAccessEntity(scopedActor, { assignedLab: targetLab.id, country: targetLab.country })) {
            return res.status(403).json({ error: 'Export laboratory is outside your scope.' });
        }
        const projectPolicy = require('../services/projectPolicyService');
        const listFilter = require('../services/sampleListWhere');
        const projects = [...new Set([project, ...listFilter.asList(viewFilters?.projects).split(',').map(code => code.trim())].filter(Boolean))];
        for (const reference of projects) {
            const target = await projectPolicy.resolveProject(reference, prisma);
            if (!target) continue;
            const members = await prisma.projectLab.findMany({ where: { projectCode: target.code }, select: { labId: true } });
            const labs = await prisma.lab.findMany({ where: { id: { in: [target.labId, ...members.map(row => row.labId)].filter(Boolean) } },
                select: { id: true, country: true } });
            if (!projectPolicy.canReadProject(scopedActor, target, { memberLabIds: members.map(row => row.labId),
                labCountries: Object.fromEntries(labs.map(row => [row.id, row.country])) })) {
                return res.status(403).json({ error: 'Export project is outside your scope.' });
            }
        }
        // 1. Build Scope (Secure Base)

        const scopeWhere = scopeGuard.buildScopedWhere(user, {}, {
            labField: 'labId',
            altLabField: 'assignedLab'
        });

        // 2. Build Filters (User Input)
        const filterWhere = {};
        const vf = viewFilters || {};

        // Search Logic
        if (vf.search) {
            const search = vf.search;
            const isLabId = /^[A-Z]{2,3}\d{4}-\d+/.test(search) || /^[A-Z]{3}-LAB-\d+/.test(search);
            if (isLabId) {
                filterWhere.OR = [
                    { labId: { contains: search } },
                    { originalId: { contains: search } }
                ];
            } else {
                filterWhere.OR = [
                    { clientRef: { contains: search } },
                    { projectCode: { contains: search } },
                    { originalId: { contains: search } },
                    { labId: { contains: search } },
                    { metadata: { contains: search } }
                ];
            }
        }

        // Facet Filters
        // Page filters are comma-separated strings ("PROCESSING,SUBMITTED_PARTIAL"); older callers sent objects.
        const listOf = value => listFilter.asList(value).split(',').map(item => item.trim()).filter(Boolean);
        if (listOf(vf.projects).length > 0) {
            filterWhere.projectCode = { in: listOf(vf.projects) };
        } else if (project) {
            filterWhere.projectCode = project;
        }

        if (listOf(vf.countries).length > 0) {
            filterWhere.country = { in: listOf(vf.countries) };
        }

        if (lab) filterWhere.labId = lab;

        // Date Filter
        if (startDate || endDate) {
            filterWhere.createdAt = {};
            if (startDate) filterWhere.createdAt.gte = new Date(startDate);
            if (endDate) filterWhere.createdAt.lte = new Date(endDate);
        }

        // Status Filter
        if (listOf(vf.status).length > 0) {
            filterWhere.status = { in: listOf(vf.status) };
        }

        // 3. COMBINE Securely
        // Trigger AND logic to ensure Scope is NEVER overridden by Filter ORs
        const where = {
            AND: [
                scopeWhere,
                filterWhere
            ]
        };

        // 3. Fetch Data based on Type
        let data = [];
        let columns = [];
        let analysisMetadata = {};
        let ambiguousCellCount = 0;
        const headerNotes = new Set();
        const selectionPolicies = new Map();
        const reportedValueErrors = [];

        if (type === 'LIST') {
            // The sample list: exactly the samples the Samples page shows with the same view and filters.
            const listWhere = (await listFilter.build(prisma, user, { ...vf, view: vf.view || 'registry' })).where;
            const extra = {};
            if (project) extra.projectCode = project;
            if (lab) extra.labId = lab;
            if (filterWhere.createdAt) extra.createdAt = filterWhere.createdAt;

            // Columns matching the grid
            columns = ['ID', 'Lab ID', 'Project', 'Country', 'State', 'Attention', 'Progress', 'Updated'];

            const rowOf = s => {
                // Progress Logic
                let progressStr = '-';
                if (s.workItems && s.workItems.length > 0) {
                    const total = s.workItems.filter(wi => wi.status !== 'WAIVED').length;
                    const completed = s.workItems.filter(wi => ['COMPLETED', 'ACCEPTED', 'SUBMITTED'].includes(wi.status)).length;
                    progressStr = `${completed}/${total}`;
                }

                return {
                    'ID': s.originalId || s.id,
                    'Lab ID': s.labId || '-',
                    'Project': s.projectCode,
                    'Country': s.country,
                    'State': s.status, // Raw status, maybe map to human readable if needed
                    'Attention': 'OK', // Complex logic to replicate exactly, keeping simple for CSV
                    'Progress': progressStr,
                    'Updated': s.updatedAt ? new Date(s.updatedAt).toLocaleDateString() : ''
                };
            };
            // The whole list, without a limit: in pieces, and only the fields it shows.
            for await (const samples of sampleDownload.samplePieces(prisma, { where: { AND: [scopeWhere, listWhere, extra] }, orderBy: { createdAt: 'desc' }, select: { originalId: true, labId: true,
                projectCode: true, country: true, status: true, updatedAt: true, workItems: { select: { status: true } } } })) data.push(...samples.map(rowOf));

        } else if (type === 'WET_CHEM' || type === 'SPECTRAL') {
            // ... existing Wet Chem logic (preserved for future or if user switches back)
            if (!includeUnapproved) where.status = type === 'WET_CHEM' ? { in: ['APPROVED', 'ARCHIVED'] } : 'APPROVED';

            // Checked before any sample is loaded; then every sample, in pieces.
            sampleDownload.checkSize(await prisma.sample.count({ where }));

            // Metadata map...
            const allAnalyses = await prisma.analysis.findMany();
            const analysesMap = {};
            allAnalyses.forEach(a => { analysesMap[a.code] = a; });

            const { historicalValues } = require('../services/historicalImportService');
            const rowOf = async (sample, imported) => {
                const row = {
                    'Sample ID': sample.originalId || sample.id,
                    'Lab ID': sample.labId || 'N/A',
                    'Project': sample.projectCode || 'N/A',
                    'Country': sample.country || 'N/A',
                    'Lab': sample.labId ? sample.labId.split('-')[1] : 'N/A',
                    'GPS X': '', 'GPS Y': '', 'Depth': '', 'Sampling Date': '', 'Land Use': '',
                    'Status': sample.status
                };

                if (sample.metadata) {
                    try {
                        const meta = JSON.parse(sample.metadata);
                        row['GPS X'] = meta.gpsX || '';
                        row['GPS Y'] = meta.gpsY || '';
                        row['Depth'] = meta.depth || (meta.origin === 'HISTORICAL' ? require('../services/resultProfileExport').fieldLocation(sample).depthCm : '');
                        row['Sampling Date'] = meta.collectionDate || '';
                        row['Land Use'] = meta.landUse || meta.crop || '';
                    } catch (e) { }
                }

                const reported = await readSampleReportedValues(prisma,sample,{partial:true});
                reportedValueErrors.push(...reported.errors);
                for (const r of [...reported.values, ...(imported.get(sample.id) || [])]) {
                    const colKey = r.param;
                    const pLower = colKey.toLowerCase();
                    const rawUnit = r.unit || (analysesMap[colKey] ? analysesMap[colKey].units : '');
                    const norm = normalizeUnit(colKey, r.value, rawUnit);
                    let asMeasured = isNaN(Number(r.value)) ? r.value : Number(r.value);
                    let normalized = norm.normalizedValue !== null ? norm.normalizedValue : asMeasured;
                    // Wave 1 #1: a value that could not be converted keeps its own unit.
                    let controlledUnit = norm.normalizedValue !== null ? (norm.standardUnit || rawUnit) : rawUnit;
                    let measuredUnit = rawUnit;
                    if(!r.historical)selectionPolicies.set(r.selectionId,{labId:sample.assignedLab || sample.labId,analysisCode:colKey,
                        methodologyId:r.methodologyId,version:r.policyVersion,rule:r.policyRule,source:r.policySource,
                        selectionRule:r.rule,reportedValueSelectionId:r.selectionId});
                    row[`${pLower}_n`] = r.sourceResultIds.length;
                    row[`${pLower}_flag`] = r.mode==='NOT_REPORTABLE'?'NOT_REPORTABLE':r.rule;
                    row[`${pLower}_selection_id`] = r.selectionId || '';
                    row[`${pLower}_attempt_ids`] = r.attemptIds.join(';');
                    row[`${pLower}_batch_ids`] = r.batchIds.join(';');
                    if(r.numericValue!==null && r.sourceResultIds.length>1)asMeasured='';
                    if(r.mode==='NOT_REPORTABLE') { asMeasured=reportedValueText(r,user.language);normalized=asMeasured;controlledUnit='';measuredUnit=''; }
                    headerNotes.add(r.historical ? 'Historical values (flag IMPORTED): imported from a file, not measured or reviewed in the LIMS.' : 'Reported values: saved reviewer selection with its recorded source evidence and policy version.');

                    // The headline column is the report value in the analysis's own unit.
                    row[colKey] = reportedExportValue(r,user.language);

                    // WP-22: Dual export representation
                    row[`${pLower}_as_measured`] = asMeasured;
                    row[`${pLower}_unit`] = measuredUnit;
                    row[`${pLower}_normalized`] = normalized;
                    row[`${pLower}_controlled_unit`] = controlledUnit;

                    const newCols = [colKey, `${pLower}_as_measured`, `${pLower}_unit`, `${pLower}_normalized`, `${pLower}_controlled_unit`,
                        `${pLower}_n`, `${pLower}_flag`,`${pLower}_selection_id`,`${pLower}_attempt_ids`,`${pLower}_batch_ids`];
                    newCols.forEach(c => {
                        if (!columns.includes(c)) columns.push(c);
                    });

                    if (!analysisMetadata[colKey]) {
                        const config = analysesMap[colKey] || {};
                        analysisMetadata[colKey] = {
                            name: config.name || colKey,
                            unit: rawUnit,
                            method: 'Internal'
                        };
                    }
                }
                return row;
            };
            for await (const samples of sampleDownload.samplePieces(prisma, { where })) {
                const imported = await historicalValues(prisma, samples);
                for (const [index, sample] of samples.entries()) {
                    if (index % 50 === 0) await sampleDownload.letOthersIn();
                    data.push(await rowOf(sample, imported));
                }
            }

            const staticCols = ['Sample ID', 'Lab ID', 'Project', 'Country', 'Lab', 'GPS X', 'GPS Y', 'Depth', 'Sampling Date', 'Land Use', 'Status'];
            columns = [...staticCols, ...columns.sort()];

        } else if (type === 'REGISTER') {
            // ... existing Register logic
            columns = ['Sample ID', 'Lab ID', 'Status', 'Project', 'Country', 'Received At', 'Received By', 'GPS X', 'GPS Y'];
            const rowOf = s => {
                let meta = {};
                try { meta = JSON.parse(s.metadata || '{}'); } catch (e) { }
                return {
                    'Sample ID': s.originalId || s.id,
                    'Lab ID': s.labId,
                    'Status': s.status,
                    'Project': s.projectCode,
                    'Country': s.country,
                    'Received At': s.createdAt,
                    'Received By': 'System',
                    'GPS X': meta.gpsX,
                    'GPS Y': meta.gpsY
                };
            };
            for await (const samples of sampleDownload.samplePieces(prisma, { where, select: { originalId: true, labId: true, projectCode: true, country: true,
                status: true, createdAt: true, metadata: true } })) data.push(...samples.map(rowOf));
        }

        // Audit Log
        await prisma.auditLog.create({
            data: {
                id: crypto.randomUUID(),
                entity: 'EXPORT',
                entityId: exportId,
                action: type,
                performedBy: user.username,
                timestamp: new Date(),
                details: JSON.stringify({
                    filters: { project, lab, startDate, endDate, viewFilters },
                    count: data.length,
                    ...(['WET_CHEM','SPECTRAL'].includes(type) ? { ambiguousCellCount, reportedValueErrors, headerNotes: [...headerNotes], selectionPolicies: [...selectionPolicies.values()] } : {}),
                    signOff: { name: signOffName, reason: signOffReason }
                })
            }
        });

        res.json({
            success: true,
            meta: {
                exportId,
                generatedAt: timestamp,
                generatedBy: signOffName || user.name,
                recordCount: data.length,
                analysisMetadata,
                ...(['WET_CHEM','SPECTRAL'].includes(type) ? { ambiguousCellCount, reportedValueErrors, headerNotes: [...headerNotes], selectionPolicies: [...selectionPolicies.values()] } : {})
            },
            columns,
            data
        });

    } catch (e) {
        if (e.statusCode) return res.status(e.statusCode).json({ error: e.message, code: e.code, ...(e.count && { count: e.count, limit: e.limit }) });
        console.error(e);
        res.status(500).json({ error: 'Export generation failed', details: e.message });
    }
}
