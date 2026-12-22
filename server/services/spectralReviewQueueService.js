// Spectra wait for a manager's decision in the spectral library, not in a submission.
// This is the one definition of "waiting" for the dashboard, the task list and its counters.
const prisma = require('../prisma');
const workflow = require('../workflowContract');
const { scopedWhere } = require('./dashboardScope');

const REVIEWABLE_SCAN_STATES = ['PENDING', 'VALIDATED'];
// The review refuses these samples (spectralWorkItemStateService.assertParent).
const CLOSED_SAMPLE_STATES = ['APPROVED', 'ARCHIVED', 'DISPOSED', 'CANCELLED', 'RECEIVED_REJECTED'];

// One entry per sample, the most recent upload first.
async function samplesWithSpectraToReview(sampleWhere, labId) {
    const scans = await prisma.spectralData.findMany({
        where: { isCurrent: true, status: { in: REVIEWABLE_SCAN_STATES }, sampleId: { not: null }, ...(labId && { labId }) },
        orderBy: [{ timestamp: 'desc' }, { id: 'asc' }],
        select: { id: true, sampleId: true, uploadedBy: true, timestamp: true }
    });
    if (!scans.length) return [];
    const samples = await prisma.sample.findMany({
        where: scopedWhere(sampleWhere, { id: { in: [...new Set(scans.map(scan => scan.sampleId))] } }),
        select: { id: true, labId: true, originalId: true, projectCode: true, status: true }
    });
    const open = new Map(samples.filter(sample => !CLOSED_SAMPLE_STATES.includes(workflow.normalizeSampleState(sample.status)))
        .map(sample => [sample.id, sample]));
    const groups = new Map();
    for (const scan of scans) {
        const sample = open.get(scan.sampleId);
        if (!sample) continue;
        const group = groups.get(sample.id);
        if (group) group.count++;
        else groups.set(sample.id, { sample, count: 1, uploadedBy: scan.uploadedBy, uploadedAt: scan.timestamp });
    }
    return [...groups.values()];
}

// The upload stores the user's id; people are shown by username.
async function uploaderNames(groups) {
    const ids = [...new Set(groups.map(group => group.uploadedBy).filter(Boolean))];
    const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true } }) : [];
    return new Map(users.map(user => [user.id, user.username]));
}

module.exports = { REVIEWABLE_SCAN_STATES, samplesWithSpectraToReview, uploaderNames };
