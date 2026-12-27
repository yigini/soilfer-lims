'use strict';

// #580: the Kobo sync reports flagged field records, and GET /api/kobo/field-check
// lists every field record (hidden ones included) for reception staff in scope.

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');

const sourcePath = process.env.LIMS_OWNED_TEST_TEMPLATE
    ? path.resolve(process.env.LIMS_OWNED_TEST_TEMPLATE) : path.join(__dirname, '../../prisma/dev.db');
const devDbHashBefore = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');

const SUFFIX = 'FC580-' + Date.now();
const { file: fixtureDbPath } = beforeGuards({ actor: 'system:fixture', samples: [] });

process.env.DATABASE_PATH = fixtureDbPath;
process.env.DATABASE_URL = 'file:' + fixtureDbPath;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-field-check-580';

const prisma = require('../../prisma');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const koboService = require('../../services/koboService');
const koboController = require('../../controllers/koboController');
const koboRoutes = require('../../routes/koboRoutes');

const app = express();
app.use(express.json());
app.use('/api/kobo', koboRoutes);
app.use('/api/samples', require('../../middleware/authMiddleware').verifyToken, require('../../routes/sampleRoutes'));

jest.mock('../../services/koboService', () => ({
    fetchSubmissions: jest.fn(),
    transformSubmission: jest.fn(),
    findValue: jest.fn((obj, keys) => {
        for (const k of keys) if (obj && obj[k] !== undefined) return obj[k];
        return null;
    })
}));

const token = user => 'Bearer ' + jwt.sign({ id: user.id, username: user.username, role: user.role, labId: user.labId, tokenVersion: 1 }, process.env.JWT_SECRET);

describe('#580 field check route and sync report', () => {
    let lab, otherLab, project, config, reception, outsider;

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'L' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        otherLab = await prisma.lab.create({ data: { id: 'LAB2-' + SUFFIX, code: 'M' + SUFFIX.slice(-4), name: 'Lab2 ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: {
            id: 'PRJ-' + SUFFIX, code: 'GHA-' + SUFFIX, name: 'Ghana ' + SUFFIX, status: 'ACTIVE', projectType: 'KOBO_LINKED', labId: lab.id,
            policyConfig: JSON.stringify({ sample: { fieldIds: { suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix: true } } })
        } });
        await prisma.projectLab.create({ data: { id: 'PL-' + SUFFIX, projectCode: project.code, labId: lab.id, role: 'PRIMARY', priority: 1 } });
        config = await prisma.koboConfig.create({ data: {
            id: 'CFG-' + SUFFIX, labId: lab.id, projectCode: project.code, koboServerUrl: 'https://kf.fixture.test',
            formId: 'form_' + SUFFIX, apiToken: 't', isActive: true, syncIntervalMins: 15
        } });
        const user = (id, labId) => prisma.user.create({ data: {
            id, username: id, email: id + '@x.test', password: 'h', role: 'SAMPLE_RECEPTION', labId, isActive: true, mustChangePassword: false, tokenVersion: 1
        } });
        reception = await user('rec-' + SUFFIX, lab.id);
        outsider = await user('out-' + SUFFIX, otherLab.id);
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    test('the sync reports flags and the route shows the hidden subsoil record', async () => {
        const site = 'GHA0288-' + SUFFIX;
        koboService.fetchSubmissions.mockResolvedValueOnce([{ _id: 58001, _uuid: 'u-58001', _submission_time: '2026-12-01T10:00:00', surveyor_name: 'kc', _attachments: [] }]);
        koboService.transformSubmission.mockReturnValueOnce([
            { original_id: site + '-T', depth: 'D1', site_id: site, lat: 10.1, lng: -1.2, collected_at: '2026-12-01', kobo_submission_id: 58001 },
            { original_id: site + '-T', depth: 'D2', site_id: site, lat: 10.1, lng: -1.2, collected_at: '2026-12-01', kobo_submission_id: 58001 }
        ]);
        const result = await koboController._syncLabSubmissions(config, 'TEST_SYNC');
        expect(result.newSamples).toBe(1);
        expect(result.fieldCheck).toMatchObject({ totalRecords: 2, hiddenRecords: 1, needsChecking: 2 });
        expect(result.fieldCheck.byFlag.SAME_ID_TOP_SUB).toBe(2);
        expect(result.fieldCheck.byFlag.SUFFIX_DEPTH_MISMATCH).toBe(1);

        const res = await request(app).get('/api/kobo/field-check').query({ projectCode: project.code, needsChecking: 'true' }).set('Authorization', token(reception));
        expect(res.status).toBe(200);
        expect(res.body.rules).toMatchObject({ suffixes: { D1: '-T', D2: '-S' }, source: 'PROJECT' });
        expect(res.body.rows).toHaveLength(2);
        const hidden = res.body.rows.find(row => row.hidden);
        expect(hidden).toMatchObject({ depth: 'D2', fieldSampleId: site + '-T', suggestedId: site + '-S', sampleId: null });
    });

    test('the scheduled sync does not run the whole-project check: nobody reads its result (27 Dec 2026)', async () => {
        const site = 'GHA0299-' + SUFFIX;
        koboService.fetchSubmissions.mockResolvedValueOnce([{ _id: 58002, _uuid: 'u-58002', _submission_time: '2026-12-01T11:00:00', surveyor_name: 'kc', _attachments: [] }]);
        koboService.transformSubmission.mockReturnValueOnce([
            { original_id: site + '-T', depth: 'D1', site_id: site, lat: 10.1, lng: -1.2, collected_at: '2026-12-01', kobo_submission_id: 58002 }
        ]);
        const check = require('../../services/fieldRecordCheckService');
        const spy = jest.spyOn(check, 'checkProject');
        try {
            const result = await koboController._syncLabSubmissions(config, 'KOBO_SCHEDULER');
            expect(result.newSamples).toBe(1);
            expect(result.fieldCheck).toBeUndefined();
            expect(spy).not.toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });

    test('a record hidden by a repeated ID keeps its own photos, served through the media proxy', async () => {
        const site1 = 'GHA0190-1-' + SUFFIX, site2 = 'GHA0190-2-' + SUFFIX, id = site1 + '-T';
        const photo = n => ({ question_xpath: 'group/photo_sample', filename: `bags${n}.jpg`, mimetype: 'image/jpeg',
            download_url: `https://kf.fixture.test/api/v2/assets/form_${SUFFIX}/data/${n}/attachments/${n}9/` });
        koboService.fetchSubmissions.mockResolvedValueOnce([
            { _id: 58101, _uuid: 'u-58101', _submission_time: '2026-12-02T10:00:00', _attachments: [photo(58101)] },
            { _id: 58102, _uuid: 'u-58102', _submission_time: '2026-12-02T11:00:00', _attachments: [photo(58102)] }
        ]);
        koboService.transformSubmission
            .mockReturnValueOnce([{ original_id: id, depth: 'D1', site_id: site1, lat: 10, lng: -1, collected_at: '2026-12-02', kobo_submission_id: 58101 }])
            .mockReturnValueOnce([{ original_id: id, depth: 'D1', site_id: site2, lat: 11, lng: -2, collected_at: '2026-12-02', kobo_submission_id: 58102 }]);
        await koboController._syncLabSubmissions(config, 'TEST_SYNC');

        const res = await request(app).get('/api/kobo/field-check').query({ projectCode: project.code }).set('Authorization', token(reception));
        const hidden = res.body.rows.find(row => row.hidden && row.siteId === site2);
        expect(hidden).toMatchObject({ fieldSampleId: id, koboId: '58102', suggestedId: site2 + '-T' });
        expect(hidden.flags).toEqual(['DUPLICATE_ID', 'ID_SITE_MISMATCH']);
        expect(hidden.photos.map(p => p.download_url)).toEqual([photo(58102).download_url]);

        const host = await prisma.sample.findUnique({ where: { originalId: id } });
        const media = await request(app).get(`/api/kobo/media/samples/${host.id}`).set('Authorization', token(reception));
        expect(media.status).toBe(200);
        expect(media.body.urls.map(row => row.sourceUrl).sort()).toEqual([photo(58101).download_url, photo(58102).download_url].sort());
        expect((await request(app).get(`/api/kobo/media/samples/${host.id}`).set('Authorization', token(outsider))).status).toBe(403);
    });

    test('the expected-sample search at reception shows the site next to the ID', async () => {
        const res = await request(app).get('/api/samples/expected').query({ q: 'GHA0288-' + SUFFIX, projectId: project.code }).set('Authorization', token(reception));
        expect(res.status).toBe(200);
        expect(res.body.find(row => row.originalId === 'GHA0288-' + SUFFIX + '-T')).toMatchObject({ siteId: 'GHA0288-' + SUFFIX });
    });

    test('a user from another lab cannot read the project records', async () => {
        const res = await request(app).get('/api/kobo/field-check').query({ projectCode: project.code }).set('Authorization', token(outsider));
        expect(res.status).toBe(404);
    });

    test('a project is required', async () => {
        const res = await request(app).get('/api/kobo/field-check').set('Authorization', token(reception));
        expect(res.status).toBe(400);
    });
});
