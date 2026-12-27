// #498: a box can hold bags sampled on different days or in different fields.
// Sampling date and land use are box values by default and can be changed per bag.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const esbuild = require('../../../client/node_modules/esbuild');
const React = require('../../../client/node_modules/react');
const XLSX = require('../../../client/node_modules/xlsx');

const CLIENT = path.resolve(__dirname, '../../../client/src');
function elements(node, predicate) {
    if (Array.isArray(node)) return node.flatMap(child => elements(child, predicate));
    if (!node || typeof node !== 'object') return [];
    return [...(predicate(node) ? [node] : []), ...elements(node.props?.children, predicate)];
}
function text(node) {
    if (Array.isArray(node)) return node.map(text).join(' ');
    return node && typeof node === 'object' ? text(node.props?.children) : String(node ?? '');
}
function loadUtil(name) {
    const utilModule = { exports: {} };
    vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.join(CLIENT, `utils/${name}.js`), 'utf8'), { loader: 'js', format: 'cjs' }).code,
        { module: utilModule, exports: utilModule.exports, JSON, Number, String, Object, Date, Set });
    return utilModule.exports;
}
const t = (key, params) => params ? `${key}:${JSON.stringify(params)}` : key;

function harness(name, rules) {
    const states = [], effects = [], cleanups = [], children = {};
    let stateIndex = 0, effectIndex = 0;
    const axios = { get: jest.fn().mockResolvedValue({ data: [] }), post: jest.fn().mockImplementation(async url =>
        ({ data: url.endsWith('mass-check') ? { totalRequiredMass: 0 } : { success: false } })) };
    const hooks = { ...React, useState(initial) {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
        return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    }, useRef: () => ({ current: null }), useEffect(fn, deps) {
        const index = effectIndex++;
        if (JSON.stringify(effects[index]) !== JSON.stringify(deps)) { cleanups[index]?.(); effects[index] = deps; cleanups[index] = fn(); }
    } };
    class MockFileReader {
        readAsArrayBuffer(file) { const b = file.bytes; this.onload({ target: { result: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) } }); }
    }
    const module = { exports: {} };
    const alert = jest.fn();
    const code = esbuild.transformSync(fs.readFileSync(path.join(CLIENT, `components/reception/${name}.jsx`), 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
    vm.runInNewContext(code, { module, exports: module.exports, console, alert, Uint8Array, FileReader: MockFileReader,
        localStorage: { getItem: () => null, setItem() {} }, window: { addEventListener() {}, removeEventListener() {} },
        require: dependency => {
            if (dependency === 'react') return hooks;
            if (dependency === 'axios') return axios;
            if (dependency === 'xlsx') return XLSX;
            if (dependency === 'lucide-react') return new Proxy({}, { get: () => () => null });
            if (dependency.includes('LanguageContext')) return { useLanguage: () => ({ t }) };
            if (dependency.includes('useIntakeRules')) return () => ({ rules });
            if (dependency.includes('audioCues')) return { playSuccessChime() {}, playErrorBuzz() {} };
            if (dependency.includes('coordParser')) return { parseCoordinates: () => null };
            if (dependency.includes('spreadsheetImport')) return { MAX_FILE_SIZE: 5242880 };
            if (dependency.includes('useUploadMediaUrls')) return () => value => value;
            const util = ['sampleDepth', 'bagSampling', 'localDateTime'].find(util => dependency.includes(`utils/${util}`));
            if (util) return loadUtil(util);
            const child = path.basename(dependency);
            return children[child] || (children[child] = () => null);
        } });
    return { states, children, axios, alert, exports: module.exports,
        render(props = {}) {
            stateIndex = 0; effectIndex = 0;
            const tree = module.exports.default(props);
            // UX-016: answer the box checks (all pass) so a submit reaches the per-bag checks under test.
            const checklist = elements(tree, node => node.type === children.ComplianceChecklist)[0];
            const items = { ...(checklist?.props.value?.items || {}) };
            const open = Object.entries(checklist?.props.rules?.criteria || {}).filter(([key, rule]) => rule?.enabled && rule?.required && !items[key]?.status);
            if (!open.length) return tree;
            open.forEach(([key]) => { items[key] = { status: 'PASS' }; });
            checklist.props.onChange({ ...checklist.props.value, items });
            stateIndex = 0; effectIndex = 0;
            return module.exports.default(props);
        } };
}
const rulesWith = required => {
    const rules = require('../helpers/intakeRulesFixture')();
    for (const name of ['landUse', 'samplingDate']) rules.context[name] = { ...rules.context[name], enabled: true, required };
    return rules;
};
const settle = () => new Promise(setImmediate);
const byLabel = (tree, label) => elements(tree, node => node.props?.['aria-label'] === label)[0];
const props = { user: { role: 'RECEPTIONIST', labId: 'lab-1' }, availableProjects: [{ code: 'P1', id: 'p1' }], initialProjectCode: 'P1' };

describe('#498 helpers', () => {
    const helpers = loadUtil('bagSampling');
    test('manifest dates are read safely', () => {
        expect(helpers.normalizeSamplingDate('2026-03-14')).toBe('2026-03-14');
        expect(helpers.normalizeSamplingDate('2026/3/4')).toBe('2026-03-04');
        expect(helpers.normalizeSamplingDate('14/03/2026')).toBe('2026-03-14');
        expect(helpers.normalizeSamplingDate(46095)).toBe('2026-03-14');
        expect(helpers.normalizeSamplingDate('03/31/2026')).toBeNull();
        expect(helpers.normalizeSamplingDate('2026-02-30')).toBeNull();
        expect(helpers.normalizeSamplingDate('last spring')).toBeNull();
        expect(helpers.normalizeSamplingDate(12)).toBeNull();
        expect(helpers.normalizeSamplingDate('')).toBeNull();
    });
    test('land use matches known values in any case or in the current language, and keeps other text', () => {
        expect(helpers.normalizeLandUse('cropland')).toBe('Cropland');
        expect(helpers.normalizeLandUse('Prairie', key => key === 'reception.pasture' ? 'Prairie' : key)).toBe('Pasture');
        expect(helpers.normalizeLandUse('Home garden')).toBe('Garden');
        expect(helpers.normalizeLandUse('Orchard')).toBe('Orchard');
        expect(helpers.normalizeLandUse('  ')).toBeNull();
    });
    test('a bag keeps only what differs from the box', () => {
        expect(helpers.bagOverrides({ date: '2026-01-02', landUse: 'Forest', depthSource: 'PROJECT_LAYER_DEFAULT', isComposite: undefined },
            { date: '2026-01-01', landUse: 'Forest' })).toEqual({ date: '2026-01-02', depthSource: 'PROJECT_LAYER_DEFAULT' });
        expect(helpers.bagOverrides({ date: '' }, { date: '2026-01-01' })).toEqual({});
        const row = helpers.setBagSamplingField({ originalId: 'A' }, 'landUse', 'Forest');
        expect(row.samplingDetails).toEqual({ landUse: 'Forest' });
        expect(helpers.setBagSamplingField(row, 'landUse', '')).toEqual({ originalId: 'A' });
    });
});

describe('#498 per-bag sampling date and land use in Receive a box', () => {
    test('box fields every imported bag already has are hidden; the others stay', async () => {
        const h = harness('BatchIntake', rulesWith(false));
        let tree = h.render(props);
        elements(tree, node => node.type === h.children.ManifestImportModal)[0].props.onImport([
            { originalId: 'P-1', status: 'ACCEPTED', depthTopCm: 0, depthBottomCm: 15, samplingDetails: { date: '2026-09-14', landUse: 'Cropland' } },
            { originalId: 'P-2', status: 'ACCEPTED', depthTopCm: 15, depthBottomCm: 30, samplingDetails: { date: '2026-09-14' } }
        ]);
        tree = h.render(props);
        const fields = () => elements(h.render(props), node => node.type === h.children.IntakeContextFields)[0].props.hidden;
        // Date comes from every bag; land use is missing on P-2, so the box value is still needed.
        expect(fields()).toContain('samplingDate');
        expect(fields()).not.toContain('landUse');
        expect(elements(h.render(props), node => node.props?.['data-testid'] === 'box-fields-from-bags')).toHaveLength(1);
    });


    test('bags follow the box value until changed, and only per-bag changes are sent with the bag', async () => {
        const h = harness('BatchIntake', rulesWith(false));
        let tree = h.render(props);
        elements(tree, node => node.type === h.children.ManifestImportModal)[0].props.onImport([
            { originalId: 'BAG-1', status: 'ACCEPTED' },
            { originalId: 'BAG-2', status: 'ACCEPTED', samplingDetails: { date: '2026-02-10' } }
        ]);
        tree = h.render(props);
        const box = elements(tree, node => node.type === h.children.IntakeContextFields)[0];
        box.props.setSampling(previous => ({ ...previous, date: '2026-02-01', landUse: 'Cropland' }));
        tree = h.render(props);
        expect(text(elements(tree, node => node.props?.['data-testid'] === 'per-bag-hint')[0])).toContain('batchReception.perBagHint');

        const date1 = byLabel(tree, t('batchReception.bagSamplingDate', { id: 'BAG-1' }));
        const date2 = byLabel(tree, t('batchReception.bagSamplingDate', { id: 'BAG-2' }));
        expect(date1.props.value).toBe('2026-02-01');
        expect(date2.props.value).toBe('2026-02-10');
        const land1 = byLabel(tree, t('batchReception.bagLandUse', { id: 'BAG-1' }));
        expect(land1.props.value).toBe('');
        expect(text(elements(land1, node => node.type === 'option')[0])).toContain('batchReception.sameAsBox');

        land1.props.onChange({ target: { value: 'Forest' } });
        tree = h.render(props);
        // Choosing the box date again means "follow the box".
        byLabel(tree, t('batchReception.bagSamplingDate', { id: 'BAG-2' })).props.onChange({ target: { value: '2026-02-01' } });
        tree = h.render(props);
        byLabel(tree, t('batchReception.bagSamplingDate', { id: 'BAG-1' })).props.onChange({ target: { value: '2026-01-20' } });
        tree = h.render(props);

        // A later change to the box still reaches bags that were not changed by hand.
        elements(tree, node => node.type === h.children.IntakeContextFields)[0].props.setSampling(previous => ({ ...previous, landUse: 'Pasture' }));
        tree = h.render(props);
        // The box waits for the not-in-Kobo ID check of the imported bags before it can be saved.
        await settle();
        tree = h.render(props);
        elements(tree, node => node.type === 'button' && text(node).includes('batchReception.submit'))[0].props.onClick();
        await settle();
        const call = h.axios.post.mock.calls.find(([url]) => url === '/api/reception/consignments');
        expect(call).toBeDefined();
        const payload = call[1];
        expect(payload.defaults.samplingDetails).toEqual({ date: '2026-02-01', landUse: 'Pasture' });
        const bag = id => payload.samples.find(row => row.originalId === id);
        expect(bag('BAG-1').samplingDetails).toEqual({ landUse: 'Forest', date: '2026-01-20' });
        expect(bag('BAG-2').samplingDetails).toBeUndefined();
        // Same merge as consignmentIntakeService: box first, then the bag.
        expect({ ...payload.defaults.samplingDetails, ...bag('BAG-2').samplingDetails }).toEqual({ date: '2026-02-01', landUse: 'Pasture' });
    });

    test('when the lab requires them, bags with no date or land use are named before anything is sent', async () => {
        const h = harness('BatchIntake', rulesWith(true));
        let tree = h.render(props);
        elements(tree, node => node.type === h.children.ManifestImportModal)[0].props.onImport([
            { originalId: 'BAG-1', status: 'ACCEPTED', samplingDetails: { date: '2026-02-10', landUse: 'Forest' } },
            { originalId: 'BAG-2', status: 'ACCEPTED', samplingDetails: { date: '2026-02-10' } },
            { originalId: 'BAG-3', status: 'REJECTED', rejectionReason: 'torn' }
        ]);
        tree = h.render(props);
        expect(byLabel(tree, t('batchReception.bagLandUse', { id: 'BAG-2' })).props.className).toContain('border-red-500');
        elements(tree, node => node.type === 'button' && text(node).includes('batchReception.submit'))[0].props.onClick();
        await settle();
        expect(h.alert).toHaveBeenCalledWith(t('batchReception.bagDetailsMissing', { ids: 'BAG-2' }));
        expect(h.axios.post.mock.calls.some(([url]) => url === '/api/reception/consignments')).toBe(false);
    });

    test('the columns follow the lab rules and are hidden when the lab turns the fields off', () => {
        const rules = rulesWith(false);
        rules.context.landUse.enabled = false; rules.context.samplingDate.enabled = false;
        const h = harness('BatchIntake', rules);
        let tree = h.render(props);
        elements(tree, node => node.type === h.children.ManifestImportModal)[0].props.onImport([{ originalId: 'BAG-1', status: 'ACCEPTED' }]);
        tree = h.render(props);
        expect(byLabel(tree, t('batchReception.bagLandUse', { id: 'BAG-1' }))).toBeUndefined();
        expect(byLabel(tree, t('batchReception.bagSamplingDate', { id: 'BAG-1' }))).toBeUndefined();
    });

    test('the bag editor keeps only bag-specific values, so box changes still apply', () => {
        const h = harness('BatchExceptionModal', rulesWith(false));
        const onSave = jest.fn();
        const sample = { originalId: 'BAG-1', status: 'ACCEPTED', samplingDetails: { depthSource: 'PROJECT_LAYER_DEFAULT' } };
        let tree = h.render({ isOpen: true, sample, index: 0, onClose() {}, onSave, defaults: { samplingDetails: { date: '2026-02-01', landUse: 'Cropland' } } });
        elements(tree, node => node.type === h.children.IntakeContextFields)[0].props.setSampling(previous => ({ ...previous, landUse: 'Forest' }));
        tree = h.render({ isOpen: true, sample, index: 0, onClose() {}, onSave, defaults: { samplingDetails: { date: '2026-02-01', landUse: 'Cropland' } } });
        elements(tree, node => node.type === 'button' && text(node).includes('Apply Override'))[0].props.onClick();
        expect(onSave.mock.calls[0][0].samplingDetails).toEqual({ depthSource: 'PROJECT_LAYER_DEFAULT', landUse: 'Forest' });
    });

    test('a manifest with sampling date and land use columns fills them per bag', () => {
        const h = harness('ManifestImportModal', rulesWith(false));
        const onImport = jest.fn();
        const modalProps = { isOpen: true, onClose() {}, onImport };
        let tree = h.render(modalProps);
        const csv = Buffer.from('sample_id,sampling_date,land_use\nBAG-1,14/03/2026,forest\nBAG-2,2026-03-15,Orchard\nBAG-3,someday,\n', 'utf8');
        elements(tree, node => node.props?.['data-testid'] === 'manifest-drop-zone')[0].props.onDrop({ preventDefault() {},
            dataTransfer: { files: [{ name: 'box.csv', type: 'text/csv', size: csv.byteLength, bytes: csv }] } });
        tree = h.render(modalProps);
        elements(tree, node => node.type === 'button' && text(node).includes('Preview & Validate'))[0].props.onClick();
        tree = h.render(modalProps);
        expect(text(tree)).toContain('batchReception.samplingDate');
        elements(tree, node => node.type === 'button' && node.props.onClick?.name === 'handleConfirmImport')[0]?.props.onClick();
        if (!onImport.mock.calls.length) {
            const buttons = elements(tree, node => node.type === 'button');
            buttons[buttons.length - 1].props.onClick();
        }
        const rows = onImport.mock.calls[0][0];
        expect(rows.map(row => row.samplingDetails)).toEqual([
            { date: '2026-03-14', landUse: 'Forest' },
            { date: '2026-03-15', landUse: 'Orchard' },
            undefined
        ]);
        // An unreadable date is kept for the record but not guessed.
        expect(rows[2].collectionDate).toBe('someday');
    });
});
