'use strict';
// A Kobo record edited after import: Expected samples are updated, everything else is flagged for review.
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



const check = require('../../services/fieldRecordCheckService');

describe('Kobo records edited after import', () => {
    const SUFFIX = 'KED-' + Date.now();
    let lab, project, config, token;
    // Each fake submission carries the samples transformSubmission returns for it.
    const sub = (id, uuid, rows) => ({ _id: id, _uuid: uuid, site_id: rows[0]?.site_id, rows });
    const row = (depth, originalId, site, extra = {}) => ({ depth, original_id: originalId, site_id: site, lat: 6.1, lng: -1.2, collected_at: '2025-12-08', ...extra });
    const id = text => `${text}-${SUFFIX}`;

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'LE' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: { id: 'PRJ-' + SUFFIX, code: 'GHE-' + SUFFIX.slice(-4), name: 'Edit project', status: 'ACTIVE',
            projectType: 'KOBO_LINKED', labId: lab.id, countries: JSON.stringify(['Ghana']), assignedLabIds: JSON.stringify([lab.id]) } });
        await prisma.projectLab.create({ data: { id: 'PL-' + SUFFIX, projectCode: project.code, labId: lab.id } });
        config = await prisma.koboConfig.create({ data: { id: 'CFG-' + SUFFIX, labId: lab.id, projectCode: project.code,
            koboServerUrl: 'https://kobo.fixture.test', formId: 'form_' + SUFFIX, apiToken: 'token_123', isActive: true, lastSubmissionId: '200' } });
        const user = await prisma.user.create({ data: { id: 'usr-' + SUFFIX, username: 'mgr_' + SUFFIX, email: 'm@' + SUFFIX + '.test', password: 'hash',
            role: 'LAB_MANAGER', labId: lab.id, countries: JSON.stringify(['Ghana']), projects: JSON.stringify([project.code]), tokenVersion: 1, isActive: true } });
        token = 'Bearer ' + jwt.sign({ id: user.id, username: user.username, role: user.role, labId: lab.id, countries: ['Ghana'], projects: [project.code], tokenVersion: 1 }, JWT_SECRET);
        koboService.transformSubmission.mockImplementation(s => s.rows);
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    const index = pairs => koboService.fetchValidationIndex.mockResolvedValueOnce(pairs.map(([sid, uuid]) => ({ _id: sid, _uuid: uuid, _validation_status: {} })));
    const sync = () => request(app).post(`/api/kobo/sync/${lab.id}`).set('Authorization', token);
    const byKobo = async sid => (await prisma.sample.findMany({ where: { projectCode: project.code } }))
        .map(s => ({ ...s, meta: JSON.parse(s.metadata) })).filter(s => String(s.meta.kobo_id) === String(sid))
        .sort((a, b) => String(a.meta.depth).localeCompare(String(b.meta.depth)));

    test('records are imported with their Kobo version', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([
            sub(201, 'u1', [row('D1', id('A-S'), 'SITE-A'), row('D2', id('A-T'), 'SITE-A')]),
            sub(202, 'v1', [row('D1', id('B-T'), 'SITE-B')])
        ]);
        index([[201, 'u1'], [202, 'v1']]);
        const res = await sync();
        expect(res.status).toBe(200);
        expect(res.body.newSamples).toBe(3);
        expect((await byKobo(201)).map(s => s.meta.kobo_uuid)).toEqual(['u1', 'u1']);
    });

    test('an edited record updates its Expected samples: swapped stickers and new coordinates', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        index([[201, 'u2'], [202, 'v1']]);
        koboService.fetchSubmissionsByIds.mockImplementationOnce(async () => [
            sub(201, 'u2', [row('D1', id('A-T'), 'SITE-A', { lat: 6.5 }), row('D2', id('A-S'), 'SITE-A', { lat: 6.5 })])]);
        const res = await sync();
        expect(res.status).toBe(200);
        expect(koboService.fetchSubmissionsByIds.mock.calls.at(-1)[3]).toEqual(['201']);
        expect(res.body.excludedByValidation).toMatchObject({ edited: 2, editedReview: 0 });
        const [d1, d2] = await byKobo(201);
        expect([d1.originalId, d2.originalId]).toEqual([id('A-T'), id('A-S')]);
        expect(d1.meta.kobo_uuid).toBe('u2');
        expect(d1.meta.lat).toBe(6.5);
        expect(d1.latitude).toBe(6.5);
        expect(d1.meta.koboEdits[0].changes.find(c => c.field === 'id')).toMatchObject({ from: id('A-S'), to: id('A-T') });
        expect(JSON.parse(d1.history).at(-1).note).toContain('was edited in Kobo');
        const audit = await prisma.auditLog.findMany({ where: { sampleId: d1.id, action: 'KOBO_RECORD_EDIT_APPLIED' } });
        expect(audit).toHaveLength(1);
    });

    test('a new ID already used by another sample is not applied: the field check shows it for review', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        index([[201, 'u2'], [202, 'v2']]);
        koboService.fetchSubmissionsByIds.mockImplementationOnce(async () => [sub(202, 'v2', [row('D1', id('A-T'), 'SITE-B')])]);
        const res = await sync();
        expect(res.body.excludedByValidation).toMatchObject({ edited: 0, editedReview: 1 });
        const [b] = await byKobo(202);
        expect(b.originalId).toBe(id('B-T'));
        expect(b.meta.kobo_uuid).toBe('v1');
        expect(b.meta.koboEdited).toMatchObject({ uuid: 'v2', reason: 'ID_TAKEN', takenBy: { originalId: id('A-T'), status: 'EXPECTED' } });
        const { rows } = await check.checkProject(prisma, { projectCode: project.code });
        const flagged = rows.find(r => r.sampleId === b.id);
        expect(flagged.flags).toContain('KOBO_EDITED');
        expect(flagged.needsChecking).toBe(true);
        expect(flagged.koboEdit.changes[0]).toMatchObject({ field: 'id', from: id('B-T'), to: id('A-T') });
    });

    test('the same edit is not read or flagged again', async () => {
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        koboService.fetchSubmissionsByIds.mockClear();
        index([[201, 'u2'], [202, 'v2']]);
        const res = await sync();
        expect(koboService.fetchSubmissionsByIds).not.toHaveBeenCalled();
        expect(res.body.excludedByValidation).toBeUndefined();
    });

    test('a received sample is never changed: only flagged; its Expected sibling is updated', async () => {
        const [d1] = await byKobo(201);
        // Received through the state authority (direct status writes are refused by audit_1_2_state_writes).
        await require('../../services/sampleStateService').transitionSample(d1.id, 'RECEIVED', jwt.decode(token.slice(7)), 'Bag received at the lab');
        koboService.fetchSubmissions.mockResolvedValueOnce([]);
        index([[201, 'u3'], [202, 'v2']]);
        koboService.fetchSubmissionsByIds.mockImplementationOnce(async () => [
            sub(201, 'u3', [row('D1', id('A-T'), 'SITE-A', { lat: 7 }), row('D2', id('A-S'), 'SITE-A', { lat: 7 })])]);
        const res = await sync();
        expect(res.body.excludedByValidation).toMatchObject({ edited: 1, editedReview: 1 });
        const [r1, r2] = await byKobo(201);
        expect(r1.status).toBe('RECEIVED');
        expect(r1.meta.lat).toBe(6.5);
        expect(r1.meta.koboEdited).toMatchObject({ uuid: 'u3', reason: 'NOT_EXPECTED' });
        expect(r2.meta.lat).toBe(7);
        expect(r2.meta.kobo_uuid).toBe('u3');
    });

    test('a correction in the LIMS that matches Kobo clears the flag', () => {
        const record = { id: 'r1', key: 's:f:1:D1', fieldSampleId: 'NEW-T', siteId: 'S', depth: 'D1', photos: [], sampleStatus: 'EXPECTED',
            koboEdit: { changes: [{ field: 'id', from: 'OLD-T', to: 'NEW-T' }] } };
        expect(check.checkRecords([record], {})[0].flags).not.toContain('KOBO_EDITED');
        expect(check.checkRecords([{ ...record, fieldSampleId: 'OLD-T' }], {})[0].flags).toContain('KOBO_EDITED');
    });

    test('the sync message and the field check explain edited records in every language', () => {
        const tab = fs.readFileSync(path.resolve(__dirname, '../../../client/src/components/projects/DataConnectionsTab.jsx'), 'utf8');
        expect(tab).toContain("t('projects.connections.syncEdited'");
        expect(tab).toContain("t('projects.connections.syncEditedReview'");
        const page = fs.readFileSync(path.resolve(__dirname, '../../../client/src/pages/FieldCheck.jsx'), 'utf8');
        expect(page).toContain("'KOBO_EDITED'");
        expect(page).toContain('field-check-kobo-edit-help');
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const d = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../client/src/translations/${locale}.json`), 'utf8'));
            expect(typeof d.projects.connections.syncEdited).toBe('string');
            expect(typeof d.projects.connections.syncEditedReview).toBe('string');
            expect(typeof d.fieldCheck.flags.KOBO_EDITED).toBe('string');
            for (const r of ['NOT_EXPECTED', 'ID_TAKEN', 'ID_CORRECTED_IN_LIMS', 'NEEDS_REVIEW']) expect(typeof d.fieldCheck.koboEdit.reason[r]).toBe('string');
        }
    });
});
