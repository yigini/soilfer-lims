const fs = require('fs');
const path = require('path');
const vm = require('vm');
const esbuild = require('../../../client/node_modules/esbuild');
const React = require('../../../client/node_modules/react');

function elements(node, predicate) {
    if (Array.isArray(node)) return node.flatMap(child => elements(child, predicate));
    if (!node || typeof node !== 'object') return [];
    return [...(predicate(node) ? [node] : []), ...elements(node.props?.children, predicate)];
}
function text(node) {
    if (Array.isArray(node)) return node.map(text).join(' ');
    return node && typeof node === 'object' ? text(node.props?.children) : String(node ?? '');
}
function harness(name, { answerChecks = true } = {}) {
    const states = [], effects = [], cleanups = [], children = {};
    let stateIndex = 0, effectIndex = 0;
    const axios = { get: jest.fn().mockResolvedValue({ data: [] }), post: jest.fn().mockImplementation(async url =>
        ({ data: url.endsWith('mass-check') ? { totalRequiredMass: 150 } : { success: false } })) };
    const hooks = { ...React, useState(initial) {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
        return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    }, useRef: () => ({ current: null }), useEffect(fn, deps) {
        const index = effectIndex++;
        if (JSON.stringify(effects[index]) !== JSON.stringify(deps)) {
            cleanups[index]?.(); effects[index] = deps; cleanups[index] = fn();
        }
    } };
    const module = { exports: {} };
    const source = fs.readFileSync(path.resolve(__dirname, `../../../client/src/components/reception/${name}.jsx`), 'utf8');
    const code = esbuild.transformSync(source, { loader: 'jsx', format: 'cjs' }).code;
    const alert = jest.fn();
    vm.runInNewContext(code, { module, exports: module.exports, console, alert, confirm: () => true,
        localStorage: { getItem: () => null }, window: { addEventListener() {}, removeEventListener() {} },
        require: dependency => {
            if (dependency === 'react') return hooks;
            if (dependency === 'axios') return axios;
            if (dependency === 'lucide-react') return new Proxy({}, { get: () => () => null });
            if (dependency.includes('LanguageContext')) return { useLanguage: () => ({
                t: (key, params) => params?.row ? `${key} ${params.row} ${params.id ?? ''}: ${params.message}`
                    : params?.message ? `${key}: ${params.message}` : params?.ids ? `${key} ${params.count}: ${params.ids}` : key
            }) };
            if (dependency.includes('useIntakeRules')) return () => ({ rules: require('../helpers/intakeRulesFixture')() });
            if (dependency.includes('audioCues')) return { playSuccessChime() {}, playErrorBuzz() {} };
            if (dependency.includes('coordParser')) return { parseCoordinates: () => ({ lat: 14.5, lng: -89.4, uncertaintyM: 10 }) };
            if (dependency.includes('spreadsheetImport')) return { MAX_FILE_SIZE: 5242880 };
            if (dependency === 'xlsx') return {};
            const util = ['sampleDepth', 'bagSampling', 'localDateTime'].find(name => dependency.includes(`utils/${name}`));
            if (util) {
                const utilModule = { exports: {} };
                vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.resolve(__dirname, `../../../client/src/utils/${util}.js`), 'utf8'), { loader: 'js', format: 'cjs' }).code,
                    { module: utilModule, exports: utilModule.exports, JSON, Number, String, Object, Date, Set });
                return utilModule.exports;
            }
            const child = path.basename(dependency);
            return children[child] || (children[child] = () => null);
        }
    });
    // UX-016: the box refuses to submit with its checks unanswered. These tests are about other things,
    // so the checks are answered (all pass) unless a test asks to leave them open.
    const render = (props = {}) => {
        stateIndex = 0; effectIndex = 0;
        const tree = module.exports.default(props);
        const checklist = answerChecks && elements(tree, node => node.type === children.ComplianceChecklist)[0];
        if (checklist && checklist.props.rules) {
            const items = { ...(checklist.props.value?.items || {}) };
            const open = Object.entries(checklist.props.rules.criteria || {}).filter(([key, rule]) => rule?.enabled && rule?.required && !items[key]?.status);
            if (open.length) {
                open.forEach(([key]) => { items[key] = { status: 'PASS' }; });
                checklist.props.onChange({ ...checklist.props.value, items });
                stateIndex = 0; effectIndex = 0;
                return module.exports.default(props);
            }
        }
        return tree;
    };
    return { states, children, axios, alert, render };
}
const button = (tree, label) => elements(tree, node => node.type === 'button').find(node => text(node).includes(label));
const field = (tree, label) => elements(tree, node => node.props?.['aria-label'] === label)[0];
const settle = () => new Promise(setImmediate);

describe('Audit 0.12: batch observation entry and explicit actions', () => {
    test('a lab-less global admin must pick an active lab and sees the server message', async () => {
        const h = harness('BatchIntake'), props = { user: { role: 'SUPER_ADMIN', labId: null } };
        h.axios.get.mockResolvedValue({ data: [{ id: 'active', name: 'Active Lab', code: 'A', isActive: true },
            { id: 'inactive', name: 'Inactive Lab', code: 'I', isActive: false }] });
        let tree = h.render(props);
        elements(tree, node => node.type === h.children.ManifestImportModal)[0].props.onImport([{ originalId: 'bag', status: 'ACCEPTED' }]);
        await settle(); tree = h.render(props);
        const picker = elements(tree, node => node.props?.id === 'batch-receiving-lab')[0];
        expect(elements(picker, node => node.type === 'option').map(node => node.props.value)).toEqual(['', 'active']);
        // Without a lab the button stays clickable: it marks the lab in red and says what is missing, and nothing is sent.
        expect(button(tree, 'batchReception.submit').props['aria-disabled']).toBe(true);
        await button(tree, 'batchReception.submit').props.onClick();
        tree = h.render(props);
        expect(elements(tree, node => node.props?.id === 'batch-receiving-lab')[0].props['aria-invalid']).toBe(true);
        expect(elements(tree, node => node.props?.['data-testid'] === 'box-missing-fields')).toHaveLength(1);
        expect(h.axios.post).not.toHaveBeenCalledWith('/api/reception/consignments', expect.anything());
        elements(tree, node => node.props?.id === 'batch-receiving-lab')[0].props.onChange({ target: { value: 'active' } });
        tree = h.render(props); await settle();
        expect(elements(tree, node => node.props?.id === 'batch-receiving-lab')[0].props['aria-invalid']).toBe(false);
        // Render again once the box's sample-ID check (already received / not in Kobo) has answered.
        tree = h.render(props);
        expect(h.axios.post).toHaveBeenCalledWith('/api/reception/mass-check', expect.objectContaining({ assignedLab: 'active' }));
        h.axios.post.mockRejectedValueOnce({ response: { data: { message: 'Choose an active lab.', error: 'GENERIC' } }, message: '403' });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        try { await button(tree, 'batchReception.submit').props.onClick(); } finally { jest.restoreAllMocks(); }
        expect(h.axios.post).toHaveBeenCalledWith('/api/reception/consignments', expect.objectContaining({ assignedLab: 'active' }));
        expect(h.alert).toHaveBeenCalledWith('batchIntake.submissionFailed: Choose an active lab.');
    });

    test('batch refusal lists each row and shows a taken-ID conflict without duplicating its message', async () => {
        const h = harness('BatchIntake'), props = { user: { role: 'SAMPLE_RECEPTION', labId: 'lab' } };
        let tree = h.render(props);
        elements(tree, node => node.type === h.children.ManifestImportModal)[0].props.onImport([
            { originalId: 'bag-1', status: 'ACCEPTED' }, { originalId: 'bag-2', status: 'ACCEPTED' }
        ]);
        h.render(props); await settle(); tree = h.render(props);
        const submit = async (status, data) => {
            h.axios.post.mockRejectedValueOnce({ response: { status, data } });
            await button(tree, 'batchReception.submit').props.onClick();
        };

        jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await submit(422, { error: 'Rows failed validation.', errors: [
                { row: 1, originalId: 'bag-1', message: 'This ID occurs twice.' },
                { row: 2, originalId: 'bag-2', message: 'Sample intake is locked.' }
            ] });
            expect(h.alert).toHaveBeenLastCalledWith([
                'batchIntake.submissionFailed: Rows failed validation.',
                'batchIntake.submissionRowError 1 bag-1: This ID occurs twice.',
                'batchIntake.submissionRowError 2 bag-2: Sample intake is locked.'
            ].join('\n'));

            await submit(409, { code: 'SAMPLE_ID_IN_USE', row: 2, originalId: 'bag-2', message: 'This sample ID is already registered.' });
            expect(h.alert).toHaveBeenLastCalledWith(
                'batchIntake.submissionFailed: batchIntake.submissionRowError 2 bag-2: This sample ID is already registered.');

            // #504: Kobo duplicate holds are grouped into one plain message that names the IDs.
            await submit(422, { error: 'PROVENANCE_HOLD', code: 'AMBIGUOUS_PROVENANCE_HOLD', errors: [
                { row: 1, originalId: 'bag-1', code: 'AMBIGUOUS_PROVENANCE_HOLD', sourceConflict: true, message: 'Resolve all sample holds before physical intake.' },
                { row: 2, originalId: 'bag-2', code: 'AMBIGUOUS_PROVENANCE_HOLD', sourceConflict: true, message: 'Resolve all sample holds before physical intake.' }
            ] });
            expect(h.alert).toHaveBeenLastCalledWith('batchIntake.submissionFailed: batchIntake.koboConflictIds 2: bag-1, bag-2');

            await submit(422, { error: 'Rows failed validation.', errors: [
                { row: 1, originalId: 'bag-1', code: 'SAMPLE_HELD', message: 'Resolve all sample holds before acceptance.' },
                { row: 2, originalId: 'bag-2', message: 'Sample intake is locked.' }
            ] });
            expect(h.alert).toHaveBeenLastCalledWith([
                'batchIntake.submissionFailed: batchIntake.heldIds 1: bag-1',
                'batchIntake.submissionRowError 2 bag-2: Sample intake is locked.'
            ].join('\n'));
        } finally { jest.restoreAllMocks(); }
    });

    test('bulk inputs do not apply to scanned rows until clicked; audit payload freezes the actual applied values', async () => {
        const h = harness('BatchIntake'), props = { analysisGroups: [{ id: 'group', analyses: ['PH_H2O'] }] };
        let tree = h.render(props);
        expect(field(tree, 'batchIntake.massToApply').props.value).toBe('');
        expect(field(tree, 'batchIntake.moistureToApply').props.value).toBe('');
        field(tree, 'batchIntake.massToApply').props.onChange({ target: { value: '550' } });
        field(tree, 'batchIntake.moistureToApply').props.onChange({ target: { value: 'MOIST' } });
        tree = h.render(props);
        const scan = elements(tree, node => node.type === 'input' && node.props.placeholder === 'batchReception.scanPlaceholder')[0];
        scan.props.onChange({ target: { value: 'bag-1' } });
        tree = h.render(props); await button(tree, 'samples.addSample').props.onClick(); tree = h.render(props); await settle();
        expect(text(tree)).toContain('batchIntake.massNotRecorded');
        const submit = async () => { tree = h.render(props); await button(tree, 'batchReception.submit').props.onClick();
            return h.axios.post.mock.calls.filter(([url]) => url === '/api/reception/consignments').at(-1)[1]; };
        let payload = await submit();
        expect(payload.samples[0]).toMatchObject({ receivedMass: null, moistureOnArrival: null, massWarningAcknowledged: false, positionalUncertaintyM: null });
        expect(payload.bulkApplications).toEqual([]);
        // Only the box checks the harness answered (UX-016); nothing from the bulk inputs.
        expect(payload.defaults.checklist.items).toEqual(Object.fromEntries(Object.entries(require('../helpers/intakeRulesFixture')().criteria)
            .filter(([, rule]) => rule.enabled && rule.required).map(([key]) => [key, { status: 'PASS' }])));
        expect(payload.defaults.samplingDetails).toEqual({});
        expect(payload.samples[0]).not.toHaveProperty('depthTopCm');
        expect(payload.samples[0]).not.toHaveProperty('depthBottomCm');
        button(h.render(props), 'batchIntake.applyToAll').props.onClick();
        tree = h.render(props);
        field(tree, 'batchIntake.massToApply').props.onChange({ target: { value: '650' } });
        payload = await submit();
        expect(payload.samples[0]).toMatchObject({ receivedMass: 550, moistureOnArrival: 'MOIST', massWarningAcknowledged: false });
        expect(payload.defaults).not.toHaveProperty('receivedMass');
        expect(payload.bulkApplications).toEqual([{ fields: { receivedMass: 550, moistureOnArrival: 'MOIST' }, sampleIds: ['bag-1'] }]);
    });
    test('a low-mass row is visibly warned, acknowledgement is explicit, and editing its mass resets it', async () => {
        const h = harness('BatchIntake'), props = { analysisGroups: [{ id: 'group', analyses: ['PH_H2O'] }] };
        let tree = h.render(props);
        elements(tree, node => node.type === h.children.ManifestImportModal)[0].props.onImport([{ originalId: 'low', status: 'ACCEPTED', receivedMass: 60 }]);
        h.render(props); await settle(); tree = h.render(props);
        expect(text(tree)).toContain('batchIntake.massDeficit');
        let checkbox = elements(tree, node => node.type === 'input' && node.props.type === 'checkbox')[0];
        expect(checkbox.props.checked).toBe(false);
        checkbox.props.onChange({ target: { checked: true } });
        tree = h.render(props); await button(tree, 'batchReception.submit').props.onClick();
        expect(h.axios.post.mock.calls.filter(([url]) => url === '/api/reception/consignments').at(-1)[1].samples[0].massWarningAcknowledged).toBe(true);
        tree = h.render(props); elements(tree, node => node.props?.title === 'batchReception.editException')[0].props.onClick();
        tree = h.render(props); elements(tree, node => node.type === h.children.BatchExceptionModal)[0].props.onSave({ originalId: 'low', status: 'ACCEPTED', receivedMass: 70 });
        checkbox = elements(h.render(props), node => node.type === 'input' && node.props.type === 'checkbox')[0];
        expect(checkbox.props.checked).toBe(false);
    });
    test('UX-016: scanned bags are not called accepted, and unanswered box checks stop the box before anything is sent', async () => {
        const h = harness('BatchIntake', { answerChecks: false }), props = { user: { role: 'SAMPLE_RECEPTION', labId: 'lab' } };
        let tree = h.render(props);
        elements(tree, node => node.type === h.children.ManifestImportModal)[0].props.onImport([
            { originalId: 'bag-18', status: 'ACCEPTED' }, { originalId: 'bag-19', status: 'ACCEPTED' }]);
        h.render(props); await settle(); tree = h.render(props);
        const testid = id => elements(tree, node => node.props?.['data-testid'] === id);
        expect(testid('box-row-scanned')).toHaveLength(2);
        expect(text(tree)).not.toContain('status.ACCEPTED');
        expect(testid('box-checks-pending')).toHaveLength(1);
        expect(text(tree)).not.toContain('batchReception.ready');
        await button(tree, 'batchReception.submit').props.onClick();
        tree = h.render(props);
        expect(h.axios.post).not.toHaveBeenCalledWith('/api/reception/consignments', expect.anything());
        expect(testid('box-checks-missing')).toHaveLength(1);
        const checklist = elements(tree, node => node.type === h.children.ComplianceChecklist)[0];
        const items = Object.fromEntries(Object.entries(checklist.props.rules.criteria).filter(([, rule]) => rule.enabled && rule.required).map(([key]) => [key, { status: 'PASS' }]));
        checklist.props.onChange({ ...checklist.props.value, items });
        tree = h.render(props);
        expect(testid('box-checks-pending')).toHaveLength(0);
        expect(testid('box-checks-missing')).toHaveLength(0);
        expect(text(tree)).toContain('batchReception.ready');
    });

    test('opening and saving the row editor never invents moisture', () => {
        const h = harness('BatchExceptionModal'), save = jest.fn();
        const tree = h.render({ isOpen: true, sample: { originalId: 'blank', receivedMass: null, moistureOnArrival: null }, onSave: save, onClose() {} });
        expect(elements(tree, node => node.type === 'select').some(node => node.props.value === '')).toBe(true);
        elements(tree, node => node.type === 'button' && node.props.onClick?.name === 'handleApply')[0].props.onClick();
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ receivedMass: null, moistureOnArrival: null }));
    });
    test.each([false, true])('manifest preview ignores coordinate-derived accuracy and retains an explicitly mapped value (%s)', supplied => {
        const h = harness('ManifestImportModal');
        h.states[0] = 2; h.states[4] = [{ id: 'bag', coordinates: '14.5, -89.4', accuracy: 8.4 }];
        h.states[5] = ['id', 'coordinates', 'accuracy'];
        h.states[6] = { sampleId: 'id', coordinates: 'coordinates', ...(supplied ? { positionalUncertaintyM: 'accuracy' } : {}) };
        const tree = h.render({ isOpen: true, onClose() {}, onImport() {} });
        button(tree, 'Preview & Validate').props.onClick();
        expect(h.states[7][0].positionalUncertaintyM).toBe(supplied ? 8.4 : null);
    });
    test('all five locales provide the observation and warning labels', () => {
        const keys = Object.keys(require('../../../client/src/translations/en.json').batchIntake);
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const labels = require(`../../../client/src/translations/${locale}.json`).batchIntake;
            expect(Object.keys(labels)).toEqual(keys);
            expect(Object.values(labels).every(value => typeof value === 'string' && value.length)).toBe(true);
        }
    });
    test('#505: a project box picks awaiting samples, fills the project layer depth, and flags held rows before submit', async () => {
        const projects = [{ id: 'p1', code: 'KOBOTEST', policyConfig: JSON.stringify({ sample: { layerDepths: { D1: { topCm: 0, bottomCm: 20 } } } }) }];
        const h = harness('BatchIntake'), props = { user: { role: 'SAMPLE_RECEPTION', labId: 'lab' }, availableProjects: projects, initialProjectCode: 'KOBOTEST' };
        let tree = h.render(props);
        const open = elements(tree, node => node.props?.['data-testid'] === 'open-awaiting-picker')[0];
        expect(open).toBeDefined();
        open.props.onClick(); tree = h.render(props);
        const picker = elements(tree, node => node.type === h.children.AwaitingArrivalPicker)[0];
        expect(picker.props.projectCode).toBe('KOBOTEST');
        picker.props.onAdd([
            { id: 's1', originalId: 'GHA-1-T', depthLayer: 'D1', depthTopCm: null, depthBottomCm: null, held: false },
            { id: 's2', originalId: 'GHA-2-T', depthLayer: 'D1', depthTopCm: 5, depthBottomCm: 15, held: false },
            { id: 's3', originalId: 'GHA-3-T', depthLayer: 'D2', held: true }
        ]);
        h.render(props); await settle(); tree = h.render(props);
        const depthCells = elements(tree, node => node.props?.['data-testid'] === 'box-row-depth').map(text);
        expect(depthCells.some(cell => cell.includes('D1 · 0–20 cm') && cell.includes('batchReception.projectDefault'))).toBe(true);
        expect(depthCells.some(cell => cell.includes('D1 · 5–15 cm') && !cell.includes('batchReception.projectDefault'))).toBe(true);
        const banner = elements(tree, node => node.props?.role === 'alert' && text(node).includes('batchReception.heldInBox'))[0];
        expect(text(banner)).toContain('GHA-3-T');

        elements(tree, node => node.props?.['data-testid'] === 'remove-held-rows')[0].props.onClick();
        h.render(props); await settle(); tree = h.render(props);
        expect(elements(tree, node => node.props?.['data-testid'] === 'remove-held-rows')).toHaveLength(0);

        h.axios.post.mockResolvedValueOnce({ data: { success: false } });
        await button(tree, 'batchReception.submit').props.onClick();
        const payload = h.axios.post.mock.calls.find(([url]) => url === '/api/reception/consignments')[1];
        expect(payload.consignment.projectCode).toBe('KOBOTEST');
        const rows = Object.fromEntries(payload.samples.map(row => [row.originalId, row]));
        expect(Object.keys(rows).sort()).toEqual(['GHA-1-T', 'GHA-2-T']);
        expect(rows['GHA-1-T']).toEqual(expect.objectContaining({ sampleId: 's1', depthTopCm: 0, depthBottomCm: 20,
            samplingDetails: { depthSource: 'PROJECT_LAYER_DEFAULT', depthLayer: 'D1' } }));
        expect(rows['GHA-2-T'].samplingDetails).toBeUndefined();
        expect(rows['GHA-2-T'].depthTopCm).toBeUndefined();   // recorded Kobo depth stays on the sample; nothing overrides it
        for (const row of payload.samples) for (const key of ['held', 'depthLayer', 'depthSource']) expect(row).not.toHaveProperty(key);
    });
    test('a bag whose Kobo record needs checking blocks the box until it is taken out', async () => {
        const projects = [{ id: 'p1', code: 'KOBOTEST' }];
        const h = harness('BatchIntake'), props = { user: { role: 'SAMPLE_RECEPTION', labId: 'lab' }, availableProjects: projects, initialProjectCode: 'KOBOTEST' };
        let tree = h.render(props);
        elements(tree, node => node.props?.['data-testid'] === 'open-awaiting-picker')[0].props.onClick(); tree = h.render(props);
        elements(tree, node => node.type === h.children.AwaitingArrivalPicker)[0].props.onAdd([
            { id: 's1', originalId: 'GHA-1-T', depthLayer: 'D1', held: false, koboCheck: false },
            { id: 's2', originalId: 'GHA-2-T', depthLayer: 'D1', held: false, koboCheck: true }
        ]);
        h.render(props); await settle(); tree = h.render(props);
        expect(text(elements(tree, node => node.props?.['data-testid'] === 'box-kobo-check')[0])).toContain('GHA-2-T');
        expect(elements(tree, node => node.props?.['data-testid'] === 'box-row-kobo-check')).toHaveLength(1);

        h.alert.mockClear();
        await button(tree, 'batchReception.submit').props.onClick();
        expect(h.alert).toHaveBeenCalledWith(expect.stringContaining('batchReception.koboCheckBlock'));
        expect(h.axios.post.mock.calls.some(([url]) => url === '/api/reception/consignments')).toBe(false);

        elements(tree, node => node.props?.['data-testid'] === 'remove-kobo-check-rows')[0].props.onClick();
        h.render(props); await settle(); tree = h.render(props);
        expect(elements(tree, node => node.props?.['data-testid'] === 'box-kobo-check')).toHaveLength(0);
        h.axios.post.mockResolvedValueOnce({ data: { success: false } });
        await button(tree, 'batchReception.submit').props.onClick();
        const payload = h.axios.post.mock.calls.find(([url]) => url === '/api/reception/consignments')[1];
        expect(payload.samples.map(row => row.originalId)).toEqual(['GHA-1-T']);
        expect(payload.samples[0]).not.toHaveProperty('koboCheck');
    });
    test("the box takes the project's analysis bundle as its default, and keeps a bundle picked by hand", async () => {
        const groups = [{ id: 'BASIC', name: 'Basic', analyses: ['PH_H2O'] }, { id: 'SOILFER4', name: 'Soilfer4', analyses: ['PH_H2O', 'SOC'] }];
        const projects = [{ id: 'p1', code: 'KOBOTEST', defaultAnalysisBundle: 'SOILFER4' }];
        const h = harness('BatchIntake'), props = { user: { role: 'SAMPLE_RECEPTION', labId: 'lab' }, availableProjects: projects, analysisGroups: groups, initialProjectCode: 'KOBOTEST' };
        let tree = h.render(props); await settle(); tree = h.render(props); await settle(); tree = h.render(props);
        const bundleSelect = () => elements(tree, node => node.type === 'select' && node.props?.value !== undefined && groups.some(group => group.id === node.props.value)
            && elements(node, child => child.type === 'option' && child.props?.value === 'SOILFER4').length)[0];
        expect(bundleSelect().props.value).toBe('SOILFER4');
        bundleSelect().props.onChange({ target: { value: 'BASIC' } });
        tree = h.render(props); await settle(); tree = h.render(props);
        expect(bundleSelect().props.value).toBe('BASIC');
    });
});

