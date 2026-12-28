// The guided practice sample of the setup wizard. Everything here is read-only:
// it describes how one pretend sample would travel through THIS lab, from the
// lab's own analyses, numbering, quality control rules and number format, and
// it checks typed practice numbers with the same code a real batch uses.
// Nothing is stored: no sample, no batch, no counter, no audit row.
const prisma = require('../prisma');
const policyService = require('./policyService');
const analysisScope = require('./labAnalysisScope');
const qcRuleService = require('./qcRuleService');
const { resolveDefaultSelections } = require('./methodResolution');
const { isNonMeasurement } = require('./workItemKinds');
const { getNumberFormat } = require('./numberFormatService');
const { resolveLoq } = require('./qcMethodContextService');

const MAX_ANALYSES = 3;
function fail(statusCode, code, message) { return Object.assign(new Error(message), { statusCode, code }); }
function parseJson(value, fallback) { try { return value ? JSON.parse(value) : fallback; } catch { return fallback; } }

async function labOf(labReference, db) {
    const lab = await policyService.resolveLab(labReference, db);
    if (!lab) throw fail(404, 'LAB_NOT_FOUND', 'Laboratory not found.');
    return lab;
}

// The measured analyses the lab ticked in the wizard, in the order the lab works through them.
async function practiceAnalyses(db, lab) {
    const codes = (analysisScope.codesOf(lab) || []).filter(code => !isNonMeasurement({ analysis: code }));
    if (!codes.length) return [];
    const rows = await db.analysis.findMany({ where: { code: { in: codes } },
        select: { code: true, name: true, unitCode: true, units: true, decimalPlaces: true, executionOrder: true },
        orderBy: [{ executionOrder: 'asc' }, { code: 'asc' }] });
    return rows.slice(0, MAX_ANALYSES);
}

function values(rule) { return Object.fromEntries(Object.entries(rule.resolved).map(([key, row]) => [key, row.value])); }

// The same pieces a real batch uses: the lab's resolved QC rule, the LOQ found
// by resolveLoq (method, then analysis, then its validation), and the near-LOQ
// multiplier read for this analysis and method.
async function duplicatePolicy(db, lab, analysisCode, methodologyId, snapshot) {
    const context = { db, analysisCode, methodologyId: methodologyId || null };
    const rule = values(await qcRuleService.resolve(lab.id, analysisCode, { db, methodologyId }));
    const methodContext = await resolveLoq(analysisCode, methodologyId || null, db);
    return { mode: rule.duplicateMode, maxRpd: rule.duplicateRpdMax, absMax: rule.duplicateAbsMax, absMaxBelow5LOQ: rule.duplicateAbsMaxBelow5LOQ,
        nearLoqMultiplier: await policyService.get(lab.id, 'qc.duplicateNearLoqMultiplier', context), ...methodContext,
        numberFormat: await getNumberFormat(lab.id, { db, snapshot }), recordedCriteria: true };
}

async function kit(labReference, options = {}) {
    const db = options.db || prisma, now = options.now || new Date();
    const lab = await labOf(labReference, db);
    const readiness = require('./labReadinessService');
    const snapshot = await policyService.snapshot(lab.id, { db });
    const analyses = await practiceAnalyses(db, lab);
    const methods = analyses.length ? await resolveDefaultSelections(analyses.map(row => row.code), lab.id, db) : new Map();
    const branding = parseJson(lab.branding, {}) || {}, settings = parseJson(lab.settings, {}) || {};
    const users = await db.user.findMany({ where: { labId: lab.id, isActive: true }, select: { role: true } });
    const count = role => users.filter(user => user.role === role).length;
    const code = await readiness.sampleCodePreview(db, lab, now);
    const list = [];
    for (const row of analyses) {
        const method = methods.get(row.code)?.method || null;
        const policy = await duplicatePolicy(db, lab, row.code, method?.id || null, snapshot);
        list.push({ code: row.code, name: row.name, unit: row.unitCode || row.units || null, decimalPlaces: row.decimalPlaces ?? 2,
            method: method ? { id: method.id, name: method.name } : null,
            duplicate: { mode: policy.mode, maxRpd: policy.maxRpd, absMax: policy.absMax } });
    }
    const value = key => snapshot.values[key];
    return {
        labId: lab.id, saved: false,
        lab: { name: lab.name, address: lab.address || null, city: lab.city || null, phone: lab.phone || null, email: lab.email || null,
            logoUrl: typeof branding.logoUrl === 'string' && branding.logoUrl.trim() ? branding.logoUrl : null },
        sampleCode: code?.examples?.[0] || null,
        labelPrinter: settings.setupAnswers?.labelPrinter || null,
        decimalSeparator: value('numbers.decimalSeparator'),
        numberFormat: await getNumberFormat(lab.id, { db, snapshot }),
        mode: value('workflow.mode'),
        auditorRequired: value('workflow.mode') === 'SIMPLE' && await require('./auditorReleaseService').stepOn(db, lab.id),
        analyses: list,
        batch: { maxBatchSize: value('qc.maxBatchSize') ?? null, blanks: value('qc.blankPerBatch'), duplicateEvery: value('qc.duplicateEvery'),
            controlSamples: value('qc.lrmPerBatch'), crmEvery: value('qc.crmEveryNBatches'), qcMode: value('qc.mode') },
        people: { managers: count('LAB_MANAGER'), technicians: count('LAB_TECHNICIAN'), reception: count('SAMPLE_RECEPTION') }
    };
}

// Checks one practice pair of readings exactly like a real duplicate, with the
// lab's own limit and number format. The readings are never stored.
async function checkDuplicate(labReference, body = {}, options = {}) {
    const db = options.db || prisma;
    const lab = await labOf(labReference, db);
    const text = value => typeof value === 'string' && value.trim() && value.length <= 40 ? value.trim() : null;
    const first = text(body.first), second = text(body.second);
    if (typeof body.analysisCode !== 'string' || !first || !second || Object.keys(body).some(key => !['analysisCode', 'first', 'second'].includes(key))) {
        throw fail(400, 'PRACTICE_INPUT_INVALID', 'Two readings and an analysis are needed.');
    }
    const analyses = await practiceAnalyses(db, lab);
    const analysis = analyses.find(row => row.code === body.analysisCode);
    if (!analysis) throw fail(422, 'PRACTICE_ANALYSIS_UNKNOWN', 'This analysis is not part of the practice sample.');
    const snapshot = await policyService.snapshot(lab.id, { db });
    const method = (await resolveDefaultSelections([analysis.code], lab.id, db)).get(analysis.code)?.method || null;
    const policy = await duplicatePolicy(db, lab, analysis.code, method?.id || null, snapshot);
    const { evaluateDuplicate } = require('./qcService');
    const result = evaluateDuplicate({ id: 'practice', rawInput: { value1: first, value2: second } }, policy);
    return { saved: false, analysisCode: analysis.code, status: result.status, criterion: result.criterion || (result.error ? 'NOT_A_NUMBER' : null),
        value1: result.value1 ?? null, value2: result.value2 ?? null, rpd: result.rpd ?? null, maxRpd: result.maxRpd ?? null,
        absoluteDifference: result.absoluteDifference ?? null, absMax: result.absMax ?? null, qcMode: snapshot.values['qc.mode'] };
}

module.exports = { kit, checkDuplicate, MAX_ANALYSES };
