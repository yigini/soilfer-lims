// #478: certificate extras frozen at assembly time. Every rule here reads the
// laboratory's own policy, so no laboratory's choice is built into the code.
const policyService = require('./policyService');
const { classifyTexture } = require('./textureClass');
const LOCALES = ['en', 'es', 'es-419', 'fr', 'pt'];
const object = value => {
    try { const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; }
    catch { return {}; }
};
const scalar = value => value && typeof value === 'object' && Object.hasOwn(value, 'value') ? scalar(value.value) : value;
const supported = value => LOCALES.includes(value) ? value : null;

// Client first (the project's report language), then the laboratory's default
// language, then the installation's, then English.
async function reportLocale(db, sample) {
    const project = sample.project || (sample.projectCode
        ? await db.project.findUnique({ where: { code: sample.projectCode } }).catch(() => null) : null);
    const fromProject = supported(object(project?.policyConfig).report?.language);
    if (fromProject) return fromProject;
    const labRef = sample.assignedLab || sample.labId;
    const lab = labRef ? await db.lab.findFirst({ where: { OR: [{ id: labRef }, { code: labRef }] } }) : null;
    const fromLab = supported(object(lab?.branding).defaultLanguage);
    if (fromLab) return fromLab;
    const global = await db.systemSetting.findUnique({ where: { id: 'global' } }).catch(() => null);
    return supported(object(global?.branding).defaultLanguage) || 'en';
}

const methodRecorded = item => Array.isArray(item.executedMethods) && item.executedMethods.length > 0 &&
    item.executedMethods.every(row => typeof row.method === 'string' && row.method.trim() && row.methodVersion != null);

function samplingDate(fieldMeta, receptionData) {
    const details = object(receptionData.samplingDetails);
    const value = [details.date, details.collectionDate, details.samplingDate, fieldMeta.collectionDate, fieldMeta.samplingDate,
        fieldMeta.collection_date, fieldMeta.sampling_date].map(scalar).find(entry => entry !== undefined && entry !== null && entry !== '');
    if (value === undefined) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
}

async function assemble(db, { lab, sample, fieldMeta = {}, receptionData = {}, items = [], reportableResults = [] }) {
    const get = (key, scope = {}) => lab ? policyService.get(lab.id, key, { db, ...scope })
        : Promise.resolve(require('../config/policyRegistry').strict(key));
    const labAccredited = lab ? await get('report.labAccredited') === true : false;
    const reference = lab ? await get('report.accreditationReference') : null;
    for (const item of items) {
        const methodAccredited = labAccredited && methodRecorded(item) && item.methodologyId
            ? await get('report.methodAccredited', { analysisCode: item.param, methodologyId: item.methodologyId }) === true : false;
        item.accredited = labAccredited && methodAccredited;
        item.methodRecorded = methodRecorded(item);
    }
    const accredited = items.filter(item => item.accredited).map(item => item.param);
    const notAccredited = items.filter(item => !item.accredited).map(item => item.param);
    const mixedConfirmed = lab ? await get('report.accreditationMarkOnMixedReports') === true : false;
    const claim = labAccredited && !!reference && accredited.length > 0 && (notAccredited.length === 0 || mixedConfirmed);
    const accreditation = { labAccredited, reference: reference || null, mixedConfirmed, accredited, notAccredited, claim,
        state: !labAccredited ? 'NOT_ACCREDITED' : !reference ? 'REFERENCE_MISSING' : !accredited.length ? 'NO_ACCREDITED_RESULT'
            : claim ? (notAccredited.length ? 'MIXED_CONFIRMED' : 'ALL_ACCREDITED') : 'MIXED_NOT_CONFIRMED' };

    // Texture from the three approved fractions only. Censored, not-reportable or
    // repeated fractions leave the class out rather than guessing.
    const fractions = {};
    for (const param of ['SAND', 'SILT', 'CLAY']) {
        const rows = reportableResults.filter(row => row.param === param);
        const row = rows.length === 1 ? rows[0] : null;
        if (row && row.mode !== 'NOT_REPORTABLE' && (!row.censoring || row.censoring === 'NONE') && typeof row.numericValue === 'number')
            fractions[param] = { value: row.numericValue, unit: row.unit };
    }
    const hasAllFractions = Object.keys(fractions).length === 3;
    const texture = hasAllFractions ? classifyTexture(fractions, lab ? await get('crossCheck.textureClosureTolerancePct') : 2) : null;

    return {
        version: 1,
        accreditation,
        texture,
        missingMethod: lab ? await get('report.missingMethod') : 'BLOCK',
        sampling: { byLab: lab ? await get('report.samplingByLab') === true : false, date: samplingDate(fieldMeta, receptionData),
            depthTopCm: sample.depthTopCm ?? sample.depthTop ?? null, depthBottomCm: sample.depthBottomCm ?? sample.depthBottom ?? null }
    };
}

function reportLanguageFrom(policyConfig) { return supported(object(policyConfig).report?.language) || null; }
function withReportLanguage(policyConfig, language) {
    if (language !== null && !supported(language)) throw Object.assign(new Error('Choose one of the certificate languages: ' + LOCALES.join(', ') + '.'),
        { statusCode: 400, code: 'PROJECT_REPORT_LANGUAGE_INVALID' });
    if (reportLanguageFrom(policyConfig) === language) return policyConfig;
    if (policyConfig && typeof policyConfig === 'string') { try { JSON.parse(policyConfig); } catch {
        throw Object.assign(new Error('Project settings need review.'), { statusCode: 400, code: 'PROJECT_REPORT_LANGUAGE_INVALID' }); } }
    const settings = object(policyConfig), report = { ...object(settings.report) };
    if (language === null) delete report.language; else report.language = language;
    const next = { ...settings };
    if (Object.keys(report).length) next.report = report; else delete next.report;
    return JSON.stringify(next);
}

module.exports = { reportLocale, assemble, methodRecorded, reportLanguageFrom, withReportLanguage, LOCALES };
