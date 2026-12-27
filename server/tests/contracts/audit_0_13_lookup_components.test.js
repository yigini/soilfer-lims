const fs = require('fs');
const path = require('path');
const vm = require('vm');
const esbuild = require('../../../client/node_modules/esbuild');
const React = require('../../../client/node_modules/react');
const intakeRulesFixture = require('../helpers/intakeRulesFixture');

function elements(tree, predicate) {
    if (Array.isArray(tree)) return tree.flatMap(node => elements(node, predicate));
    if (!tree || typeof tree !== 'object') return [];
    return [...(predicate(tree) ? [tree] : []), ...elements(tree.props?.children, predicate)];
}
function harness(page, { offline, axios = {}, search = '', user = { role: 'SAMPLE_RECEPTION' }, realRules = false } = {}) {
    const states = [], effects = [], navigate = jest.fn(), showDialog = jest.fn();
    let cursor = 0;
    const hooks = { ...React, useEffect: (fn, deps) => effects.push({ fn, deps }), useMemo: fn => fn(),
        useRef: initial => ({ current: initial }), useState(initial) {
            const index = cursor++;
            if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
            return [states[index], update => { states[index] = typeof update === 'function' ? update(states[index]) : update; }];
        } };
    const rulesModule = { exports: {} };
    if (realRules) {
        const rulesPath = path.resolve(__dirname, '../../../client/src/components/reception/useIntakeRules.js');
        vm.runInNewContext(esbuild.transformSync(fs.readFileSync(rulesPath, 'utf8'), { format: 'cjs' }).code, {
            module: rulesModule, exports: rulesModule.exports, require: name => name === 'react' ? hooks : axios
        });
    }
    const module = { exports: {} }, filename = path.resolve(__dirname, `../../../client/src/pages/${page}.jsx`);
    vm.runInNewContext(esbuild.transformSync(fs.readFileSync(filename, 'utf8'), { loader: 'jsx', format: 'cjs' }).code, {
        module, exports: module.exports, console, navigator: {}, URLSearchParams, setTimeout, clearTimeout,
        window: { addEventListener() {}, removeEventListener() {} }, document: {}, localStorage: { getItem: () => null, removeItem() {} },
        require: name => {
            if (name === 'react') return hooks;
            if (name.endsWith('useLabNames')) return { __esModule: true, default: () => id => id };
            if (name === 'axios') return axios;
            if (name === 'react-router-dom') return { useNavigate: () => navigate, useLocation: () => ({ search }) };
            if (name === 'lucide-react') return new Proxy({}, { get: () => () => null });
            if (name === 'clsx') return (...classes) => classes.filter(Boolean).join(' ');
            if (name.includes('LanguageContext')) return { useLanguage: () => ({ t: (_, fallback) => typeof fallback === 'string' ? fallback : '' }) };
            if (name.includes('AuthContext')) return { useAuth: () => ({ user, token: 'auth-013' }) };
            if (name.includes('DialogContext')) return { useDialog: () => ({ showDialog }) };
            if (name.includes('AnalysisCatalogueContext')) return { useAnalysisNames: () => code => code };
            if (name.includes('offlineDb')) return { getOfflineSample: offline };
            if (name.includes('useIntakeRules')) return realRules ? rulesModule.exports
                : () => ({ rules: intakeRulesFixture(false), loading: false, error: '' });
            if (name.includes('coordinateResolver')) return { resolveCoordinates: () => ({ isRecorded: false }) };
            if (name.includes('sampleDepth')) return { sampleDepthInterval: () => ({ top: null, bottom: null }), receptionDepth: () => ({ top: null, bottom: null, source: null }) };
            if (name.includes('mapConfig')) return { parseCoordinates: () => null };
            if (name.includes('localDateTime')) { const util = { exports: {} }; vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.resolve(__dirname, '../../../client/src/utils/localDateTime.js'), 'utf8'), { loader: 'js', format: 'cjs' }).code, { module: util, exports: util.exports, String, Number, Date }); return util.exports; }
            if (name.includes('audioCues')) return new Proxy({}, { get: () => () => {} });
            return () => null;
        }
    });
    return { effects, navigate, showDialog, render() {
        cursor = 0; effects.length = 0;
        const tree = module.exports.default();
        // Reception's default export only restarts the page (#628); the screen itself is the component it renders.
        return tree?.props?.workRef && typeof tree.type === 'function' ? tree.type(tree.props) : tree;
    } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
async function scan(h, code) {
    const input = elements(h.render(), node => node.type === 'input' && node.props.type === 'text')[0];
    input.props.onChange({ target: { value: code } });
    elements(h.render(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    await settle();
    return h.render();
}

describe('Audit 0.13: scan and reception callers', () => {
    test('offline resolution remains first and navigates with the cached immutable id without a server call', async () => {
        const offline = jest.fn().mockResolvedValue({ id: 'database-013', originalId: 'barcode-013' });
        const axios = { get: jest.fn() }, h = harness('ScanPage', { offline, axios });
        const tree = await scan(h, 'barcode-013');
        expect(offline).toHaveBeenCalledWith('barcode-013'); expect(axios.get).not.toHaveBeenCalled();
        const details = elements(tree, node => node.type === 'button' && elements(node, el => el.props?.children === 'Sample Details').length)[0];
        expect(details.props.disabled).toBe(false); details.props.onClick();
        expect(h.navigate).toHaveBeenCalledWith('/samples/database-013');
    });
    test('an offline miss calls authenticated axios lookup and sample/workbench actions use the resolved id', async () => {
        const offline = jest.fn().mockResolvedValue(null);
        const axios = { get: jest.fn().mockResolvedValue({ data: { id: 'database-013', labId: 'LABEL-013' } }) };
        const h = harness('ScanPage', { offline, axios });
        const tree = await scan(h, 'https://lims.example.org/samples/LABEL-013?print=1');
        expect(offline).toHaveBeenCalledWith('LABEL-013');
        expect(axios.get).toHaveBeenCalledWith('/api/samples/lookup', { params: { code: 'LABEL-013' }, headers: { Authorization: 'Bearer auth-013' } });
        expect(offline.mock.invocationCallOrder[0]).toBeLessThan(axios.get.mock.invocationCallOrder[0]);
        const workbench = elements(tree, node => node.type === 'button' && elements(node, el => el.props?.children === 'Workbench').length)[0];
        workbench.props.onClick(); expect(h.navigate).toHaveBeenCalledWith('/workbench?sampleId=database-013');
    });
    test('ambiguous scans display both candidates and disable sample/workbench actions', async () => {
        const offline = jest.fn().mockResolvedValue(null);
        const axios = { get: jest.fn().mockRejectedValue({ response: { status: 409, data: { code: 'SAMPLE_LOOKUP_AMBIGUOUS', candidates: [{ displayId: 'FIELD-A' }, { displayId: 'FIELD-B' }] } } }) };
        const tree = await scan(harness('ScanPage', { offline, axios }), 'duplicate-013');
        const alert = elements(tree, node => node.props?.role === 'alert')[0];
        expect(alert.props.children).toContain('FIELD-A, FIELD-B');
        const actions = elements(tree, node => node.type === 'button' && elements(node, el => ['Sample Details', 'Workbench'].includes(el.props?.children)).length);
        expect(actions).toHaveLength(2); expect(actions.every(button => button.props.disabled)).toBe(true);
    });
    test('reception dashboard deep links use the authenticated lookup route', async () => {
        const axios = { get: jest.fn().mockResolvedValue({ data: { id: 'database-013', originalId: 'FIELD-013', status: 'EXPECTED' } }) };
        const search = '?sampleId=database-013', h = harness('Reception', { axios, search });
        h.render();
        const effect = h.effects.find(entry => entry.deps?.includes(search) && entry.deps.includes('auth-013'));
        expect(effect).toBeDefined(); effect.fn(); await settle();
        expect(axios.get).toHaveBeenCalledWith('/api/samples/lookup', { params: { code: 'database-013' }, headers: { Authorization: 'Bearer auth-013' } });
        expect(h.showDialog).not.toHaveBeenCalled();
    });
    test('global walk-in reception sends the selected active lab and renders the rules API error', async () => {
        const axios = {
            get: jest.fn(url => url === '/api/labs/directory'
                ? Promise.resolve({ data: [{ id: 'active', name: 'Active', code: 'A', isActive: true },
                    { id: 'paused', name: 'Paused', code: 'P', isActive: false }] })
                : Promise.reject({ message: 'Raw transport error',
                    response: { data: { code: 'RULES_TEST', message: 'The rules API rejected this request.' } } })),
            post: jest.fn().mockResolvedValue({ data: { id: 'synthetic-draft' } })
        };
        const h = harness('Reception', { axios, realRules: true, user: { role: 'SUPER_ADMIN', labId: null, username: 'synthetic' } });
        const findButton = (tree, label) => elements(tree, node => node.type === 'button'
            && elements(node, child => Array.isArray(child.props?.children)
                ? child.props.children.includes(label) : child.props?.children === label).length)[0];
        findButton(h.render(), 'Walk-in Sample').props.onClick();
        h.render();
        h.effects.find(effect => effect.fn.toString().includes('/api/labs/directory')).fn();
        h.effects.find(effect => effect.fn.toString().includes('/api/reception/intake-rules')).fn();
        await settle();
        let tree = h.render();
        const picker = elements(tree, node => node.props?.id === 'walk-in-receiving-lab')[0];
        expect(elements(picker, node => node.type === 'option').map(node => node.props.value)).toEqual(['', 'active']);
        expect(findButton(tree, 'Save Draft').props.disabled).toBe(true);
        expect(axios.get).not.toHaveBeenCalledWith('/api/reception/intake-rules', expect.anything());
        picker.props.onChange({ target: { value: 'active' } });

        h.render();
        h.effects.find(effect => effect.fn.toString().includes('/api/reception/intake-rules')).fn();
        await settle();
        tree = h.render();
        expect(axios.get).toHaveBeenCalledWith('/api/reception/intake-rules',
            { params: expect.objectContaining({ isWalkIn: true, assignedLab: 'active' }) });
        expect(elements(tree, node => node.props?.role === 'alert').map(node => node.props.children))
            .toContain('The rules API rejected this request. (RULES_TEST)');
        await findButton(tree, 'Save Draft').props.onClick();
        expect(axios.post).toHaveBeenCalledWith('/api/reception/intake',
            expect.objectContaining({ assignedLab: 'active', isWalkIn: true, isDraft: true }));
    });

    test('lookup messages exist in every shipped client locale', () => {
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const messages = require(`../../../client/src/translations/${locale}.json`).sampleLookup;
            for (const key of ['title', 'ambiguous', 'failed']) expect(messages[key]).toEqual(expect.any(String));
        }
    });
});
