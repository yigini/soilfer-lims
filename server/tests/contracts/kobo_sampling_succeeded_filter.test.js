'use strict';
// Kobo "sampling succeeded": when the form asks it, only records answered "yes" are imported.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');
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
    getFormFields: jest.fn(),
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



const { exclusionStatus } = require('../../services/koboValidationStatus');

describe('Kobo import keeps only records where sampling succeeded', () => {
    const SUFFIX = 'KSS-' + Date.now();
    let lab, project, config, token;
    const Q = 'soilFER_collect/soil_description_sampling/sampling_status/sampling_succeeded';
    const sub = (id, uuid, answer, validation) => ({ _id: id, _uuid: uuid, site_id: `SITE-${id}`, sample_id: `F-${SUFFIX}-${id}`,
        ...(answer !== undefined && { [Q]: answer }),
        _validation_status: validation ? { uid: `validation_status_${validation}` } : {} });

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'LS' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: { id: 'PRJ-' + SUFFIX, code: 'GHS-' + SUFFIX.slice(-4), name: 'Sampling project', status: 'ACTIVE',
            projectType: 'KOBO_LINKED', labId: lab.id, countries: JSON.stringify(['Ghana']), assignedLabIds: JSON.stringify([lab.id]) } });
        await prisma.projectLab.create({ data: { id: 'PL-' + SUFFIX, projectCode: project.code, labId: lab.id } });
        config = await prisma.koboConfig.create({ data: { id: 'CFG-' + SUFFIX, labId: lab.id, projectCode: project.code,
            koboServerUrl: 'https://kobo.fixture.test', formId: 'form_' + SUFFIX, apiToken: 'token_123', isActive: true, lastSubmissionId: '300' } });
        const user = await prisma.user.create({ data: { id: 'usr-' + SUFFIX, username: 'mgr_' + SUFFIX, email: 'm@' + SUFFIX + '.test', password: 'hash',
            role: 'LAB_MANAGER', labId: lab.id, countries: JSON.stringify(['Ghana']), projects: JSON.stringify([project.code]), tokenVersion: 1, isActive: true } });
        token = 'Bearer ' + jwt.sign({ id: user.id, username: user.username, role: user.role, labId: lab.id, countries: ['Ghana'], projects: [project.code], tokenVersion: 1 }, JWT_SECRET);
        koboService.transformSubmission.mockImplementation(s => [{ depth: 'D1', original_id: s.sample_id, site_id: s.site_id, lat: 6.1, lng: -1.2 }]);
        koboService.getFormFields.mockResolvedValue([{ name: 'site_id' }, { name: 'sampling_succeeded' }]);
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    const index = rows => koboService.fetchValidationIndex.mockResolvedValueOnce(rows.map(([id, uuid, v]) => ({ _id: id, _uuid: uuid, _validation_status: v ? { uid: `validation_status_${v}` } : {} })));
    const sync = () => request(app).post(`/api/kobo/sync/${lab.id}`).set('Authorization', token);
    const ids = async () => (await prisma.sample.findMany({ where: { projectCode: project.code }, select: { originalId: true } })).map(s => s.originalId).sort();

    test('the rule: only "yes" is imported when the form asks the question', () => {
        expect(exclusionStatus({ [Q]: 'yes' }, { requireSampled: true })).toBeNull();
        expect(exclusionStatus({ [Q]: 'no' }, { requireSampled: true })).toBe('not_sampled');
        expect(exclusionStatus({}, { requireSampled: true })).toBe('not_sampled');
        expect(exclusionStatus({}, { requireSampled: false })).toBeNull();
        expect(exclusionStatus({ [Q]: 'yes', _validation_status: { uid: 'validation_status_on_hold' } }, { requireSampled: true })).toBe('on_hold');
    });

    test('"no" and no answer are left out and remembered', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([sub(301, 'a1', 'yes'), sub(302, 'b1', 'no'), sub(303, 'c1'), sub(304, 'd1', 'yes', 'on_hold')]);
        index([[301, 'a1'], [302, 'b1'], [303, 'c1'], [304, 'd1', 'on_hold']]);
        const res = await sync();
        expect(res.status).toBe(200);
        expect(res.body.newSamples).toBe(1);
        expect(res.body.excludedByValidation).toMatchObject({ notSampled: 2, onHold: 1 });
        expect(await ids()).toEqual([`F-${SUFFIX}-301`]);
        expect((await prisma.koboConfig.findUnique({ where: { id: config.id } })).lastSubmissionId).toBe('304');
    });

    test('they are not read again while unchanged in Kobo', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        koboService.fetchSubmissionsByIds.mockClear();
        index([[301, 'a1'], [302, 'b1'], [303, 'c1'], [304, 'd1', 'on_hold']]);
        const res = await sync();
        expect(koboService.fetchSubmissionsByIds).not.toHaveBeenCalled();
        expect(res.body.excludedByValidation).toMatchObject({ notSampled: 2 });
    });

    test('a record edited to "yes" is imported by the next sync; one edited but still "no" stays out', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        index([[301, 'a1'], [302, 'b2'], [303, 'c2'], [304, 'd1', 'on_hold']]);
        koboService.fetchSubmissionsByIds.mockImplementationOnce(async () => [sub(302, 'b2', 'yes'), sub(303, 'c2', 'no')]);
        const res = await sync();
        expect(koboService.fetchSubmissionsByIds.mock.calls.at(-1)[3].sort()).toEqual(['302', '303']);
        expect(res.body.newSamples).toBe(1);
        expect(res.body.excludedByValidation).toMatchObject({ recovered: 1, notSampled: 1 });
        expect(await ids()).toEqual([`F-${SUFFIX}-301`, `F-${SUFFIX}-302`]);
        // 303 is remembered with its new version and not read again.
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        koboService.fetchSubmissionsByIds.mockClear();
        index([[301, 'a1'], [302, 'b2'], [303, 'c2'], [304, 'd1', 'on_hold']]);
        await sync();
        expect(koboService.fetchSubmissionsByIds).not.toHaveBeenCalled();
    });

    test('an imported record edited to "no" is flagged for review, not changed', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        index([[301, 'a2'], [302, 'b2'], [303, 'c2'], [304, 'd1', 'on_hold']]);
        koboService.fetchSubmissionsByIds.mockImplementationOnce(async () => [sub(301, 'a2', 'no')]);
        const res = await sync();
        expect(res.body.excludedByValidation).toMatchObject({ editedReview: 1 });
        const sample = await prisma.sample.findUnique({ where: { originalId: `F-${SUFFIX}-301` } });
        expect(sample.status).toBe('EXPECTED');
        expect(JSON.parse(sample.metadata).koboEdited.changes).toEqual([{ field: 'samplingSucceeded', from: 'yes', to: 'no' }]);
    });

    test('a form without the question imports as before', async () => {
        koboService.getFormFields.mockResolvedValueOnce([{ name: 'site_id' }]);
        koboService.fetchSubmissions.mockResolvedValueOnce([sub(305, 'e1')]);
        index([[301, 'a2'], [302, 'b2'], [303, 'c2'], [304, 'd1', 'on_hold'], [305, 'e1']]);
        const res = await sync();
        expect(res.body.newSamples).toBe(1);
        expect(await ids()).toContain(`F-${SUFFIX}-305`);
    });

    test('the sync message explains it in every language', () => {
        const tab = fs.readFileSync(path.resolve(__dirname, '../../../client/src/components/projects/DataConnectionsTab.jsx'), 'utf8');
        expect(tab).toContain("t('projects.connections.syncNotSampled'");
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const d = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../client/src/translations/${locale}.json`), 'utf8'));
            expect(typeof d.projects.connections.syncNotSampled).toBe('string');
            expect(typeof d.fieldCheck.koboEdit.field.samplingSucceeded).toBe('string');
        }
    });
});
