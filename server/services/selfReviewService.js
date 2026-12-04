// #525: separation of duties in result review (ISO/IEC 17025).
// Whoever recorded or submitted a result may not accept it or send it back.
// This holds for every role, including LAB_MANAGER and SUPER_ADMIN.
// A simple-mode laboratory (often one person) may review its own result, but
// only with a written reason. The review is then flagged as a self-review in the
// work item history and the audit log, so it can be checked independently later.
const { randomUUID } = require('crypto');
const workflow = require('../workflowContract');

const REVIEW_DECISIONS = new Set(['ACCEPTED', 'REPEAT_REQUIRED']);
const AUTHOR_STATES = new Set(['COMPLETED', 'SUBMITTED']);
const MIN_REASON_LENGTH = 10;

const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value || null; } catch { return null; } };

// Everyone who recorded or submitted the result now under review: the
// submission sender, the current attempt's author, the current results'
// authors, and whoever moved the item to COMPLETED or SUBMITTED since it was
// last sent back for a repeat.
async function reviewAuthors(tx, item) {
    const authors = new Set();
    const add = name => { if (typeof name === 'string' && name.trim()) authors.add(name.trim()); };
    if (item.submissionId) add((await tx.submission.findUnique({ where: { id: item.submissionId }, select: { submittedBy: true } }))?.submittedBy);
    const [attempt] = await tx.workAttempt.findMany({ where: { workItemId: item.id }, orderBy: { attemptNo: 'desc' }, take: 1, select: { author: true } });
    add(attempt?.author);
    for (const row of await tx.result.findMany({ where: { sampleId: item.sampleId, param: item.analysis, isCurrent: true }, select: { enteredBy: true } }))
        add(row.enteredBy);
    const transitions = await tx.auditLog.findMany({ where: { entity: 'WORKITEM', entityId: item.id }, orderBy: { timestamp: 'asc' },
        select: { performedBy: true, after: true } });
    let since = [];
    for (const row of transitions) {
        const status = workflow.normalizeWorkItemState(parse(row.after)?.status || '');
        if (status === 'REPEAT_REQUIRED') since = [];
        else if (AUTHOR_STATES.has(status)) since.push(row.performedBy);
    }
    since.forEach(add);
    return authors;
}

function selfReviewError(code, message, item) {
    return Object.assign(new Error(message), { statusCode: code === 'SELF_REVIEW_REASON_REQUIRED' ? 400 : 403, code,
        workItemId: item.id, details: { needsAnotherReviewer: code === 'SELF_REVIEW_FORBIDDEN' } });
}

/**
 * Call inside the review transaction, before the work item changes.
 * Returns null when the reviewer is independent, or the history entry that
 * flags an allowed self-review in a simple-mode laboratory.
 */
async function assertIndependentReview(tx, item, sample, status, user, selfReviewReason) {
    if (!REVIEW_DECISIONS.has(status) || workflow.CLOSURE_TASK_ANALYSES.includes(item.analysis)) return null;
    const reviewer = user?.username;
    if (!reviewer || !(await reviewAuthors(tx, item)).has(reviewer)) return null;
    const labRef = sample?.assignedLab || sample?.labId || item.assignedLab || item.labId;
    let simple = false;
    try { simple = await require('./labModeService').isSimple(labRef, { db: tx }); } catch { simple = false; }
    if (!simple) throw selfReviewError('SELF_REVIEW_FORBIDDEN',
        'A different reviewer must review this result. You recorded or submitted it yourself.', item);
    const reason = typeof selfReviewReason === 'string' ? selfReviewReason.trim() : '';
    if (reason.length < MIN_REASON_LENGTH) throw selfReviewError('SELF_REVIEW_REASON_REQUIRED',
        `You recorded or submitted this result yourself. Write why you are reviewing it (at least ${MIN_REASON_LENGTH} characters).`, item);
    const entry = { action: 'SELF_REVIEW', status, reason, changedBy: reviewer, timestamp: new Date().toISOString() };
    await tx.auditLog.create({ data: { id: randomUUID(), entity: 'WORKITEM', entityId: item.id, action: 'SELF_REVIEW',
        details: JSON.stringify({ decision: status, reason, labMode: 'SIMPLE' }), performedBy: reviewer, sampleId: item.sampleId,
        labId: labRef || null, analysisCode: item.analysis, timestamp: new Date() } });
    return entry;
}

module.exports = { assertIndependentReview, reviewAuthors, MIN_REASON_LENGTH, SELF_REVIEW_CODES: ['SELF_REVIEW_FORBIDDEN', 'SELF_REVIEW_REASON_REQUIRED'] };
