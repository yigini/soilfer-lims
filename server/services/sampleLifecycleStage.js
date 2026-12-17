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

module.exports = { STARTED_WORK_ITEM_STATES, startedAcceptedWhere, statusFilterWhere };
