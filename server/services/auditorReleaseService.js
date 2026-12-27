// Simple mode, part 2b: the auditor's OK.
//
// On the simple version the auditor says yes or no to each sample the manager has
// approved, and a report can only be made after a yes. The auditor changes no sample
// and no result: the answer is one row in the audit log, tied to the exact approval it
// was given for. If the sample is approved again later (after a correction), the old
// answer no longer counts and the auditor is asked again.
//
// A laboratory on the full version has no such step and nothing here applies to it.
const { randomUUID } = require('node:crypto');
const prisma = require('../prisma');
const workflow = require('../workflowContract');
const stateRules = require('./workflowStateRules');
const labMode = require('./labModeService');
const policyService = require('./policyService');

const ACTIONS = Object.freeze({ OK: 'AUDITOR_OK', NO: 'AUDITOR_NO' });
const DECISIONS = Object.freeze(Object.keys(ACTIONS));
const LIST_LIMIT = 500;
const REASON_MAX = 1000;

function refuse(statusCode, code, message, extra = {}) {
    return Object.assign(new stateRules.TransitionError(message, statusCode, code), extra);
}

const labWhere = labId => ({ OR: [{ assignedLab: labId }, { assignedLab: null, labId }] });
const owningLab = sample => sample?.assignedLab || sample?.labId || null;
const approvalKey = sample => sample?.approvedAt ? new Date(sample.approvedAt).toISOString() : null;
const parse = text => { try { return JSON.parse(text) || {}; } catch { return {}; } };

async function simpleLabOf(user, db = prisma) {
    if (!user?.labId) throw refuse(403, 'AUDITOR_LAB_REQUIRED', 'The auditor\'s OK belongs to a laboratory.');
    const lab = await db.lab.findUnique({ where: { id: user.labId }, select: { id: true } });
    if (!lab) throw refuse(404, 'LAB_NOT_FOUND', 'Laboratory not found.');
    if (!await labMode.isSimple(lab.id, { db })) {
        throw refuse(409, 'SIMPLE_MODE_REQUIRED', 'The auditor\'s OK is part of the simple version.');
    }
    return lab.id;
}

// The laboratory's own setting. When it is off, the manager's approval is final.
const SETTING = 'workflow.simpleAuditorOk';
async function stepOn(db, labId) { return await policyService.get(labId, SETTING, { db }) !== false; }

// The answer that counts for each sample: the auditor's latest answer given for the
// sample's current approval. An answer for an earlier approval is history only.
async function currentAnswers(db, samples) {
    const answers = new Map();
    if (!samples.length) return answers;
    const rows = await db.auditLog.findMany({
        where: { entity: 'SAMPLE', action: { in: Object.values(ACTIONS) }, sampleId: { in: samples.map(sample => sample.id) } },
        orderBy: [{ timestamp: 'asc' }, { id: 'asc' }]
    });
    const approvals = new Map(samples.map(sample => [sample.id, approvalKey(sample)]));
    for (const row of rows) {
        const details = parse(row.details);
        if (!approvals.get(row.sampleId) || details.approvedAt !== approvals.get(row.sampleId)) continue;
        answers.set(row.sampleId, { decision: row.action === ACTIONS.OK ? 'OK' : 'NO', reason: details.reason || null,
            decidedBy: row.performedBy, decidedByName: row.performedByName || row.performedBy, decidedAt: row.timestamp });
    }
    return answers;
}

function row(sample, answer) {
    return { sampleId: sample.id, sampleCode: sample.labId || sample.id, originalId: sample.originalId || null, projectCode: sample.projectCode || null,
        approvedBy: sample.approvedBy || null, approvedAt: sample.approvedAt || null,
        decision: answer?.decision || null, reason: answer?.reason || null,
        decidedBy: answer?.decidedBy || null, decidedByName: answer?.decidedByName || null, decidedAt: answer?.decidedAt || null };
}

// UX-014: a sample stays APPROVED after its certificate is released. A sample whose current approval
// already has a published certificate is done, so it leaves this page; otherwise the oldest 500 would
// fill it for good. A scientific or order amendment brings a new approval (a later approvedAt), and the
// auditor answers that new approval, so such a sample comes back until its new version is published.
// Read page by page (each page's report check stays well under SQLite's variable limit).
async function unreleasedApproved(db, labId) {
    const kept = [];
    // Plain offset pages: Prisma's cursor paging over a DateTime sort returns nothing on SQLite.
    for (let page = 0; page < 200 && kept.length < LIST_LIMIT; page++) {
        const batch = await db.sample.findMany({ where: { AND: [labWhere(labId)], status: workflow.SAMPLE_STATES.APPROVED },
            orderBy: [{ approvedAt: 'asc' }, { id: 'asc' }], take: LIST_LIMIT, skip: page * LIST_LIMIT });
        if (!batch.length) break;
        const lastPublished = new Map();
        for (const report of await db.report.findMany({ where: { sampleId: { in: batch.map(sample => sample.id) }, status: 'PUBLISHED' },
            select: { sampleId: true, publishedAt: true, generatedAt: true } })) {
            const at = new Date(report.publishedAt || report.generatedAt).getTime();
            if (!(lastPublished.get(report.sampleId) >= at)) lastPublished.set(report.sampleId, at);
        }
        const publishedForThisApproval = sample => lastPublished.has(sample.id)
            && (!sample.approvedAt || lastPublished.get(sample.id) >= new Date(sample.approvedAt).getTime());
        kept.push(...batch.filter(sample => !publishedForThisApproval(sample)));
        if (batch.length < LIST_LIMIT) break;
    }
    return kept.slice(0, LIST_LIMIT);
}

// What the auditor and the manager see: approved samples waiting for an answer,
// the ones the auditor refused (the manager follows these up) and the ones with a yes.
async function view(user, db = prisma) {
    const labId = await simpleLabOf(user, db);
    if (!['AUDIT_USER', 'LAB_MANAGER'].includes(user.role)) {
        throw refuse(403, 'AUDITOR_VIEW_FORBIDDEN', 'This page is for the auditor and the manager.');
    }
    if (!await stepOn(db, labId)) {
        return { labId, me: user.username, canDecide: false, stepOff: true, waiting: [], refused: [], ready: [], limit: LIST_LIMIT };
    }
    const samples = await unreleasedApproved(db, labId);
    const answers = await currentAnswers(db, samples);
    const rows = samples.map(sample => row(sample, answers.get(sample.id)));
    return { labId, me: user.username, canDecide: user.role === 'AUDIT_USER', stepOff: false,
        waiting: rows.filter(item => !item.decision), refused: rows.filter(item => item.decision === 'NO'),
        ready: rows.filter(item => item.decision === 'OK'), limit: LIST_LIMIT };
}

// The auditor answers. A yes can cover many samples at once. A no is always for one
// sample and always has a reason, so the manager knows what to follow up.
async function decide(user, { sampleIds, decision, reason } = {}) {
    const labId = await simpleLabOf(user);
    if (user.role !== 'AUDIT_USER') throw refuse(403, 'AUDITOR_ONLY', 'Only the auditor gives this answer.');
    if (!await stepOn(prisma, labId)) throw refuse(409, 'AUDITOR_STEP_OFF', 'This laboratory works without the auditor\'s OK. The manager\'s approval is final.');
    if (!DECISIONS.includes(decision)) throw refuse(400, 'AUDITOR_DECISION_INVALID', 'Answer yes or no.');
    if (!Array.isArray(sampleIds) || !sampleIds.length || sampleIds.length > LIST_LIMIT || sampleIds.some(id => typeof id !== 'string' || !id)) {
        throw refuse(400, 'SAMPLE_IDS_REQUIRED', 'Choose the samples.');
    }
    const ids = [...new Set(sampleIds)];
    const note = typeof reason === 'string' ? reason.trim() : '';
    if (note.length > REASON_MAX) throw refuse(400, 'AUDITOR_REASON_TOO_LONG', 'Please keep the reason shorter.');
    if (decision === 'NO') {
        if (ids.length !== 1) throw refuse(400, 'AUDITOR_NO_ONE_SAMPLE', 'Say no to one sample at a time.');
        if (!note) throw refuse(400, 'AUDITOR_REASON_REQUIRED', 'Say why, so the manager can follow up.');
    }
    const decided = [], errors = [];
    for (const id of ids) {
        try {
            await stateRules.inTransaction(prisma, async tx => {
                const sample = await tx.sample.findUnique({ where: { id } });
                // Another laboratory's sample is answered like one that does not exist.
                if (!sample || owningLab(sample) !== labId) throw refuse(404, 'SAMPLE_NOT_FOUND', 'Sample not found.');
                if (workflow.normalizeSampleState(sample.status) !== workflow.SAMPLE_STATES.APPROVED || !approvalKey(sample)) {
                    throw refuse(409, 'SAMPLE_NOT_APPROVED', 'The manager has not approved this sample yet, or it was already reported.');
                }
                const previous = (await currentAnswers(tx, [sample])).get(sample.id) || null;
                if (previous?.decision === decision && (decision === 'OK' || previous.reason === note)) return;
                await tx.auditLog.create({ data: {
                    id: randomUUID(), entity: 'SAMPLE', entityId: sample.id, action: ACTIONS[decision],
                    details: JSON.stringify({ kind: 'SIMPLE_VERSION_AUDITOR', decision, approvedAt: approvalKey(sample),
                        approvedBy: sample.approvedBy || null, ...(note && { reason: note }) }),
                    before: JSON.stringify({ decision: previous?.decision || null }), after: JSON.stringify({ decision }),
                    performedBy: user.username, performedByName: user.name || null,
                    sampleId: sample.id, labId, timestamp: new Date()
                } });
            });
            decided.push(id);
        } catch (error) {
            if (!error.statusCode) throw error;
            errors.push({ id, code: error.code, error: error.message });
        }
    }
    return { decision, decided, errors };
}

// Called where a report is made. Only a simple-version laboratory is asked for the auditor's yes.
async function assertReleased(db, sample) {
    const labRef = owningLab(sample);
    if (!labRef || !await labMode.isSimple(labRef, { db })) return { required: false, simple: false };
    // Switched off by the laboratory: nothing is asked, and the certificate says it was not audited.
    if (!await stepOn(db, labRef)) return { required: false, simple: true, stepOff: true };
    const answer = (await currentAnswers(db, [sample])).get(sample.id) || null;
    if (answer?.decision === 'OK') return { required: true, simple: true, answer };
    throw refuse(409, answer ? 'AUDITOR_SAID_NO' : 'AUDITOR_OK_REQUIRED',
        answer ? 'The auditor said no to this sample. Follow it up, then ask the auditor again.'
            : 'The auditor has not given the OK for this sample yet.');
}

module.exports = { ACTIONS, SETTING, view, decide, assertReleased, currentAnswers, stepOn, LIST_LIMIT };
