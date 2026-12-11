'use strict';

// #590 (with #588): Check Kobo records flags bags never collected and two sites carrying each
// other's sticker, fixes a wrong site ID for the whole submission, lets reception release the
// hold the Kobo sync raised once the record is fixed (one rule for Kobo errors), can require a
// lab manager for corrections, re-reads the collected depths from Kobo, and the Samples list
// shows and filters the bags whose Kobo record still needs checking.

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');

const sourcePath = process.env.LIMS_OWNED_TEST_TEMPLATE
    ? path.resolve(process.env.LIMS_OWNED_TEST_TEMPLATE) : path.join(__dirname, '../../prisma/dev.db');
const devDbHashBefore = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');

const SUFFIX = 'FR590-' + Date.now();
const { file: fixtureDbPath } = beforeGuards({ actor: 'system:fixture', samples: [] });

process.env.DATABASE_PATH = fixtureDbPath;
process.env.DATABASE_URL = 'file:' + fixtureDbPath;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-field-check-590';

const prisma = require('../../prisma');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const koboService = require('../../services/koboService');
const koboController = require('../../controllers/koboController');
const holds = require('../../services/sampleHoldService');
const check = require('../../services/fieldRecordCheckService');
const { createSampleFixture } = require('../helpers/workflowFixtures');

const app = express();
app.use(express.json());
app.use('/api/kobo', require('../../routes/koboRoutes'));
app.use('/api/samples', require('../../middleware/authMiddleware').verifyToken, require('../../routes/sampleRoutes'));

jest.mock('../../services/koboService', () => {
    const actual = jest.requireActual('../../services/koboService');
    return {
        fetchSubmissions: jest.fn(),
        transformSubmission: jest.fn(),
        findValue: jest.fn((obj, keys) => {
            for (const k of keys) if (obj && obj[k] !== undefined) return obj[k];
            return null;
        }),
        depthEvidence: (submission, known) => actual.depthEvidence(submission, known)
    };
});

const token = user => 'Bearer ' + jwt.sign({ id: user.id, username: user.username, role: user.role, labId: user.labId, tokenVersion: 1 }, process.env.JWT_SECRET);

describe('#590 Check Kobo records: new flags and fixes (database)', () => {
    let lab, otherLab, project, config, reception, manager, outsider;
    const site = n => `GHA${n}-${SUFFIX}`;
    const rules = extra => JSON.stringify({ sample: { fieldIds: { suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix: true, blockReception: true, ...extra } } });
    const sub = n => ({ _id: n, _uuid: 'u-' + n, _submission_time: '2026-12-03T10:00:00', surveyor_name: 'kc', _attachments: [] });
    const rec = (n, id, depth, s, extra = {}) => ({ original_id: id, depth, site_id: s, lat: 10, lng: -1, collected_at: '2026-12-03', kobo_submission_id: n, ...extra });
    const rowsAs = async user => (await request(app).get('/api/kobo/field-check').query({ projectCode: project.code }).set('Authorization', token(user))).body;
    const fieldCheck = () => rowsAs(reception);
    const resolveAs = (user, body) => request(app).post('/api/kobo/field-check/resolve').set('Authorization', token(user)).send({ projectCode: project.code, ...body });
    const resolve = body => resolveAs(reception, body);
    const sampleOf = originalId => prisma.sample.findUnique({ where: { originalId } });
    const sync = async (submissions, records) => {
        koboService.fetchSubmissions.mockResolvedValueOnce(submissions);
        for (const r of records) koboService.transformSubmission.mockReturnValueOnce(r);
        return koboController._syncLabSubmissions({ ...config, lastSubmissionId: null }, 'TEST_SYNC');
    };

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'R' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        otherLab = await prisma.lab.create({ data: { id: 'LAB2-' + SUFFIX, code: 'S' + SUFFIX.slice(-4), name: 'Lab2 ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: { id: 'PRJ-' + SUFFIX, code: 'GHA-' + SUFFIX, name: 'Ghana ' + SUFFIX, status: 'ACTIVE',
            projectType: 'KOBO_LINKED', labId: lab.id, policyConfig: rules() } });
        await prisma.projectLab.create({ data: { id: 'PL-' + SUFFIX, projectCode: project.code, labId: lab.id, role: 'PRIMARY', priority: 1 } });
        config = await prisma.koboConfig.create({ data: { id: 'CFG-' + SUFFIX, labId: lab.id, projectCode: project.code,
            koboServerUrl: 'https://kf.fixture.test', formId: 'form_' + SUFFIX, apiToken: 't', isActive: true, syncIntervalMins: 15 } });
        const user = (id, role, labId) => prisma.user.create({ data: { id, username: id, email: id + '@x.test', password: 'h',
            role, labId, isActive: true, mustChangePassword: false, tokenVersion: 1 } });
        reception = await user('rec-' + SUFFIX, 'SAMPLE_RECEPTION', lab.id);
        manager = await user('mgr-' + SUFFIX, 'LAB_MANAGER', lab.id);
        outsider = await user('out-' + SUFFIX, 'SAMPLE_RECEPTION', otherLab.id);

        // 1: imported before #588, with a made-up subsoil record (the form says topsoil only).
        // 2 and 3: two sites carrying each other's topsoil sticker.
        // 4: the site ID was typed wrong (both sample IDs are right).
        // 5 and 7: the same sticker in two submissions, so the Kobo sync holds the sample.
        // 8 and 9: two clean sites.
        await sync([1, 2, 3, 4, 5, 7, 8, 9].map(sub), [
            [rec(1, site(1) + '-T', 'D1', site(1)), rec(1, site(1) + '_D2', 'D2', site(1))],
            [rec(2, site(3) + '-T', 'D1', site(2)), rec(2, site(2) + '-S', 'D2', site(2))],
            [rec(3, site(2) + '-T', 'D1', site(3)), rec(3, site(3) + '-S', 'D2', site(3))],
            [rec(4, site(4) + '-T', 'D1', site(44)), rec(4, site(4) + '-S', 'D2', site(44))],
            [rec(5, site(5) + '-T', 'D1', site(5))],
            [rec(7, site(5) + '-T', 'D1', site(7), { lat: 11, lng: -2 })],
            [rec(8, site(8) + '-T', 'D1', site(8)), rec(8, site(8) + '-S', 'D2', site(8))],
            [rec(9, site(9) + '-T', 'D1', site(9))]
        ]);
        // 10: a Kobo sample with a wrong site, already accepted.
        await createSampleFixture(prisma, { data: { id: 'SMP-10-' + SUFFIX, originalId: site(10) + '-T', status: 'ACCEPTED', assignedLab: lab.id, labId: 'L590-' + SUFFIX,
            projectCode: project.code, country: 'Ghana', metadata: JSON.stringify({ kobo_id: 10, kobo_uuid: 'u-10', sourceServerUrl: config.koboServerUrl,
                sourceFormId: config.formId, depth: 'D1', site_id: site(100), attachments: [] }) } });
        check.clearNeedsCheckCache();
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    test('the Kobo duplicate is held, and the swapped sites show as one pair', async () => {
        const held = await sampleOf(site(5) + '-T');
        expect(await prisma.sampleHold.count({ where: { sampleId: held.id, compatMarker: 'KOBO_PROVENANCE', resolvedAt: null } })).toBe(1);
        const rows = (await fieldCheck()).rows;
        const [two, three] = [2, 3].map(n => rows.find(r => r.siteId === site(n) && r.depth === 'D1'));
        expect(two).toMatchObject({ fieldSampleId: site(3) + '-T', idFlags: ['SITES_SWAPPED'], swapWith: three.id });
        expect(three).toMatchObject({ fieldSampleId: site(2) + '-T', idFlags: ['SITES_SWAPPED'], swapWith: two.id });
    });

    test('GET /field-check/summary counts the records to check for each project of the lab only', async () => {
        const body = (await fieldCheck()).summary;
        const res = await request(app).get('/api/kobo/field-check/summary').set('Authorization', token(reception));
        expect(res.status).toBe(200);
        expect(res.body.projects).toEqual([{ projectCode: project.code, needsChecking: body.needsChecking, idErrorRecords: body.idErrorRecords, totalRecords: body.totalRecords }]);
        expect(body.needsChecking).toBeGreaterThan(0);
        const foreign = await request(app).get('/api/kobo/field-check/summary').set('Authorization', token(outsider));
        expect(foreign.body.projects).toEqual([]);
        expect((await request(app).get('/api/kobo/field-check/summary')).status).toBe(401);
    });

    test('the Samples list marks, counts and filters the bags whose Kobo record needs checking', async () => {
        check.clearNeedsCheckCache();
        const list = query => request(app).get('/api/samples').query({ search: SUFFIX, limit: 100, ...query }).set('Authorization', token(manager));
        const all = await list({});
        expect(all.status).toBe(200);
        const flagged = all.body.data.filter(s => s.koboCheck).map(s => s.originalId).sort();
        expect(flagged).toEqual(expect.arrayContaining([site(2) + '-T', site(3) + '-T', site(4) + '-T', site(4) + '-S']));
        expect(flagged).not.toContain(site(8) + '-T');
        // An accepted sample is past reception: never "to check".
        expect(flagged).not.toContain(site(10) + '-T');
        const row = all.body.data.find(s => s.originalId === site(2) + '-T');
        expect(row).toMatchObject({ koboCheck: true, attentionRank: -1, nextAction: 'Check Kobo record' });
        expect(all.body.data.find(s => s.originalId === site(8) + '-T')).toMatchObject({ koboCheck: false });
        expect(all.body.facets.lifecycle.KOBO_CHECK).toBe(flagged.length);

        const only = await list({ koboCheck: 'true' });
        expect(only.body.data.map(s => s.originalId).sort()).toEqual(flagged);
        expect(only.body.meta.total).toBe(flagged.length);
        expect(only.body.facets.lifecycle.KOBO_CHECK).toBe(flagged.length);
    });

    test('re-reading Kobo stores the collected depths; a subsoil bag never collected is flagged and closed as not sampled', async () => {
        let d2 = (await fieldCheck()).rows.find(r => r.siteId === site(1) && r.depth === 'D2');
        expect(d2.flags).toContain('NO_BAG_ID');
        // Kobo answers: topsoil collected with its barcode, subsoil "no".
        koboService.fetchSubmissions.mockResolvedValueOnce([{ ...sub(1), sampling_succeeded: 'yes', 'grp/subsoil_point': 'no', barcode_d1: site(1) + '-T' }, { _id: null }]);
        const res = await request(app).post('/api/kobo/field-check/reread-kobo').set('Authorization', token(reception)).send({ projectCode: project.code });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ submissionsRead: 1, samplesUpdated: 2, notCollected: 1 });
        expect(res.body.missingSubmissions).toBeGreaterThan(0);
        expect(JSON.parse((await sampleOf(site(1) + '_D2')).metadata).depthEvidence).toEqual({ collected: false, barcode: false, depthLabel: false, collectedAnswer: 'no' });
        const audit = await prisma.auditLog.findFirst({ where: { action: 'KOBO_DEPTH_EVIDENCE_REFRESHED', entityId: project.code } });
        expect(JSON.parse(audit.details)).toMatchObject({ projectCode: project.code, samplesUpdated: 2 });

        d2 = (await fieldCheck()).rows.find(r => r.siteId === site(1) && r.depth === 'D2');
        expect(d2).toMatchObject({ flags: ['DEPTH_NOT_COLLECTED'], suggestedId: null, needsChecking: true });
        expect((await resolve({ recordId: d2.id, action: 'CANCEL', reason: 'Topsoil-only site' })).status).toBe(200);
        expect((await sampleOf(site(1) + '_D2')).status).toBe('CANCELLED');

        // Kobo unreachable or the project unknown.
        koboService.fetchSubmissions.mockRejectedValueOnce(new Error('down'));
        const down = await request(app).post('/api/kobo/field-check/reread-kobo').set('Authorization', token(reception)).send({ projectCode: project.code });
        expect(down.status).toBe(500);
        expect(down.body.error).toBe('KOBO_REREAD_FAILED');
        expect((await request(app).post('/api/kobo/field-check/reread-kobo').set('Authorization', token(reception)).send({ projectCode: 'NOPE' })).status).toBe(404);
        expect((await request(app).post('/api/kobo/field-check/reread-kobo').set('Authorization', token(outsider)).send({ projectCode: project.code })).status).toBe(404);
    });

    test('"Swap the IDs" fixes both swapped sites in one step', async () => {
        const rows = (await fieldCheck()).rows;
        const [two, three] = [2, 3].map(n => rows.find(r => r.siteId === site(n) && r.depth === 'D1'));
        const res = await resolve({ recordId: two.id, action: 'SWAP_IDS', reason: 'Stickers swapped between the two sites' });
        expect(res.status).toBe(200);
        expect((await prisma.sample.findUnique({ where: { id: two.sampleId } })).originalId).toBe(site(2) + '-T');
        expect((await prisma.sample.findUnique({ where: { id: three.sampleId } })).originalId).toBe(site(3) + '-T');
        const after = (await fieldCheck()).rows.filter(r => [site(2), site(3)].includes(r.siteId));
        expect(after.every(r => r.idFlags.length === 0 && !r.needsChecking)).toBe(true);
    });

    test('a swap with a bag the check did not pair needs that bag to hold the ID typed, and the same depth', async () => {
        const rows = (await fieldCheck()).rows;
        const eight = rows.find(r => r.siteId === site(8) && r.depth === 'D1');
        const eightSub = rows.find(r => r.siteId === site(8) && r.depth === 'D2');
        const nine = rows.find(r => r.siteId === site(9));
        // Audit 7620223878: two unrelated bags must not swap on a wrong click.
        for (const newId of [undefined, site(5) + '-T', site(9) + '-T']) {
            const refused = await resolve({ recordId: nine.id, action: 'SWAP_IDS', partnerRecordId: eight.id, newId, reason: 'Wrong pick' });
            expect([newId, refused.status, refused.body.code]).toEqual([newId, 409, 'FIELD_RECORD_SWAP_MISMATCH']);
        }
        const depth = await resolve({ recordId: nine.id, action: 'SWAP_IDS', partnerRecordId: eightSub.id, newId: site(8) + '-S', reason: 'Other depth' });
        expect([depth.status, depth.body.code]).toEqual([409, 'FIELD_RECORD_SWAP_DEPTH']);
        expect((await resolve({ recordId: nine.id, action: 'SWAP_IDS', partnerRecordId: 'nope', newId: site(8) + '-T', reason: 'Gone' })).status).toBe(404);
        expect((await sampleOf(site(9) + '-T')).id).toBe(nine.sampleId);

        // The bag photo shows site 9's bag carries site 8's sticker: the typed ID is on the other bag, so both change together.
        const ok = await resolve({ recordId: nine.id, action: 'SWAP_IDS', partnerRecordId: eight.id, newId: site(8).toLowerCase() + '-t', reason: 'Bag photos checked' });
        expect(ok.status).toBe(200);
        expect((await prisma.sample.findUnique({ where: { id: nine.sampleId } })).originalId).toBe(site(8) + '-T');
        expect((await prisma.sample.findUnique({ where: { id: eight.sampleId } })).originalId).toBe(site(9) + '-T');
        // Put them back for the other tests.
        const back = (await fieldCheck()).rows.find(r => r.sampleId === nine.sampleId);
        expect((await resolve({ recordId: back.id, action: 'SWAP_IDS', partnerRecordId: eight.id, newId: site(9) + '-T', reason: 'Undo the test swap' })).status).toBe(200);
    });

    test('"Correct the site ID" changes the site of every record of the submission, and refuses no-op, bad or accepted ones', async () => {
        const rows = (await fieldCheck()).rows.filter(r => r.siteId === site(44));
        expect(rows).toHaveLength(2);
        expect(rows.every(r => r.idFlags.includes('ID_SITE_MISMATCH'))).toBe(true);
        const top = rows.find(r => r.depth === 'D1');
        expect((await resolve({ recordId: top.id, action: 'CORRECT_SITE', newSiteId: site(44).toLowerCase(), reason: 'Same' })).body.code).toBe('SITE_ID_UNCHANGED');
        expect((await resolve({ recordId: top.id, action: 'CORRECT_SITE', newSiteId: '!bad', reason: 'Bad' })).body.code).toBe('SITE_ID_INVALID');
        expect((await resolve({ recordId: top.id, action: 'CORRECT_SITE', reason: 'Missing' })).body.code).toBe('SITE_ID_INVALID');

        const res = await resolve({ recordId: top.id, action: 'CORRECT_SITE', newSiteId: site(4), reason: 'Site typed wrong in Kobo' });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ action: 'CORRECT_SITE', newSiteId: site(4) });
        expect(res.body.records).toHaveLength(2);
        for (const id of [site(4) + '-T', site(4) + '-S']) {
            const sample = await sampleOf(id);
            const meta = JSON.parse(sample.metadata);
            expect(meta.site_id).toBe(site(4));
            expect(meta.fieldSiteCorrections).toEqual([expect.objectContaining({ from: site(44), to: site(4), reason: 'Site typed wrong in Kobo' })]);
            expect(JSON.parse(sample.fieldMetadata).site_id).toMatchObject({ value: site(4), source: 'MANUAL_EDIT', lastUpdatedBy: reception.username });
            expect(JSON.parse(sample.history).pop().note).toContain(`Site ID corrected from ${site(44)} to ${site(4)}`);
        }
        const audits = await prisma.auditLog.findMany({ where: { action: 'KOBO_FIELD_RECORD_RESOLVED', entityId: { in: [(await sampleOf(site(4) + '-T')).id, (await sampleOf(site(4) + '-S')).id] } } });
        expect(audits.map(a => JSON.parse(a.details)).map(d => [d.action, d.fromSite, d.toSite])).toEqual([
            ['CORRECT_SITE', site(44), site(4)], ['CORRECT_SITE', site(44), site(4)]]);
        const after = (await fieldCheck()).rows.filter(r => r.siteId === site(4));
        expect(after.every(r => r.idFlags.length === 0 && !r.needsChecking)).toBe(true);
        const csv = await request(app).get('/api/kobo/field-check/corrections.csv').query({ projectCode: project.code }).set('Authorization', token(reception));
        expect(csv.text).toContain(`,CORRECT_SITE,,${site(4)},`);

        const accepted = (await fieldCheck()).rows.find(r => r.siteId === site(100));
        const locked = await resolve({ recordId: accepted.id, action: 'CORRECT_SITE', newSiteId: site(10), reason: 'Too late' });
        expect([locked.status, locked.body.code]).toEqual([409, 'FIELD_SITE_LOCKED']);
    });

    test('reception releases the hold the Kobo sync raised once it fixes the record, but no other hold', async () => {
        const host = await sampleOf(site(5) + '-T');
        const hidden = (await fieldCheck()).rows.find(r => r.hidden && r.siteId === site(7));
        expect(hidden).toBeTruthy();
        const koboHold = await prisma.sampleHold.findFirst({ where: { sampleId: host.id, compatMarker: 'KOBO_PROVENANCE', resolvedAt: null } });
        // Outside Check Kobo records, reception still cannot resolve a hold.
        await expect(prisma.$transaction(tx => holds.resolveHold(tx, { sampleId: host.id, holdId: koboHold.id, reason: 'Direct', actor: reception })))
            .rejects.toMatchObject({ code: 'HOLD_RESOLVE_FORBIDDEN' });

        const res = await resolve({ recordId: hidden.id, action: 'CORRECT_ID', newId: site(7) + '-T', reason: 'Bag photo shows the site 7 sticker' });
        expect(res.status).toBe(200);
        const released = await prisma.sampleHold.findUnique({ where: { id: koboHold.id } });
        expect(released.resolvedAt).not.toBeNull();
        expect(released.resolvedBy).toBe(reception.username);
        expect(await sampleOf(site(7) + '-T')).toMatchObject({ status: 'EXPECTED' });

        // Any other hold still needs a manager, even through the Kobo check path.
        const other = await prisma.$transaction(tx => holds.raiseHold(tx, { sampleId: host.id, type: 'CUSTODY', reason: 'Seal broken', actor: reception }));
        await expect(prisma.$transaction(tx => holds.resolveHold(tx, { sampleId: host.id, holdId: other.id, reason: 'Kobo fix', actor: reception, viaKoboFieldCheck: true })))
            .rejects.toMatchObject({ code: 'HOLD_RESOLVE_FORBIDDEN' });
        const byManager = await prisma.$transaction(tx => holds.resolveHold(tx, { sampleId: host.id, holdId: other.id, reason: 'Seal checked', actor: manager }));
        expect(byManager.resolvedAt).not.toBeNull();
    });

    test('"Kobo corrections need a lab manager": reception is refused, a manager can fix the record', async () => {
        await prisma.project.update({ where: { id: project.id }, data: { policyConfig: rules({ correctionsNeedApproval: true }) } });
        try {
            const row = (await fieldCheck()).rows.find(r => r.siteId === site(100));
            const refused = await resolve({ recordId: row.id, action: 'CONFIRM', reason: 'Agreed exception' });
            expect([refused.status, refused.body.code]).toEqual([403, 'FIELD_RECORD_APPROVAL_REQUIRED']);
            const done = await resolveAs(manager, { recordId: row.id, action: 'CONFIRM', reason: 'Agreed exception' });
            expect(done.status).toBe(200);
        } finally {
            await prisma.project.update({ where: { id: project.id }, data: { policyConfig: rules() } });
        }
    });

    test('a fix clears the Samples list cache at once', async () => {
        const ids = await check.sampleIdsNeedingCheck(prisma);
        expect(ids).not.toContain((await sampleOf(site(4) + '-T')).id);
        expect(ids).not.toContain((await sampleOf(site(2) + '-T')).id);
    });
});
