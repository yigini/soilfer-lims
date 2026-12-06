jest.mock('dotenv', () => ({ config: () => ({ parsed: {} }) }));
// #541: the Register form, the import and the lab's readiness rule use one list of instrument types and
// criticalities; the import accepts the form's spelling and names the accepted values when a cell is wrong.
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const prisma = require('../../prisma');
const app = require('../../app');
const { JWT_SECRET } = require('../../config/auth');
const schema = require('../../../shared/importColumns.json');
const { matchEnum } = require('../../utils/enumMatch');
const { equipmentView } = require('../../services/equipmentQualificationService');

let labId, token;
const book = rows => ({ fileName: 'equipment.csv', duplicateMode: 'SKIP', atomic: true, sheets: { equipment: rows } });
const row = (extra = {}) => ({ rowNumber: 2, internalAssetTag: 'TAG-' + randomUUID().slice(0, 6), name: 'Meter', assetType: 'PH_METER', criticality: 'IMPORTANT', ...extra });
const as = method => request(app)[method.split(' ')[0]](method.split(' ')[1]).set('Authorization', 'Bearer ' + token);

beforeEach(async () => {
    const prefix = 'I541-' + randomUUID().slice(0, 8); labId = prefix;
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'Practice lab', country: 'GTM', isActive: true } });
    const user = await prisma.user.create({ data: { id: prefix + '-m', username: prefix + '-m', email: prefix + '@example.test', name: 'Manager',
        role: 'LAB_MANAGER', labId, password: 'unused-synthetic-fixture', isActive: true, countries: '[]', projects: '[]' } });
    token = jwt.sign({ id: user.id, username: user.username, role: 'LAB_MANAGER', labId, countries: [], projects: [] }, JWT_SECRET, { expiresIn: '1h' });
});
afterAll(async () => prisma.$disconnect());

test('one criticality list: the readiness rule covers every value the form and import accept', () => {
    expect(schema.criticalities).toEqual(['CRITICAL', 'IMPORTANT', 'NON_CRITICAL']);
    const { definition } = require('../../config/policyRegistry');
    for (const preset of Object.values(definition('equipment.unconfiguredReadiness').presets))
        expect(Object.keys(preset).sort()).toEqual([...schema.criticalities].sort());
    expect(matchEnum('STANDARD', schema.criticalities, schema.criticalityAliases)).toBe('NON_CRITICAL');
});

test.each([['pH meter'], ['PH METER'], ['PH-METER'], ['ph_meter'], [' Ph Meter ']])('import reads %p as PH_METER', async typed => {
    const preview = await as('post /api/equipment/import/preview').send(book([row({ assetType: typed, criticality: 'non critical' })]));
    expect(preview.status).toBe(200);
    expect(preview.body.sheets.equipment[0]).toMatchObject({ status: 'NEW', errors: [], values: { assetType: 'PH_METER', criticality: 'NON_CRITICAL' } });
});

test('import keeps STANDARD as NON_CRITICAL and saves the codes', async () => {
    const result = await as('post /api/equipment/import/commit').send(book([row({ assetType: 'auto analyzer', criticality: 'Standard' })]));
    expect(result.status).toBe(200);
    const asset = await prisma.equipmentAsset.findFirst({ where: { labId } });
    expect(asset).toMatchObject({ assetType: 'AUTO_ANALYZER', criticality: 'NON_CRITICAL' });
});

test('a wrong value names the typed value and the accepted list', async () => {
    const preview = await as('post /api/equipment/import/preview').send(book([row({ assetType: 'Spectro meter X' })]));
    expect(preview.body.sheets.equipment[0].errors).toEqual([{ code: 'IMPORT_INVALID_ENUM', field: 'assetType', value: 'Spectro meter X', allowed: schema.assetTypes }]);
});

test('the Register form route saves codes from the same lists and refuses others', async () => {
    const made = await as('post /api/equipment').send({ name: 'Oven', assetType: 'oven', criticality: 'STANDARD' });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ assetType: 'OVEN', criticality: 'NON_CRITICAL' });
    const badType = await as('post /api/equipment').send({ name: 'X', assetType: 'TOASTER' });
    expect(badType.status).toBe(400); expect(badType.body).toMatchObject({ code: 'EQUIPMENT_TYPE_INVALID', allowed: schema.assetTypes });
    const badLevel = await as('post /api/equipment').send({ name: 'X', assetType: 'OVEN', criticality: 'HIGH' });
    expect(badLevel.status).toBe(400); expect(badLevel.body.code).toBe('EQUIPMENT_CRITICALITY_INVALID');
    const edited = await as('put /api/equipment/' + made.body.id).send({ name: 'Oven 2', assetType: 'OVEN', criticality: 'critical' });
    expect(edited.status).toBe(200); expect(edited.body.criticality).toBe('CRITICAL');
});

test('an older STANDARD instrument follows the lab rule for NON_CRITICAL instead of being left out', async () => {
    const asset = await prisma.equipmentAsset.create({ data: { id: randomUUID(), labId, name: 'Old balance', assetType: 'BALANCE',
        criticality: 'STANDARD', status: 'IN_SERVICE', qualification: { create: { id: randomUUID(), labId, calibrationStatus: 'NOT_CONFIGURED', verificationStatus: 'NOT_CONFIGURED' } } },
    include: { qualification: true } });
    const view = await equipmentView(asset);
    // Default rule: NON_CRITICAL -> ALLOW, so the instrument is usable; before the fix it was NOT_CONFIGURED.
    expect(view.readiness).toBe('READY');
});
