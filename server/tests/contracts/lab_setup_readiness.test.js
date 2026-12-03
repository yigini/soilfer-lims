// Setup wizard: the read-only "is this lab ready?" check. Each case
// changes one real setting and expects the matching line to turn green.
const request = require('supertest'), jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const app = require('../../app'), prisma = require('../../prisma');
const { JWT_SECRET } = require('../../config/auth');
const readiness = require('../../services/labReadinessService');

const token = user => `Bearer ${jwt.sign({ id: user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' })}`;
const find = (result, code) => result.steps.flatMap(step => step.checks).find(row => row.code === code);

async function user(labId, role, extra = {}) {
    const id = randomUUID();
    return prisma.user.create({ data: { id, username: `rd-${id}`, email: `${id}@example.test`, password: 'fixture',
        role, labId, isActive: true, mustChangePassword: false, ...extra } });
}

// By default the fixture lab has already ticked its one analysis in the wizard.
async function fixture({ answered = true } = {}) {
    const labId = randomUUID(), analysis = `rd-${randomUUID()}`;
    // The local installer names the first lab "My Laboratory" and leaves the timezone empty.
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'My Laboratory', country: 'TEST',
        settings: answered ? JSON.stringify({ analysisScope: { codes: [analysis] } }) : null } });
    await prisma.analysis.create({ data: { code: analysis, name: 'Readiness fixture extractable test', units: 'mg/kg',
        unitCode: 'mg/kg', status: 'active', labId, validation: JSON.stringify({ min: 0, max: 100 }) } });
    await prisma.analysisGroup.create({ data: { id: randomUUID(), name: 'Readiness fixture group', labId, analyses: JSON.stringify([analysis]) } });
    const manager = await user(labId, 'LAB_MANAGER');
    return { labId, analysis, manager };
}

async function choosePreset(labId, presetCode) {
    await prisma.labPolicy.upsert({ where: { labId }, create: { labId, presetCode, updatedBy: 'fixture' }, update: { presetCode } });
}

async function completeProfile(labId) {
    await prisma.lab.update({ where: { id: labId }, data: { name: 'Laboratoire de Tunis', timezone: 'Africa/Tunis', email: 'lab@example.test' } });
}

describe('lab setup readiness', () => {
    afterAll(async () => { await prisma.$disconnect(); });

    test('a freshly installed lab is not ready and says what is missing', async () => {
        const f = await fixture();
        const result = await readiness.evaluate(f.labId);
        expect(result.ready).toBe(false);
        expect(result.result).toBe('ALMOST');
        expect(readiness.STEPS).toEqual(result.steps.map(step => step.key));
        expect(find(result, 'LAB_NAME').status).toBe('block');
        expect(find(result, 'LAB_TIMEZONE').status).toBe('block');
        expect(find(result, 'SUPPORT_CONTACT').status).toBe('block');
        expect(find(result, 'RULE_SET_CHOSEN').status).toBe('block');
        expect(find(result, 'LAB_LOGO').status).toBe('later');
        expect(find(result, 'TEST_GROUP').status).toBe('ok');
        expect(find(result, 'LAB_NAME').fix).toEqual({ path: '/admin/labs', query: { labId: f.labId, tab: 'settings' } });
    });

    test('profile and a chosen rule set clear the blocking lab and rule lines', async () => {
        const f = await fixture();
        await completeProfile(f.labId);
        await choosePreset(f.labId, 'BASIC');
        const result = await readiness.evaluate(f.labId);
        for (const code of ['LAB_NAME', 'LAB_TIMEZONE', 'SUPPORT_CONTACT', 'RULE_SET_CHOSEN', 'PERSON_SIGNS']) expect(find(result, code).status).toBe('ok');
        // The Basic preset asks for no check soil in a batch, so none is needed.
        expect(find(result, 'CHECK_SOIL_VALUE')).toBeUndefined();
        expect(result.ready).toBe(true);
        expect(result.result).toBe('READY_WITH_LATER');
    });

    test('a strict lab needs a check soil value for every test it runs', async () => {
        const f = await fixture();
        await completeProfile(f.labId);
        await choosePreset(f.labId, 'ISO17025_STRICT');
        let line = find(await readiness.evaluate(f.labId), 'CHECK_SOIL_VALUE');
        expect(line.status).toBe('block');
        expect(line.params.tests.map(test => test.analysisCode)).toContain(f.analysis);

        const materialId = randomUUID();
        await prisma.referenceMaterial.create({ data: { id: materialId, labId: f.labId, code: 'LRM-RD', name: 'House check soil',
            kind: 'LRM', matrix: 'SOIL', lotNumber: 'L1', status: 'ACTIVE', createdBy: 'fixture' } });
        await prisma.referenceValue.create({ data: { id: randomUUID(), referenceMaterialId: materialId, analysisCode: f.analysis,
            assignedValue: 12.5, unit: 'mg/kg', valueType: 'LAB_ASSIGNED', createdBy: 'fixture' } });
        line = find(await readiness.evaluate(f.labId), 'CHECK_SOIL_VALUE');
        expect(line.params.tests.map(test => test.analysisCode)).not.toContain(f.analysis);
    });

    test('a test that needs an instrument stays blocked until a usable one is linked', async () => {
        const f = await fixture();
        const eligibilityId = randomUUID();
        await prisma.equipmentMethodEligibility.create({ data: { id: eligibilityId, labId: f.labId, analysisCode: f.analysis, isRequired: true } });
        let line = find(await readiness.evaluate(f.labId), 'INSTRUMENT_LINKED');
        expect(line).toMatchObject({ status: 'block', params: { analysisCode: f.analysis } });

        const assetId = randomUUID();
        await prisma.equipmentAsset.create({ data: { id: assetId, labId: f.labId, assetType: 'BALANCE', name: 'Bench balance',
            status: 'IN_SERVICE', criticality: 'NON_CRITICAL' } });
        await prisma.equipmentMethodEligibility.update({ where: { id: eligibilityId }, data: { eligibleEquipmentIds: JSON.stringify([assetId]) } });
        line = find(await readiness.evaluate(f.labId), 'INSTRUMENT_READY');
        expect(line).toMatchObject({ status: 'ok', params: { analysisCode: f.analysis } });

        await prisma.equipmentAsset.update({ where: { id: assetId }, data: { status: 'OUT_OF_SERVICE' } });
        expect(find(await readiness.evaluate(f.labId), 'INSTRUMENT_READY').status).toBe('block');
    });

    test('the team lines follow who is in the lab', async () => {
        const f = await fixture();
        let result = await readiness.evaluate(f.labId);
        // The manager can receive and test, so missing staff slows the lab but blocks nothing.
        expect(find(result, 'PERSON_RECEIVES').status).toBe('later');
        expect(find(result, 'PERSON_TESTS').status).toBe('later');
        await user(f.labId, 'LAB_TECHNICIAN', { mustChangePassword: true });
        await user(f.labId, 'SAMPLE_RECEPTION');
        result = await readiness.evaluate(f.labId);
        expect(find(result, 'PERSON_TESTS').status).toBe('ok');
        expect(find(result, 'PERSON_RECEIVES').status).toBe('ok');
        expect(find(result, 'EVERYONE_SIGNED_IN')).toMatchObject({ status: 'later', params: { count: 1 } });
        await prisma.user.updateMany({ where: { labId: f.labId, mustChangePassword: true }, data: { mustChangePassword: false } });
        expect(find(await readiness.evaluate(f.labId), 'EVERYONE_SIGNED_IN')).toMatchObject({ status: 'ok', params: { count: 0 } });
        // Someone invited who has not opened their link has not signed in yet either.
        const invite = (extra = {}) => prisma.staffInvitation.create({ data: { id: randomUUID(), email: `${randomUUID()}@example.test`,
            name: 'Invited', role: 'LAB_TECHNICIAN', labId: f.labId, tokenHash: randomUUID(), createdBy: f.manager.id,
            expiresAt: new Date(Date.now() + 86400000), ...extra } });
        await invite();
        await invite({ isRevoked: true });
        await invite({ isConsumed: true });
        await invite({ expiresAt: new Date(Date.now() - 1000) });
        expect(find(await readiness.evaluate(f.labId), 'EVERYONE_SIGNED_IN')).toMatchObject({ status: 'later', params: { count: 1, invited: 1 } });
        await prisma.user.update({ where: { id: f.manager.id }, data: { isActive: false } });
        expect(find(await readiness.evaluate(f.labId), 'PERSON_SIGNS').status).toBe('block');
    });

    test('only the lab manager, national users and platform admins can read it', async () => {
        const f = await fixture(), other = await fixture();
        const technician = await user(f.labId, 'LAB_TECHNICIAN');
        const own = await request(app).get(`/api/labs/${f.labId}/readiness`).set('Authorization', token(f.manager));
        expect(own.status).toBe(200);
        expect(own.body).toMatchObject({ labId: f.labId, ready: false, result: 'ALMOST' });
        expect((await request(app).get(`/api/labs/${f.labId}/readiness`).set('Authorization', token(technician))).status).toBe(403);
        expect((await request(app).get(`/api/labs/${f.labId}/readiness`).set('Authorization', token(other.manager))).status).toBe(403);
        expect((await request(app).get(`/api/labs/${f.labId}/readiness`)).status).toBe(401);
    });

    test('the printer test turns the try-it line green without creating a sample', async () => {
        const f = await fixture(), other = await fixture();
        const before = await prisma.sample.count();
        expect(find(await readiness.evaluate(f.labId), 'LABEL_PRINTED').status).toBe('later');
        const url = `/api/labs/${f.labId}/setup/label-test`;
        const mismatch = await request(app).post(url).set('Authorization', token(f.manager)).send({ code: 'TEST-ABC123', scanned: 'TEST-ABC124' });
        expect(mismatch.status).toBe(409);
        expect(mismatch.body.code).toBe('LABEL_TEST_MISMATCH');
        expect((await request(app).post(url).set('Authorization', token(f.manager)).send({ code: 'SAMPLE-1', scanned: 'SAMPLE-1' })).status).toBe(400);
        expect((await request(app).post(url).set('Authorization', token(other.manager)).send({ code: 'TEST-ABC123', scanned: 'TEST-ABC123' })).status).toBe(403);
        expect(find(await readiness.evaluate(f.labId), 'LABEL_PRINTED').status).toBe('later');

        await prisma.lab.update({ where: { id: f.labId }, data: { settings: JSON.stringify({ dateFormat: 'DD/MM/YYYY' }) } });
        const passed = await request(app).post(url).set('Authorization', token(f.manager)).send({ code: 'TEST-ABC123', scanned: ' TEST-ABC123 ' });
        expect(passed.status).toBe(200);
        expect(passed.body).toMatchObject({ code: 'TEST-ABC123', by: f.manager.username });
        expect(find(await readiness.evaluate(f.labId), 'LABEL_PRINTED').status).toBe('ok');
        const settings = JSON.parse((await prisma.lab.findUnique({ where: { id: f.labId } })).settings);
        expect(settings.dateFormat).toBe('DD/MM/YYYY');
        expect(await prisma.auditLog.count({ where: { entityId: f.labId, action: 'SETUP_LABEL_TEST' } })).toBe(1);
        expect(await prisma.sample.count()).toBe(before);
    });
    test('wizard answers: no label printer, Kobo yes or no, and opening the lab', async () => {
        const f = await fixture(), other = await fixture();
        const url = `/api/labs/${f.labId}/setup/answers`, as = who => request(app).post(url).set('Authorization', token(who));
        expect((await as(f.manager).send({ labelPrinter: 'MAYBE' })).status).toBe(400);
        expect((await as(f.manager).send({})).status).toBe(400);
        expect((await as(other.manager).send({ kobo: 'NO' })).status).toBe(403);

        // "We don't print labels" closes the try-it line honestly.
        expect((await as(f.manager).send({ labelPrinter: 'NONE' })).status).toBe(200);
        let result = await readiness.evaluate(f.labId);
        expect(find(result, 'NO_LABEL_PRINTER').status).toBe('ok');
        expect(find(result, 'LABEL_PRINTED')).toBeUndefined();

        // Kobo "yes" leaves a follow-up for later; "no" leaves nothing.
        expect(find(result, 'KOBO_CONNECTED')).toBeUndefined();
        await as(f.manager).send({ kobo: 'YES' });
        result = await readiness.evaluate(f.labId);
        expect(find(result, 'KOBO_CONNECTED').status).toBe('later');
        expect(result.answers).toEqual({ labelPrinter: 'NONE', kobo: 'YES' });
        await as(f.manager).send({ kobo: 'NO' });
        expect(find(await readiness.evaluate(f.labId), 'KOBO_CONNECTED')).toBeUndefined();

        // A lab cannot be opened while something still blocks a first sample.
        expect(result.opened).toBe(false);
        const early = await as(f.manager).send({ opened: true });
        expect(early.status).toBe(409);
        expect(early.body.code).toBe('SETUP_NOT_READY');
        await completeProfile(f.labId);
        await choosePreset(f.labId, 'BASIC');
        expect((await as(f.manager).send({ opened: true })).status).toBe(200);
        expect((await readiness.evaluate(f.labId)).opened).toBe(true);
        expect(await prisma.auditLog.count({ where: { entityId: f.labId, action: 'SETUP_OPENED' } })).toBe(1);
    });

    test('the readiness answer previews the sample code without using up a number', async () => {
        const f = await fixture();
        const { verifyCheckCharacter } = require('../../services/sampleCodeService');
        const before = await prisma.$queryRaw`SELECT COUNT(*) AS n FROM "LabSequence" WHERE "labId" = ${f.labId}`;
        const { sampleCode } = await readiness.evaluate(f.labId, { now: new Date('2026-06-01T12:00:00Z') });
        expect(sampleCode.format).toBe('{LAB}-{YY}-{SEQ:6}{CHK}');
        expect(sampleCode).toMatchObject({ labCode: f.labId, needsProject: false, hasCheck: true, hasYear: true });
        expect(sampleCode.examples).toHaveLength(2);
        expect(sampleCode.examples[0].startsWith(`${f.labId}-26-000001`)).toBe(true);
        expect(sampleCode.examples[1].startsWith(`${f.labId}-26-000002`)).toBe(true);
        expect(sampleCode.examples.every(verifyCheckCharacter)).toBe(true);
        const after = await prisma.$queryRaw`SELECT COUNT(*) AS n FROM "LabSequence" WHERE "labId" = ${f.labId}`;
        expect(Number(after[0].n)).toBe(Number(before[0].n));
    });

    test('a new lab is asked which analyses it runs, and the answer narrows everything after it', async () => {
        const f = await fixture({ answered: false }), other = await fixture();
        const second = `rd-${randomUUID()}`;
        await prisma.analysis.create({ data: { code: second, name: 'Readiness fixture second test', units: 'mg/kg', unitCode: 'mg/kg',
            status: 'active', labId: f.labId, validation: JSON.stringify({ min: 0, max: 100 }) } });
        const widePackage = randomUUID();
        await prisma.analysisGroup.create({ data: { id: widePackage, name: 'Readiness fixture wide package', labId: f.labId, analyses: JSON.stringify([f.analysis, second]) } });
        await completeProfile(f.labId);
        await choosePreset(f.labId, 'ISO17025_STRICT');
        let result = await readiness.evaluate(f.labId);
        expect(find(result, 'ANALYSES_CHOSEN')).toMatchObject({ status: 'block', params: { count: 0 } });
        // Before the answer, every analysis in every package counts.
        expect(find(result, 'CHECK_SOIL_VALUE').params.tests.map(test => test.analysisCode)).toEqual(expect.arrayContaining([f.analysis, second]));

        const url = `/api/labs/${f.labId}/setup/analyses`, technician = await user(f.labId, 'LAB_TECHNICIAN');
        const list = await request(app).get(url).set('Authorization', token(f.manager));
        expect(list.status).toBe(200);
        expect(list.body.chosen).toBeNull();
        expect(list.body.analyses.find(row => row.code === f.analysis)).toMatchObject({ name: 'Readiness fixture extractable test', needsMethod: false });
        expect(list.body.analyses.some(row => row.code === other.analysis)).toBe(false);
        expect(list.body.packages.find(row => row.id === widePackage)).toMatchObject({ own: true, analyses: [f.analysis, second] });
        expect((await request(app).get(url).set('Authorization', token(technician))).status).toBe(403);
        expect((await request(app).get(url).set('Authorization', token(other.manager))).status).toBe(403);

        const put = who => request(app).put(url).set('Authorization', token(who));
        expect((await put(f.manager).send({ codes: [] })).status).toBe(400);
        expect((await put(f.manager).send({ codes: [f.analysis, f.analysis] })).status).toBe(400);
        const foreign = await put(f.manager).send({ codes: [other.analysis] });
        expect(foreign.status).toBe(400);
        expect(foreign.body.code).toBe('SETUP_ANALYSES_NOT_ORDERABLE');
        expect((await put(f.manager).send({ codes: [f.analysis], methods: { [second]: 'x' } })).status).toBe(400);
        expect((await put(other.manager).send({ codes: [f.analysis] })).status).toBe(403);
        expect((await put(technician).send({ codes: [f.analysis] })).status).toBe(403);
        // A national user may read a lab's setup, but not change what it runs or its methods:
        // the same own-lab-or-platform-admin rule as the existing lab method defaults route.
        const national = await user(null, 'MASTER_USER', { countries: JSON.stringify(['TEST']) });
        expect((await request(app).get(`/api/labs/${f.labId}/readiness`).set('Authorization', token(national))).status).toBe(200);
        const refused = await put(national).send({ codes: [f.analysis] });
        expect(refused.status).toBe(403);
        // The rule holds in the service itself, whatever the route's permissions say.
        await expect(require('../../services/labAnalysisScope').save(national, f.labId, { codes: [f.analysis] })).rejects.toMatchObject({ statusCode: 403, code: 'SETUP_ANALYSES_FORBIDDEN' });
        expect(await prisma.auditLog.count({ where: { entityId: f.labId, action: 'SETUP_ANALYSES' } })).toBe(0);
        expect((await readiness.evaluate(f.labId)).steps.flatMap(step => step.checks).find(row => row.code === 'ANALYSES_CHOSEN').status).toBe('block');

        const saved = await put(f.manager).send({ codes: [f.analysis] });
        expect(saved.status).toBe(200);
        expect(saved.body.chosen).toEqual([f.analysis]);
        result = await readiness.evaluate(f.labId);
        expect(find(result, 'ANALYSES_CHOSEN')).toMatchObject({ status: 'ok', params: { count: 1 } });
        // Only the ticked analysis needs a control sample value now.
        expect(find(result, 'CHECK_SOIL_VALUE').params.tests.map(test => test.analysisCode)).toEqual([f.analysis]);
        // The lab's own package that reaches outside the list is flagged; the one inside it still counts.
        expect(find(result, 'TEST_GROUP')).toMatchObject({ status: 'ok', params: { count: 1 } });
        expect(find(result, 'TEST_GROUP_NOT_ORDERABLE')).toMatchObject({ status: 'later', params: { name: 'Readiness fixture wide package' } });
        expect(await prisma.auditLog.count({ where: { entityId: f.labId, action: 'SETUP_ANALYSES' } })).toBe(1);

        // Reception's lists carry the answer.
        const groups = await request(app).get('/api/config/groups').set('Authorization', token(f.manager));
        expect(groups.body.find(row => row.id === widePackage).inScope).toBe(false);
        expect(groups.body.find(row => row.name === 'Readiness fixture group').inScope).toBe(true);
        const analyses = await request(app).get('/api/config/analyses').set('Authorization', token(f.manager));
        expect(analyses.body.find(row => row.code === second).inScope).toBe(false);
        expect(analyses.body.find(row => row.code === f.analysis).inScope).toBe(true);
        // Another lab that has answered differently is not affected.
        const others = await request(app).get('/api/config/analyses').set('Authorization', token(other.manager));
        expect(others.body.find(row => row.code === other.analysis).inScope).toBe(true);
    });

    test('a method chosen in the tick list becomes the lab default', async () => {
        const f = await fixture({ answered: false });
        const [first, second] = [randomUUID(), randomUUID()];
        for (const id of [first, second]) await prisma.methodology.create({ data: { id, analysisCode: f.analysis, name: `Fixture method ${id}`, isDefault: true, labId: f.labId } });
        const url = `/api/labs/${f.labId}/setup/analyses`;
        const list = await request(app).get(url).set('Authorization', token(f.manager));
        expect(list.body.analyses.find(row => row.code === f.analysis)).toMatchObject({ needsMethod: true, methodId: null });
        // Two defaults and no choice: it cannot be ordered, so it cannot be saved as it is.
        expect((await request(app).put(url).set('Authorization', token(f.manager)).send({ codes: [f.analysis] })).status).toBe(400);
        const saved = await request(app).put(url).set('Authorization', token(f.manager)).send({ codes: [f.analysis], methods: { [f.analysis]: second } });
        expect(saved.status).toBe(200);
        expect((await prisma.labMethodDefault.findUnique({ where: { labId_analysisCode: { labId: f.labId, analysisCode: f.analysis } } })).methodologyId).toBe(second);
        // The audit row names the method that was chosen, not only how many.
        const trail = await prisma.auditLog.findFirst({ where: { entityId: f.labId, action: 'SETUP_ANALYSES' } });
        expect(trail.details).toContain(`${f.analysis}=Fixture method ${second} [${second}]`);
        const after = await request(app).get(url).set('Authorization', token(f.manager));
        expect(after.body.analyses.find(row => row.code === f.analysis)).toMatchObject({ needsMethod: false, methodId: second });
    });

    test('a lab that is already open is not asked for its list of analyses', async () => {
        const f = await fixture({ answered: false });
        await prisma.lab.update({ where: { id: f.labId }, data: { settings: JSON.stringify({ setupOpenedAt: new Date().toISOString() }) } });
        const result = await readiness.evaluate(f.labId);
        expect(find(result, 'ANALYSES_CHOSEN')).toBeUndefined();
        expect(find(result, 'TEST_GROUP').status).toBe('ok');
    });

    test('the check never asks for a second signer, because nothing enforces that rule yet', async () => {
        const f = await fixture();
        await choosePreset(f.labId, 'ISO17025_STRICT');
        expect(find(await readiness.evaluate(f.labId), 'SECOND_SIGNER')).toBeUndefined();
    });
});
