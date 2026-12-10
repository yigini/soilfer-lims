'use strict';

// #585: in Check Kobo records, ID errors stand apart from missing photos, a mismatch with the
// site shows what differs, and swapped topsoil/subsoil stickers are one flag fixed in one step.

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');

const sourcePath = process.env.LIMS_OWNED_TEST_TEMPLATE
    ? path.resolve(process.env.LIMS_OWNED_TEST_TEMPLATE) : path.join(__dirname, '../../prisma/dev.db');
const devDbHashBefore = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');

const SUFFIX = 'FR585-' + Date.now();
const { file: fixtureDbPath } = beforeGuards({ actor: 'system:fixture', samples: [] });

process.env.DATABASE_PATH = fixtureDbPath;
process.env.DATABASE_URL = 'file:' + fixtureDbPath;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-field-check-585';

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

const { recordsFromSample, checkRecords, summarize, FLAGS, ID_FLAGS, EVIDENCE_FLAGS } = require('../../services/fieldRecordCheckService');
const fieldIds = require('../../services/projectFieldIdService');

describe('#585 ID errors stand apart from photo warnings (pure checks)', () => {
    const SOILFER = fieldIds.fieldIdRulesFor({ code: 'X', projectType: 'SOILFER_V1' });
    const stored = (id, originalId, meta, status = 'EXPECTED') => ({ id, originalId, status,
        metadata: JSON.stringify({ sourceServerUrl: 'https://kf.example.test', sourceFormId: 'formA', attachments: [], ...meta }) });
    const rowsFor = (samples, rules = SOILFER) => checkRecords(samples.flatMap(recordsFromSample), rules);

    test('SoilFER default: a missing bag photo is a warning and does not block on its own', () => {
        expect(SOILFER).toMatchObject({ requireBagPhoto: true, blockReception: true, photoBlocksReception: false });
        expect(EVIDENCE_FLAGS).toEqual([FLAGS.NO_BAG_PHOTO]);
        expect(ID_FLAGS).not.toContain(FLAGS.NO_BAG_PHOTO);
        expect(fieldIds.normalizeFieldIdRules({ photoBlocksReception: 1 }).photoBlocksReception).toBe(true);
        expect(fieldIds.normalizeFieldIdRules({}).photoBlocksReception).toBe(false);
    });

    test('GHA0113-1-1C-T at site GHA0113-2-1C is an ID error even when no record has a photo', () => {
        const rows = rowsFor([
            stored('a', 'GHA0113-1-1C-T', { kobo_id: 1, site_id: 'GHA0113-2-1C', depth: 'D1' }),
            stored('b', 'GHA0113-1-1C-S', { kobo_id: 1, site_id: 'GHA0113-2-1C', depth: 'D2' }),
            stored('c', 'GHA0200-1-1C-T', { kobo_id: 2, site_id: 'GHA0200-1-1C', depth: 'D1' }),
            stored('d', 'GHA0200-1-1C-S', { kobo_id: 2, site_id: 'GHA0200-1-1C', depth: 'D2' })
        ]);
        const wrong = rows.find(r => r.fieldSampleId === 'GHA0113-1-1C-T');
        expect(wrong.flags).toEqual([FLAGS.ID_SITE_MISMATCH, FLAGS.NO_BAG_PHOTO]);
        expect(wrong).toMatchObject({ idFlags: [FLAGS.ID_SITE_MISMATCH], evidenceFlags: [FLAGS.NO_BAG_PHOTO], idStem: 'GHA0113-1-1C', needsChecking: true });
        const clean = rows.find(r => r.fieldSampleId === 'GHA0200-1-1C-T');
        expect(clean).toMatchObject({ flags: [FLAGS.NO_BAG_PHOTO], idFlags: [], idStem: null, needsChecking: false });
        expect(summarize(rows)).toMatchObject({ totalRecords: 4, needsChecking: 2, idErrorRecords: 2, evidenceOnlyRecords: 2 });
        // A project that wants the photo can make it count.
        const strict = rowsFor([stored('c', 'GHA0200-1-1C-T', { kobo_id: 2, site_id: 'GHA0200-1-1C', depth: 'D1' })], { ...SOILFER, photoBlocksReception: true });
        expect(strict[0]).toMatchObject({ needsChecking: true, blockingFlags: [FLAGS.NO_BAG_PHOTO] });
    });

    test('GHA0454-3-1F-S on D1 and GHA0454-3-1F-T on D2 show as one swapped pair', () => {
        const rows = rowsFor([
            stored('a', 'GHA0454-3-1F-S', { kobo_id: 5, site_id: 'GHA0454-3-1F', depth: 'D1' }),
            stored('b', 'GHA0454-3-1F-T', { kobo_id: 5, site_id: 'GHA0454-3-1F', depth: 'D2' }),
            // Only one bag has the wrong suffix: that is not a swap.
            stored('c', 'GHA0500-1-1C-S', { kobo_id: 6, site_id: 'GHA0500-1-1C', depth: 'D1' }),
            // Wrong suffixes in two different submissions are not a pair either.
            stored('e', 'GHA0600-1-1C-S', { kobo_id: 7, site_id: 'GHA0600-1-1C', depth: 'D1' }),
            stored('f', 'GHA0600-1-1C-T', { kobo_id: 8, site_id: 'GHA0600-1-1C', depth: 'D2' })
        ]);
        const [top, sub] = [rows.find(r => r.sampleId === 'a'), rows.find(r => r.sampleId === 'b')];
        expect(top.idFlags).toEqual([FLAGS.TOP_SUB_SWAPPED]);
        expect(sub.idFlags).toEqual([FLAGS.TOP_SUB_SWAPPED]);
        expect(top.swapWith).toBe(sub.id);
        expect(sub.swapWith).toBe(top.id);
        expect(rows.find(r => r.sampleId === 'c')).toMatchObject({ idFlags: [FLAGS.SUFFIX_DEPTH_MISMATCH], swapWith: null });
        expect(rows.find(r => r.sampleId === 'e').idFlags).toContain(FLAGS.SUFFIX_DEPTH_MISMATCH);
        expect(rows.find(r => r.sampleId === 'e').swapWith).toBeNull();
        expect(summarize(rows).byFlag[FLAGS.TOP_SUB_SWAPPED]).toBe(2);
    });

    test('a suffix mismatch confirmed as a false alarm before this change stays confirmed', () => {
        const confirmed = { fieldCheckConfirmed: { flags: [FLAGS.SUFFIX_DEPTH_MISMATCH] } };
        const rows = rowsFor([
            stored('a', 'GHA0454-3-1F-S', { kobo_id: 5, site_id: 'GHA0454-3-1F', depth: 'D1', attachments: [{ category: 'sample' }], ...confirmed }),
            stored('b', 'GHA0454-3-1F-T', { kobo_id: 5, site_id: 'GHA0454-3-1F', depth: 'D2', attachments: [{ category: 'sample' }], ...confirmed })
        ]);
        expect(rows.map(r => [r.flags, r.swapWith, r.needsChecking])).toEqual([[[], null, false], [[], null, false]]);
    });
    // Audit 7577715725: the pairing is decided once for both sides.
    test('when one side of a swapped pair is confirmed, the other is a plain suffix mismatch, never a one-sided swap', () => {
        const photo = { attachments: [{ category: 'sample' }] };
        for (const flag of [FLAGS.SUFFIX_DEPTH_MISMATCH, FLAGS.TOP_SUB_SWAPPED]) {
            for (const confirmedSide of ['a', 'b']) {
                const meta = id => ({ kobo_id: 5, site_id: 'GHA0454-3-1F', ...photo, ...(id === confirmedSide && { fieldCheckConfirmed: { flags: [flag] } }) });
                const rows = rowsFor([
                    stored('a', 'GHA0454-3-1F-S', { ...meta('a'), depth: 'D1' }),
                    stored('b', 'GHA0454-3-1F-T', { ...meta('b'), depth: 'D2' })
                ]);
                const done = rows.find(r => r.sampleId === confirmedSide), open = rows.find(r => r.sampleId !== confirmedSide);
                expect(done).toMatchObject({ flags: [], swapWith: null, needsChecking: false });
                expect(open).toMatchObject({ flags: [FLAGS.SUFFIX_DEPTH_MISMATCH], swapWith: null, needsChecking: true });
            }
        }
    });
});

describe('#585 swapped pair and photo setting (database)', () => {
    let lab, project, config, reception;
    const site = n => `GHA${n}-${SUFFIX}`;
    const rules = extra => JSON.stringify({ sample: { fieldIds: { suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix: true, requireBagPhoto: true, blockReception: true, ...extra } } });
    const sub = n => ({ _id: n, _uuid: 'u-' + n, _submission_time: '2026-12-03T10:00:00', surveyor_name: 'kc', _attachments: [] });
    const rec = (n, id, depth, s) => ({ original_id: id, depth, site_id: s, lat: 10, lng: -1, collected_at: '2026-12-03', kobo_submission_id: n });
    const fieldCheck = async () => (await request(app).get('/api/kobo/field-check').query({ projectCode: project.code }).set('Authorization', token(reception))).body;
    const resolve = body => request(app).post('/api/kobo/field-check/resolve').set('Authorization', token(reception)).send({ projectCode: project.code, ...body });
    const swapped = () => [[rec(2, site(2) + '-S', 'D1', site(2)), rec(2, site(2) + '-T', 'D2', site(2))]];
    const sync = async (submissions, records) => {
        koboService.fetchSubmissions.mockResolvedValueOnce(submissions);
        for (const r of records) koboService.transformSubmission.mockReturnValueOnce(r);
        return koboController._syncLabSubmissions({ ...config, lastSubmissionId: null }, 'TEST_SYNC');
    };

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'R' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: { id: 'PRJ-' + SUFFIX, code: 'GHA-' + SUFFIX, name: 'Ghana ' + SUFFIX, status: 'ACTIVE',
            projectType: 'KOBO_LINKED', labId: lab.id, policyConfig: rules() } });
        await prisma.projectLab.create({ data: { id: 'PL-' + SUFFIX, projectCode: project.code, labId: lab.id, role: 'PRIMARY', priority: 1 } });
        config = await prisma.koboConfig.create({ data: { id: 'CFG-' + SUFFIX, labId: lab.id, projectCode: project.code,
            koboServerUrl: 'https://kf.fixture.test', formId: 'form_' + SUFFIX, apiToken: 't', isActive: true, syncIntervalMins: 15 } });
        reception = await prisma.user.create({ data: { id: 'rec-' + SUFFIX, username: 'rec-' + SUFFIX, email: 'rec-' + SUFFIX + '@x.test', password: 'h',
            role: 'SAMPLE_RECEPTION', labId: lab.id, isActive: true, mustChangePassword: false, tokenVersion: 1 } });
        // No record has a photo. Site 1 is clean, site 2 is a swapped pair, site 3 has an ID from another site, site 4 has one wrong suffix.
        await sync([sub(1), sub(2), sub(3), sub(4)], [
            [rec(1, site(1) + '-T', 'D1', site(1)), rec(1, site(1) + '-S', 'D2', site(1))],
            ...swapped(),
            [rec(3, site(9) + '-T', 'D1', site(3))],
            [rec(4, site(4) + '-S', 'D1', site(4))]
        ]);
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    test('with a form that has no photos, only the ID errors need checking and they are listed first', async () => {
        const body = await fieldCheck();
        expect(body.summary).toMatchObject({ totalRecords: 6, needsChecking: 4, idErrorRecords: 4, evidenceOnlyRecords: 2 });
        expect(body.summary.byFlag).toMatchObject({ NO_BAG_PHOTO: 6, TOP_SUB_SWAPPED: 2, ID_SITE_MISMATCH: 1, SUFFIX_DEPTH_MISMATCH: 1 });
        expect(body.rows.map(r => r.idFlags.length > 0)).toEqual([true, true, true, true, false, false]);
        expect(body.rows.slice(4).map(r => r.siteId)).toEqual([site(1), site(1)]);
        const only = await request(app).get('/api/kobo/field-check').query({ projectCode: project.code, needsChecking: 'true' }).set('Authorization', token(reception));
        expect(only.body.rows).toHaveLength(4);
    });

    test('a bag that only lacks a photo can be received, unless the project says a missing photo blocks', async () => {
        const clean = await prisma.sample.findUnique({ where: { originalId: site(1) + '-T' } });
        await expect(resolution.assertReceivable(prisma, clean)).resolves.toBeUndefined();
        const wrong = await prisma.sample.findUnique({ where: { originalId: site(9) + '-T' } });
        await expect(resolution.assertReceivable(prisma, wrong)).rejects.toMatchObject({ code: 'FIELD_RECORD_NEEDS_CHECKING', message: expect.not.stringContaining('NO_BAG_PHOTO') });

        await prisma.project.update({ where: { id: project.id }, data: { policyConfig: rules({ photoBlocksReception: true }) } });
        await expect(resolution.assertReceivable(prisma, clean)).rejects.toMatchObject({ code: 'FIELD_RECORD_NEEDS_CHECKING' });
        expect((await fieldCheck()).summary.needsChecking).toBe(6);
        await prisma.project.update({ where: { id: project.id }, data: { policyConfig: rules() } });
    });

    test('a swapped pair cannot be fixed one record at a time, and a lone wrong suffix cannot be swapped', async () => {
        const rows = (await fieldCheck()).rows;
        const top = rows.find(r => r.siteId === site(2) && r.depth === 'D1');
        expect(top).toMatchObject({ fieldSampleId: site(2) + '-S', idFlags: ['TOP_SUB_SWAPPED'] });
        const single = await resolve({ recordId: top.id, action: 'CORRECT_ID', newId: site(2) + '-T', reason: 'Topsoil bag' });
        expect(single.status).toBe(409);
        expect(single.body.code).toBe('FIELD_ID_TAKEN');
        const lone = rows.find(r => r.siteId === site(4));
        const refused = await resolve({ recordId: lone.id, action: 'SWAP_IDS', reason: 'Not a pair' });
        expect(refused.status).toBe(409);
        expect(refused.body.code).toBe('FIELD_RECORD_NOT_SWAPPED');
        expect((await resolve({ recordId: top.id, action: 'SWAP_IDS', reason: '' })).status).toBe(400);
    });

    test('"Swap the IDs" corrects both records in one step, with a reason and an audit entry each', async () => {
        const before = (await fieldCheck()).rows.filter(r => r.siteId === site(2));
        const top = before.find(r => r.depth === 'D1'), bottom = before.find(r => r.depth === 'D2');
        const res = await resolve({ recordId: top.id, action: 'SWAP_IDS', reason: 'Stickers swapped in the field' });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ action: 'SWAP_IDS', newId: site(2) + '-T', swappedWith: { recordId: bottom.id, newId: site(2) + '-S' } });

        const d1 = await prisma.sample.findUnique({ where: { id: top.sampleId } });
        const d2 = await prisma.sample.findUnique({ where: { id: bottom.sampleId } });
        expect([d1.originalId, d2.originalId]).toEqual([site(2) + '-T', site(2) + '-S']);
        expect(JSON.parse(d1.metadata)).toMatchObject({ depth: 'D1', fieldIdCorrections: [{ from: site(2) + '-S', to: site(2) + '-T', swappedWith: d2.id, reason: 'Stickers swapped in the field' }] });
        expect(JSON.parse(d2.history).pop().note).toContain(`from ${site(2)}-T to ${site(2)}-S`);
        const audits = await prisma.auditLog.findMany({ where: { action: 'KOBO_FIELD_RECORD_RESOLVED', entityId: { in: [d1.id, d2.id] } } });
        expect(audits.map(a => JSON.parse(a.details)).map(d => [d.action, d.depth, d.from, d.to]).sort()).toEqual([
            ['SWAP_IDS', 'D1', site(2) + '-S', site(2) + '-T'], ['SWAP_IDS', 'D2', site(2) + '-T', site(2) + '-S']]);
        expect(await prisma.sample.count({ where: { originalId: { startsWith: 'swap-' } } })).toBe(0);

        const after = (await fieldCheck()).rows.filter(r => r.siteId === site(2));
        expect(after.map(r => [r.depth, r.fieldSampleId, r.correctedFrom, r.idFlags, r.needsChecking]).sort()).toEqual([
            ['D1', site(2) + '-T', site(2) + '-S', [], false], ['D2', site(2) + '-S', site(2) + '-T', [], false]]);
        await expect(resolution.assertReceivable(prisma, d1)).resolves.toBeUndefined();

        const csv = await request(app).get('/api/kobo/field-check/corrections.csv').query({ projectCode: project.code }).set('Authorization', token(reception));
        expect(csv.text).toContain(`${site(2)}-S,SWAP_IDS,${site(2)}-T`);
    });

    test('reading the same Kobo submission again keeps the swap and adds nothing', async () => {
        const count = await prisma.sample.count({ where: { projectCode: project.code } });
        await sync([sub(2)], swapped());
        expect(await prisma.sample.count({ where: { projectCode: project.code } })).toBe(count);
        const rows = (await fieldCheck()).rows.filter(r => r.siteId === site(2));
        expect(rows.map(r => [r.depth, r.fieldSampleId, r.hidden]).sort()).toEqual([['D1', site(2) + '-T', false], ['D2', site(2) + '-S', false]]);
    });
    // Audit 7577715725: after one side is confirmed, the other can still be resolved and received.
    test('confirming one side of a swapped pair leaves the other resolvable, not stuck on a refused swap', async () => {
        await sync([sub(5)], [[rec(5, site(5) + '-S', 'D1', site(5)), rec(5, site(5) + '-T', 'D2', site(5))]]);
        let rows = (await fieldCheck()).rows.filter(r => r.siteId === site(5));
        const top = rows.find(r => r.depth === 'D1'), bottom = rows.find(r => r.depth === 'D2');
        expect([top.swapWith, bottom.swapWith]).toEqual([bottom.id, top.id]);
        expect((await resolve({ recordId: top.id, action: 'CONFIRM', reason: 'Agreed exception for this bag' })).status).toBe(200);
        rows = (await fieldCheck()).rows.filter(r => r.siteId === site(5));
        expect(rows.find(r => r.depth === 'D1')).toMatchObject({ idFlags: [], swapWith: null, needsChecking: false });
        expect(rows.find(r => r.depth === 'D2')).toMatchObject({ idFlags: ['SUFFIX_DEPTH_MISMATCH'], swapWith: null, needsChecking: true });
        const sample = await prisma.sample.findUnique({ where: { id: bottom.sampleId } });
        await expect(resolution.assertReceivable(prisma, sample)).rejects.toMatchObject({ code: 'FIELD_RECORD_NEEDS_CHECKING' });
        expect((await resolve({ recordId: bottom.id, action: 'CONFIRM', reason: 'Agreed exception for this bag too' })).status).toBe(200);
        await expect(resolution.assertReceivable(prisma, sample)).resolves.toBeUndefined();
    });
});
