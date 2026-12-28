// Pip's UX audit, Dec 2026, records that end up wrong:
// UX-003 handover time (and the box form), UX-001 paste in one run, UX-018 phone card loop,
// UX-002 spectrometer pick and check, UX-009 drying equipment.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), { randomUUID } = require('node:crypto');
const esbuild = require('../../../client/node_modules/esbuild');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../app');
const prisma = require('../../prisma');
const { getAuthToken, ensureTestLab } = require('../setup');
const { mountUi, nativeFixture } = require('../helpers/qcWorksheetUi');
const english = require('../helpers/clientTranslation').localeTranslator();
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');
const { dryingRecord } = require('../helpers/preparationRecords');

const CLIENT = path.resolve(__dirname, '../../../client/src');
const read = file => fs.readFileSync(path.join(CLIENT, file), 'utf8');
function loadLocalDateTime() {
    const module = { exports: {} };
    vm.runInNewContext(esbuild.transformSync(read('utils/localDateTime.js'), { loader: 'js', format: 'cjs' }).code,
        { module, exports: module.exports, String, Number, Date });
    return module.exports;
}

describe('UX-003: the handover time saved is the one on screen', () => {
    const { toLocalDateTimeInput, localDateTimeInputToIso } = loadLocalDateTime();
    // Jest keeps its own copy of process.env, so each time zone runs in a fresh Node process.
    const inZone = (zone, instant, shown) => JSON.parse(require('node:child_process').execFileSync(process.execPath, ['-e', `
        const vm = require('node:vm'), module = { exports: {} };
        vm.runInNewContext(process.argv[1], { module, exports: module.exports, String, Number, Date });
        const u = module.exports;
        process.stdout.write(JSON.stringify({ shown: u.toLocalDateTimeInput(new Date(process.argv[2])), back: u.localDateTimeInputToIso(process.argv[3]) }));`,
    esbuild.transformSync(read('utils/localDateTime.js'), { loader: 'js', format: 'cjs' }).code, instant, shown], { env: { ...process.env, TZ: zone } }).toString());

    test.each([
        ['Africa/Tunis', '2026-12-27T12:54:00.000Z', '2026-12-27T13:54'],
        ['Africa/Maputo', '2026-12-27T11:54:00.000Z', '2026-12-27T13:54'],
        ['Africa/Maputo', '2026-12-26T22:30:00.000Z', '2026-12-27T00:30'],
        ['America/Guatemala', '2026-12-28T03:15:00.000Z', '2026-12-27T21:15'],
        ['UTC', '2026-12-27T13:54:00.000Z', '2026-12-27T13:54']
    ])('in %s the box shows local digits for %s and sends the same instant back', (zone, instant, shown) => {
        expect(inZone(zone, instant, shown)).toEqual({ shown, back: instant });
    });

    test('empty or unreadable values never invent a time', () => {
        expect(toLocalDateTimeInput('not a date')).toBe('');
        expect(localDateTimeInputToIso('')).toBeNull();
        expect(localDateTimeInputToIso('27/12/2026 13:54')).toBeNull();
    });

    test('the walk-in form and the box form no longer fill the time from UTC digits', () => {
        for (const file of ['pages/Reception.jsx', 'components/reception/BatchIntake.jsx']) {
            const source = read(file);
            expect(source).not.toMatch(/toISOString\(\)\.slice\(0, 16\)/);
            expect(source).toMatch(/localDateTimeInputToIso\(/);
        }
        expect(read('components/reception/BatchIntake.jsx')).toMatch(/deliveredAt: localDateTimeInputToIso\(consignment\.deliveredAt\)/);
        expect(read('pages/Reception.jsx')).not.toMatch(/new Date\(custodyHandoverAt\)\.toISOString\(\)/);
    });
});

describe('UX-001 and UX-018: a selected run decides which samples the worksheet uses', () => {
    const item = (id, extra = {}) => ({ workItemId: id, sampleId: id, sampleDisplayId: id, status: 'IN_PROGRESS',
        readiness: { isReady: true, blockers: [] }, numberFormat: { decimal: '.', thousands: null }, ...extra });
    async function inRun(props = {}) {
        const batch = nativeFixture();
        // wi-0 is the run's only sample. wi-other sits in another run, wi-done is finished.
        const rows = [item('wi-0'), item('wi-other'), item('wi-done', { status: 'SUBMITTED' })];
        const change = jest.fn();
        const view = mountUi('components/workbench/WorksheetArea.jsx', { activeGroup: { analysis: 'A', items: rows }, onDraftChange: change, onReviewRecord: jest.fn(), ...props },
            { responses: { '/api/qc/batches': [batch], '/api/qc/batches/worksheet-run': batch } });
        await view.render(); view.find('worksheet-run-select').props.onChange({ target: { value: batch.id } }); await view.render();
        return { view, change, batch };
    }

    test('paste only offers the run\'s own open samples and names the run when saving', async () => {
        const { view, change, batch } = await inRun();
        const paste = view.all().find(node => node.type === view.children['./PastePreviewModal']);
        expect(paste.props.currentItems.map(row => row.workItemId)).toEqual(['wi-0']);
        paste.props.onApply([{ workItemId: 'wi-other', value: '23.2' }, { workItemId: 'wi-done', value: '1' }, { workItemId: 'wi-0', value: '15.8' }]);
        expect(change).toHaveBeenCalledTimes(1);
        expect(change).toHaveBeenCalledWith('wi-0', '15.8', { batchId: batch.id });
    });

    test('without a run, paste still skips finished samples', async () => {
        const change = jest.fn();
        const view = mountUi('components/workbench/WorksheetArea.jsx', { activeGroup: { analysis: 'A', items: [item('one'), item('two', { status: 'SUBMITTED' })] },
            onDraftChange: change, onReviewRecord: jest.fn() });
        await view.render();
        const paste = view.all().find(node => node.type === view.children['./PastePreviewModal']);
        expect(paste.props.currentItems.map(row => row.workItemId)).toEqual(['one']);
        paste.props.onApply([{ workItemId: 'one', value: '6.1' }]);
        expect(change).toHaveBeenCalledWith('one', '6.1');
    });

    test('the phone card counts and steps through the run\'s samples only, and Table view stays reachable', async () => {
        const { view } = await inRun();
        const toggle = view.all().find(node => node.type === 'button' && node.props.title === english('workbenchUi.switchToSingleSampleCard'));
        expect(toggle.props.disabled).toBeFalsy();
        toggle.props.onClick(); await view.render();
        const card = view.all().find(node => node.type === view.children['./SingleSampleEditor']);
        expect(card.props.items.map(row => row.workItemId)).toEqual(['wi-0']);
        expect(card.props.currentIndex).toBe(0);
        expect(view.text()).toContain(english('workbenchUi.assignedSampleOne', { count: 1 }));
    });
});

describe('UX-001: the server checks run membership again when a run is named', () => {
    const lab = 'LAB-UX001';
    let token, actor;
    beforeAll(async () => {
        await ensureTestLab(lab, 'GTM');
        token = await getAuthToken('LAB_TECHNICIAN', lab); actor = jwt.decode(token);
    });
    async function fixture(batchId = null) {
        const sampleId = `SMP-UX001-${randomUUID()}`, workItemId = `WI-UX001-${randomUUID()}`;
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, assignedLab: lab, labId: sampleId, status: 'PROCESSING',
            dryingStatus: 'DONE', preparationStatus: 'DONE', requiredAnalyses: JSON.stringify(['PH_H2O']) } });
        const row = await createWorkItemFixture(prisma, { data: { id: workItemId, sampleId, labId: lab, assignedLab: lab, analysis: 'PH_H2O',
            assignedTo: actor.username, status: 'IN_PROGRESS', version: 0, ...(batchId && { batchId }) } });
        if (batchId) {
            const positionId = randomUUID();
            await prisma.batchPosition.create({ data: { id: positionId, batchId, position: 1, kind: 'SAMPLE', sampleId, provenance: 'NATIVE' } });
            await prisma.batchPositionWorkItem.create({ data: { id: randomUUID(), positionId, workItemId: row.id, analysisCode: 'PH_H2O' } });
        }
        return { sampleId, workItemId: row.id };
    }
    async function run(status) {
        const id = `RUN-UX001-${randomUUID()}`;
        await prisma.batch.create({ data: { id, labId: lab, analysis: 'PH_H2O', status, createdBy: 'fixture' } });
        return id;
    }
    const save = (workItemId, batchId) => request(app).post('/api/workbench/batch-save').set('Authorization', `Bearer ${token}`)
        .send({ draft: true, entries: [{ workItemId, value: '6.2', version: 0, draftVersion: 1, batchId }] });

    test('a sample from another run is refused and keeps no draft', async () => {
        const runId = await run('RUNNING');
        await fixture(runId); const other = await fixture();
        const response = await save(other.workItemId, runId);
        expect(response.status).toBe(422);
        expect(response.body.errors[0]).toMatchObject({ workItemId: other.workItemId, code: 'NOT_IN_RUN' });
        expect(await prisma.workItemDraft.count({ where: { workItemId: other.workItemId } })).toBe(0);
        expect((await prisma.workItem.findUnique({ where: { id: other.workItemId } })).status).toBe('IN_PROGRESS');
    });

    test('a closed or failed run takes no readings, an open one does', async () => {
        const closedRun = await run('QC_FAIL');
        const closed = await fixture(closedRun);
        const refused = await save(closed.workItemId, closedRun);
        expect(refused.status).toBe(422); expect(refused.body.errors[0].code).toBe('RUN_CLOSED');
        const openRun = await run('RUNNING');
        const open = await fixture(openRun);
        const saved = await save(open.workItemId, openRun);
        expect(saved.status).toBe(200); expect(saved.body.saved).toBe(1);
    });
});

describe('UX-002 and UX-009: equipment has to fit the job', () => {
    const lab = 'LAB-UX002';
    const asset = (name, assetType) => prisma.equipmentAsset.create({ data: { id: randomUUID(), labId: lab, name, assetType, status: 'IN_SERVICE', criticality: 'IMPORTANT' } });
    let phMeter, oven, spectrometer;
    beforeAll(async () => {
        await ensureTestLab(lab, 'GTM');
        await prisma.equipmentMethodEligibility.deleteMany({ where: { labId: lab } });
        phMeter = await asset('Bench pH Meter 01', 'PH_METER'); oven = await asset('Oven 40 °C', 'OVEN'); spectrometer = await asset('Alpha MIR', 'SPECTROMETER');
    });
    afterAll(() => prisma.equipmentMethodEligibility.deleteMany({ where: { labId: lab } }));

    test('the shipped default keeps meters away from scans and ovens, unknown jobs and types are not judged', () => {
        const { typeFitsJob } = require('../../services/equipmentSuitabilityService');
        expect(typeFitsJob('SPEC_MIR', 'PH_METER')).toBe(false);
        expect(typeFitsJob('SPEC_NIR', 'SPECTROMETER')).toBe(true);
        expect(typeFitsJob('DRYING', 'PH_METER')).toBe(false);
        expect(typeFitsJob('DRYING', 'OVEN')).toBe(true);
        expect(typeFitsJob('PH_H2O', 'PH_METER')).toBe(true);
        expect(typeFitsJob('DRYING', 'MuffleFurnace')).toBe(true);
    });

    test('without the lab\'s own links, a scan or drying task is only offered instruments that can do it', async () => {
        const { eligibleEquipmentForItem } = require('../../services/workbenchReadinessService');
        const mir = await eligibleEquipmentForItem(prisma, { analysis: 'SPEC_MIR' }, lab);
        expect(mir.eligibleEquipment.map(row => row.id)).toEqual([spectrometer.id]);
        const drying = await eligibleEquipmentForItem(prisma, { analysis: 'DRYING' }, lab);
        expect(drying.eligibleEquipment.map(row => row.id)).toEqual([oven.id]);
    });

    test('oven drying with a pH meter is refused; the oven is accepted; the lab\'s own link list wins', async () => {
        const { validateRecords } = require('../../services/preparationRecordService');
        const sample = { assignedLab: lab, labId: lab };
        await expect(validateRecords(prisma, { gate: 'DRYING', sample, records: [dryingRecord({ equipmentId: phMeter.id })] }))
            .rejects.toMatchObject({ statusCode: 422, code: 'PREPARATION_EQUIPMENT_UNSUITABLE' });
        await expect(validateRecords(prisma, { gate: 'DRYING', sample, records: [dryingRecord({ equipmentId: oven.id })] })).resolves.toBeTruthy();
        await prisma.equipmentMethodEligibility.create({ data: { id: randomUUID(), labId: lab, analysisCode: 'DRYING', eligibleEquipmentIds: JSON.stringify([phMeter.id]), isRequired: false } });
        try {
            await expect(validateRecords(prisma, { gate: 'DRYING', sample, records: [dryingRecord({ equipmentId: phMeter.id })] })).resolves.toBeTruthy();
            await expect(validateRecords(prisma, { gate: 'DRYING', sample, records: [dryingRecord({ equipmentId: oven.id })] }))
                .rejects.toMatchObject({ code: 'PREPARATION_EQUIPMENT_UNSUITABLE' });
        } finally { await prisma.equipmentMethodEligibility.deleteMany({ where: { labId: lab } }); }
    });

    test('a spectral commit with a pH meter is refused before anything is written', async () => {
        const token = await getAuthToken('LAB_TECHNICIAN', lab);
        const manifestId = `ux002-${randomUUID()}`;
        const dir = path.join(require('../../utils/uploadFiles').uploadsRoot(), 'staging', manifestId);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ manifestId, createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 3600000).toISOString(), labId: lab, equipmentId: phMeter.id,
            items: [{ id: 'one', filename: 'one.csv', modality: 'MIR' }] }));
        try {
            const refused = await request(app).post('/api/spectral/batch/commit').set('Authorization', `Bearer ${token}`).send({ manifestId, equipmentId: phMeter.id });
            expect(refused.status).toBe(400);
            expect(refused.body).toMatchObject({ error: 'EQUIPMENT_NOT_SUITABLE', reason: 'WRONG_INSTRUMENT_TYPE' });
            expect(await prisma.spectralData.count({ where: { equipmentId: phMeter.id } })).toBe(0);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
});

describe('UX-002: the scan wizard never picks an instrument that cannot scan', () => {
    test('a pH meter is not offered or picked, and a lone spectrometer is', async () => {
        const base = { isOpen: true, onClose: jest.fn(), modality: 'SPEC_MIR', items: [], onComplete: jest.fn() };
        const meterOnly = mountUi('components/workbench/SpectralIntakeModal.jsx', { ...base, eligibleEquipment: [{ id: 'ph', name: 'Bench pH Meter 01', assetType: 'PH_METER', status: 'IN_SERVICE' }] });
        await meterOnly.render();
        const select = meterOnly.all().find(node => node.type === 'select');
        expect(select.props.value).toBe('');
        expect(meterOnly.text()).not.toContain('Bench pH Meter 01');
        expect(meterOnly.find('spectral-instrument-hint').props.children).toBe('spectralUi.noSpectrometer');
        const mixed = mountUi('components/workbench/SpectralIntakeModal.jsx', { ...base, eligibleEquipment: [
            { id: 'ph', name: 'Bench pH Meter 01', assetType: 'PH_METER', status: 'IN_SERVICE' },
            { id: 'spec', name: 'Lab spectrometer', assetType: 'SPECTROMETER', status: 'IN_SERVICE' }] });
        await mixed.render();
        expect(mixed.all().find(node => node.type === 'select').props.value).toBe('spec');
    });
});
