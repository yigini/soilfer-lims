'use strict';
// Kobo "Validation" column: only "-" and "Approved" submissions are imported into the LIMS.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');
const { createSampleFixture } = require('../helpers/workflowFixtures');
const request = require('supertest');
const jwt = require('jsonwebtoken');

// 1. Temporary isolated SQLite fixture database (zero mutation of dev.db or production)
const sourcePath = process.env.LIMS_OWNED_TEST_TEMPLATE
    ? path.resolve(process.env.LIMS_OWNED_TEST_TEMPLATE) : path.join(__dirname, '../../prisma/dev.db');
const devDbHashBefore = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');

const { file: fixtureDbPath } = beforeGuards({ actor: 'system:fixture' });

process.env.DATABASE_PATH = fixtureDbPath;
process.env.DATABASE_URL = 'file:' + fixtureDbPath;
process.env.NODE_ENV = 'test';

const { JWT_SECRET } = require('../../config/auth');
const prisma = require('../../prisma');
const express = require('express');
const koboService = require('../../services/koboService');

// Mock external Kobo network service
jest.mock('../../services/koboService', () => ({
    fetchSubmissions: jest.fn(),
    fetchValidationIndex: jest.fn(),
    fetchSubmissionsByIds: jest.fn(),
    transformSubmission: jest.fn(),
    findValue: jest.fn((obj, keys) => {
        for (const k of keys) {
            if (obj && obj[k] !== undefined) return obj[k];
        }
        return null;
    })
}));

const { verifyToken } = require('../../middleware/authMiddleware');
const sampleRoutes = require('../../routes/sampleRoutes');
const koboRoutes = require('../../routes/koboRoutes');

const app = express();
app.use(express.json());
app.use('/api/samples', verifyToken, sampleRoutes);
app.use('/api/kobo', koboRoutes);
app.use('/api/reception', verifyToken, require('../../routes/receptionRoutes'));


const koboValidation = require('../../services/koboValidationStatus');

describe('Kobo import keeps only "-" and "Approved" submissions', () => {
    const SUFFIX = 'KVS-' + Date.now();
    let lab, project, config, token;
    const sub = (id, validation) => ({ _id: id, site_id: `SITE-${id}`, sample_id: `F-${SUFFIX}-${id}`,
        _validation_status: validation === undefined ? {} : { uid: `validation_status_${validation}`, label: validation } });

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'LV' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: { id: 'PRJ-' + SUFFIX, code: 'GHA-' + SUFFIX.slice(-4), name: 'Validation project', status: 'ACTIVE',
            projectType: 'KOBO_LINKED', labId: lab.id, countries: JSON.stringify(['Ghana']), assignedLabIds: JSON.stringify([lab.id]) } });
        await prisma.projectLab.create({ data: { id: 'PL-' + SUFFIX, projectCode: project.code, labId: lab.id } });
        config = await prisma.koboConfig.create({ data: { id: 'CFG-' + SUFFIX, labId: lab.id, projectCode: project.code,
            koboServerUrl: 'https://kobo.fixture.test', formId: 'form_' + SUFFIX, apiToken: 'token_123', isActive: true, lastSubmissionId: '100' } });
        const user = await prisma.user.create({ data: { id: 'usr-' + SUFFIX, username: 'mgr_' + SUFFIX, email: 'm@' + SUFFIX + '.test', password: 'hash',
            role: 'LAB_MANAGER', labId: lab.id, countries: JSON.stringify(['Ghana']), projects: JSON.stringify([project.code]), tokenVersion: 1, isActive: true } });
        token = 'Bearer ' + jwt.sign({ id: user.id, username: user.username, role: user.role, labId: lab.id, countries: ['Ghana'], projects: [project.code], tokenVersion: 1 }, JWT_SECRET);
        koboService.transformSubmission.mockImplementation(s => [{ original_id: s.sample_id, site_id: s.site_id, latitude: 6.1, longitude: -1.2 }]);
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    test('the Validation column is read as Kobo sends it', () => {
        expect(koboValidation.validationStatus({ _validation_status: {} })).toBe('none');
        expect(koboValidation.validationStatus({})).toBe('none');
        expect(koboValidation.validationStatus({ _validation_status: { uid: 'validation_status_approved', label: 'Approved' } })).toBe('approved');
        expect(koboValidation.validationStatus({ _validation_status: { uid: 'validation_status_not_approved', label: 'Not approved' } })).toBe('not_approved');
        expect(koboValidation.validationStatus({ _validation_status: { uid: 'validation_status_on_hold', label: 'On hold' } })).toBe('on_hold');
        expect(koboValidation.validationStatus({ _validation_status: { label: 'On Hold' } })).toBe('on_hold');
    });

    const index = rows => koboService.fetchValidationIndex.mockResolvedValueOnce(rows.map(([id, v]) => ({ _id: id, _validation_status: v ? { uid: `validation_status_${v}` } : {} })));
    const sync = () => request(app).post(`/api/kobo/sync/${lab.id}`).set('Authorization', token);
    const cursor = async () => (await prisma.koboConfig.findUnique({ where: { id: config.id } })).lastSubmissionId;
    const expectedIds = async () => {
        const res = await request(app).get(`/api/samples?view=expected&projects=${encodeURIComponent(project.code)}&limit=100`).set('Authorization', token);
        return (res.body.data || []).map(s => s.originalId).sort();
    };

    test('"-" and Approved are imported; On hold and Not approved are left out and remembered', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([sub(101), sub(102, 'on_hold'), sub(103, 'not_approved'), sub(104, 'approved')]);
        index([[101], [102, 'on_hold'], [103, 'not_approved'], [104, 'approved']]);
        const res = await sync();
        expect(res.status).toBe(200);
        expect(res.body.newSamples).toBe(2);
        expect(res.body.excludedByValidation).toMatchObject({ onHold: 1, notApproved: 1, recovered: 0 });
        expect(await expectedIds()).toEqual([`F-${SUFFIX}-101`, `F-${SUFFIX}-104`]);
        expect(await cursor()).toBe('104');
        const pending = await prisma.auditLog.findMany({ where: { entity: 'KOBO_SUBMISSION', entityId: { startsWith: `${config.id}:` } } });
        expect(pending.map(r => r.entityId).sort()).toEqual([`${config.id}:102`, `${config.id}:103`]);
    });

    test('records that become "-" or Approved in Kobo are imported as new samples by the next sync', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        index([[101], [102, 'approved'], [103], [104, 'approved']]);
        koboService.fetchSubmissionsByIds.mockImplementationOnce(async (_u, _f, _t, ids) => ids.map(id => sub(Number(id), Number(id) === 102 ? 'approved' : undefined)));
        const res = await sync();
        expect(res.status).toBe(200);
        expect(koboService.fetchSubmissionsByIds.mock.calls[0][3].sort()).toEqual(['102', '103']);
        expect(res.body.newSamples).toBe(2);
        expect(res.body.excludedByValidation).toMatchObject({ recovered: 2, onHold: 0, notApproved: 0 });
        expect(await expectedIds()).toEqual([101, 102, 103, 104].map(id => `F-${SUFFIX}-${id}`));
        expect(await cursor()).toBe('104');
    });

    test('nothing is fetched again once recovered', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        koboService.fetchSubmissionsByIds.mockClear();
        index([[101], [102, 'approved'], [103], [104, 'approved']]);
        const res = await sync();
        expect(res.body.newSamples).toBe(0);
        expect(koboService.fetchSubmissionsByIds).not.toHaveBeenCalled();
    });

    test('an Expected sample whose record becomes Not approved leaves the Expected list, and cannot be received', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        index([[101, 'not_approved'], [102, 'approved'], [103], [104, 'approved']]);
        const res = await sync();
        expect(res.body.excludedByValidation).toMatchObject({ withheld: 1, notApproved: 1 });
        expect(await expectedIds()).toEqual([102, 103, 104].map(id => `F-${SUFFIX}-${id}`));
        const sample = await prisma.sample.findUnique({ where: { originalId: `F-${SUFFIX}-101` } });
        expect(sample.status).toBe('EXPECTED');
        expect(JSON.parse(sample.metadata).koboWithheld).toMatchObject({ status: 'not_approved' });
        const registry = await request(app).get(`/api/samples?view=registry&projects=${encodeURIComponent(project.code)}&limit=100`).set('Authorization', token);
        expect(registry.body.data.some(s => s.originalId === `F-${SUFFIX}-101`)).toBe(true);
        const lookup = await request(app).get(`/api/samples/lookup?code=${encodeURIComponent(`F-${SUFFIX}-101`)}`).set('Authorization', token);
        expect(lookup.status).toBe(409);
        expect(lookup.body.code).toBe('KOBO_RECORD_WITHHELD');

        // Every way in is refused: arrival, intake and a draft (which would take it off the Expected list).
        const attempts = [
            request(app).post(`/api/samples/${sample.id}/receive`).send({}),
            request(app).post('/api/reception/intake').send({ sampleId: sample.id, decision: 'ACCEPT' }),
            request(app).post('/api/reception/intake').send({ sampleId: sample.id, isDraft: true })
        ];
        for (const attempt of attempts) {
            const refused = await attempt.set('Authorization', token);
            expect(refused.status).toBe(409);
            expect(refused.body).toMatchObject({ code: 'KOBO_RECORD_WITHHELD', koboValidation: 'not_approved' });
        }
        expect(await prisma.sample.findUnique({ where: { id: sample.id } })).toMatchObject({ status: 'EXPECTED', labId: null });
    });

    test('only Expected samples are hidden: one that was already received stays visible', async () => {
        const { notWithheldWhere } = require('../../services/koboValidationSync');
        const visible = data => prisma.sample.count({ where: { id: data.id, ...notWithheldWhere() } });
        const metadata = JSON.stringify({ koboWithheld: { status: 'not_approved' } });
        const received = await createSampleFixture(prisma, { data: { id: 'WR-' + SUFFIX, originalId: 'WR-' + SUFFIX, status: 'RECEIVED', assignedLab: lab.id, metadata } });
        const expected = await createSampleFixture(prisma, { data: { id: 'WE-' + SUFFIX, originalId: 'WE-' + SUFFIX, status: 'EXPECTED', assignedLab: lab.id, metadata } });
        expect(await visible(received)).toBe(1);
        expect(await visible(expected)).toBe(0);
    });

    test('the Validation index is read to the last page even when the server caps the page size', async () => {
        const real = jest.requireActual('../../services/koboService');
        const all = [1, 2, 3, 4, 5].map(_id => ({ _id }));
        const spy = jest.spyOn(real, '_requestWithRetry').mockImplementation(async (_url, { params }) => ({
            data: { results: all.slice(params.start, params.start + 2), next: params.start + 2 < all.length ? 'https://kobo.fixture.test/next' : null } }));
        expect((await real.fetchValidationIndex('https://kobo.fixture.test', 'form', 'token')).map(row => row._id)).toEqual([1, 2, 3, 4, 5]);
        expect(spy).toHaveBeenCalledTimes(3);
        spy.mockRestore();
    });

    test('it comes back when the record is approved again', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        index([[101, 'approved'], [102, 'approved'], [103], [104, 'approved']]);
        const res = await sync();
        expect(res.body.excludedByValidation).toMatchObject({ released: 1 });
        expect(await expectedIds()).toEqual([101, 102, 103, 104].map(id => `F-${SUFFIX}-${id}`));
        const sample = await prisma.sample.findUnique({ where: { originalId: `F-${SUFFIX}-101` } });
        expect(JSON.parse(sample.metadata).koboWithheld).toBeUndefined();
        const audit = await prisma.auditLog.findMany({ where: { sampleId: sample.id, action: { startsWith: 'KOBO_VALIDATION_' } }, orderBy: { timestamp: 'asc' } });
        expect(audit.map(a => a.action)).toEqual(['KOBO_VALIDATION_WITHHELD', 'KOBO_VALIDATION_RELEASED']);
    });

    test('the project sync message explains held submissions in every language', () => {
        const tab = fs.readFileSync(path.resolve(__dirname, '../../../client/src/components/projects/DataConnectionsTab.jsx'), 'utf8');
        expect(tab).toContain("t('projects.connections.syncOnHold'");
        expect(tab).toContain("t('projects.connections.syncNotApproved'");
        expect(tab).toContain("t('projects.connections.syncRecovered'");
        expect(tab).toContain("t('projects.connections.syncWithheld'");
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const c = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../client/src/translations/${locale}.json`), 'utf8')).projects.connections;
            expect(typeof c.syncOnHold).toBe('string');
            expect(typeof c.syncNotApproved).toBe('string');
            for (const key of ['syncRecovered', 'syncWithheld', 'syncReleased']) expect(typeof c[key]).toBe('string');
        }
    });
});
