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

async function fixture() {
    const labId = randomUUID(), analysis = `rd-${randomUUID()}`;
    // The local installer names the first lab "My Laboratory" and leaves the timezone empty.
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'My Laboratory', country: 'TEST' } });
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

    test('the check never asks for a second signer, because nothing enforces that rule yet', async () => {
        const f = await fixture();
        await choosePreset(f.labId, 'ISO17025_STRICT');
        expect(find(await readiness.evaluate(f.labId), 'SECOND_SIGNER')).toBeUndefined();
    });
});
