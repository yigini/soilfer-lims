/**
 * Analytical profiles for the Data Results export.
 *
 * Samples are grouped by profile: the same analyses, measured with the same methods and
 * reported in the same units. Every sample in a profile shares one header, and each result
 * column names its analysis, method and unit, so values from different methods or units are
 * never put in the same column.
 */
const FRACTIONS = new Set(['SAND', 'SILT', 'CLAY']);
const parseJson = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { return null; } };
const text = value => (value === undefined || value === null ? '' : String(value).trim());

/** Where, when and how deep the sample was taken (Kobo record, sample record or walk-in reception). */
function fieldLocation(sample) {
    const meta = parseJson(sample.metadata) || {};
    const field = parseJson(sample.fieldMetadata) || {};
    const walkIn = parseJson(sample.receptionData)?.samplingDetails || {};
    const fieldValue = key => (field[key] && typeof field[key] === 'object' ? field[key].value : field[key]);
    const latitude = sample.latitude ?? meta.lat ?? meta.latitude ?? '';
    const longitude = sample.longitude ?? meta.lng ?? meta.longitude ?? '';
    const top = sample.depthTopCm ?? (text(walkIn.depthTopCm) || null);
    const bottom = sample.depthBottomCm ?? (text(walkIn.depthBottomCm) || null);
    return {
        latitude, longitude,
        depth: text(meta.depth || fieldValue('depth') || walkIn.depth || sample.horizon),
        depthCm: top != null || bottom != null ? `${top ?? ''}-${bottom ?? ''}` : '',
        collectionDate: text(meta.collected_at || meta.collectionDate || fieldValue('date') || walkIn.date)
    };
}

function originOf(sample) {
    const meta = parseJson(sample.metadata) || {};
    if (meta.kobo_id !== undefined && meta.kobo_id !== null) return 'Kobo';
    const origin = text(meta.origin);
    if (/walk/i.test(origin)) return 'Walk-in';
    if (!origin) return 'Other';
    // e.g. NOT_IN_KOBO -> "Not in kobo"
    const words = origin.replace(/[_-]+/g, ' ').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The unit a result of this analysis is reported in (the analysis's configured unit; % for texture fractions). */
function reportingUnit(code, analysis, result) {
    return text(result?.unit) || (FRACTIONS.has(code) ? '%' : text(analysis?.units || analysis?.unitCode));
}

function sheetSafe(name) {
    return text(name).replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31).trim() || 'Profile';
}

/** The columns that describe the sample, the same in every download. */
function sampleValues(sample, labNames = new Map()) {
    return {
        'Project': text(sample.projectCode), 'Origin': originOf(sample), 'Lab': labNames.get(sample.assignedLab) || text(sample.assignedLab),
        'Field sample ID': text(sample.originalId), 'Lab ID': text(sample.labId),
        ...Object.fromEntries(Object.entries(fieldLocation(sample)).map(([key, value]) => [{
            latitude: 'Latitude', longitude: 'Longitude', depth: 'Depth', depthCm: 'Depth (cm)', collectionDate: 'Sampling date'
        }[key], value])),
        'Received': sample.receptionDate ? new Date(sample.receptionDate).toISOString().slice(0, 10) : '',
        'Status': text(sample.status),
        // Plain-language status; the page writes it in the user's language in the download.
        // Historical samples were never approved in the LIMS.
        'Status description': originOf(sample) === 'Historical' ? 'HISTORICAL' : require('./sampleLifecycleStage').resultStage(sample) || ''
    };
}

/** The analyses of a sample with their method, unit and reported value. Samples with the same key share a profile. */
function profileEntries(sample, values, analyses, included) {
    const codes = [...new Set([...(parseJson(sample.requiredAnalyses) || []),
        ...sample.workItems.map(item => item.analysis), ...values.map(result => result.param)])].filter(included).sort();
    const entries = codes.map(code => {
        const result = values.find(row => row.param === code);
        const item = sample.workItems.find(row => row.analysis === code && !row.duplicateOf && row.status !== 'CANCELLED')
            || sample.workItems.find(row => row.analysis === code);
        const methodId = result?.methodologyId || item?.methodologyId || '';
        return { code, methodId, unit: reportingUnit(code, analyses.get(code), result), result };
    });
    return { entries, key: entries.map(entry => `${entry.code}|${entry.methodId}|${entry.unit}`).join('~') };
}

/**
 * @param samples   samples with workItems
 * @param reported  Map sampleId -> { values } from readSampleReportedValues
 * @param analyses  Map code -> { name, units, unitCode }
 * @param methods   Map methodologyId -> { name, standard, lod, loq }
 * @param groups    analysis groups [{ id, name, analyses (JSON), labId }]
 * @param labNames  Map labId -> lab name
 * @param included  analysis code -> boolean (page filters; spectra and process steps already left out)
 * @param valueOf   result -> exported value (reported value or "not reportable" text)
 */
function buildProfiles({ samples, reported, analyses, methods, groups = [], labNames = new Map(), included = () => true, valueOf }) {
    const groupList = groups.map(group => ({ ...group, codes: [...new Set(parseJson(group.analyses) || [])].sort() }));
    const byKey = new Map();
    for (const sample of samples) {
        const { entries, key } = profileEntries(sample, reported.get(sample.id)?.values || [], analyses, included);
        if (!entries.length) continue;
        if (!byKey.has(key)) byKey.set(key, { key, entries: entries.map(({ result, ...entry }) => entry), samples: [], groupIds: new Set() });
        const profile = byKey.get(key);
        profile.samples.push({ sample, entries });
        for (const id of parseJson(sample.analysisGroupIds) || []) profile.groupIds.add(id);
    }

    const profiles = [...byKey.values()].sort((a, b) => b.samples.length - a.samples.length);
    const usedNames = new Map();
    return profiles.map((profile, index) => {
        const codes = profile.entries.map(entry => entry.code);
        const sameCodes = group => group.codes.length === codes.length && group.codes.every((code, i) => code === codes[i]);
        const group = groupList.find(row => profile.groupIds.has(row.id) && sameCodes(row))
            || groupList.find(row => row.labId && sameCodes(row)) || groupList.find(sameCodes);
        let name = group ? group.name : `Profile ${index + 1}`;
        const seen = usedNames.get(name) || 0;
        usedNames.set(name, seen + 1);
        if (seen) name = `${name} (${seen + 1})`;

        const columns = profile.entries.map(entry => {
            const analysis = analyses.get(entry.code) || {};
            const method = methods.get(entry.methodId) || null;
            const methodLabel = method ? (method.standard ? `${method.name} (${method.standard})` : method.name) : 'method not set';
            return {
                key: entry.code, analysisCode: entry.code, analysisName: analysis.name || entry.code,
                method: method?.name || '', standard: method?.standard || '', unit: entry.unit,
                lod: method?.lod ?? '', loq: method?.loq ?? '',
                label: `${analysis.name || entry.code} | ${methodLabel} | ${entry.unit || 'no unit'}`
            };
        });
        const rows = profile.samples.map(({ sample, entries }) => {
            const accepted = entries.filter(entry => entry.result).length;
            const row = {
                ...sampleValues(sample, labNames),
                // Historical results were not reviewed in the LIMS.
                'Results accepted': entries.some(entry => entry.result?.historical) ? '' : `${accepted}/${entries.length}`
            };
            for (const entry of entries) row[entry.code] = entry.result ? valueOf(entry.result) : '';
            return { sampleId: sample.id, labId: text(sample.labId), originalId: text(sample.originalId), projectCode: text(sample.projectCode), values: row };
        });
        return { id: profile.key, name, sheetName: sheetSafe(name), groupId: group?.id || null, sampleCount: rows.length, columns, rows };
    });
}

const SAMPLE_COLUMNS = ['Project', 'Origin', 'Lab', 'Field sample ID', 'Lab ID', 'Latitude', 'Longitude', 'Depth', 'Depth (cm)',
    'Sampling date', 'Received', 'Status', 'Status description', 'Results accepted'];

module.exports = { buildProfiles, profileEntries, sampleValues, fieldLocation, originOf, reportingUnit, sheetSafe, SAMPLE_COLUMNS };
