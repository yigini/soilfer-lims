// Pip's UX audit, Dec 2026, reception and drying:
// UX-017 drying "ready" with empty fields, UX-008 sign-off box, UX-015 project package and late mass check,
// UX-028 NaN location. UX-016 (box checks) is tested with the box form in audit_0_12_batch_intake_components.
const fs = require('node:fs'), path = require('node:path'), { randomUUID } = require('node:crypto');
const prisma = require('../../prisma');
const { mountUi } = require('../helpers/qcWorksheetUi');

const CLIENT = path.resolve(__dirname, '../../../client/src');
const read = file => fs.readFileSync(path.join(CLIENT, file), 'utf8');
const hour = 3600000;
const complete = (extra = {}) => ({ gateCode: 'DRYING', method: 'OVEN_40', temperatureC: '40',
    startedAt: new Date(Date.now() - 4 * hour).toISOString(), endedAt: new Date(Date.now() - hour).toISOString(), ...extra });

describe('UX-017: a drying record is only "ready" when its required fields are filled', () => {
    const { missingPreparationFields, itemMissingFields } = mountUi('components/workbench/preparationRequired.js').moduleExports;

    test('missing fields mirror the server\'s required fields, and an end before the start counts', () => {
        expect(missingPreparationFields(['DRYING'], [{ gateCode: 'DRYING', method: 'OVEN_40' }]).map(row => row.field))
            .toEqual(['temperatureC', 'startedAt', 'endedAt']);
        expect(missingPreparationFields(['DRYING'], [complete()])).toEqual([]);
        expect(missingPreparationFields(['DRYING'], [complete({ endedAt: new Date(Date.now() - 5 * hour).toISOString() })]))
            .toEqual([{ code: 'DRYING', field: 'endedAt' }]);
        expect(missingPreparationFields(['SIEVING'], [{ gateCode: 'SIEVING' }]).map(row => row.field))
            .toEqual(['massBeforeG', 'sieveMm', 'coarseFractionG', 'startedAt', 'endedAt']);
        expect(itemMissingFields({ analysis: 'PH_H2O' })).toEqual([]);
        expect(itemMissingFields({ analysis: 'DRYING', draft: { records: [complete()] } })).toEqual([]);
    });

    test('ticked checks with empty fields list what is missing and offer no confirm button', async () => {
        const base = { analysis: 'DRYING', checks: [true, true, true], onChange: jest.fn(), onRecordsChange: jest.fn(), onConfirm: jest.fn() };
        const empty = mountUi('components/workbench/OperationalTaskEditor.jsx', { ...base, records: [{ gateCode: 'DRYING', method: 'OVEN_40' }] });
        await empty.render();
        expect(empty.find('preparation-missing-fields')).toBeDefined();
        expect(empty.text()).not.toContain('plainLabels.confirmWorkDone');
        expect(empty.text()).not.toContain('workbenchRare.checklistComplete');
        const fields = empty.all().find(node => node.type === empty.children['./PreparationRecordFields']);
        expect(fields.props.missing.map(row => row.field)).toEqual(['temperatureC', 'startedAt', 'endedAt']);

        const filled = mountUi('components/workbench/OperationalTaskEditor.jsx', { ...base, records: [complete()] });
        await filled.render();
        expect(filled.find('preparation-missing-fields')).toBeUndefined();
        expect(filled.text()).toContain('plainLabels.confirmWorkDone');
    });

    test('the record fields mark required inputs and flag the missing ones', async () => {
        const view = mountUi('components/workbench/PreparationRecordFields.jsx', { steps: ['DRYING'], records: [{ gateCode: 'DRYING' }],
            onChange: jest.fn(), missing: [{ code: 'DRYING', field: 'temperatureC' }] });
        await view.render();
        expect(view.find('prep-DRYING-temperatureC').props['aria-invalid']).toBe(true);
        expect(view.find('prep-DRYING-method').props['aria-required']).toBe('true');
        expect(view.find('prep-DRYING-massBeforeG').props['aria-required']).toBeUndefined();
    });

    test('the worksheet row and the inspector say "Fill in the record" instead of Ready', async () => {
        const item = { workItemId: 'dry-1', sampleId: 's1', sampleDisplayId: 's1', analysis: 'DRYING', status: 'ASSIGNED',
            readiness: { isReady: true, blockers: [] }, draft: { records: [{ gateCode: 'DRYING', method: 'OVEN_40' }] } };
        const sheet = mountUi('components/workbench/WorksheetArea.jsx', { activeGroup: { analysis: 'DRYING', items: [item] }, onDraftChange: jest.fn(), onReviewRecord: jest.fn() });
        await sheet.render();
        expect(sheet.find('record-incomplete-dry-1')).toBeDefined();
        const inspector = mountUi('components/workbench/WorkbenchInspector.jsx', { selectedItem: item },
            { modules: { '../../context/useSimpleLab': { __esModule: true, default: () => false } } });
        await inspector.render();
        expect(inspector.find('inspector-record-incomplete')).toBeDefined();
    });
});

describe('UX-008: completing intake is the acknowledgement, never a separate box', () => {
    test('the Handover step has no sign-off box; it explains that completing intake acknowledges receipt', () => {
        const source = read('pages/Reception.jsx');
        expect(source).not.toMatch(/Officer Sign-Off Confirmed/);
        expect(source).not.toMatch(/custodyCounterSigned/);
        expect(source).toMatch(/counterSigned: true/);
        expect(source).toMatch(/receptionDesk\.submitAcknowledges/);
        for (const locale of ['en', 'fr', 'pt', 'es', 'es-419'])
            expect(JSON.parse(read(`translations/${locale}.json`)).receptionDesk.submitAcknowledges).toEqual(expect.any(String));
    });

    test('an explicit "not signed off" is refused and writes no receipt', async () => {
        const { acknowledgeReceipt } = require('../../services/custodyService');
        const actor = { id: 'ux008-officer', username: 'ux008-officer', role: 'SAMPLE_RECEPTION', labId: 'LAB-UX008' };
        const sample = { id: `SMP-UX008-${randomUUID()}`, assignedLab: 'LAB-UX008', labId: 'LAB-UX008' };
        await expect(prisma.$transaction(tx => acknowledgeReceipt(tx, { sample, actor, input: { coc: { counterSigned: false } } })))
            .rejects.toMatchObject({ code: 'CUSTODY_ACKNOWLEDGEMENT_REQUIRED', statusCode: 422 });
        expect(await prisma.custodyEvent.count({ where: { sampleId: sample.id } })).toBe(0);
    });
});

describe('UX-015 and UX-028: project package, mass check and location heading', () => {
    const source = read('pages/Reception.jsx');

    test('a looked-up project bag gets the project default back after the lookup clears the form', () => {
        const lookup = source.slice(source.indexOf('const handleLookup = async'), source.indexOf('// Helper to apply project defaults'));
        expect(lookup).toMatch(/setSelectedGroup\(''\)/);
        // The old guard read the bundle from before that clear, so the default never came back.
        expect(lookup).not.toMatch(/if \(!selectedGroup\)/);
        expect(lookup).not.toMatch(/!selectedGroup && found\.projectId/);
        expect(lookup.match(/setSelectedGroup\(proj\.defaultAnalysisBundle\)/g)).toHaveLength(2);
    });

    test('a mass shortfall is raised on the Analyses step with a link to the acknowledgement, and a refusal opens that step', () => {
        expect(source).toMatch(/data-testid="analyses-mass-deficit"/);
        expect(source).toMatch(/data-field-key="massDeficit"/);
        expect(source).toMatch(/isMassDeficient && !massWarningAcknowledged \? goToMassAcknowledgement\(\) : setMobileStep\('receipt'\)/);
        expect(source).toMatch(/setMobileStep\(validationStep\(firstErrorKey\)\)/);
        expect(source).toMatch(/massDeficit: 'condition'/);
        for (const locale of ['en', 'fr', 'pt', 'es', 'es-419']) {
            const desk = JSON.parse(read(`translations/${locale}.json`)).receptionDesk;
            expect(desk.massDeficitAfterAnalyses).toEqual(expect.stringContaining('{deficit}'));
            expect(desk.goToMassAcknowledgement).toEqual(expect.any(String));
        }
    });

    test('the location heading only shows real numbers', () => {
        expect(source).not.toMatch(/\{resolvedCoordinates && \(\s*<span className="text-\[11px\] font-mono/);
        expect(source).toMatch(/Number\.isFinite\(parseFloat\(resolvedCoordinates\?\.lat\)\) && Number\.isFinite\(parseFloat\(resolvedCoordinates\?\.lng\)\)/);
    });
});
