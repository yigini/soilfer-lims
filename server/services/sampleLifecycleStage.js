/**
 * Lifecycle stages shown on the samples page (Expected → Archived).
 *
 * A sample keeps the ACCEPTED state until drying and preparation are both complete
 * (see workflowEngine / sampleStateService). For the page, an ACCEPTED sample on which
 * any work has started (for example drying done, preparation in progress) is shown
 * as "Ongoing". The sample state itself is not changed.
 */

// Work item states that mean work on the sample has begun.
const STARTED_WORK_ITEM_STATES = [
    'IN_PROGRESS', 'COMPLETED', 'SUBMITTED', 'ACCEPTED',
    'REPEAT_REQUIRED', 'REANALYSIS_REQUIRED', 'AWAITING_VERIFICATION'
];

const startedAcceptedWhere = () => ({
    status: 'ACCEPTED',
    workItems: { some: { status: { in: STARTED_WORK_ITEM_STATES } } }
});

/**
 * Prisma condition for a status filter from the samples page.
 * - PROCESSING without ACCEPTED: also the ACCEPTED samples with work started.
 * - ACCEPTED without PROCESSING: only the ACCEPTED samples with no work started.
 */
function statusFilterWhere(statuses) {
    const list = statuses.map(s => String(s).trim()).filter(Boolean);
    const hasAccepted = list.includes('ACCEPTED');
    const hasProcessing = list.includes('PROCESSING');
    const byStatus = { status: { in: list } };
    if (hasProcessing && !hasAccepted) return { OR: [byStatus, startedAcceptedWhere()] };
    if (hasAccepted && !hasProcessing) return { AND: [byStatus, { NOT: startedAcceptedWhere() }] };
    return byStatus;
}

/**
 * Result status shown in Data Results: where the sample's results stand. ACCEPTED is split
 * in two, as on the samples page: waiting to start, or in preparation (work started).
 * Archived and disposed say what happened to the physical sample; this can happen before
 * the results are approved.
 */
const RESULT_STAGES = ['WAITING_TO_START', 'IN_PREPARATION', 'PROCESSING', 'SUBMITTED_PARTIAL', 'SUBMITTED_FULL', 'APPROVED', 'ARCHIVED', 'DISPOSED'];

function resultStage(sample) {
    if (sample?.status !== 'ACCEPTED') return sample?.status || null;
    const started = (sample.workItems || []).some(item => STARTED_WORK_ITEM_STATES.includes(item.status));
    return started ? 'IN_PREPARATION' : 'WAITING_TO_START';
}

/** Prisma condition for chosen result statuses (unknown values are ignored); null when none is valid. */
function resultStageWhere(stages) {
    const chosen = [...new Set(stages)].filter(stage => RESULT_STAGES.includes(stage));
    if (!chosen.length) return null;
    const or = [];
    if (chosen.includes('WAITING_TO_START')) or.push({ AND: [{ status: 'ACCEPTED' }, { NOT: startedAcceptedWhere() }] });
    if (chosen.includes('IN_PREPARATION')) or.push(startedAcceptedWhere());
    const plain = chosen.filter(stage => !['WAITING_TO_START', 'IN_PREPARATION'].includes(stage));
    if (plain.length) or.push({ status: { in: plain } });
    return { OR: or };
}

module.exports = { STARTED_WORK_ITEM_STATES, startedAcceptedWhere, statusFilterWhere, RESULT_STAGES, resultStage, resultStageWhere };
