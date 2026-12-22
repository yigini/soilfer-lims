// #607: an amendment waits for another person, so tell them. Sent after the
// command is committed: a failed notice never undoes or blocks the amendment.
const policy = require('./policyService');
const { addsAnalyses } = require('./orderAmendmentService');

async function labManagers(db, labReference) {
    const lab = labReference ? await policy.resolveLab(labReference, db) : null;
    const labs = [...new Set([labReference, lab?.id, lab?.code].filter(Boolean))];
    return db.user.findMany({ where: { labId: { in: labs }, role: 'LAB_MANAGER', isActive: true }, select: { id: true, username: true } });
}
// The managers of the laboratory; without another manager, the system administrators.
async function possibleAuthorisers(db, labReference, requester) {
    const managers = (await labManagers(db, labReference)).filter(user => user.username !== requester);
    if (managers.length) return managers;
    const admins = await db.user.findMany({ where: { role: 'SUPER_ADMIN', isActive: true }, select: { id: true, username: true } });
    return admins.filter(user => user.username !== requester);
}
async function facts(db, amendment) {
    const sample = await db.sample.findUnique({ where: { id: amendment.sampleId }, select: { id: true, labId: true, originalId: true, assignedLab: true } });
    const codes = addsAnalyses(amendment) ? JSON.parse(amendment.requestPayload).addAnalyses : [];
    const names = new Map((await db.analysis.findMany({ where: { code: { in: codes } }, select: { code: true, name: true } })).map(row => [row.code, row.name]));
    return { sample, label: sample.labId || sample.originalId || sample.id, analyses: codes.map(code => names.get(code) || code).join(', ') };
}
// A repeated command returns its first outcome again; its notice is not repeated.
async function send(db, user, kind, english, params, link, senderId) {
    const titleCode = `amendment.notice.${kind}Title`;
    if (await db.notification.findFirst({ where: { userId: user.id, titleCode, messageParams: { contains: params.amendmentId } }, select: { id: true } })) return;
    await require('../controllers/notificationController').createNotification(user.id, kind === 'authorised' ? 'SUCCESS' : 'WARNING', english.title, english.message, link,
        { titleCode, titleParams: params, messageCode: `amendment.notice.${kind}${kind === 'requested' && params.analyses ? 'Analyses' : ''}`, messageParams: params, senderId });
}
async function notifyRequested(db, amendment, actor) {
    const { sample, label, analyses } = await facts(db, amendment);
    const params = { amendmentId: amendment.id, sample: label, user: amendment.createdBy, reason: amendment.reason, analyses };
    for (const user of await possibleAuthorisers(db, sample.assignedLab, amendment.createdBy))
        await send(db, user, 'requested', { title: `Amendment to authorise: ${label}`,
            message: `${amendment.createdBy} requested an amendment of sample ${label}.${analyses ? ` Analyses to add: ${analyses}.` : ''} Reason: ${amendment.reason}` },
        params, `/samples/${sample.id}?amendments=1`, actor.id);
}
async function notifyAuthorised(db, amendment, actor) {
    const { sample, label, analyses } = await facts(db, amendment);
    const params = { amendmentId: amendment.id, sample: label, user: amendment.authorizedBy, analyses }, link = `/samples/${sample.id}`;
    if (amendment.createdBy !== amendment.authorizedBy) {
        const requester = await db.user.findFirst({ where: { username: amendment.createdBy, isActive: true }, select: { id: true } });
        if (requester) await send(db, requester, 'authorised', { title: `Amendment authorised: ${label}`,
            message: `${amendment.authorizedBy} authorised your amendment of sample ${label}.` }, params, link, actor.id);
    }
    if (analyses) for (const user of await labManagers(db, sample.assignedLab))
        await send(db, user, 'assign', { title: `Work to assign: ${label}`,
            message: `An amendment added ${analyses} to sample ${label}. Assign the work to a technician.` }, params, link, actor.id);
}
const quietly = work => async (...args) => {
    try { await work(...args); } catch (error) { console.error('[AMENDMENT NOTICE] Not sent:', error.message); }
};
module.exports = { notifyRequested: quietly(notifyRequested), notifyAuthorised: quietly(notifyAuthorised) };
