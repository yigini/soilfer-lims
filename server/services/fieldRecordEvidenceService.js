'use strict';

// Re-read, from Kobo, what each submission says about the samples collected at each depth
// (D1 = topsoil, D2 = subsoil), and store it on the project's samples that are not accepted yet.
// Samples imported before the import stored this evidence get it here, so Check Kobo records can
// flag records for a depth that was never collected (for example a subsoil record made up at a
// topsoil-only site). Nothing else in the sample changes and nothing is deleted.

const { randomUUID } = require('node:crypto');
const koboService = require('./koboService');

const AUDIT_ACTION = 'KOBO_DEPTH_EVIDENCE_REFRESHED';
const EDITABLE_STATUSES = ['EXPECTED', 'RECEIVED'];
const PAGE = 300;

function fail(statusCode, code, message) {
    return Object.assign(new Error(message), { statusCode, code });
}
function parse(raw) {
    try {
        const value = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch { return null; }
}
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * @returns {{ submissionsRead, samplesChecked, samplesUpdated, notCollected, missingSubmissions }}
 */
async function refreshDepthEvidence(prisma, actor, { projectCode, labId = null, fetchSubmissions } = {}) {
    if (!projectCode) throw fail(400, 'PROJECT_REQUIRED', 'Choose a project.');
    const configs = await prisma.koboConfig.findMany({ where: { projectCode, ...(labId && { labId }) } });
    if (!configs.length) throw fail(404, 'KOBO_CONFIG_NOT_FOUND', 'This project has no Kobo connection.');
    const fetch = fetchSubmissions || ((config) => koboService.fetchSubmissions(config.koboServerUrl, config.formId, config.apiToken, null));

    // Submissions by form and Kobo id.
    const bySubmission = new Map();
    let submissionsRead = 0;
    for (const config of configs) {
        const submissions = await fetch(config);
        for (const submission of submissions || []) {
            if (!submission || submission._id == null) continue;
            submissionsRead++;
            bySubmission.set(`${config.formId}:${submission._id}`, koboService.depthEvidence(submission));
        }
    }

    let samplesChecked = 0, samplesUpdated = 0, notCollected = 0, missingSubmissions = 0;
    const where = { projectCode, status: { in: EDITABLE_STATUSES }, ...(labId && { assignedLab: labId }) };
    let cursor;
    for (;;) {
        const page = await prisma.sample.findMany({
            where, select: { id: true, metadata: true }, orderBy: { id: 'asc' }, take: PAGE,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
        });
        for (const sample of page) {
            const meta = parse(sample.metadata);
            if (!meta || meta.kobo_id == null) continue;
            samplesChecked++;
            let changed = false;
            const evidenceFor = (formId, koboId, depth) => {
                const found = bySubmission.get(`${formId}:${koboId}`);
                return found ? found[depth === 'D2' ? 'D2' : 'D1'] : undefined;
            };
            const own = evidenceFor(meta.sourceFormId, meta.kobo_id, meta.depth || 'D1');
            if (own === undefined) missingSubmissions++;
            else {
                if (!same(meta.depthEvidence, own)) { meta.depthEvidence = own; changed = true; }
                if (own.collected === false) notCollected++;
            }
            for (const dup of Array.isArray(meta.intraSubDuplicates) ? meta.intraSubDuplicates : []) {
                if (!dup || typeof dup !== 'object') continue;
                const ev = evidenceFor(dup.sourceFormId ?? meta.sourceFormId, dup.kobo_submission_id ?? meta.kobo_id, dup.depth || 'D2');
                if (ev !== undefined && !same(dup.depthEvidence, ev)) { dup.depthEvidence = ev; changed = true; }
            }
            for (const conflict of Array.isArray(meta.conflictingSubmissions) ? meta.conflictingSubmissions : []) {
                if (!conflict || typeof conflict !== 'object' || conflict.kobo_id == null) continue;
                const ev = evidenceFor(conflict.sourceFormId ?? meta.sourceFormId, conflict.kobo_id, conflict.depth || 'D1');
                if (ev !== undefined && !same(conflict.depthEvidence, ev)) { conflict.depthEvidence = ev; changed = true; }
            }
            if (changed) {
                await prisma.sample.update({ where: { id: sample.id }, data: { metadata: JSON.stringify(meta) } });
                samplesUpdated++;
            }
        }
        if (page.length < PAGE) break;
        cursor = page[page.length - 1].id;
    }

    require('./fieldRecordCheckService').clearNeedsCheckCache();
    const result = { submissionsRead, samplesChecked, samplesUpdated, notCollected, missingSubmissions };
    await prisma.auditLog.create({ data: {
        id: randomUUID(), entity: 'PROJECT', entityId: projectCode, action: AUDIT_ACTION,
        performedBy: actor?.username || 'system', timestamp: new Date(), labId: labId || null,
        details: JSON.stringify({ projectCode, ...result })
    } });
    return result;
}

module.exports = { refreshDepthEvidence, AUDIT_ACTION };
