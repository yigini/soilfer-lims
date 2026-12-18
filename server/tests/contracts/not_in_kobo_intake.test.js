'use strict';

// Samples not in Kobo: reception adds a bag the field team never recorded in Kobo to a Kobo project,
// from the project session or a delivery box, after a warning and with a reason. The ID must be free
// in the LIMS and in the project's Kobo records. The project can require a lab manager instead.

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');

const sourcePath = process.env.LIMS_OWNED_TEST_TEMPLATE
    ? path.resolve(process.env.LIMS_OWNED_TEST_TEMPLATE) : path.join(__dirname, '../../prisma/dev.db');
const devDbHashBefore = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');

const SUFFIX = 'NK' + Date.now();
const { file: fixtureDbPath } = beforeGuards({ actor: 'system:fixture', samples: [] });

process.env.DATABASE_PATH = fixtureDbPath;
process.env.DATABASE_URL = 'file:' + fixtureDbPath;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-not-in-kobo';

jest.mock('../../services/koboService', () => {
    const actual = jest.requireActual('../../services/koboService');
    return {
        fetchSubmissions: jest.fn(),
        transformSubmission: jest.fn(),
        findValue: (obj, keys) => actual.findValue(obj, keys),
        depthEvidence: (submission, known) => actual.depthEvidence(submission, known)
    };
});

const prisma = require('../../prisma');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../app');
const koboService = require('../../services/koboService');
const koboController = require('../../controllers/koboController');
const fieldIds = require('../../services/projectFieldIdService');
const check = require('../../services/fieldRecordCheckService');

const token = user => 'Bearer ' + jwt.sign({ id: user.id, username: user.username, role: user.role, labId: user.labId, tokenVersion: 1 }, process.env.JWT_SECRET);

test('the project rule is optional and off by default', () => {
    expect(fieldIds.normalizeFieldIdRules({}).notInKoboNeedsManager).toBe(false);
    expect(fieldIds.normalizeFieldIdRules({ notInKoboNeedsManager: 1 }).notInKoboNeedsManager).toBe(true);
});

describe('adding samples not in Kobo to a Kobo project', () => {
    let lab, project, config, reception, manager;
    const site = n => `GHA${n}-${SUFFIX}`;
    const analysis = 'NK_MASS_' + SUFFIX;
    const rules = extra => JSON.stringify({ sample: { fieldIds: { suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix: true, ...extra } } });
    const checkIds = (sampleIds, user = reception) => request(app).post('/api/kobo/not-in-kobo/check-ids').set('Authorization', token(user)).send({ projectCode: project.code, sampleIds });
    const row = (originalId, extra = {}) => ({ originalId, status: 'ACCEPTED', ...extra });
    const notInKobo = (originalId, reason = 'Kobo form lost on the tablet') => row(originalId, { notInKobo: true, notInKoboReason: reason });
    const box = (samples, user = reception) => request(app).post('/api/reception/consignments').set('Authorization', token(user)).send({
        consignment: { projectCode: project.code, deliveredBy: 'Field team' }, samples,
        defaults: { requiredAnalyses: [analysis], checklist: { items: Object.fromEntries(['container', 'label', 'quantity', 'condition', 'coc'].map(key => [key, { status: 'PASS' }])) } }
    });
    const stored = originalId => prisma.sample.findFirst({ where: { originalId } });

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'K' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: { id: 'PRJ-' + SUFFIX, code: 'GHA-' + SUFFIX, name: 'Ghana ' + SUFFIX, status: 'ACTIVE',
            projectType: 'KOBO_LINKED', labId: lab.id, policyConfig: rules() } });
        await prisma.projectLab.create({ data: { id: 'PL-' + SUFFIX, projectCode: project.code, labId: lab.id, role: 'PRIMARY', priority: 1 } });
        config = await prisma.koboConfig.create({ data: { id: 'CFG-' + SUFFIX, labId: lab.id, projectCode: project.code,
            koboServerUrl: 'https://kf.fixture.test', formId: 'form_' + SUFFIX, apiToken: 't', isActive: true, syncIntervalMins: 15 } });
        await prisma.analysis.create({ data: { code: analysis, name: 'Mass for not in Kobo', matrix: 'SOIL', sampleMassRequired: 1, status: 'active' } });
        const user = (id, role) => prisma.user.create({ data: { id, username: id, email: id + '@x.test', password: 'h',
            role, labId: lab.id, isActive: true, mustChangePassword: false, tokenVersion: 1 } });
        reception = await user('rec-' + SUFFIX, 'SAMPLE_RECEPTION');
        manager = await user('mgr-' + SUFFIX, 'LAB_MANAGER');
        // One bag in Kobo.
        koboService.fetchSubmissions.mockResolvedValueOnce([{ _id: 1, _uuid: 'u-1', _submission_time: '2026-12-03T10:00:00', _attachments: [] }]);
        koboService.transformSubmission.mockReturnValueOnce([{ original_id: site(1) + '-T', depth: 'D1', site_id: site(1), lat: 10, lng: -1, collected_at: '2026-12-03', kobo_submission_id: 1 }]);
        await koboController._syncLabSubmissions({ ...config, lastSubmissionId: null }, 'TEST_SYNC');
        check.clearNeedsCheckCache();
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    test('the ID check says which IDs are free, and why the others are not', async () => {
        const res = await checkIds([site(2) + '-T', site(1) + '-T', 'EXT-AB12', 'bad id!']);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ isKoboProject: true, canRegister: true, needsManager: false });
        const [free, kobo, temporary, bad] = res.body.results;
        expect(free).toMatchObject({ available: true, problems: [] });
        expect(kobo).toMatchObject({ expected: true, available: false, problems: [] }); // in Kobo: received normally
        expect(temporary.problems.map(p => p.code)).toContain('ID_RESERVED');
        expect(bad.problems.map(p => p.code)).toContain('ID_FORMAT');
    });

    test('a box adds a bag not in Kobo to the project, marked, with the reason and an audit entry', async () => {
        const res = await box([row(site(1) + '-T'), notInKobo(site(3) + '-T')]);
        expect(res.status).toBe(201);
        const added = await stored(site(3) + '-T');
        expect(added).toMatchObject({ projectCode: project.code, status: 'ACCEPTED' });
        const meta = JSON.parse(added.metadata);
        expect(meta.notInKobo).toMatchObject({ status: 'OPEN', reason: 'Kobo form lost on the tablet', registeredBy: reception.username });
        expect(meta.exceptionRecord).toBeUndefined();
        expect(await prisma.auditLog.count({ where: { action: 'SAMPLE_REGISTERED_NOT_IN_KOBO', entityId: added.id } })).toBe(1);
        expect((await stored(site(1) + '-T')).status).toBe('ACCEPTED');

        const list = await request(app).get('/api/samples').query({ search: site(3) }).set('Authorization', token(manager));
        expect(list.body.data.find(s => s.originalId === site(3) + '-T').notInKobo).toMatchObject({ reason: 'Kobo form lost on the tablet' });
    });

    test('a bag not in Kobo is refused without the mark, without a reason, or with an ID already used', async () => {
        const unmarked = await box([row(site(4) + '-T')]);
        expect(unmarked.status).toBe(422);
        expect(await stored(site(4) + '-T')).toBeNull();

        const noReason = await box([notInKobo(site(4) + '-T', 'no')]);
        expect(noReason.status).toBe(422);
        expect(JSON.stringify(noReason.body)).toContain('NOT_IN_KOBO_REASON_REQUIRED');

        const taken = await box([notInKobo((site(3) + '-t').toLowerCase())]);
        expect(taken.status).toBeGreaterThanOrEqual(409);
        expect(await prisma.sample.count({ where: { originalId: (site(3) + '-t').toLowerCase() } })).toBe(0);

        // A topsoil (D1) or subsoil (D2) bag must carry its suffix; other bags, such as profile horizons, need none.
        const notInKoboService = require('../../services/notInKoboService');
        const d1 = await notInKoboService.checkSampleId(prisma, { project, sampleId: site(4) + '-S', depth: 'D1' });
        expect(d1.problems.map(p => p.code)).toEqual(['ID_DEPTH_MISMATCH']);
        const horizons = await box([notInKobo('T08-P006-01-' + SUFFIX, 'Profile horizons, recorded in the profile form'),
            notInKobo('T08-P006-02-' + SUFFIX, 'Profile horizons, recorded in the profile form')].map(r => ({ ...r, depthTopCm: 0, depthBottomCm: 15 })));
        expect(horizons.status).toBe(201);
    });

    test('the ID check counts the samples of a box already received, also for a box without a project', async () => {
        // site(1)-T and site(3)-T were received by the box above; site(9)-T is new.
        const ids = [site(1) + '-T', (site(3) + '-t').toLowerCase(), site(9) + '-T'];
        const inProject = await checkIds(ids);
        expect(inProject.status).toBe(200);
        expect(inProject.body.alreadyReceived.map(hit => hit.sampleId)).toEqual(ids.slice(0, 2));
        expect(inProject.body.alreadyReceived[0]).toMatchObject({ projectCode: project.code, status: 'ACCEPTED' });

        const walkIn = await request(app).post('/api/kobo/not-in-kobo/check-ids').set('Authorization', token(reception)).send({ sampleIds: ids });
        expect(walkIn.status).toBe(200);
        expect(walkIn.body).toMatchObject({ projectCode: null, isKoboProject: false, results: [] });
        expect(walkIn.body.alreadyReceived).toHaveLength(2);
        // Without the project, no details of another project's sample are given.
        expect(walkIn.body.alreadyReceived[0].projectCode).toBeUndefined();
    });

    test('"Samples not in Kobo need a lab manager": reception is refused, a manager is not', async () => {
        await prisma.project.update({ where: { id: project.id }, data: { policyConfig: rules({ notInKoboNeedsManager: true }) } });
        expect((await checkIds([site(5) + '-T'])).body).toMatchObject({ canRegister: false, needsManager: true });
        expect((await checkIds([site(5) + '-T'], manager)).body.canRegister).toBe(true);
        const refused = await box([notInKobo(site(5) + '-T')]);
        expect(refused.status).toBe(422);
        expect(JSON.stringify(refused.body)).toContain('NOT_IN_KOBO_MANAGER_ONLY');
        expect(await stored(site(5) + '-T')).toBeNull();
        expect((await box([notInKobo(site(5) + '-T')], manager)).status).toBe(201);
        await prisma.project.update({ where: { id: project.id }, data: { policyConfig: rules() } });
    });

    test('a regular Kobo sync that finds the record closes "Not in Kobo" and adds the field data', async () => {
        // site(3)-T was received as "Not in Kobo" above; the field team now submits its record.
        const before = await stored(site(3) + '-T');
        koboService.fetchSubmissions.mockResolvedValueOnce([{ _id: 7, _uuid: 'u-7', _submission_time: '2026-12-16T09:00:00', _attachments: [] }]);
        koboService.transformSubmission.mockReturnValueOnce([{ original_id: site(3) + '-T', depth: 'D1', site_id: site(3), lat: 9.5, lng: -1.5, collected_at: '2026-12-15', kobo_submission_id: 7 }]);
        const current = await prisma.koboConfig.findUnique({ where: { id: config.id } });
        const result = await koboController._syncLabSubmissions(current, 'TEST_SYNC');
        expect(result.notInKoboLinked).toBe(1);
        expect(result.newSamples).toBe(0);
        expect(result.lastSubmissionId).toBe('7');   // no longer a collision that stops the cursor
        const after = await stored(site(3) + '-T');
        expect(after.status).toBe(before.status);
        const meta = JSON.parse(after.metadata);
        expect(meta.notInKobo).toMatchObject({ status: 'RESOLVED', resolvedVia: 'KOBO_SYNC', koboSubmissionId: '7', reason: 'Kobo form lost on the tablet' });
        expect(meta).toMatchObject({ kobo_id: 7, kobo_uuid: 'u-7', site_id: site(3), lat: 9.5 });
        expect(after.latitude).toBe(9.5);
        expect(await prisma.auditLog.count({ where: { action: 'SAMPLE_NOT_IN_KOBO_RESOLVED', entityId: after.id } })).toBe(1);

        // A second sync of the same record changes nothing more.
        koboService.fetchSubmissions.mockResolvedValueOnce([{ _id: 7, _uuid: 'u-7', _submission_time: '2026-12-16T09:00:00', _attachments: [] }]);
        koboService.transformSubmission.mockReturnValueOnce([{ original_id: site(3) + '-T', depth: 'D1', site_id: site(3), lat: 9.5, lng: -1.5, collected_at: '2026-12-15', kobo_submission_id: 7 }]);
        const again = await koboController._syncLabSubmissions(await prisma.koboConfig.findUnique({ where: { id: config.id } }), 'TEST_SYNC');
        expect(again.notInKoboLinked).toBeUndefined();
        expect(await prisma.auditLog.count({ where: { action: 'SAMPLE_NOT_IN_KOBO_RESOLVED', entityId: after.id } })).toBe(1);
    });

    test('a regular Kobo sync leaves an approved "Not in Kobo" sample as it is, notes the record and moves on', async () => {
        expect((await box([notInKobo(site(7) + '-T')])).status).toBe(201);
        const received = await stored(site(7) + '-T');
        await prisma.sample.update({ where: { id: received.id }, data: { approvedAt: new Date() } });   // approved results; status writes go through sampleStateService
        const before = await stored(site(7) + '-T');
        const record = () => {
            koboService.fetchSubmissions.mockResolvedValueOnce([{ _id: 8, _uuid: 'u-8', _submission_time: '2026-12-17T09:00:00', _attachments: [] }]);
            koboService.transformSubmission.mockReturnValueOnce([{ original_id: site(7) + '-T', depth: 'D1', site_id: site(7), lat: 8.25, lng: -2.5, collected_at: '2026-12-16', kobo_submission_id: 8 }]);
        };
        record();
        const result = await koboController._syncLabSubmissions(await prisma.koboConfig.findUnique({ where: { id: config.id } }), 'TEST_SYNC');
        expect(result.notInKoboLinked).toBeUndefined();
        expect(result.lastSubmissionId).toBe('8');   // the cursor still moves
        expect(result.skippedReasons).toContainEqual({ originalId: site(7) + '-T', reason: 'NOT_IN_KOBO_SAMPLE_RELEASED' });

        const after = await stored(site(7) + '-T');
        expect(after).toMatchObject({ status: before.status, latitude: before.latitude, longitude: before.longitude, fieldMetadata: before.fieldMetadata });
        expect(after.latitude).toBeNull();
        const meta = JSON.parse(after.metadata), metaBefore = JSON.parse(before.metadata);
        expect(meta.notInKobo).toMatchObject({ status: 'OPEN', koboSubmissionId: '8', koboNotApplied: 'SAMPLE_RELEASED' });
        expect({ ...meta, notInKobo: undefined }).toEqual({ ...metaBefore, notInKobo: undefined });   // no Kobo field data
        expect(await prisma.auditLog.count({ where: { action: 'SAMPLE_NOT_IN_KOBO_RECORD_NOT_APPLIED', entityId: after.id } })).toBe(1);
        expect(await prisma.auditLog.count({ where: { action: 'SAMPLE_NOT_IN_KOBO_RESOLVED', entityId: after.id } })).toBe(0);

        // The same record sent again adds no second note.
        record();
        await koboController._syncLabSubmissions(await prisma.koboConfig.findUnique({ where: { id: config.id } }), 'TEST_SYNC');
        expect((await stored(site(7) + '-T')).updatedAt.getTime()).toBe(after.updatedAt.getTime());
        expect(await prisma.auditLog.count({ where: { action: 'SAMPLE_NOT_IN_KOBO_RECORD_NOT_APPLIED', entityId: after.id } })).toBe(1);
    });

    test('the IDs of a box are looked up in a few queries, not one per ID', async () => {
        const notInKoboService = require('../../services/notInKoboService');
        const ids = [`  ${(site(3) + '-t').toLowerCase()} `, ...Array.from({ length: 449 }, (_, i) => `${site(100 + i)}-T`)];
        const spy = jest.spyOn(prisma, '$queryRawUnsafe');
        try {
            const found = await notInKoboService.samplesByIds(prisma, ids);
            expect(spy).toHaveBeenCalledTimes(2);   // 450 IDs, 400 per query
            expect(found.get((site(3) + '-T').toUpperCase()).map(r => r.originalId)).toEqual([site(3) + '-T']);
            spy.mockClear();
            const received = await notInKoboService.alreadyReceived(prisma, { project, sampleIds: ids });
            expect(spy).toHaveBeenCalledTimes(2);
            expect(received.map(r => r.sampleId)).toEqual([(site(3) + '-t').toLowerCase()]);
        } finally {
            spy.mockRestore();
        }
    });

    test('a lab that does not work on the project cannot add samples not in Kobo to it', async () => {
        const otherLab = await prisma.lab.create({ data: { id: 'LABB-' + SUFFIX, code: 'B' + SUFFIX.slice(-4), name: 'Other lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        const outsider = (id, role) => prisma.user.create({ data: { id, username: id, email: id + '@x.test', password: 'h',
            role, labId: otherLab.id, isActive: true, mustChangePassword: false, tokenVersion: 1 } });
        for (const user of [await outsider('recB-' + SUFFIX, 'SAMPLE_RECEPTION'), await outsider('mgrB-' + SUFFIX, 'LAB_MANAGER')]) {
            const id = `${site(6)}-${user.role === 'LAB_MANAGER' ? 'S' : 'T'}`;
            expect((await checkIds([id], user)).status).toBe(404);
            const refused = await box([notInKobo(id)], user);
            expect(refused.status).toBeGreaterThanOrEqual(400);
            expect(JSON.stringify(refused.body)).toContain('NOT_IN_KOBO_PROJECT_FORBIDDEN');
            expect(await stored(id)).toBeNull();
            expect(await prisma.sample.count({ where: { projectCode: project.code, assignedLab: otherLab.id } })).toBe(0);
        }
    });
});
