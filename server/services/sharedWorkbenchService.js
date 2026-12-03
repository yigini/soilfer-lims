// Simple mode, part 2: the shared workbench.
//
// The manager passes work to the analysts, any analyst takes it, and taking it
// locks it to that analyst. Nothing here is a second workflow: "taking" is the
// same NOT_ASSIGNED -> ASSIGNED step a manager's assignment makes, written by the
// same state service with the same audit trail. After that the existing rule
// applies unchanged: only the assigned analyst can work on or report the item.
//
// "Passed to the workbench" is recorded on the work item itself: the manager who
// passed it and when (assignedBy, assignedAt) while nobody holds it yet.
const prisma = require('../prisma');
const workflow = require('../workflowContract');
const stateRules = require('./workflowStateRules');
const { transitionWorkItem } = require('./workItemStateService');
const { hasPermission } = require('../config/roles');
const labMode = require('./labModeService');
const { getAnalysisName } = require('./analysisService');

const STATES = workflow.WORK_ITEM_STATES;
// Work a person holds: these rows are shown as taken, with the holder's name.
const HELD_STATES = [STATES.ASSIGNED, STATES.IN_PROGRESS, STATES.COMPLETED, STATES.REPEAT_REQUIRED];
// Wave 1 #11: a sample stays open while some of its analyses are submitted and
// others are still waiting, as recording already allows (workbenchReadinessService).
const OPEN_SAMPLE_STATES = [workflow.SAMPLE_STATES.ACCEPTED, workflow.SAMPLE_STATES.PROCESSING, workflow.SAMPLE_STATES.SUBMITTED_PARTIAL];
const LIST_LIMIT = 500;

// Drying and grinding are not recorded on the simple version (YY, 2 Dec 2026).
// The same gates stay in place; the system closes them for the sample when the
// manager passes its work, and says so in the history. A step that somebody
// already recorded, or that waits for verification, is left exactly as it is.
const PREPARATION_STEPS = Object.freeze(['DRYING', 'PREPARATION']);
const PREPARATION_FLAGS = Object.freeze({ DRYING: 'dryingStatus', PREPARATION: 'preparationStatus' });
const SKIPPABLE_STATES = [STATES.NOT_ASSIGNED, STATES.ASSIGNED, STATES.IN_PROGRESS];
const SKIP_REASON = 'Not recorded on the simple version';

async function skipPreparation(user, sampleId) {
    const { transitionSample } = require('./sampleStateService');
    return stateRules.inTransaction(prisma, async tx => {
        const skipped = [];
        for (const step of PREPARATION_STEPS) {
            const sample = await tx.sample.findUnique({ where: { id: sampleId } });
            if (sample[PREPARATION_FLAGS[step]] === 'DONE') continue;
            const items = await tx.workItem.findMany({ where: { sampleId, analysis: step } });
            const open = items.filter(item => SKIPPABLE_STATES.includes(workflow.normalizeWorkItemState(item.status)));
            // Recorded or half-recorded preparation is real work: it is not overwritten.
            if (open.length !== items.length) break;
            for (const item of open) {
                await transitionWorkItem(item.id, STATES.WAIVED, user, SKIP_REASON, {}, tx,
                    { expected: { status: item.status, version: item.version }, audit: { action: 'PREPARATION_SKIPPED_SIMPLE_VERSION',
                        details: JSON.stringify({ kind: 'SIMPLE_VERSION', step, skippedBy: user.username }) } });
            }
            const flags = { [PREPARATION_FLAGS[step]]: 'DONE' };
            const current = workflow.normalizeSampleState(sample.status);
            const bothDone = { ...sample, ...flags }.dryingStatus === 'DONE' && { ...sample, ...flags }.preparationStatus === 'DONE';
            await transitionSample(sample.id, current === 'ACCEPTED' && bothDone ? 'PROCESSING' : current, user, `${step}: ${SKIP_REASON}`, flags, tx);
            skipped.push(step);
        }
        return skipped;
    });
}

function refuse(statusCode, code, message, extra = {}) {
    return Object.assign(new stateRules.TransitionError(message, statusCode, code), extra);
}

// The shared workbench belongs to a laboratory on the simple version.
async function requireSimpleLab(user, db = prisma) {
    if (!user?.labId) throw refuse(403, 'SHARED_WORKBENCH_LAB_REQUIRED', 'The shared workbench belongs to a laboratory.');
    const lab = await db.lab.findUnique({ where: { id: user.labId }, select: { id: true } });
    if (!lab) throw refuse(404, 'LAB_NOT_FOUND', 'Laboratory not found.');
    if (!await labMode.isSimple(lab.id, { db })) {
        throw refuse(409, 'SIMPLE_MODE_REQUIRED', 'The shared workbench is part of the simple version. On the full version the manager assigns work.');
    }
    return lab.id;
}

const labWhere = labId => ({ OR: [{ assignedLab: labId }, { assignedLab: null, labId }] });
const owningLab = (item, sample) => sample?.assignedLab || sample?.labId || item.assignedLab || item.labId || null;

function history(item) {
    try { const rows = typeof item.history === 'string' ? JSON.parse(item.history) : item.history; return Array.isArray(rows) ? rows : []; }
    catch { return []; }
}

async function loadOwned(labId, id, db = prisma) {
    const item = await db.workItem.findUnique({ where: { id: String(id) } });
    if (!item) throw refuse(404, 'WORK_ITEM_NOT_FOUND', 'Work item not found.');
    const sample = await db.sample.findUnique({ where: { id: item.sampleId } });
    // Another laboratory's work is answered exactly like work that does not exist.
    if (!sample || owningLab(item, sample) !== labId) throw refuse(404, 'WORK_ITEM_NOT_FOUND', 'Work item not found.');
    return { item, sample };
}

function row(item, names, people) {
    return { id: item.id, sampleId: item.sampleId, sampleCode: item.sample?.labId || item.sampleId, originalId: item.sample?.originalId || null,
        projectCode: item.sample?.projectCode || null, analysis: item.analysis, analysisName: names.get(item.analysis) || item.analysis,
        status: workflow.normalizeWorkItemState(item.status), priority: item.priority, dueDate: item.dueDate,
        takenBy: item.assignedTo || null, takenByName: item.assignedTo ? (people.get(item.assignedTo) || item.assignedTo) : null,
        passedBy: item.assignedBy || null, passedAt: item.assignedAt || null, version: item.version };
}

// What the shared workbench shows. Analysts see what they can take, what they hold
// and what colleagues hold. The manager also sees the work still waiting to be passed.
async function view(user, db = prisma) {
    const labId = await requireSimpleLab(user, db);
    const canPass = hasPermission(user, 'ASSIGN_WORK');
    if (!canPass && !hasPermission(user, 'ENTER_RESULTS')) throw refuse(403, 'SHARED_WORKBENCH_FORBIDDEN', 'The shared workbench is for the manager and the analysts.');
    const include = { sample: { select: { id: true, labId: true, originalId: true, projectCode: true, status: true } } };
    // Preparation steps are closed by the system on the simple version, so nobody is offered them.
    const base = { AND: [labWhere(labId)], analysis: { notIn: [...PREPARATION_STEPS] }, sample: { status: { in: OPEN_SAMPLE_STATES } } };
    const order = [{ dueDate: 'asc' }, { createdAt: 'asc' }];
    const [open, held, waiting] = await Promise.all([
        db.workItem.findMany({ where: { ...base, status: STATES.NOT_ASSIGNED, assignedTo: null, assignedBy: { not: null } }, include, orderBy: order, take: LIST_LIMIT }),
        db.workItem.findMany({ where: { ...base, status: { in: HELD_STATES }, assignedTo: { not: null } }, include, orderBy: order, take: LIST_LIMIT }),
        canPass ? db.workItem.findMany({ where: { ...base, status: STATES.NOT_ASSIGNED, assignedTo: null, assignedBy: null }, include, orderBy: order, take: LIST_LIMIT }) : []
    ]);
    const all = [...open, ...held, ...waiting];
    const names = new Map();
    for (const code of new Set(all.map(item => item.analysis))) names.set(code, await getAnalysisName(code));
    const usernames = [...new Set(held.map(item => item.assignedTo))];
    const users = usernames.length ? await db.user.findMany({ where: { username: { in: usernames } }, select: { username: true, name: true } }) : [];
    const people = new Map(users.map(person => [person.username, person.name || person.username]));
    const shape = list => list.map(item => row(item, names, people));
    return { labId, me: user.username, canPass, canTake: user.role === 'LAB_TECHNICIAN',
        open: shape(open), mine: shape(held.filter(item => item.assignedTo === user.username)),
        taken: shape(held.filter(item => item.assignedTo !== user.username)), waiting: shape(waiting),
        limit: LIST_LIMIT };
}

// The manager passes work to the shared workbench. Each item is judged on its own:
// one that cannot be passed is reported and the rest still go.
async function pass(user, workItemIds) {
    if (!hasPermission(user, 'ASSIGN_WORK')) throw refuse(403, 'SHARED_WORKBENCH_PASS_FORBIDDEN', 'Only the manager passes work to the shared workbench.');
    const labId = await requireSimpleLab(user);
    if (!Array.isArray(workItemIds) || !workItemIds.length || workItemIds.length > LIST_LIMIT || workItemIds.some(id => typeof id !== 'string' || !id)) {
        throw refuse(400, 'WORK_ITEM_IDS_REQUIRED', 'Choose the work to pass.');
    }
    const passed = [], errors = [];
    for (const id of [...new Set(workItemIds)]) {
        try {
            const { item, sample } = await loadOwned(labId, id);
            if (PREPARATION_STEPS.includes(item.analysis) && workflow.normalizeWorkItemState(item.status) === STATES.WAIVED) { passed.push(item.id); continue; }
            if (workflow.normalizeWorkItemState(item.status) !== STATES.NOT_ASSIGNED || item.assignedTo) {
                throw refuse(409, 'WORK_NOT_WAITING', 'This work is no longer waiting to be passed.');
            }
            if (!OPEN_SAMPLE_STATES.includes(workflow.normalizeSampleState(sample.status))) {
                throw refuse(409, 'SAMPLE_NOT_ASSIGNABLE', 'Accept the sample before passing its work.');
            }
            await require('./sampleHoldService').assertNotHeld(prisma, sample);
            await skipPreparation(user, sample.id);
            if (PREPARATION_STEPS.includes(item.analysis)) { passed.push(item.id); continue; }
            if (item.assignedBy) { passed.push(item.id); continue; }
            const now = new Date();
            const rows = [...history(item), { status: item.status, assignedBy: user.username, timestamp: now, action: 'PASSED_TO_WORKBENCH' }];
            await transitionWorkItem(item.id, item.status, user, 'Passed to the shared workbench',
                { assignedBy: user.username, assignedAt: now, history: JSON.stringify(rows) }, null,
                { expected: { status: item.status, version: item.version }, audit: { action: 'WORKITEM_PASSED_TO_WORKBENCH',
                    details: JSON.stringify({ kind: 'SHARED_WORKBENCH', passedBy: user.username }) } });
            passed.push(item.id);
        } catch (error) {
            if (!error.statusCode) throw error;
            errors.push({ id, code: error.code, error: error.message });
        }
    }
    return { passed, errors };
}

// An analyst takes one item. The write names the version it read, so when two
// analysts press at the same moment exactly one of them gets the item.
async function take(user, id) {
    if (user.role !== 'LAB_TECHNICIAN' || !hasPermission(user, 'ENTER_RESULTS')) {
        throw refuse(403, 'SHARED_WORKBENCH_TAKE_FORBIDDEN', 'Only an analyst takes work from the shared workbench.');
    }
    const labId = await requireSimpleLab(user);
    const { item, sample } = await loadOwned(labId, id);
    const takenBy = current => refuse(409, 'WORK_ALREADY_TAKEN', 'A colleague is already working on this.', { takenBy: current.assignedTo || null });
    if (item.assignedTo === user.username && HELD_STATES.includes(workflow.normalizeWorkItemState(item.status))) return item;
    if (item.assignedTo) throw takenBy(item);
    if (workflow.normalizeWorkItemState(item.status) !== STATES.NOT_ASSIGNED) throw refuse(409, 'WORK_NOT_OPEN', 'This work cannot be taken.');
    if (!item.assignedBy) throw refuse(409, 'WORK_NOT_PASSED', 'The manager has not passed this work to the shared workbench yet.');
    const eligible = await require('./assignmentEligibilityService').validateAssignmentTarget({ actor: user, assigneeUsername: user.username, owningLab: labId });
    if (!eligible.valid) throw refuse(eligible.statusCode || 400, eligible.code, eligible.error);
    // Archiving and disposal exclude each other, as they do when a manager assigns.
    if (['ARCHIVING', 'DISPOSAL'].includes(item.analysis)) {
        const other = await prisma.workItem.findFirst({ where: { sampleId: item.sampleId, analysis: item.analysis === 'ARCHIVING' ? 'DISPOSAL' : 'ARCHIVING', assignedTo: { not: null } } });
        if (other) throw refuse(409, 'WORK_NOT_OPEN', `Cannot take ${item.analysis} while ${other.analysis} is already assigned.`);
    }
    const now = new Date();
    const rows = [...history(item), { status: STATES.ASSIGNED, assignedTo: user.username, assignedBy: item.assignedBy, timestamp: now, action: 'TAKEN_FROM_WORKBENCH' }];
    try {
        return await transitionWorkItem(item.id, STATES.ASSIGNED, user, 'Taken from the shared workbench',
            { assignedTo: user.username, history: JSON.stringify(rows) }, null,
            { expected: { status: item.status, version: item.version }, audit: { action: 'WORKITEM_TAKEN_FROM_WORKBENCH',
                details: JSON.stringify({ kind: 'SHARED_WORKBENCH', takenBy: user.username, passedBy: item.assignedBy }) } });
    } catch (error) {
        if (error.code !== 'WORKITEM_STATE_CHANGED') throw error;
        const current = await prisma.workItem.findUnique({ where: { id: item.id } });
        if (current?.assignedTo && current.assignedTo !== user.username) throw takenBy(current);
        throw error;
    }
}

// Work that was taken but not started goes back to the shared workbench: the
// analyst who holds it puts it back, or the manager releases it for them.
async function putBack(user, id, reason) {
    const manager = hasPermission(user, 'ASSIGN_WORK');
    if (!manager && user.role !== 'LAB_TECHNICIAN') throw refuse(403, 'SHARED_WORKBENCH_FORBIDDEN', 'The shared workbench is for the manager and the analysts.');
    const labId = await requireSimpleLab(user);
    const { item } = await loadOwned(labId, id);
    if (!item.assignedTo) throw refuse(409, 'WORK_NOT_TAKEN', 'Nobody holds this work.');
    if (!manager && item.assignedTo !== user.username) throw refuse(403, 'WORK_HELD_BY_COLLEAGUE', 'Only the analyst who took this work, or the manager, can put it back.');
    if (workflow.normalizeWorkItemState(item.status) !== STATES.ASSIGNED) {
        throw refuse(409, 'WORK_ALREADY_STARTED', 'Work that has been started stays with its analyst. The manager can reassign it.');
    }
    const note = manager && item.assignedTo !== user.username ? stateRules.requireReason(reason) : (typeof reason === 'string' && reason.trim()) || 'Put back on the shared workbench';
    const now = new Date();
    const rows = [...history(item), { status: STATES.NOT_ASSIGNED, previousAssignee: item.assignedTo, by: user.username, reason: note, timestamp: now, action: 'PUT_BACK_ON_WORKBENCH' }];
    return transitionWorkItem(item.id, STATES.NOT_ASSIGNED, user, note,
        { assignedTo: null, assignedBy: item.assignedBy || user.username, history: JSON.stringify(rows) }, null,
        { expected: { status: item.status, version: item.version }, audit: { action: 'WORKITEM_PUT_BACK_ON_WORKBENCH',
            details: JSON.stringify({ kind: 'SHARED_WORKBENCH', previousAssignee: item.assignedTo, by: user.username, reason: note }) } });
}

module.exports = { view, pass, take, putBack, skipPreparation, HELD_STATES, LIST_LIMIT };
