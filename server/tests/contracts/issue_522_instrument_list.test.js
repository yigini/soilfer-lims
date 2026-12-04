const crypto = require('crypto');
const prisma = require('../../prisma');
const { ensureTestLab } = require('../setup');
const { eligibleEquipmentForItem } = require('../../services/workbenchReadinessService');

const id = prefix => `${prefix}-${crypto.randomUUID()}`;

describe('#522: the instrument list on a result shows the lab\'s instruments', () => {
    const labId = 'LAB-522-INSTR', otherLab = 'LAB-522-OTHER';
    let meter, balance, broken, foreign, analysis;
    const asset = async (labOf, name, status = 'IN_SERVICE') => {
        const assetId = id('EQ522');
        await prisma.equipmentAsset.create({ data: { id: assetId, labId: labOf, name, assetType: 'PH_METER', status, criticality: 'IMPORTANT' } });
        return assetId;
    };
    const names = async () => (await eligibleEquipmentForItem(prisma, { analysis, methodologyId: null }, labId)).eligibleEquipment.map(row => row.id);

    beforeAll(async () => {
        await ensureTestLab(labId, 'TEST'); await ensureTestLab(otherLab, 'TEST');
        analysis = id('PH522');
        meter = await asset(labId, 'pH meter A');
        balance = await asset(labId, 'Balance B');
        broken = await asset(labId, 'Old meter', 'OUT_OF_SERVICE');
        foreign = await asset(otherLab, 'Other lab meter');
    });

    test('with nothing linked to the analysis, every in-service instrument of the lab is offered', async () => {
        const ids = await names();
        expect(ids).toEqual(expect.arrayContaining([meter, balance]));
        expect(ids).not.toContain(broken);
        expect(ids).not.toContain(foreign);
    });

    test('once instruments are linked to the analysis, only those are offered', async () => {
        await prisma.equipmentMethodEligibility.create({ data: { id: id('MAP522'), labId, analysisCode: analysis, methodId: null,
            eligibleEquipmentIds: JSON.stringify([meter]), isRequired: true } });
        expect(await names()).toEqual([meter]);
    });
});
