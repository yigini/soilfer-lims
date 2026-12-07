// Simple mode, part 3: the reference sample, and the advice shown beside each result.
//
// A laboratory on the simple version has no batch packages or worksheets, so the batch
// QC check has nothing to look at. In its place the analyst measures the laboratory's
// reference sample (a soil whose value is known) together with the day's samples and
// writes down what it read. One reading covers one analysis for one day.
//
// The laboratory decides how strict this is, with its own settings:
//   qc.simpleReferenceSample   REQUIRED (default), OPTIONAL or OFF
//   qc.controlMinRecovery / qc.controlMaxRecovery   how far the reading may be from the known value
//   qc.simpleReferencePhMaxDifference   for pH, the distance in pH units instead of a percentage
//   qc.blankMaxAllowed         the most a blank may read (a blank is always optional)
//
// A missing or failed reading never changes a result. It stops the manager accepting
// the result until the reading is there, or until the manager writes down why the
// result is accepted anyway. The reading itself is one row in the audit log, so there
// is no new table and nothing to migrate.
const { randomUUID } = require('node:crypto');
const prisma = require('../prisma');
const policy = require('./policyService');
const stateRules = require('./workflowStateRules');
const labMode = require('./labModeService');
const { isNonMeasurement } = require('./resultEntryPolicy');
const { PH_ANALYSES } = require('./resultValueRulesService');

const ACTION = 'REFERENCE_SAMPLE_RECORDED';
const KIND = 'SIMPLE_VERSION_REFERENCE';
const SETTINGS = Object.freeze(['REQUIRED', 'OPTIONAL', 'OFF']);
const RECORDERS = Object.freeze(['LAB_TECHNICIAN', 'LAB_MANAGER']);
const READERS = Object.freeze(['LAB_TECHNICIAN', 'LAB_MANAGER', 'AUDIT_USER']);
const OPEN_WORK = Object.freeze(['NOT_ASSIGNED', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'SUBMITTED', 'REPEAT_REQUIRED']);
const DAYS_BACK = 31, NOTE_MAX = 500, RECENT = 60;

function refuse(statusCode, code, message, extra = {}) {
    return Object.assign(new stateRules.TransitionError(message, statusCode, code), extra);
}
const parse = text => { try { return (typeof text === 'string' ? JSON.parse(text) : text) || {}; } catch { return {}; } };
const owningLab = sample => sample?.assignedLab || sample?.labId || null;
const labWhere = labId => ({ OR: [{ assignedLab: labId }, { assignedLab: null, labId }] });
const entityId = (analysis, day) => `${analysis}|${day}`;

// The calendar day in the laboratory's own time zone, as YYYY-MM-DD.
function localDay(timezone, date = new Date()) {
    let zone = timezone || 'UTC';
    try { new Intl.DateTimeFormat('en-CA', { timeZone: zone }); } catch { zone = 'UTC'; }
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
function shiftDay(day, by) {
    const [y, m, d] = day.split('-').map(Number), moved = new Date(Date.UTC(y, m - 1, d + by));
    return moved.toISOString().slice(0, 10);
}
async function timezoneOf(db, labId) {
    return (await db.lab.findUnique({ where: { id: labId }, select: { timezone: true } }))?.timezone || 'UTC';
}

async function simpleLabOf(user, db = prisma) {
    if (!user?.labId) throw refuse(403, 'REFERENCE_LAB_REQUIRED', 'A reference sample belongs to a laboratory.');
    const lab = await db.lab.findUnique({ where: { id: user.labId }, select: { id: true, timezone: true } });
    if (!lab) throw refuse(404, 'LAB_NOT_FOUND', 'Laboratory not found.');
    if (!await labMode.isSimple(lab.id, { db })) {
        throw refuse(409, 'SIMPLE_MODE_REQUIRED', 'This reference sample page is part of the simple version. The full version uses batch QC.');
    }
    return lab;
}

function reading(row) {
    const details = parse(row.details);
    if (details.kind !== KIND) return null;
    return { id: row.id, analysis: details.analysis, day: details.day, expected: details.expected, measured: details.measured,
        recoveryPct: details.recoveryPct, minRecoveryPct: details.minRecoveryPct, maxRecoveryPct: details.maxRecoveryPct,
        rule: details.rule || 'RECOVERY', difference: details.difference ?? null, maxDifference: details.maxDifference ?? null,
        verdict: details.verdict, blank: details.blank ?? null, blankMax: details.blankMax ?? null, blankVerdict: details.blankVerdict || null,
        note: details.note || null, recordedBy: row.performedBy, recordedByName: row.performedByName || row.performedBy, recordedAt: row.timestamp };
}

// The reading that counts for an analysis on a day: the latest one written for it.
// `until` leaves out readings written after a moment (the moment a result was accepted).
async function readingFor(db, labId, analysis, day, until = null) {
    const rows = await db.auditLog.findMany({ where: { labId, entity: 'LAB', action: ACTION, entityId: entityId(analysis, day),
        ...(until && { timestamp: { lte: until } }) }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], take: 5 });
    return rows.map(reading).find(Boolean) || null;
}

async function settingOf(db, labId) {
    const value = await policy.get(labId, 'qc.simpleReferenceSample', { db });
    if (!SETTINGS.includes(value)) throw Error('Reference sample setting unavailable');
    return value;
}

function number(value, name, { optional = false } = {}) {
    if (optional && (value === undefined || value === null || value === '')) return null;
    const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim().replace(',', '.')) : NaN;
    if (!Number.isFinite(parsed)) throw refuse(400, 'REFERENCE_NUMBER_REQUIRED', 'Write a number.', { field: name });
    return parsed;
}

// The analyst (or the manager) writes down what the reference sample read today.
async function record(user, { analysis, expected, measured, blank, day, note } = {}) {
    return stateRules.inTransaction(prisma, async tx => {
        const lab = await simpleLabOf(user, tx);
        if (!RECORDERS.includes(user.role)) throw refuse(403, 'REFERENCE_RECORD_FORBIDDEN', 'The analyst or the manager writes down the reference sample.');
        const known = typeof analysis === 'string' && analysis ? await tx.analysis.findUnique({ where: { code: analysis } }) : null;
        if (!known || isNonMeasurement({ analysis: known.code })) throw refuse(400, 'REFERENCE_ANALYSIS_UNKNOWN', 'Choose the analysis.');
        const today = localDay(lab.timezone), forDay = day === undefined || day === null || day === '' ? today : day;
        if (typeof forDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(forDay) || Number.isNaN(Date.parse(`${forDay}T00:00:00Z`)) ||
            forDay > today || forDay < shiftDay(today, -DAYS_BACK)) {
            throw refuse(400, 'REFERENCE_DAY_INVALID', 'Choose today or a day in the last month.');
        }
        const knownValue = number(expected, 'expected'), read = number(measured, 'measured'), blankRead = number(blank, 'blank', { optional: true });
        if (knownValue === 0) throw refuse(400, 'REFERENCE_EXPECTED_ZERO', 'The known value of a reference sample cannot be zero.', { field: 'expected' });
        const text = typeof note === 'string' ? note.trim() : '';
        if (text.length > NOTE_MAX) throw refuse(400, 'REFERENCE_NOTE_TOO_LONG', 'Please keep the note shorter.');
        const context = { db: tx, analysisCode: known.code };
        const min = await policy.get(lab.id, 'qc.controlMinRecovery', context), max = await policy.get(lab.id, 'qc.controlMaxRecovery', context);
        const blankMax = await policy.get(lab.id, 'qc.blankMaxAllowed', context);
        const recoveryPct = Math.round(read / knownValue * 1000) / 10;
        // pH is a logarithmic scale, so "close enough" is a distance in pH units, never a percentage.
        const byDifference = PH_ANALYSES.includes(known.code);
        const maxDifference = byDifference ? await policy.get(lab.id, 'qc.simpleReferencePhMaxDifference', context) : null;
        const difference = Math.round(Math.abs(read - knownValue) * 1000) / 1000;
        const passed = byDifference ? difference <= maxDifference : recoveryPct >= min && recoveryPct <= max;
        const details = { kind: KIND, analysis: known.code, day: forDay, expected: knownValue, measured: read, recoveryPct,
            minRecoveryPct: min, maxRecoveryPct: max, rule: byDifference ? 'DIFFERENCE' : 'RECOVERY',
            ...(byDifference && { difference, maxDifference }), verdict: passed ? 'PASS' : 'FAIL',
            ...(blankRead !== null && { blank: blankRead, blankMax, blankVerdict: Math.abs(blankRead) <= blankMax ? 'PASS' : 'HIGH' }),
            ...(text && { note: text }) };
        const previous = await readingFor(tx, lab.id, known.code, forDay);
        const row = await tx.auditLog.create({ data: { id: randomUUID(), entity: 'LAB', entityId: entityId(known.code, forDay), action: ACTION,
            details: JSON.stringify(details), before: JSON.stringify(previous ? { readingId: previous.id, verdict: previous.verdict } : null),
            after: JSON.stringify({ verdict: details.verdict, recoveryPct }), performedBy: user.username, performedByName: user.name || null,
            labId: lab.id, timestamp: new Date() } });
        return reading(row);
    });
}

// What the people of a simple laboratory see: the analyses with work on the bench and
// whether each has a reading today, plus the last readings and the known values used.
async function view(user, db = prisma) {
    const lab = await simpleLabOf(user, db);
    if (!READERS.includes(user.role)) throw refuse(403, 'REFERENCE_VIEW_FORBIDDEN', 'This page is for the people of the laboratory.');
    const today = localDay(lab.timezone), setting = await settingOf(db, lab.id);
    const items = await db.workItem.findMany({ where: { status: { in: OPEN_WORK }, sample: labWhere(lab.id) },
        select: { analysis: true, assignedTo: true }, take: 5000 });
    const mine = new Set(), codes = new Set(), open = new Set();
    for (const item of items) {
        if (isNonMeasurement(item)) continue;
        codes.add(item.analysis); open.add(item.analysis);
        if (item.assignedTo === user.username) mine.add(item.analysis);
    }
    const rows = await db.auditLog.findMany({ where: { labId: lab.id, entity: 'LAB', action: ACTION },
        orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], take: 400 });
    const readings = rows.map(reading).filter(Boolean);
    for (const item of readings.slice(0, RECENT)) codes.add(item.analysis);
    const names = new Map((await db.analysis.findMany({ where: { code: { in: [...codes] } }, select: { code: true, name: true, units: true } }))
        .map(item => [item.code, item]));
    const analyses = [...codes].filter(code => names.has(code)).sort().map(code => {
        const last = readings.find(item => item.analysis === code) || null;
        return { analysis: code, analysisName: names.get(code).name || code, unit: names.get(code).units || null, mine: mine.has(code), open: open.has(code),
            today: readings.find(item => item.analysis === code && item.day === today) || null, lastExpected: last?.expected ?? null };
    });
    return { labId: lab.id, today, setting, canRecord: RECORDERS.includes(user.role), analyses,
        recent: readings.slice(0, RECENT).map(item => ({ ...item, analysisName: names.get(item.analysis)?.name || item.analysis })) };
}

// The QC gate of a simple laboratory for one result that belongs to no batch. It has the
// same shape as the batch gate, so review, the sample page and publication read it the
// same way. A laboratory that set its QC to advisory or off keeps that; otherwise a
// missing or failed reading needs the manager's written reason and never blocks for good.
//
// The check belongs to the moment the manager accepts. Once a result is accepted, only
// the readings that existed then count, so a later reading cannot reopen it. A result
// that was accepted when nothing asked for a reason (before the laboratory moved to the
// simple version, or while the reading was optional) keeps what the check found as
// information and is not asked for a reason afterwards.
async function gateFor(db, sample, result, governing = []) {
    const labId = owningLab(sample), setting = await settingOf(db, labId);
    const labQcMode = await policy.get(labId, 'qc.mode', { db, analysisCode: result.param, methodologyId: result.methodologyId || null });
    const mode = setting === 'OFF' ? 'OFF' : ['OFF', 'ADVISORY'].includes(labQcMode) ? labQcMode : 'REQUIRED_WARN';
    const base = { mode, modeSource: 'LIVE', required: setting === 'REQUIRED', batchIds: [], evaluationId: null, dispositionId: null, contributions: [] };
    if (setting === 'OFF') return { ...base, value: 'PASS', notRequired: true, simple: { setting, analysis: result.param, day: null, reading: null } };
    const accepted = governing.length > 0 && governing.every(item => item.status === 'ACCEPTED');
    const acceptedAt = accepted ? governing.map(item => item.reviewedAt).filter(Boolean).map(at => new Date(at)).sort((a, b) => b - a)[0] || null : null;
    const day = localDay(await timezoneOf(db, labId), new Date(result.analysedAt || result.createdAt || Date.now()));
    const found = await readingFor(db, labId, result.param, day, acceptedAt);
    const gate = { ...base, evaluationId: found?.id || null, value: found ? found.verdict === 'PASS' ? 'PASS' : 'FAIL' : setting === 'REQUIRED' ? 'NOT_EVALUATED' : 'PASS',
        ...(!found && setting !== 'REQUIRED' && { notRequired: true }),
        simple: { setting, analysis: result.param, day, reading: found } };
    if (accepted && mode === 'REQUIRED_WARN' && gate.value !== 'PASS' && result.id &&
        !await db.auditLog.count({ where: { entity: 'RESULT', entityId: result.id, action: 'QC_GATE_ACKNOWLEDGED' } })) {
        return { ...gate, mode: 'ADVISORY', simple: { ...gate.simple, acceptedBeforeCheck: true } };
    }
    return gate;
}

async function appliesTo(db, sample) {
    const labId = owningLab(sample);
    return Boolean(labId) && await labMode.isSimple(labId, { db });
}

const SOFT_FLAGS = Object.freeze(['OUTSIDE_TYPICAL_RANGE', 'BELOW_LOQ', 'BELOW_LOD', 'ABOVE_RANGE']);

// The advice for one sample: one line per result with what the system noticed and what
// it suggests. It is advice only. The manager and the auditor decide.
async function advice(user, sampleId, db = prisma) {
    const lab = await simpleLabOf(user, db);
    if (!['LAB_MANAGER', 'AUDIT_USER'].includes(user.role)) throw refuse(403, 'ADVICE_FORBIDDEN', 'The advice is for the manager and the auditor.');
    const sample = typeof sampleId === 'string' && sampleId ? await db.sample.findUnique({ where: { id: sampleId } }) : null;
    // Another laboratory's sample is answered like one that does not exist.
    if (!sample || owningLab(sample) !== lab.id) throw refuse(404, 'SAMPLE_NOT_FOUND', 'Sample not found.');
    const results = (await db.result.findMany({ where: { sampleId: sample.id, isCurrent: true }, orderBy: [{ param: 'asc' }, { replicateNo: 'asc' }] }))
        .filter(result => !isNonMeasurement({ analysis: result.param }));
    const names = new Map((await db.analysis.findMany({ where: { code: { in: results.map(result => result.param) } }, select: { code: true, name: true } }))
        .map(item => [item.code, item.name]));
    const reasons = results.length ? await db.auditLog.findMany({ where: { entity: 'RESULT', action: 'QC_GATE_ACKNOWLEDGED',
        entityId: { in: results.map(result => result.id) } }, orderBy: { timestamp: 'desc' } }) : [];
    const gate = require('./qcGateService');
    const rows = [];
    for (const result of results) {
        const current = await gate.forResult(result, { sample, db });
        const decision = gate.decision(current), flags = parse(result.flags);
        const notes = [];
        if (Array.isArray(flags)) for (const flag of flags) if (SOFT_FLAGS.includes(flag) || flag === 'OVERRIDE_APPROVED') notes.push(flag);
        const found = current.simple?.reading || null;
        if (current.simple) {
            if (current.value === 'FAIL') notes.push('REFERENCE_FAILED');
            else if (!found && current.simple.setting !== 'OFF') notes.push(current.simple.setting === 'REQUIRED' ? 'REFERENCE_MISSING' : 'REFERENCE_NOT_RECORDED');
            if (found?.blankVerdict === 'HIGH') notes.push('BLANK_HIGH');
        } else if (!decision.allowed || decision.acknowledgementRequired) notes.push('BATCH_QC');
        const written = reasons.find(row => row.entityId === result.id);
        const hard = notes.some(note => ['REFERENCE_FAILED', 'REFERENCE_MISSING', 'BATCH_QC'].includes(note)) && current.mode !== 'ADVISORY' && current.mode !== 'OFF';
        rows.push({ resultId: result.id, analysis: result.param, analysisName: names.get(result.param) || result.param,
            value: result.value, unit: result.unit || null, notes,
            suggestion: hard && !written ? 'NEEDS_REASON' : notes.filter(note => note !== 'REFERENCE_NOT_RECORDED').length ? 'LOOK_AGAIN' : 'ACCEPT',
            reference: found && { expected: found.expected, measured: found.measured, recoveryPct: found.recoveryPct, verdict: found.verdict,
                rule: found.rule, difference: found.difference, maxDifference: found.maxDifference,
                blank: found.blank, blankVerdict: found.blankVerdict, day: found.day, recordedByName: found.recordedByName },
            managerReason: written ? parse(written.details).reason || null : null, managerReasonBy: written?.performedBy || null });
    }
    return { sampleId: sample.id, sampleCode: sample.labId || sample.id,
        suggestion: rows.some(row => row.suggestion === 'NEEDS_REASON') ? 'NEEDS_REASON' : rows.some(row => row.suggestion === 'LOOK_AGAIN') ? 'LOOK_AGAIN' : 'ACCEPT',
        results: rows };
}

module.exports = { ACTION, SETTINGS, record, view, advice, gateFor, appliesTo, readingFor, localDay };
