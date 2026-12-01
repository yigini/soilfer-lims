// First run of a new installation, and setup done for a laboratory by a
// platform administrator: who may do what, and where each save lands.
const request = require('supertest'), jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const app = require('../../app'), prisma = require('../../prisma');
const { JWT_SECRET } = require('../../config/auth');
const readiness = require('../../services/labReadinessService');
const { firstRunState } = require('../../services/firstRunService');

const token = user => `Bearer ${jwt.sign({ id: user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' })}`;
const find = (result, code) => result.steps.flatMap(step => step.checks).find(row => row.code === code);

async function user(labId, role, extra = {}) {
    const id = randomUUID();
    return prisma.user.create({ data: { id, username: `fr-${id}`, email: `${id}@example.test`, password: 'fixture',
        role, labId, isActive: true, mustChangePassword: false, ...extra } });
}

// A lab that has answered everything that blocks a first sample.
async function readyLab(extra = {}) {
    const labId = randomUUID(), analysis = `fr-${randomUUID()}`;
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'Laboratoire de Tunis', country: 'FRTEST', timezone: 'Africa/Tunis',
        email: 'lab@example.test', settings: JSON.stringify({ analysisScope: { codes: [analysis] } }), ...extra } });
    await prisma.analysis.create({ data: { code: analysis, name: 'First run fixture analysis', units: 'mg/kg', unitCode: 'mg/kg',
        status: 'active', labId, validation: JSON.stringify({ min: 0, max: 100 }) } });
    await prisma.analysisGroup.create({ data: { id: randomUUID(), name: 'First run fixture group', labId, analyses: JSON.stringify([analysis]) } });
    await prisma.labPolicy.create({ data: { labId, presetCode: 'BASIC', updatedBy: 'fixture' } });
    const manager = await user(labId, 'LAB_MANAGER');
    return { labId, analysis, manager };
}

describe('first run and setup for a chosen laboratory', () => {
    let admin;
    beforeAll(async () => { admin = await user(null, 'SUPER_ADMIN'); });
    afterAll(async () => { await prisma.$disconnect(); });

    test('the sign-in page learns about a brand-new installation, and nothing more', async () => {
        const db = (users, samples = 0) => ({ user: { findMany: async () => users }, sample: { count: async () => samples } });
        const installer = { username: 'admin', role: 'LAB_MANAGER', mustChangePassword: true, isActive: true };
        expect(await firstRunState(db([installer]))).toEqual({ firstRun: true, username: 'admin', network: false });
        expect(await firstRunState(db([{ ...installer, role: 'SUPER_ADMIN' }]))).toEqual({ firstRun: true, username: 'admin', network: true });
        // Once the first password is chosen, a second account exists, or a sample exists, it is an ordinary sign-in page again.
        expect(await firstRunState(db([{ ...installer, mustChangePassword: false }]))).toEqual({ firstRun: false });
        expect(await firstRunState(db([installer, installer]))).toEqual({ firstRun: false });
        expect(await firstRunState(db([installer], 1))).toEqual({ firstRun: false });
        expect(await firstRunState(db([{ ...installer, isActive: false }]))).toEqual({ firstRun: false });
        expect(await firstRunState(db([]))).toEqual({ firstRun: false });

        // The route needs no sign-in, is never cached, and gives away no account on an installation in use.
        const res = await request(app).get('/api/public/first-run');
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({ firstRun: false });
    });

    test('a new laboratory switches itself on when its finished setup is opened, and not before', async () => {
        const f = await readyLab({ isActive: false });
        await prisma.$executeRawUnsafe(`INSERT INTO "LabLifecycleState" ("labId", "operationalStatus", "revision", "updatedAt") VALUES (?, 'SETUP', 1, CURRENT_TIMESTAMP)`, f.labId);
        let result = await readiness.evaluate(f.labId);
        // Being new is not a stop of its own: the page is told the lab switches on when it is opened.
        expect(find(result, 'LAB_SWITCHED_ON')).toBeUndefined();
        expect(result).toMatchObject({ active: false, switchesOnWhenOpened: true, ready: true });
        // An ordinary setup answer does not switch anything on.
        const answers = body => request(app).post(`/api/labs/${f.labId}/setup/answers`).set('Authorization', token(f.manager)).send(body);
        expect((await answers({ kobo: 'NO' })).status).toBe(200);
        expect((await prisma.lab.findUnique({ where: { id: f.labId } })).isActive).toBe(false);
        // The manager still cannot use the general lifecycle switch.
        expect((await request(app).post(`/api/labs/${f.labId}/lifecycle-preview`).set('Authorization', token(f.manager)).send({ targetState: 'ACTIVE' })).status).toBe(403);

        expect((await answers({ opened: true })).status).toBe(200);
        expect((await prisma.lab.findUnique({ where: { id: f.labId } })).isActive).toBe(true);
        const state = await prisma.$queryRawUnsafe('SELECT "operationalStatus", "revision" FROM "LabLifecycleState" WHERE "labId" = ?', f.labId);
        expect(state[0]).toMatchObject({ operationalStatus: 'ACTIVE' });
        expect(Number(state[0].revision)).toBe(2);
        const audit = await prisma.auditLog.findMany({ where: { entityId: f.labId, action: 'LIFECYCLE_TRANSITION' } });
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ performedBy: f.manager.username, details: expect.stringContaining('from SETUP to ACTIVE') });
        result = await readiness.evaluate(f.labId);
        expect(result).toMatchObject({ active: true, switchesOnWhenOpened: false, opened: true });
    });

    test('a new laboratory with setup left to do stays off, and a paused one is never switched on by setup', async () => {
        const unfinished = randomUUID();
        await prisma.lab.create({ data: { id: unfinished, code: unfinished, name: 'Unfinished', country: 'FRTEST', isActive: false } });
        await prisma.$executeRawUnsafe(`INSERT INTO "LabLifecycleState" ("labId", "operationalStatus", "revision", "updatedAt") VALUES (?, 'SETUP', 1, CURRENT_TIMESTAMP)`, unfinished);
        const early = await request(app).post(`/api/labs/${unfinished}/setup/answers`).set('Authorization', token(admin)).send({ opened: true });
        expect(early.status).toBe(409);
        expect((await prisma.lab.findUnique({ where: { id: unfinished } })).isActive).toBe(false);

        const f = await readyLab({ isActive: false });
        await prisma.$executeRawUnsafe(`INSERT INTO "LabLifecycleState" ("labId", "operationalStatus", "revision", "updatedAt") VALUES (?, 'PAUSED', 3, CURRENT_TIMESTAMP)`, f.labId);
        const result = await readiness.evaluate(f.labId);
        expect(find(result, 'LAB_SWITCHED_ON')).toMatchObject({ step: 'switchOn', status: 'block', params: { status: 'PAUSED' } });
        expect(result).toMatchObject({ active: false, switchesOnWhenOpened: false, ready: false });
        const open = await request(app).post(`/api/labs/${f.labId}/setup/answers`).set('Authorization', token(f.manager)).send({ opened: true });
        expect(open.status).toBe(409);
        expect(open.body.code).toBe('SETUP_NOT_READY');
        expect((await prisma.lab.findUnique({ where: { id: f.labId } })).isActive).toBe(false);
        // The direct call refuses too: only a laboratory that was never on is switched on this way.
        expect(await require('../../services/labLifecycleService').activateAfterSetup(f.manager, f.labId, prisma)).toBeNull();
    });

    test('a lab that is switched on gets no extra line', async () => {
        const f = await readyLab();
        const result = await readiness.evaluate(f.labId);
        expect(find(result, 'LAB_SWITCHED_ON')).toBeUndefined();
        expect(result.steps.find(step => step.key === 'switchOn').checks).toEqual([]);
        expect(result.ready).toBe(true);
    });

    test('a national user may look at setup but answers nothing for the lab', async () => {
        const f = await readyLab();
        const national = await user(null, 'MASTER_USER', { countries: JSON.stringify(['FRTEST']) });
        expect((await request(app).get(`/api/labs/${f.labId}/readiness`).set('Authorization', token(national))).status).toBe(200);
        const answers = await request(app).post(`/api/labs/${f.labId}/setup/answers`).set('Authorization', token(national)).send({ kobo: 'YES' });
        expect(answers.status).toBe(403);
        expect((await request(app).post(`/api/labs/${f.labId}/setup/answers`).set('Authorization', token(national)).send({ opened: true })).status).toBe(403);
        const label = await request(app).post(`/api/labs/${f.labId}/setup/label-test`).set('Authorization', token(national)).send({ code: 'TEST-ABC123', scanned: 'TEST-ABC123' });
        expect(label.status).toBe(403);
        expect((await readiness.evaluate(f.labId)).answers).toEqual({});
        // The lab's manager and a platform administrator still can.
        expect((await request(app).post(`/api/labs/${f.labId}/setup/answers`).set('Authorization', token(admin)).send({ kobo: 'NO' })).status).toBe(200);
        expect(readiness.canManage(f.manager, f.labId)).toBe(true);
        expect(readiness.canManage(f.manager, randomUUID())).toBe(false);
        expect(readiness.canManage(national, f.labId)).toBe(false);
    });

    test('the KoboToolbox line follows the real connection, and leads back to the setup step', async () => {
        const f = await readyLab();
        await request(app).post(`/api/labs/${f.labId}/setup/answers`).set('Authorization', token(f.manager)).send({ kobo: 'YES' });
        let line = find(await readiness.evaluate(f.labId), 'KOBO_CONNECTED');
        expect(line).toMatchObject({ status: 'later', fix: { path: '/setup/wizard', query: { step: 'connections' } } });
        // Saved, but KoboToolbox refused the details: the connection is off and the list says so.
        const link = await prisma.koboConfig.create({ data: { id: `kobo-${randomUUID()}`, labId: f.labId, labName: 'Fixture', projectCode: `P-${randomUUID()}`,
            koboServerUrl: 'https://kf.kobotoolbox.org', formId: 'aFixtureForm', apiToken: 'fixture-token', isActive: false } });
        let result = await readiness.evaluate(f.labId);
        expect(find(result, 'KOBO_CONNECTED')).toBeUndefined();
        expect(find(result, 'KOBO_NOT_VERIFIED').status).toBe('later');
        await prisma.koboConfig.update({ where: { id: link.id }, data: { isActive: true } });
        result = await readiness.evaluate(f.labId);
        expect(find(result, 'KOBO_NOT_VERIFIED')).toBeUndefined();
        expect(find(result, 'KOBO_CONNECTED').status).toBe('ok');
    });

    test('an invited manager who has not signed in yet is counted as invited, not as present', async () => {
        const f = await readyLab();
        await prisma.user.update({ where: { id: f.manager.id }, data: { isActive: false } });
        await prisma.staffInvitation.create({ data: { id: `inv_${randomUUID()}`, email: `${randomUUID()}@example.test`, name: 'Invited Manager', role: 'LAB_MANAGER',
            labId: f.labId, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600000), createdBy: admin.id } });
        const line = find(await readiness.evaluate(f.labId), 'PERSON_SIGNS');
        expect(line).toMatchObject({ status: 'block', params: { count: 0, invited: 1 } });
    });

    test('a package a platform administrator makes in setup belongs to the named laboratory', async () => {
        const f = await readyLab();
        const make = body => request(app).post('/api/config/groups').set('Authorization', token(admin)).send(body);
        const id = `grp-${randomUUID()}`;
        const made = await make({ id, name: 'Setup package', analyses: [f.analysis], labId: f.labId });
        expect(made.status).toBe(200);
        expect((await prisma.analysisGroup.findUnique({ where: { id } })).labId).toBe(f.labId);
        // An unknown laboratory is refused rather than quietly shared with every lab.
        const lost = await make({ id: `grp-${randomUUID()}`, name: 'Lost package', analyses: [f.analysis], labId: 'no-such-lab' });
        expect(lost.status).toBe(400);
        expect(lost.body.code).toBe('LAB_NOT_FOUND');
        // A lab manager cannot place a package in another laboratory by naming it.
        const other = await readyLab();
        const mine = `grp-${randomUUID()}`;
        await request(app).post('/api/config/groups').set('Authorization', token(other.manager)).send({ id: mine, name: 'Own package', analyses: [other.analysis], labId: f.labId });
        expect((await prisma.analysisGroup.findUnique({ where: { id: mine } }))?.labId).toBe(other.labId);
    });

    test('a logo a platform administrator saves in setup lands on the named laboratory, not on the shared branding', async () => {
        const f = await readyLab(), other = await readyLab();
        const shared = (await prisma.systemSetting.findUnique({ where: { id: 'global' } }))?.branding || null;
        const save = await request(app).put('/api/admin/settings/branding').set('Authorization', token(admin)).send({ title: 'Lab title', logoUrl: 'data:image/png;base64,AAAA', labId: f.labId });
        expect(save.status).toBe(200);
        expect(JSON.parse((await prisma.lab.findUnique({ where: { id: f.labId } })).branding).logoUrl).toBe('data:image/png;base64,AAAA');
        expect((await prisma.systemSetting.findUnique({ where: { id: 'global' } }))?.branding || null).toBe(shared);
        expect(find(await readiness.evaluate(f.labId), 'LAB_LOGO').status).toBe('ok');
        const read = await request(app).get('/api/admin/settings').query({ labId: f.labId }).set('Authorization', token(admin));
        expect((read.body.data || read.body).branding.logoUrl).toBe('data:image/png;base64,AAAA');
        expect((await request(app).put('/api/admin/settings/branding').set('Authorization', token(admin)).send({ logoUrl: 'x', labId: 'no-such-lab' })).status).toBe(404);
        // Naming another laboratory does nothing for a lab manager: their own lab is the one read and changed.
        const sneaky = await request(app).put('/api/admin/settings/branding').set('Authorization', token(other.manager)).send({ title: 'Other', logoUrl: 'data:image/png;base64,BBBB', labId: f.labId });
        expect(sneaky.status).toBe(200);
        expect(JSON.parse((await prisma.lab.findUnique({ where: { id: f.labId } })).branding).logoUrl).toBe('data:image/png;base64,AAAA');
        expect(JSON.parse((await prisma.lab.findUnique({ where: { id: other.labId } })).branding).logoUrl).toBe('data:image/png;base64,BBBB');
        const peek = await request(app).get('/api/admin/settings').query({ labId: f.labId }).set('Authorization', token(other.manager));
        expect((peek.body.data || peek.body).branding.logoUrl).toBe('data:image/png;base64,BBBB');
    });

    test('a platform administrator sees and adds instruments for the named laboratory only', async () => {
        const f = await readyLab(), other = await readyLab();
        const add = (who, body) => request(app).post('/api/equipment').set('Authorization', token(who))
            .send({ name: 'Balance', assetType: 'BALANCE', manufacturer: '', model: '', serialNumber: '', internalAssetTag: '', locationId: '', ...body });
        expect((await add(admin, { labId: f.labId })).status).toBe(200);
        expect((await add(other.manager, { name: 'Other balance' })).status).toBe(200);
        const list = await request(app).get('/api/equipment').query({ labId: f.labId }).set('Authorization', token(admin));
        expect(list.status).toBe(200);
        expect(list.body.map(asset => asset.labId)).toEqual([f.labId]);
        // The filter is the administrator's; a lab manager always gets their own lab.
        const mine = await request(app).get('/api/equipment').query({ labId: f.labId }).set('Authorization', token(other.manager));
        expect(mine.body.map(asset => asset.labId)).toEqual([other.labId]);
    });
    test('a platform administrator registering an instrument is told to choose a laboratory, not just that it failed', async () => {
        const body = { name: 'Bruker NIR', assetType: 'SPECTROMETER', internalAssetTag: 'LAB1', criticality: 'IMPORTANT' };
        const missing = await request(app).post('/api/equipment').set('Authorization', token(admin)).send(body);
        expect(missing.status).toBe(400);
        expect(missing.body).toMatchObject({ code: 'EQUIPMENT_LAB_REQUIRED', error: 'Choose the laboratory this instrument belongs to.' });
        const unknown = await request(app).post('/api/equipment').set('Authorization', token(admin)).send({ ...body, labId: randomUUID() });
        expect(unknown.body.code).toBe('LAB_NOT_FOUND');
        const { labId } = await readyLab();
        const unnamed = await request(app).post('/api/equipment').set('Authorization', token(admin)).send({ ...body, labId, name: ' ' });
        expect(unnamed.body.code).toBe('EQUIPMENT_NAME_REQUIRED');
        const saved = await request(app).post('/api/equipment').set('Authorization', token(admin)).send({ ...body, labId });
        expect(saved.status).toBe(200);
        expect(saved.body.labId).toBe(labId);

        // The dialog offers the laboratory to an administrator who has none, and shows what the server says.
        const dialog = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../client/src/components/equipment/RegisterAssetModal.jsx'), 'utf8');
        expect(dialog).toMatch(/needsLab = !asset && !user\?\.labId/);
        expect(dialog).toMatch(/equipment\.errors\.\$\{data\.code\}/);
        expect(dialog).not.toMatch(/NOT_CONFIGURED/);
        for (const locale of ['en', 'fr', 'pt', 'es', 'es-419']) {
            const text = require(`../../../client/src/translations/${locale}.json`).equipment;
            for (const key of ['labLabel', 'labChoose', 'labNone', 'newNote']) expect(text[key]).toBeTruthy();
            for (const key of ['EQUIPMENT_LAB_REQUIRED', 'LAB_NOT_FOUND', 'EQUIPMENT_NAME_REQUIRED', 'EQUIPMENT_TYPE_REQUIRED', 'saveFailed']) expect(text.errors[key]).toBeTruthy();
        }
    });
});
