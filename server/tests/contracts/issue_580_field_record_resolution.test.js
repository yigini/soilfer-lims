'use strict';

// #580 step 3: reception resolves flagged Kobo records (correct ID, duplicate, cancel,
// confirm) with a reason and an audit entry; a re-sync keeps the resolution; a bag
// whose record still needs checking cannot be received.

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');

const sourcePath = process.env.LIMS_OWNED_TEST_TEMPLATE
    ? path.resolve(process.env.LIMS_OWNED_TEST_TEMPLATE) : path.join(__dirname, '../../prisma/dev.db');
const devDbHashBefore = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');

const SUFFIX = 'FR580-' + Date.now();
const { file: fixtureDbPath } = beforeGuards({ actor: 'system:fixture', samples: [] });

process.env.DATABASE_PATH = fixtureDbPath;
process.env.DATABASE_URL = 'file:' + fixtureDbPath;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-field-resolution-580';

const prisma = require('../../prisma');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const koboService = require('../../services/koboService');
const koboController = require('../../controllers/koboController');
const resolution = require('../../services/fieldRecordResolutionService');

const app = express();
app.use(express.json());
app.use('/api/kobo', require('../../routes/koboRoutes'));

jest.mock('../../services/koboService', () => ({
    fetchSubmissions: jest.fn(),
    transformSubmission: jest.fn(),
    findValue: jest.fn((obj, keys) => {
        for (const k of keys) if (obj && obj[k] !== undefined) return obj[k];
        return null;
    })
}));

const token = user => 'Bearer ' + jwt.sign({ id: user.id, username: user.username, role: user.role, labId: user.labId, tokenVersion: 1 }, process.env.JWT_SECRET);

describe('#580 resolving flagged Kobo records', () => {
    let lab, otherLab, project, config, reception, outsider;
    const site = n => `GHA${n}-${SUFFIX}`;
    const bag = n => ({ question_xpath: 'photo_sample', filename: `b${n}.jpg`, mimetype: 'image/jpeg',
        download_url: `https://kf.fixture.test/api/v2/assets/form_${SUFFIX}/data/${n}/attachments/${n}1/` });
    const sub = n => ({ _id: n, _uuid: 'u-' + n, _submission_time: '2026-12-03T10:00:00', surveyor_name: 'kc', _attachments: [bag(n)] });
    const rec = (n, id, depth, s) => ({ original_id: id, depth, site_id: s, lat: 10, lng: -1, collected_at: '2026-12-03', kobo_submission_id: n });
    const fieldCheck = async () => (await request(app).get('/api/kobo/field-check').query({ projectCode: project.code }).set('Authorization', token(reception))).body;
    const resolve = body => request(app).post('/api/kobo/field-check/resolve').set('Authorization', token(reception)).send({ projectCode: project.code, ...body });
    const sync = async (submissions, records) => {
        koboService.fetchSubmissions.mockResolvedValueOnce(submissions);
        for (const r of records) koboService.transformSubmission.mockReturnValueOnce(r);
        return koboController._syncLabSubmissions({ ...config, lastSubmissionId: null }, 'TEST_SYNC');
    };

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'R' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        otherLab = await prisma.lab.create({ data: { id: 'LAB2-' + SUFFIX, code: 'S' + SUFFIX.slice(-4), name: 'Lab2 ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: {
            id: 'PRJ-' + SUFFIX, code: 'GHA-' + SUFFIX, name: 'Ghana ' + SUFFIX, status: 'ACTIVE', projectType: 'KOBO_LINKED', labId: lab.id,
            policyConfig: JSON.stringify({ sample: { fieldIds: { suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix: true, blockReception: true } } })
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

        // Error 2 (topsoil ID entered twice), error 3 (same ID at two sites), error 4 (ID does not match site), a clean pair.
        await sync([sub(1), sub(2), sub(3), sub(4), sub(5)], [
            [rec(1, site(1) + '-T', 'D1', site(1)), rec(1, site(1) + '-T', 'D2', site(1))],
            [rec(2, site(2) + '-T', 'D1', site(2))],
            [rec(3, site(2) + '-T', 'D1', site(3))],
            [rec(4, site(9) + '-T', 'D1', site(4))],
            [rec(5, site(5) + '-T', 'D1', site(5)), rec(5, site(5) + '-S', 'D2', site(5))]
        ]);
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    test('a reason and a known action are required; another lab cannot resolve', async () => {
        const row = (await fieldCheck()).rows.find(r => r.siteId === site(4));
        expect((await resolve({ recordId: row.id, action: 'CONFIRM', reason: '' })).status).toBe(400);
        expect((await resolve({ recordId: row.id, action: 'DELETE', reason: 'nope' })).status).toBe(400);
        const foreign = await request(app).post('/api/kobo/field-check/resolve').set('Authorization', token(outsider))
            .send({ projectCode: project.code, recordId: row.id, action: 'CONFIRM', reason: 'not mine' });
        expect(foreign.status).toBe(404);
    });

    test('a bag whose record needs checking cannot be received until it is resolved', async () => {
        const sample = await prisma.sample.findUnique({ where: { originalId: site(9) + '-T' } });
        await expect(resolution.assertReceivable(prisma, sample)).rejects.toMatchObject({ code: 'FIELD_RECORD_NEEDS_CHECKING' });
        const clean = await prisma.sample.findUnique({ where: { originalId: site(5) + '-T' } });
        await expect(resolution.assertReceivable(prisma, clean)).resolves.toBeUndefined();
    });

    test('correcting the hidden subsoil record creates its own expected sample and clears both flags', async () => {
        const hidden = (await fieldCheck()).rows.find(r => r.hidden && r.siteId === site(1));
        expect(hidden).toMatchObject({ depth: 'D2', suggestedId: site(1) + '-S' });
        const taken = await resolve({ recordId: hidden.id, action: 'CORRECT_ID', newId: site(5) + '-S', reason: 'Bag photo shows -S' });
        expect(taken.status).toBe(409);
        expect(taken.body.code).toBe('FIELD_ID_TAKEN');

        const res = await resolve({ recordId: hidden.id, action: 'CORRECT_ID', newId: site(1) + '-S', reason: 'Bag photo shows the -S sticker', photo: 'bags.jpg' });
        expect(res.status).toBe(200);
        const created = await prisma.sample.findUnique({ where: { originalId: site(1) + '-S' } });
        expect(created).toMatchObject({ status: 'EXPECTED', assignedLab: lab.id, projectCode: project.code });
        expect(JSON.parse(created.metadata).fieldIdCorrections[0]).toMatchObject({ from: site(1) + '-T', to: site(1) + '-S', reason: 'Bag photo shows the -S sticker' });
        const host = await prisma.sample.findUnique({ where: { originalId: site(1) + '-T' } });
        const hostMeta = JSON.parse(host.metadata);
        expect(hostMeta.intraSubDuplicates).toEqual([]);
        expect(hostMeta.resolvedFieldRecords[0]).toMatchObject({ resolution: 'CORRECT_ID', correctedTo: site(1) + '-S' });
        const audit = await prisma.auditLog.findFirst({ where: { action: 'KOBO_FIELD_RECORD_RESOLVED', entityId: host.id } });
        expect(JSON.parse(audit.details)).toMatchObject({ action: 'CORRECT_ID', from: site(1) + '-T', to: site(1) + '-S', photo: 'bags.jpg' });

        const rows = (await fieldCheck()).rows.filter(r => r.siteId === site(1));
        expect(rows).toHaveLength(2);
        expect(rows.every(r => !r.needsChecking)).toBe(true);
    });

    test('a repeated Kobo sync of the same submission keeps the correction and adds nothing', async () => {
        const before = await prisma.sample.count({ where: { projectCode: project.code } });
        await sync([sub(1)], [[rec(1, site(1) + '-T', 'D1', site(1)), rec(1, site(1) + '-T', 'D2', site(1))]]);
        expect(await prisma.sample.count({ where: { projectCode: project.code } })).toBe(before);
        const host = await prisma.sample.findUnique({ where: { originalId: site(1) + '-T' } });
        expect(JSON.parse(host.metadata).intraSubDuplicates).toEqual([]);
    });

    test('a duplicate submission is set aside, kept, and no longer flagged', async () => {
        const hidden = (await fieldCheck()).rows.find(r => r.hidden && r.siteId === site(3));
        const res = await resolve({ recordId: hidden.id, action: 'MARK_DUPLICATE', reason: 'Same bag sent twice', duplicateOf: site(2) + '-T' });
        expect(res.status).toBe(200);
        const host = await prisma.sample.findUnique({ where: { originalId: site(2) + '-T' } });
        const meta = JSON.parse(host.metadata);
        expect(meta.conflictingSubmissions).toEqual([]);
        expect(meta.resolvedFieldRecords.find(r => r.resolution === 'MARK_DUPLICATE')).toMatchObject({ duplicateOf: site(2) + '-T', site_id: site(3) });
        expect((await fieldCheck()).rows.filter(r => r.siteId === site(2) || r.siteId === site(3)).every(r => !r.needsChecking)).toBe(true);
    });

    test('correcting a sample\'s own ID keeps the old one in its history and a CSV for the field team', async () => {
        const row = (await fieldCheck()).rows.find(r => r.siteId === site(4));
        const res = await resolve({ recordId: row.id, action: 'CORRECT_ID', newId: site(4) + '-T', reason: 'Sticker reads ' + site(4) + '-T' });
        expect(res.status).toBe(200);
        const sample = await prisma.sample.findUnique({ where: { id: row.sampleId } });
        expect(sample.originalId).toBe(site(4) + '-T');
        expect(JSON.parse(sample.history).pop().note).toContain(`from ${site(9)}-T to ${site(4)}-T`);
        const after = (await fieldCheck()).rows.find(r => r.sampleId === row.sampleId);
        expect(after).toMatchObject({ fieldSampleId: site(4) + '-T', correctedFrom: site(9) + '-T', needsChecking: false });
        await expect(resolution.assertReceivable(prisma, sample)).resolves.toBeUndefined();

        const csv = await request(app).get('/api/kobo/field-check/corrections.csv').query({ projectCode: project.code }).set('Authorization', token(reception));
        expect(csv.status).toBe(200);
        expect(csv.text).toContain(`${site(9)}-T,CORRECT_ID,${site(4)}-T`);
        expect(csv.text).toContain('MARK_DUPLICATE');
    });

    test('confirm keeps a false alarm recorded but out of "needs checking"; cancel hides an expected sample', async () => {
        await sync([sub(6)], [[rec(6, 'SPECIAL-' + SUFFIX, 'D1', site(6))]]);
        let row = (await fieldCheck()).rows.find(r => r.siteId === site(6));
        expect(row.needsChecking).toBe(true);
        expect((await resolve({ recordId: row.id, action: 'CONFIRM', reason: 'Agreed exception with the field team' })).status).toBe(200);
        row = (await fieldCheck()).rows.find(r => r.siteId === site(6));
        expect(row).toMatchObject({ needsChecking: false, flags: [] });

        await sync([sub(7)], [[rec(7, site(7) + '-X', 'D1', site(7))]]);
        row = (await fieldCheck()).rows.find(r => r.siteId === site(7));
        expect((await resolve({ recordId: row.id, action: 'CANCEL', reason: 'Site not sampled' })).status).toBe(200);
        expect((await prisma.sample.findUnique({ where: { id: row.sampleId } })).status).toBe('CANCELLED');
        expect((await fieldCheck()).rows.find(r => r.siteId === site(7))).toBeUndefined();
    });

    // Audit 7517922774, blocker 2: both depths entered as -S, reception corrects D1 to -T first.
    test('correcting a primary ID while its other-depth twin is hidden never gives two rows for one record', async () => {
        const both = () => [[rec(8, site(8) + '-S', 'D1', site(8)), rec(8, site(8) + '-S', 'D2', site(8))]];
        await sync([sub(8)], both());
        const primary = (await fieldCheck()).rows.find(r => r.siteId === site(8) && !r.hidden);
        expect((await resolve({ recordId: primary.id, action: 'CORRECT_ID', newId: site(8) + '-T', reason: 'Bag photo shows -T' })).status).toBe(200);
        await sync([sub(8)], both());
        const rows = (await fieldCheck()).rows.filter(r => r.siteId === site(8));
        expect(new Set(rows.map(r => r.id)).size).toBe(rows.length);
        expect(await prisma.sample.findUnique({ where: { originalId: site(8) + '-S' } })).toBeNull();
        // The twin is still there, hidden, for reception to correct; that then creates its own sample.
        const twin = rows.find(r => r.hidden);
        expect(twin).toMatchObject({ depth: 'D2', needsChecking: true });
        expect((await resolve({ recordId: twin.id, action: 'CORRECT_ID', newId: site(8) + '-S', reason: 'Subsoil bag is -S' })).status).toBe(200);
        await sync([sub(8)], both());
        const after = (await fieldCheck()).rows.filter(r => r.siteId === site(8));
        expect(after.map(r => [r.fieldSampleId, r.hidden]).sort()).toEqual([[site(8) + '-S', false], [site(8) + '-T', false]]);
    });

    test('resolve refuses a record id that names more than one row', async () => {
        const check = require('../../services/fieldRecordCheckService');
        const real = check.checkProject;
        const spy = jest.spyOn(check, 'checkProject').mockImplementation(async (...args) => {
            const out = await real(...args);
            const row = out.rows.find(r => r.siteId === site(8));
            return { ...out, rows: [...out.rows, { ...row }] };
        });
        try {
            const row = (await fieldCheck()).rows.find(r => r.siteId === site(8));
            const res = await resolve({ recordId: row.id, action: 'CONFIRM', reason: 'Checked twice' });
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('FIELD_RECORD_AMBIGUOUS');
        } finally { spy.mockRestore(); }
    });

    // Audit 7517922774, blocker 1: recording arrival first must not lift the block.
    test('arrival of a flagged bag is refused, and a received bag with flags cannot be accepted', async () => {
        await sync([sub(12)], [[rec(12, site(12) + '-X', 'D1', site(12))]]);
        const sample = await prisma.sample.findUnique({ where: { originalId: site(12) + '-X' } });
        const intake = require('../../services/intakeService');
        await expect(prisma.$transaction(tx => intake.receiveSample(tx, { sampleId: sample.id, body: {}, user: reception })))
            .rejects.toMatchObject({ statusCode: 409, code: 'FIELD_RECORD_NEEDS_CHECKING' });
        // A bag received before the rule was switched on is still gated for acceptance, and shows in the check view.
        const rulesWith = blockReception => JSON.stringify({ sample: { fieldIds: { suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix: true, blockReception } } });
        await prisma.project.update({ where: { id: project.id }, data: { policyConfig: rulesWith(false) } });
        await prisma.$transaction(tx => intake.receiveSample(tx, { sampleId: sample.id, body: {}, user: reception }));
        await prisma.project.update({ where: { id: project.id }, data: { policyConfig: rulesWith(true) } });
        const now = await prisma.sample.findUnique({ where: { id: sample.id } });
        await expect(resolution.assertReceivable(prisma, now)).rejects.toMatchObject({ code: 'FIELD_RECORD_NEEDS_CHECKING' });
        expect((await fieldCheck()).rows.find(r => r.sampleId === sample.id)).toMatchObject({ needsChecking: true });
    });
});
