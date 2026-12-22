// A spectrum waits for the manager in the spectral library, not in a submission.
// The dashboard and the task list must show it all the same.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { getAuthToken, ensureTestLab } = require('../setup');
const { createSampleFixture, requestSpectroscopyFixture } = require('../helpers/workflowFixtures');

describe('spectra waiting for the manager', () => {
    const labId = `LAB-SPECREV-${crypto.randomUUID().slice(0, 8)}`, otherLab = `${labId}-B`;
    let technician, manager, otherManager;
    beforeAll(async () => {
        await ensureTestLab(labId, 'GTM');
        await ensureTestLab(otherLab, 'GTM');
        technician = await getAuthToken('LAB_TECHNICIAN', labId);
        manager = await getAuthToken('LAB_MANAGER', labId);
        otherManager = await getAuthToken('LAB_MANAGER', otherLab);
    });
    const get = (url, token = manager) => request(app).get(url).set('Authorization', `Bearer ${token}`).expect(200).then(res => res.body);
    const metric = (home, key) => home.metrics.find(entry => entry.key === key)?.value;
    async function seen(token = manager) {
        const [home, live, queue] = await Promise.all([get('/api/dashboard/home', token), get('/api/dashboard/live', token),
            get('/api/dashboard/queues/manager.spectra', token)]);
        return { home, stage: home.progressOverview.stageCounts.awaitingReview, metric: metric(home, 'manager.spectra'),
            live: live.kpis.spectraToReview, total: queue.total, rows: queue.rows };
    }

    test('an uploaded spectrum appears for its own manager until it is approved', async () => {
        const ids = Array.from({ length: 3 }, () => `SPECREV-${crypto.randomUUID()}`);
        const technicianName = jwt.decode(technician).username;
        for (const id of ids) {
            await createSampleFixture(prisma, { data: { id, originalId: id, labId: id, assignedLab: labId, status: 'PROCESSING',
                receptionDate: new Date(), dryingStatus: 'DONE', preparationStatus: 'DONE' } });
            await requestSpectroscopyFixture(prisma, id, { status: 'ASSIGNED', assignedLab: labId });
            await prisma.workItem.updateMany({ where: { sampleId: id }, data: { assignedTo: technicianName } });
        }
        expect(await seen()).toMatchObject({ stage: 0, metric: 0, live: 0, total: 0 });

        const wavelengths = Array.from({ length: 60 }, (_, i) => 400 + i);
        const scans = ids.map((id, row) => ({ labId: id, wavelengths, values: wavelengths.map((_, i) => 0.2 + row / 10 + i / 1000),
            filename: 'table.csv', modality: 'NIR', quantity: 'ABSORBANCE' }));
        const csv = [['unique_id', ...wavelengths].join(','), ...scans.map(row => [row.labId, ...row.values].join(','))].join('\n');
        const uploaded = await request(app).post('/api/spectral/batch').set('Authorization', `Bearer ${technician}`)
            .attach('files', Buffer.from(csv), 'table.csv').field('scans', JSON.stringify(scans)).expect(200);
        expect(uploaded.body.results).toMatchObject({ success: 3, errors: [] });

        const waiting = await seen();
        expect(waiting).toMatchObject({ stage: 3, metric: 3, live: 3, total: 3 });
        expect(metric(waiting.home, 'manager.review')).toBe(0);
        expect(waiting.home.recommendedQueue).toBe('manager.spectra');
        expect(waiting.home.preview.rows).toHaveLength(3);
        expect(waiting.rows.map(row => row.title).sort()).toEqual([...ids].sort());
        const stored = await prisma.spectralData.findFirst({ where: { sampleId: ids[0] } });
        const uploader = await prisma.user.findUnique({ where: { id: stored.uploadedBy } });
        expect(waiting.rows[0]).toMatchObject({ count: 1, uploadedBy: uploader.username });
        expect(await seen(otherManager)).toMatchObject({ stage: 0, metric: 0, live: 0, total: 0 });

        // The link of a row lists exactly that sample's spectra.
        const row = waiting.rows.find(entry => entry.sampleId === ids[0]);
        const listed = await get(row.route.replace('/spectral-library', '/api/spectral'));
        expect(listed.data.map(scan => scan.id)).toEqual([stored.id]);

        await request(app).post(`/api/spectral/${stored.id}/review`).set('Authorization', `Bearer ${manager}`).send({ action: 'APPROVE' }).expect(200);
        expect(await seen()).toMatchObject({ stage: 2, metric: 2, live: 2, total: 2 });

        // A replaced scan and a closed sample ask nothing of the manager.
        await prisma.spectralData.updateMany({ where: { sampleId: ids[1] }, data: { isCurrent: false } });
        expect(await seen()).toMatchObject({ metric: 1, total: 1 });
        const closed = `SPECREV-${crypto.randomUUID()}`;
        await createSampleFixture(prisma, { data: { id: closed, originalId: closed, labId: closed, assignedLab: labId, status: 'CANCELLED' } });
        await prisma.spectralData.updateMany({ where: { sampleId: ids[2] }, data: { sampleId: closed } });
        expect(await seen()).toMatchObject({ stage: 0, metric: 0, live: 0, total: 0 });
    });

    test('the queue belongs to the manager', async () => {
        await request(app).get('/api/dashboard/queues/manager.spectra').set('Authorization', `Bearer ${technician}`).expect(403);
    });
});
