// Simple mode, part 2: the shared workbench. The manager passes work, any analyst
// takes it, and taking it locks it to that analyst through the existing assignment rules.
const request = require('supertest'), jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const app = require('../../app'), prisma = require('../../prisma');
const { JWT_SECRET } = require('../../config/auth');
const policy = require('../../services/policyService');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');

const token = user => `Bearer ${jwt.sign({ id: user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' })}`;
const call = (who, method, path, body) => {
    const sent = request(app)[method](path).set('Authorization', token(who));
    return body === undefined ? sent : sent.send(body);
};

async function person(labId, role) {
    const id = randomUUID();
    return prisma.user.create({ data: { id, username: `sw-${id}`, name: `Person ${id.slice(0, 4)}`, email: `${id}@example.test`, password: 'fixture', role, labId, isActive: true, mustChangePassword: false } });
}
async function lab({ simple = true } = {}) {
    const labId = `SW-${randomUUID()}`;
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'Shared workbench fixture lab', country: 'TEST', timezone: 'Africa/Tunis' } });
    const manager = await person(labId, 'LAB_MANAGER');
    if (simple) await policy.change(manager, labId, { changes: [{ key: 'workflow.mode', value: 'SIMPLE' }], reason: 'Fixture: simple version' });
    return { labId, manager, anna: await person(labId, 'LAB_TECHNICIAN'), ben: await person(labId, 'LAB_TECHNICIAN'), auditor: await person(labId, 'AUDIT_USER') };
}
async function work(labId, { status = 'ACCEPTED', analysis = 'PH_H2O' } = {}) {
    const sampleId = `sw-${randomUUID()}`, id = `swi-${randomUUID()}`;
    await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: labId, country: 'TEST', status, requiredAnalyses: JSON.stringify([analysis]) } });
    await createWorkItemFixture(prisma, { data: { id, sampleId, assignedLab: labId, analysis, status: 'NOT_ASSIGNED' } });
    return { id, sampleId };
}
const item = id => prisma.workItem.findUnique({ where: { id } });
const ids = rows => rows.map(row => row.id);

describe('simple mode: shared workbench', () => {
    afterAll(async () => { await prisma.$disconnect(); });

    test('work waits with the manager until it is passed, then every analyst sees it as open', async () => {
        const f = await lab(), w = await work(f.labId);
        const before = (await call(f.manager, 'get', '/api/work/shared')).body;
        expect(before).toMatchObject({ canPass: true, canTake: false });
        expect(ids(before.waiting)).toContain(w.id);
        expect(ids(before.open)).not.toContain(w.id);
        // An analyst does not see work the manager has not passed, and cannot take it.
        const hidden = (await call(f.anna, 'get', '/api/work/shared')).body;
        expect(hidden).toMatchObject({ canPass: false, canTake: true, waiting: [] });
        expect(ids(hidden.open)).not.toContain(w.id);
        const early = await call(f.anna, 'post', `/api/work/${w.id}/take`, {});
        expect([early.status, early.body.code]).toEqual([409, 'WORK_NOT_PASSED']);

        const passed = await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] });
        expect(passed.status).toBe(200);
        expect(passed.body).toEqual({ passed: [w.id], errors: [] });
        const stored = await item(w.id);
        expect(stored).toMatchObject({ status: 'NOT_ASSIGNED', assignedTo: null, assignedBy: f.manager.username });
        for (const who of [f.anna, f.ben]) {
            const seen = (await call(who, 'get', '/api/work/shared')).body;
            expect(seen.open.find(row => row.id === w.id)).toMatchObject({ sampleId: w.sampleId, analysis: 'PH_H2O', takenBy: null, passedBy: f.manager.username });
        }
        // Passing twice changes nothing.
        expect((await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] })).body).toEqual({ passed: [w.id], errors: [] });
        expect((await item(w.id)).version).toBe(stored.version);
        const audit = await prisma.auditLog.findMany({ where: { entity: 'WORKITEM', entityId: w.id, action: 'WORKITEM_PASSED_TO_WORKBENCH' } });
        expect(audit).toHaveLength(1);
        expect(audit[0].performedBy).toBe(f.manager.username);
    });

    test('taking work locks it: the colleague is refused, sees who holds it, and cannot work on it', async () => {
        const f = await lab(), w = await work(f.labId);
        await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] });
        const taken = await call(f.anna, 'post', `/api/work/${w.id}/take`, {});
        expect(taken.status).toBe(200);
        expect(taken.body).toEqual({ success: true, id: w.id, status: 'ASSIGNED', takenBy: f.anna.username });
        expect(await item(w.id)).toMatchObject({ status: 'ASSIGNED', assignedTo: f.anna.username, assignedBy: f.manager.username });

        const second = await call(f.ben, 'post', `/api/work/${w.id}/take`, {});
        expect([second.status, second.body.code, second.body.takenBy]).toEqual([409, 'WORK_ALREADY_TAKEN', f.anna.username]);
        expect((await item(w.id)).assignedTo).toBe(f.anna.username);
        // The existing ownership rule is the lock: the colleague cannot start or report it.
        const start = await call(f.ben, 'post', `/api/work/${w.id}/start`, {});
        expect([start.status, start.body.code]).toEqual([403, 'NOT_ASSIGNED']);

        const forAnna = (await call(f.anna, 'get', '/api/work/shared')).body, forBen = (await call(f.ben, 'get', '/api/work/shared')).body;
        expect(ids(forAnna.mine)).toContain(w.id);
        expect(ids(forAnna.open)).not.toContain(w.id);
        expect(forBen.taken.find(row => row.id === w.id)).toMatchObject({ takenBy: f.anna.username, takenByName: f.anna.name });
        expect(ids(forBen.mine)).not.toContain(w.id);
        // Taking what you already hold is harmless.
        expect((await call(f.anna, 'post', `/api/work/${w.id}/take`, {})).status).toBe(200);
        const audit = await prisma.auditLog.findMany({ where: { entity: 'WORKITEM', entityId: w.id, action: 'WORKITEM_TAKEN_FROM_WORKBENCH' } });
        expect(audit).toHaveLength(1);
        expect(audit[0].performedBy).toBe(f.anna.username);
    });

    test('two analysts pressing at the same moment: exactly one gets the work', async () => {
        const f = await lab(), w = await work(f.labId);
        await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] });
        const results = await Promise.all([call(f.anna, 'post', `/api/work/${w.id}/take`, {}), call(f.ben, 'post', `/api/work/${w.id}/take`, {})]);
        expect(results.map(res => res.status).sort()).toEqual([200, 409]);
        const winner = results.find(res => res.status === 200).body.takenBy;
        expect([f.anna.username, f.ben.username]).toContain(winner);
        expect((await item(w.id)).assignedTo).toBe(winner);
        expect(await prisma.auditLog.count({ where: { entity: 'WORKITEM', entityId: w.id, action: 'WORKITEM_TAKEN_FROM_WORKBENCH' } })).toBe(1);
    });

    test('work not started can go back; started work stays with its analyst', async () => {
        const f = await lab(), w = await work(f.labId);
        await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] });
        await call(f.anna, 'post', `/api/work/${w.id}/take`, {});
        // A colleague cannot put somebody else's work back.
        const meddle = await call(f.ben, 'post', `/api/work/${w.id}/put-back`, {});
        expect([meddle.status, meddle.body.code]).toEqual([403, 'WORK_HELD_BY_COLLEAGUE']);
        const back = await call(f.anna, 'post', `/api/work/${w.id}/put-back`, {});
        expect(back.status).toBe(200);
        expect(await item(w.id)).toMatchObject({ status: 'NOT_ASSIGNED', assignedTo: null, assignedBy: f.manager.username });
        // It is open again without the manager passing it a second time, and the colleague can take it.
        expect(ids((await call(f.ben, 'get', '/api/work/shared')).body.open)).toContain(w.id);
        expect((await call(f.ben, 'post', `/api/work/${w.id}/take`, {})).status).toBe(200);
        // The manager releasing somebody's work says why.
        const silent = await call(f.manager, 'post', `/api/work/${w.id}/put-back`, {});
        expect([silent.status, silent.body.code]).toEqual([400, 'TRANSITION_REASON_REQUIRED']);
        expect((await call(f.manager, 'post', `/api/work/${w.id}/put-back`, { reason: 'Ben is away this week' })).status).toBe(200);
        expect((await item(w.id)).assignedTo).toBeNull();

        const started = await work(f.labId);
        await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [started.id] });
        await call(f.anna, 'post', `/api/work/${started.id}/take`, {});
        // The analyst starts the work the ordinary way.
        expect((await call(f.anna, 'put', `/api/work/${started.id}/status`, { status: 'IN_PROGRESS' })).status).toBe(200);
        expect((await item(started.id)).status).toBe('IN_PROGRESS');
        const refused = await call(f.anna, 'post', `/api/work/${started.id}/put-back`, {});
        expect([refused.status, refused.body.code]).toEqual([409, 'WORK_ALREADY_STARTED']);
        expect((await item(started.id)).assignedTo).toBe(f.anna.username);
    });

    test('only the manager passes, only analysts take, and the auditor does neither', async () => {
        const f = await lab(), w = await work(f.labId);
        for (const who of [f.anna, f.auditor]) expect((await call(who, 'post', '/api/work/shared/pass', { workItemIds: [w.id] })).status).toBe(403);
        expect((await item(w.id)).assignedBy).toBeNull();
        await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] });
        const byManager = await call(f.manager, 'post', `/api/work/${w.id}/take`, {});
        expect([byManager.status, byManager.body.code]).toEqual([403, 'SHARED_WORKBENCH_TAKE_FORBIDDEN']);
        expect((await call(f.auditor, 'post', `/api/work/${w.id}/take`, {})).status).toBe(403);
        expect((await call(f.auditor, 'get', '/api/work/shared')).status).toBe(403);
        expect((await item(w.id)).assignedTo).toBeNull();
        expect((await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [] })).status).toBe(400);
    });

    test('work of a sample that is not accepted yet cannot be passed; the rest of the request still goes', async () => {
        const f = await lab(), ready = await work(f.labId), early = await work(f.labId, { status: 'RECEIVED' });
        const res = await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [early.id, ready.id, 'no-such-item'] });
        expect(res.status).toBe(200);
        expect(res.body.passed).toEqual([ready.id]);
        expect(res.body.errors.map(row => [row.id, row.code])).toEqual([[early.id, 'SAMPLE_NOT_ASSIGNABLE'], ['no-such-item', 'WORK_ITEM_NOT_FOUND']]);
        expect((await item(early.id)).assignedBy).toBeNull();
    });

    test('Wave 1 #11: other analyses stay on the workbench after the first one of the sample is submitted', async () => {
        const f = await lab(), w = await work(f.labId, { status: 'SUBMITTED_PARTIAL' });
        // A partly submitted sample has its preparation behind it.
        await prisma.sample.update({ where: { id: w.sampleId }, data: { dryingStatus: 'DONE', preparationStatus: 'DONE' } });
        // Before: the manager saw nothing of a partly submitted sample and could not pass its work.
        expect(ids((await call(f.manager, 'get', '/api/work/shared')).body.waiting)).toContain(w.id);
        expect((await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] })).body).toEqual({ passed: [w.id], errors: [] });
        expect(ids((await call(f.anna, 'get', '/api/work/shared')).body.open)).toContain(w.id);
        const taken = await call(f.anna, 'post', `/api/work/${w.id}/take`, {});
        expect([taken.status, taken.body.status]).toEqual([200, 'ASSIGNED']);
        expect(ids((await call(f.anna, 'get', '/api/work/shared')).body.mine)).toContain(w.id);
    });

    test('another laboratory\'s work is answered like work that does not exist', async () => {
        const a = await lab(), b = await lab(), w = await work(a.labId);
        await call(a.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] });
        const before = await item(w.id);
        const foreignPass = await call(b.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] });
        expect(foreignPass.body).toEqual({ passed: [], errors: [{ id: w.id, code: 'WORK_ITEM_NOT_FOUND', error: 'Work item not found.' }] });
        for (const path of ['take', 'put-back']) {
            const res = await call(b.anna, 'post', `/api/work/${w.id}/${path}`, {});
            expect([res.status, res.body.code]).toEqual([404, 'WORK_ITEM_NOT_FOUND']);
        }
        const view = await call(b.anna, 'get', '/api/work/shared');
        expect(JSON.stringify(view.body)).not.toContain(w.id);
        expect(JSON.stringify(view.body)).not.toContain(w.sampleId);
        expect(await item(w.id)).toEqual(before);
    });

    test('a laboratory on the full version has no shared workbench and keeps manager assignment', async () => {
        const f = await lab({ simple: false }), w = await work(f.labId);
        for (const [who, method, path, body] of [[f.manager, 'get', '/api/work/shared'], [f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] }],
            [f.anna, 'post', `/api/work/${w.id}/take`, {}], [f.anna, 'post', `/api/work/${w.id}/put-back`, {}]]) {
            const res = await call(who, method, path, body);
            expect([res.status, res.body.code]).toEqual([409, 'SIMPLE_MODE_REQUIRED']);
        }
        expect(await item(w.id)).toMatchObject({ status: 'NOT_ASSIGNED', assignedTo: null, assignedBy: null });
        const assigned = await call(f.manager, 'post', '/api/work/assign', { workItemIds: [w.id], assignee: f.anna.username });
        expect(assigned.status).toBe(200);
        expect((await item(w.id)).assignedTo).toBe(f.anna.username);
    });

    test('on the simple version the manager can still give work to a named analyst', async () => {
        const f = await lab(), w = await work(f.labId);
        const assigned = await call(f.manager, 'post', '/api/work/assign', { workItemIds: [w.id], assignee: f.ben.username });
        expect(assigned.status).toBe(200);
        const seen = (await call(f.anna, 'get', '/api/work/shared')).body;
        expect(seen.taken.find(row => row.id === w.id)).toMatchObject({ takenBy: f.ben.username });
        expect((await call(f.anna, 'post', `/api/work/${w.id}/take`, {})).body.code).toBe('WORK_ALREADY_TAKEN');
    });
});

describe('simple mode: drying and grinding are not recorded', () => {
    const gates = require('../../services/gateEvidenceService');
    const sampleOf = id => prisma.sample.findUnique({ where: { id } });
    async function withPreparation(labId) {
        const w = await work(labId), prep = {};
        for (const step of ['DRYING', 'PREPARATION']) {
            prep[step] = `swp-${randomUUID()}`;
            await createWorkItemFixture(prisma, { data: { id: prep[step], sampleId: w.sampleId, assignedLab: labId, analysis: step, status: 'NOT_ASSIGNED' } });
        }
        return { ...w, prep };
    }

    test('passing work closes the preparation steps, so the analyst can start at once', async () => {
        const f = await lab(), w = await withPreparation(f.labId);
        const before = (await call(f.manager, 'get', '/api/work/shared')).body;
        expect(ids(before.waiting)).toEqual(expect.arrayContaining([w.id]));
        expect(ids(before.waiting)).not.toContain(w.prep.DRYING);
        expect(ids(before.waiting)).not.toContain(w.prep.PREPARATION);
        expect((await gates.loadGateEvidence(prisma, await sampleOf(w.sampleId))).satisfied).toBe(false);

        expect((await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] })).body).toEqual({ passed: [w.id], errors: [] });
        const sample = await sampleOf(w.sampleId);
        expect(sample).toMatchObject({ dryingStatus: 'DONE', preparationStatus: 'DONE', status: 'PROCESSING' });
        expect((await gates.loadGateEvidence(prisma, sample)).satisfied).toBe(true);
        for (const step of ['DRYING', 'PREPARATION']) {
            expect(await item(w.prep[step])).toMatchObject({ status: 'WAIVED', reviewedBy: f.manager.username });
            const audit = await prisma.auditLog.findMany({ where: { entity: 'WORKITEM', entityId: w.prep[step], action: 'PREPARATION_SKIPPED_SIMPLE_VERSION' } });
            expect(audit).toHaveLength(1);
            expect(audit[0].performedBy).toBe(f.manager.username);
        }
        expect((await call(f.anna, 'post', `/api/work/${w.id}/take`, {})).status).toBe(200);
        const started = await call(f.anna, 'put', `/api/work/${w.id}/status`, { status: 'IN_PROGRESS' });
        expect([started.status, started.body.code]).toEqual([200, undefined]);
        // Passing again changes nothing more.
        const version = (await item(w.prep.DRYING)).version;
        await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] });
        expect((await item(w.prep.DRYING)).version).toBe(version);
    });

    test('work the manager gives to a named analyst also starts without preparation steps', async () => {
        const f = await lab(), w = await withPreparation(f.labId);
        expect((await call(f.manager, 'post', '/api/work/assign', { workItemIds: [w.id], assignee: f.ben.username })).status).toBe(200);
        expect(await sampleOf(w.sampleId)).toMatchObject({ dryingStatus: 'DONE', preparationStatus: 'DONE' });
        expect((await call(f.ben, 'put', `/api/work/${w.id}/status`, { status: 'IN_PROGRESS' })).status).toBe(200);
    });

    test('preparation that somebody already recorded is left as it is', async () => {
        const f = await lab(), w = await work(f.labId);
        const drying = `swp-${randomUUID()}`;
        await createWorkItemFixture(prisma, { data: { id: drying, sampleId: w.sampleId, assignedLab: f.labId, analysis: 'DRYING', status: 'AWAITING_VERIFICATION' } });
        expect((await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [w.id] })).body.passed).toEqual([w.id]);
        expect((await item(drying)).status).toBe('AWAITING_VERIFICATION');
        expect((await sampleOf(w.sampleId)).dryingStatus).not.toBe('DONE');
        expect((await sampleOf(w.sampleId)).preparationStatus).not.toBe('DONE');
    });

    test('a laboratory on the full version keeps its preparation steps', async () => {
        const f = await lab({ simple: false }), w = await withPreparation(f.labId);
        await call(f.manager, 'post', '/api/work/assign', { workItemIds: [w.id], assignee: f.anna.username });
        expect(await item(w.prep.DRYING)).toMatchObject({ status: 'NOT_ASSIGNED' });
        expect((await sampleOf(w.sampleId)).dryingStatus).not.toBe('DONE');
        const started = await call(f.anna, 'put', `/api/work/${w.id}/status`, { status: 'IN_PROGRESS' });
        expect([started.status, started.body.code]).toEqual([412, 'PREPARATION_PREREQUISITE_BLOCKED']);
    });
});

describe('simple mode: the shared workbench screen', () => {
    const fs = require('fs'), path = require('path');
    const client = file => fs.readFileSync(path.join(__dirname, '../../../client/src', file), 'utf8');
    const page = client('pages/SharedWorkbench.jsx');

    test('the screen uses the four shared workbench routes and keeps nothing in the browser', () => {
        for (const call of ["axios.get('/api/work/shared')", "axios.post('/api/work/shared/pass'", '/take`)', '/put-back`, { reason }']) expect(page).toContain(call);
        expect(page).not.toMatch(/localStorage|sessionStorage/);
        expect(client('App.jsx')).toContain('<Route path="/shared-workbench" element={<RequireAuth><SharedWorkbench /></RequireAuth>} />');
    });

    test('every sentence on the screen exists in all five languages, with the same placeholders', () => {
        const keys = new Set(['nav.sharedWorkbench']);
        for (const match of page.matchAll(/'(sharedWorkbench\.[A-Za-z0-9_.]+)'/g)) keys.add(match[1]);
        expect(keys.size).toBeGreaterThan(40);
        const at = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);
        const holes = text => (text.match(/\{[a-z]+\}/g) || []).sort();
        const english = JSON.parse(client('translations/en.json'));
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const tree = JSON.parse(client(`translations/${locale}.json`));
            for (const key of keys) {
                expect([locale, key, typeof at(tree, key)]).toEqual([locale, key, 'string']);
                expect([locale, key, holes(at(tree, key))]).toEqual([locale, key, holes(at(english, key))]);
            }
            if (locale !== 'en') expect(at(tree, 'sharedWorkbench.leadAnalyst')).not.toBe(at(english, 'sharedWorkbench.leadAnalyst'));
        }
    });
});
