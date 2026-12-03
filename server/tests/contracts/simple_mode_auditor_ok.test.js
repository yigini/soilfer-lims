// Simple mode, part 2b: the auditor's OK. On the simple version a report can only be
// made after the auditor said yes to the sample's current approval.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { getAuthToken, ensureTestLab } = require('../setup');
const policyService = require('../../services/policyService');
const { createExecutionResultFixture } = require('../helpers/workAttemptFixtures');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');
const { setFixtureQcRequirement } = require('../helpers/qcPolicyFixture');

const id = prefix => `${prefix}-${crypto.randomUUID()}`;
const SIMPLE = 'LAB-SIMPLE-AOK', OTHER = 'LAB-SIMPLE-AOK-B', FULL = 'LAB-FULL-AOK';

describe('simple mode: the auditor\'s OK', () => {
    const tokens = {};
    const call = (token, method, path, body) => {
        const sent = request(app)[method](path).set('Authorization', `Bearer ${token}`);
        return body === undefined ? sent : sent.send(body);
    };
    async function people(labId, simple) {
        await ensureTestLab(labId, 'GTM');
        const set = {};
        for (const role of ['LAB_MANAGER', 'AUDIT_USER', 'LAB_TECHNICIAN']) set[role] = await getAuthToken(role, labId);
        if (simple) {
            const manager = await prisma.user.findUnique({ where: { username: jwt.decode(set.LAB_MANAGER).username } });
            if (await policyService.get(labId, 'workflow.mode') !== 'SIMPLE') {
                await policyService.change(manager, labId, { changes: [{ key: 'workflow.mode', value: 'SIMPLE' }], reason: 'Fixture: simple version' });
            }
        }
        tokens[labId] = set;
    }
    // An approved sample with one reviewed pH result: everything a report needs.
    async function approved(labId, { status = 'APPROVED' } = {}) {
        const token = tokens[labId].LAB_MANAGER;
        const sampleId = id('SMP-AOK'), workItemId = id('WI-AOK');
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: labId, status,
            receptionDate: new Date(), dryingStatus: 'DONE', preparationStatus: 'DONE',
            ...(status === 'APPROVED' && { approvedBy: jwt.decode(token).username, approvedAt: new Date() }) } });
        const item = await createWorkItemFixture(prisma, { data: { id: workItemId, sampleId, analysis: 'PH_H2O', methodologyId: 'GLOSOLAN_PH_H2O', status: 'ACCEPTED', result: '7.2', assignedLab: labId } });
        await prisma.$transaction(tx => tx.sampleOrderRevision.create({ data: { id: id('ORDER-AOK'), sampleId, version: 1, status: 'ACTIVE',
            reason: 'Retained publication measurement order context',
            lines: { create: { id: id('LINE-AOK'), analysis: 'PH_H2O', workItemId: null, isRequired: true, status: 'ACTIVE' } } } }));
        await createExecutionResultFixture(prisma, { attemptStatus: 'ACCEPTED', data: { id: id('RES-AOK'), sampleId, param: 'PH_H2O', value: '7.2',
            numericValue: 7.2, isCurrent: true, isValid: true, flags: '[]' } });
        await setFixtureQcRequirement(prisma, token, labId, 'NOT_REQUIRED');
        await require('../helpers/reportedSelectionFixture').selectReviewedFixtureItem(prisma, item.id, token);
        return sampleId;
    }
    const generate = (labId, sampleId) => call(tokens[labId].LAB_MANAGER, 'post', `/api/reports/generate/${sampleId}`, {});
    const decide = (labId, role, body) => call(tokens[labId][role], 'post', '/api/auditor/release', body);
    const view = (labId, role) => call(tokens[labId][role], 'get', '/api/auditor/release');
    const ids = rows => rows.map(row => row.sampleId);

    beforeAll(async () => { await people(SIMPLE, true); await people(OTHER, true); await people(FULL, false); });
    afterAll(async () => { await prisma.$disconnect(); });

    test('no report before the auditor says yes; after a yes the manager makes it', async () => {
        const sampleId = await approved(SIMPLE);
        const early = await generate(SIMPLE, sampleId);
        expect([early.status, early.body.code]).toEqual([409, 'AUDITOR_OK_REQUIRED']);
        expect(await prisma.report.count({ where: { sampleId } })).toBe(0);

        const waiting = (await view(SIMPLE, 'AUDIT_USER')).body;
        expect(waiting.canDecide).toBe(true);
        expect(ids(waiting.waiting)).toContain(sampleId);
        expect((await view(SIMPLE, 'LAB_MANAGER')).body.canDecide).toBe(false);

        const before = await prisma.sample.findUnique({ where: { id: sampleId } });
        const yes = await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [sampleId], decision: 'OK' });
        expect(yes.body).toEqual({ decision: 'OK', decided: [sampleId], errors: [] });
        // The auditor changes no sample: the answer is one audit entry.
        expect(await prisma.sample.findUnique({ where: { id: sampleId } })).toEqual(before);
        const log = await prisma.auditLog.findMany({ where: { sampleId, action: { in: ['AUDITOR_OK', 'AUDITOR_NO'] } } });
        expect(log).toHaveLength(1);
        expect(log[0]).toMatchObject({ action: 'AUDITOR_OK', performedBy: jwt.decode(tokens[SIMPLE].AUDIT_USER).username, labId: SIMPLE });
        // Saying yes twice writes nothing more.
        await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [sampleId], decision: 'OK' });
        expect(await prisma.auditLog.count({ where: { sampleId, action: 'AUDITOR_OK' } })).toBe(1);
        expect(ids((await view(SIMPLE, 'LAB_MANAGER')).body.ready)).toContain(sampleId);

        const made = await generate(SIMPLE, sampleId);
        expect(made.status).toBe(200);
        expect(await prisma.report.count({ where: { sampleId, status: 'PUBLISHED' } })).toBe(1);
    });

    test('a no needs one sample and a reason, blocks the report, and the manager sees why', async () => {
        const sampleId = await approved(SIMPLE), second = await approved(SIMPLE);
        expect((await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [sampleId], decision: 'NO' })).body.code).toBe('AUDITOR_REASON_REQUIRED');
        expect((await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [sampleId, second], decision: 'NO', reason: 'pH looks wrong' })).body.code).toBe('AUDITOR_NO_ONE_SAMPLE');
        expect((await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [sampleId], decision: 'MAYBE' })).body.code).toBe('AUDITOR_DECISION_INVALID');
        const no = await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [sampleId], decision: 'NO', reason: 'pH does not match the reference sample' });
        expect(no.body.decided).toEqual([sampleId]);
        const blocked = await generate(SIMPLE, sampleId);
        expect([blocked.status, blocked.body.code]).toEqual([409, 'AUDITOR_SAID_NO']);
        const seen = (await view(SIMPLE, 'LAB_MANAGER')).body.refused.find(row => row.sampleId === sampleId);
        expect(seen).toMatchObject({ decision: 'NO', reason: 'pH does not match the reference sample', decidedBy: jwt.decode(tokens[SIMPLE].AUDIT_USER).username });
        // The auditor can change the answer once the manager has followed up.
        await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [sampleId, second], decision: 'OK' });
        expect((await generate(SIMPLE, sampleId)).status).toBe(200);
        expect((await generate(SIMPLE, second)).status).toBe(200);
    });

    test('a yes counts only for the approval it was given for', async () => {
        const sampleId = await approved(SIMPLE);
        await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [sampleId], decision: 'OK' });
        // The sample is approved again later (after a correction): the old yes is history.
        await prisma.sample.update({ where: { id: sampleId }, data: { approvedAt: new Date(Date.now() + 60000) } });
        const again = (await view(SIMPLE, 'AUDIT_USER')).body;
        expect(ids(again.waiting)).toContain(sampleId);
        expect(ids(again.ready)).not.toContain(sampleId);
        const { assertReleased } = require('../../services/auditorReleaseService');
        await expect(assertReleased(prisma, await prisma.sample.findUnique({ where: { id: sampleId } }))).rejects.toMatchObject({ code: 'AUDITOR_OK_REQUIRED' });
    });

    test('only the auditor answers, and only for approved samples', async () => {
        const sampleId = await approved(SIMPLE), open = await approved(SIMPLE, { status: 'PROCESSING' });
        for (const role of ['LAB_MANAGER', 'LAB_TECHNICIAN']) {
            const res = await decide(SIMPLE, role, { sampleIds: [sampleId], decision: 'OK' });
            expect([res.status, res.body.code]).toEqual([403, 'AUDITOR_ONLY']);
        }
        expect((await view(SIMPLE, 'LAB_TECHNICIAN')).body.code).toBe('AUDITOR_VIEW_FORBIDDEN');
        const mixed = await decide(SIMPLE, 'AUDIT_USER', { sampleIds: [open, sampleId], decision: 'OK' });
        expect(mixed.body.decided).toEqual([sampleId]);
        expect(mixed.body.errors).toEqual([expect.objectContaining({ id: open, code: 'SAMPLE_NOT_APPROVED' })]);
        expect(await prisma.auditLog.count({ where: { sampleId: open, action: 'AUDITOR_OK' } })).toBe(0);
    });

    test('another laboratory\'s sample is answered like one that does not exist', async () => {
        const sampleId = await approved(SIMPLE);
        const foreign = await decide(OTHER, 'AUDIT_USER', { sampleIds: [sampleId], decision: 'OK' });
        expect(foreign.body).toEqual({ decision: 'OK', decided: [], errors: [{ id: sampleId, code: 'SAMPLE_NOT_FOUND', error: 'Sample not found.' }] });
        expect(JSON.stringify((await view(OTHER, 'AUDIT_USER')).body)).not.toContain(sampleId);
        expect(await prisma.auditLog.count({ where: { sampleId, action: { in: ['AUDITOR_OK', 'AUDITOR_NO'] } } })).toBe(0);
        expect((await generate(SIMPLE, sampleId)).body.code).toBe('AUDITOR_OK_REQUIRED');
    });

    test('a laboratory on the full version has no auditor step and reports as before', async () => {
        const sampleId = await approved(FULL);
        for (const res of [await view(FULL, 'AUDIT_USER'), await decide(FULL, 'AUDIT_USER', { sampleIds: [sampleId], decision: 'OK' })]) {
            expect([res.status, res.body.code]).toEqual([409, 'SIMPLE_MODE_REQUIRED']);
        }
        expect((await generate(FULL, sampleId)).status).toBe(200);
    });
});

describe('simple mode: the auditor\'s OK screen', () => {
    const fs = require('fs'), path = require('path');
    const client = file => fs.readFileSync(path.join(__dirname, '../../../client/src', file), 'utf8');
    const page = client('pages/AuditorOk.jsx');

    test('the screen uses the auditor routes and keeps nothing in the browser', () => {
        expect(page).toContain("axios.get('/api/auditor/release')");
        expect(page).toContain("axios.post('/api/auditor/release'");
        expect(page).not.toMatch(/localStorage|sessionStorage/);
        expect(client('App.jsx')).toContain('<Route path="/auditor-ok" element={<RequireAuth><AuditorOk /></RequireAuth>} />');
    });

    test('every sentence on the screen exists in all five languages, with the same placeholders', () => {
        const keys = new Set(['nav.auditorOk']);
        for (const match of page.matchAll(/'(auditorOk\.[A-Za-z0-9_.]+)'/g)) keys.add(match[1]);
        expect(keys.size).toBeGreaterThan(35);
        const at = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);
        const holes = text => (text.match(/\{[a-z]+\}/g) || []).sort();
        const english = JSON.parse(client('translations/en.json'));
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const tree = JSON.parse(client(`translations/${locale}.json`));
            for (const key of keys) {
                expect([locale, key, typeof at(tree, key)]).toEqual([locale, key, 'string']);
                expect([locale, key, holes(at(tree, key))]).toEqual([locale, key, holes(at(english, key))]);
            }
            if (locale !== 'en') expect(at(tree, 'auditorOk.leadAuditor')).not.toBe(at(english, 'auditorOk.leadAuditor'));
        }
    });
});
