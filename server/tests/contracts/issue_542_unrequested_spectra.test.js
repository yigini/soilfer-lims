// #542: spectra nobody requested, and assignment messages that name the real reason.
const { randomUUID } = require('node:crypto'), jwt = require('jsonwebtoken'), request = require('supertest');
const app = require('../../app'), db = require('../../prisma');
const { getAuthToken } = require('../setup');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');

let lab, managerToken, manager, techToken, measured, spectrometer;
// A smooth reflectance curve that passes the spectral QC checks.
const curve = () => { const offset = Math.random() / 20, w = [], v = [];
    for (let nm = 400; nm <= 2500; nm += 2) { w.push(nm); v.push(0.3 + offset + 0.1 * Math.sin(nm / 300)); } return { w, v }; };
const scan = (labId, extra = {}) => { const { w, v } = curve(); return { filename: `${labId}-${randomUUID().slice(0, 8)}.csv`, labId,
    modality: 'NIR', wavelengths: w, values: v, quantity: 'REFLECTANCE', ...extra }; };
const upload = (token, body) => request(app).post('/api/spectral/batch').set('Authorization', `Bearer ${token}`).send(body);

beforeAll(async () => {
    lab = await db.lab.create({ data: { id: randomUUID(), code: randomUUID(), name: 'Owned #542 laboratory', country: 'GTM' } });
    managerToken = await getAuthToken('LAB_MANAGER', lab.id); manager = jwt.decode(managerToken);
    techToken = await getAuthToken('LAB_TECHNICIAN', lab.id);
    for (const token of [managerToken, techToken]) {
        await db.user.update({ where: { id: jwt.decode(token).id }, data: { mustChangePassword: false } });
    }
    measured = 'ORDER542-' + randomUUID().toUpperCase();
    await db.analysis.create({ data: { code: measured, name: 'Owned #542 analysis' } });
    spectrometer = await db.equipmentAsset.create({ data: { id: randomUUID(), labId: lab.id, assetType: 'SPECTROMETER', name: 'Owned #542 spectrometer',
        status: 'IN_SERVICE', criticality: 'CRITICAL' } });
});

async function sampleWithout(status = 'PROCESSING') {
    const id = 'S542-' + randomUUID().slice(0, 8).toUpperCase();
    const sample = await createSampleFixture(db, { data: { id, originalId: id, labId: id, assignedLab: lab.id, country: 'GTM',
        status, matrix: 'SOIL', receptionDate: new Date(), dryingStatus: 'DONE', preparationStatus: 'DONE',
        requiredAnalyses: JSON.stringify([measured]) } });
    await createWorkItemFixture(db, { data: { id: randomUUID(), sampleId: sample.id, labId: lab.id, assignedLab: lab.id,
        analysis: measured, status: 'NOT_ASSIGNED' } });
    await db.$transaction(tx => require('../../services/orderService').createInitialOrder(tx, sample, [measured], manager));
    return sample;
}

test('a technician cannot save a spectrum for a sample with no spectroscopy requested, and the manager is told', async () => {
    const sample = await sampleWithout();
    const before = await db.notification.count({ where: { userId: manager.id } });
    const response = await upload(techToken, { scans: [scan(sample.labId)] });
    expect(response.status).toBe(200);
    expect(response.body.results).toMatchObject({ success: 0, failed: 1 });
    expect(response.body.results.errors[0]).toMatchObject({ code: 'SPECTRA_NOT_REQUESTED' });
    expect(response.body.results.errors[0].error).toContain('Spectroscopy (Vis-NIR) is not requested for this sample.');
    expect(await db.spectralData.count({ where: { sampleId: sample.id } })).toBe(0);
    const notices = await db.notification.findMany({ where: { userId: manager.id }, orderBy: { createdAt: 'desc' } });
    expect(notices.length).toBe(before + 1);
    expect(notices[0]).toMatchObject({ title: 'Spectrum not requested', link: `/samples/${sample.id}` });
});

test('a manager must give a reason; nothing is saved until then', async () => {
    const sample = await sampleWithout();
    const response = await upload(managerToken, { scans: [scan(sample.labId)] });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('SPECTRA_UNREQUESTED_REASON_REQUIRED');
    expect(response.body.details.affected).toEqual([expect.objectContaining({ sampleId: sample.id, sampleDisplayId: sample.labId })]);
    expect(await db.spectralData.count({ where: { sampleId: sample.id } })).toBe(0);
    expect(await db.workItem.count({ where: { sampleId: sample.id, analysis: 'SPEC_VIS_NIR' } })).toBe(0);
});

test('a manager with a reason adds the analysis and keeps the scan as PENDING, unlinked and audited', async () => {
    const sample = await sampleWithout();
    const response = await upload(managerToken, { scans: [scan(sample.labId)], unrequestedReason: 'Client asked for NIR by phone', autoApprove: true });
    expect(response.status).toBe(200);
    expect(response.body.results).toMatchObject({ success: 1, failed: 0 });
    const saved = await db.spectralData.findFirst({ where: { sampleId: sample.id } });
    expect(saved).toMatchObject({ status: 'PENDING', workItemId: null, reviewedBy: null, qcStatus: 'PASS' });
    expect(JSON.parse(saved.metadata).notRequested).toMatchObject({ reason: 'Client asked for NIR by phone', analysisAdded: 'SPEC_VIS_NIR' });
    expect(await db.workItem.findFirst({ where: { sampleId: sample.id, analysis: 'SPEC_VIS_NIR' } })).toMatchObject({ status: 'NOT_ASSIGNED' });
    expect(JSON.parse((await db.sample.findUnique({ where: { id: sample.id } })).requiredAnalyses)).toEqual(expect.arrayContaining([measured, 'SPEC_VIS_NIR']));
    const audit = await db.auditLog.findFirst({ where: { entityId: saved.id, action: 'SPECTRA_UNREQUESTED_KEPT' } });
    expect(JSON.parse(audit.details)).toMatchObject({ reason: 'Client asked for NIR by phone', analysisAdded: 'SPEC_VIS_NIR' });

    // Never approved while it sits outside the analysis.
    const approve = await request(app).post(`/api/spectral/${saved.id}/review`).set('Authorization', `Bearer ${managerToken}`)
        .send({ action: 'APPROVE' });
    expect(approve.status).toBe(409);
    expect(approve.body.code).toBe('SPECTRA_LINK_REQUIRED');

    // Listed for the manager among unlinked scans.
    const listed = await request(app).get('/api/spectral').query({ unlinked: 'true', limit: 'all' }).set('Authorization', `Bearer ${managerToken}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.map(row => row.id)).toContain(saved.id);
    expect(listed.body.data.every(row => row.workItemId === null)).toBe(true);

    // Once the added analysis is assigned, linking makes it normal validated evidence.
    const added = await db.workItem.findFirst({ where: { sampleId: sample.id, analysis: 'SPEC_VIS_NIR' } });
    const tech = jwt.decode(techToken);
    const early = await request(app).post('/api/spectral/link-task').set('Authorization', `Bearer ${managerToken}`).send({ scanId: saved.id });
    expect(early.status).toBe(409); // NOT_ASSIGNED work cannot take evidence yet
    expect(early.body.code).toBe('WORKITEM_STATE_CONFLICT');
    await require('../../services/workItemStateService').transitionWorkItem(added.id, 'ASSIGNED', manager, null, { assignedTo: tech.username });
    // Without a work item id, the sample's open spectroscopy analysis is used.
    const linked = await request(app).post('/api/spectral/link-task').set('Authorization', `Bearer ${techToken}`)
        .send({ scanId: saved.id });
    expect(linked.status).toBe(200);
    expect(await db.spectralData.findUnique({ where: { id: saved.id } })).toMatchObject({ status: 'VALIDATED', workItemId: added.id });
});

test('a scan cannot be linked to an analysis of another sample', async () => {
    const [first, second] = [await sampleWithout(), await sampleWithout()];
    const saved = await db.spectralData.create({ data: { id: 'spec542-' + randomUUID(), sampleId: first.id, labId: lab.id, modality: 'NIR',
        filename: 'other.csv', wavelengths: '[400,2500]', values: '[0.1,0.2]', status: 'PENDING', qcStatus: 'PASS', scanType: 'SAMPLE', isCurrent: true } });
    const other = await db.workItem.findFirst({ where: { sampleId: second.id } });
    const response = await request(app).post('/api/spectral/link-task').set('Authorization', `Bearer ${managerToken}`)
        .send({ scanId: saved.id, workItemId: other.id });
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('SPECTRAL_PARENT_MISMATCH');
});

test('the staged preview marks an unrequested scan and suggests skipping it', async () => {
    const sample = await sampleWithout();
    const response = await request(app).post('/api/spectral/preview').set('Authorization', `Bearer ${techToken}`)
        .send({ contextSampleId: sample.id, scans: [{ filename: 'unrequested.csv', wavelengths: [400, 1000, 2500], values: [0.1, 0.2, 0.3], modality: 'NIR' }] });
    expect(response.status).toBe(200);
    expect(response.body.items[0]).toMatchObject({ notRequested: true, suggestedAction: 'SKIP', canKeepUnrequested: false,
        notRequestedReason: 'Spectroscopy (Vis-NIR) is not requested for this sample.', matchedWorkItem: null });
});

test('adding spectroscopy to a sample with an unlinked scan reports the scan for linking', async () => {
    const sample = await sampleWithout();
    await db.spectralData.create({ data: { id: 'spec542-' + randomUUID(), sampleId: sample.id, labId: lab.id, modality: 'NIR',
        filename: 'earlier.csv', wavelengths: '[400,2500]', values: '[0.1,0.2]', status: 'VALIDATED', qcStatus: 'PASS', scanType: 'SAMPLE', isCurrent: true } });
    const response = await request(app).put(`/api/samples/${sample.id}/analyses`).set('Authorization', `Bearer ${managerToken}`)
        .send({ analyses: [measured, 'SPEC_VIS_NIR'], reason: 'Spectroscopy added for the earlier scan' });
    expect(response.status).toBe(200);
    expect(response.body.unlinkedScans).toEqual([expect.objectContaining({ filename: 'earlier.csv', modality: 'NIR' })]);
});

test('adding an analysis after a first submission is audited', async () => {
    const sample = await sampleWithout();
    await db.$executeRawUnsafe('UPDATE "Sample" SET status = ? WHERE id = ?', 'SUBMITTED_PARTIAL', sample.id);
    const response = await request(app).put(`/api/samples/${sample.id}/analyses`).set('Authorization', `Bearer ${managerToken}`)
        .send({ analyses: [measured, 'SPEC_VIS_NIR'], reason: 'Forgotten analysis' });
    expect(response.status).toBe(200);
    const audit = await db.auditLog.findFirst({ where: { sampleId: sample.id, action: 'ANALYSIS_ADDED_AFTER_SUBMISSION' } });
    expect(JSON.parse(audit.details)).toMatchObject({ message: 'Analysis added after submission: SPEC_VIS_NIR', priorStatus: 'SUBMITTED_PARTIAL' });
    const added = await db.workItem.findFirst({ where: { sampleId: sample.id, analysis: 'SPEC_VIS_NIR' } });
    const work = require('../../services/workItemStateService');
    await expect(work.transitionWorkItem(added.id, 'ASSIGNED', manager, null, { assignedTo: jwt.decode(techToken).username }))
        .resolves.toMatchObject({ status: 'ASSIGNED' });
});

test.each([
    ['RECEIVED', 'This sample has not been accepted yet.', 'NOT_ACCEPTED'],
    ['APPROVED', 'This sample is already approved; use an amendment.', 'APPROVED']
])('assignment on a %s sample says the real reason', async (status, message, reason) => {
    const id = 'S542-' + randomUUID().slice(0, 8).toUpperCase();
    const sample = await createSampleFixture(db, { data: { id, originalId: id, assignedLab: lab.id, country: 'GTM', status,
        requiredAnalyses: JSON.stringify([measured]) } });
    const item = await createWorkItemFixture(db, { data: { id: randomUUID(), sampleId: sample.id, labId: lab.id, assignedLab: lab.id,
        analysis: measured, status: 'NOT_ASSIGNED' } });
    const work = require('../../services/workItemStateService');
    await expect(work.transitionWorkItem(item.id, 'ASSIGNED', manager, null, { assignedTo: 'someone' }))
        .rejects.toMatchObject({ statusCode: 409, code: 'SAMPLE_NOT_ASSIGNABLE', message, details: { reason, sampleStatus: status } });
});

test('the staged commit refuses an unrequested scan for a technician even when told to proceed', async () => {
    const sample = await sampleWithout();
    const { w, v } = curve();
    const preview = await request(app).post('/api/spectral/preview').set('Authorization', `Bearer ${techToken}`)
        .send({ contextSampleId: sample.id, equipmentId: spectrometer.id, scans: [{ filename: 'staged.csv', wavelengths: w, values: v, modality: 'NIR' }] });
    expect(preview.status).toBe(200);
    const item = preview.body.items[0];
    const commit = await request(app).post('/api/spectral/batch/commit').set('Authorization', `Bearer ${techToken}`)
        .send({ manifestId: preview.body.manifestId, equipmentId: spectrometer.id, decisions: { [item.id]: { decision: 'PROCEED' } } });
    expect(commit.status).toBe(200);
    expect(commit.body).toMatchObject({ success: 0, failed: 1 });
    expect(commit.body.errors[0]).toMatchObject({ code: 'SPECTRA_NOT_REQUESTED' });
    expect(await db.spectralData.count({ where: { sampleId: sample.id } })).toBe(0);

    const managerCommit = await request(app).post('/api/spectral/batch/commit').set('Authorization', `Bearer ${managerToken}`)
        .send({ manifestId: preview.body.manifestId, equipmentId: spectrometer.id, decisions: { [item.id]: { decision: 'PROCEED' } } });
    expect(managerCommit.status).toBe(409);
    expect(managerCommit.body.code).toBe('SPECTRA_UNREQUESTED_REASON_REQUIRED');
});

test('the refusal is a per-laboratory setting, on by default; off saves the scan unlinked and waiting', async () => {
    expect(require('../../config/policyRegistry').registry['spectral.refuseUnrequested']).toMatchObject({ type: 'boolean', scope: 'LAB',
        presets: { ISO17025_STRICT: true, BASIC: true, ADVISORY: true } });
    const sample = await sampleWithout();
    await require('../../services/policyService').change(manager, lab.id,
        { changes: [{ key: 'spectral.refuseUnrequested', value: false }], reason: 'We build a spectral library without ordering it' });
    try {
        const response = await upload(techToken, { scans: [scan(sample.labId)] });
        expect(response.body.results).toMatchObject({ success: 1, failed: 0 });
        const saved = await db.spectralData.findFirst({ where: { sampleId: sample.id } });
        expect(saved).toMatchObject({ status: 'PENDING', workItemId: null });
        expect(JSON.parse(saved.metadata).notRequested).toBeUndefined();
        expect(await db.workItem.count({ where: { sampleId: sample.id, analysis: 'SPEC_VIS_NIR' } })).toBe(0);
    } finally {
        await require('../../services/policyService').change(manager, lab.id,
            { changes: [{ key: 'spectral.refuseUnrequested', value: true }], reason: 'Back to the default' });
    }
});
