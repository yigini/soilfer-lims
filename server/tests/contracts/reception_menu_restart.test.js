/**
 * Choosing "Sample Reception" in the menu while an intake screen is open goes back to the first
 * screen of the page, and asks first when there is unsaved work.
 */
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { TextEncoder, TextDecoder } = require('node:util');
const { JSDOM } = require('jsdom');
Object.assign(global, { TextEncoder, TextDecoder });
const React = require('../../../client/node_modules/react');
const esbuild = require('../../../client/node_modules/esbuild');
const { localeTranslator } = require('../helpers/clientTranslation');
const sourceRoot = path.resolve(__dirname, '../../../client/src');
const es = localeTranslator('es');
const flush = callback => React.act(async () => { await callback?.(); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); });
let view;

async function open(address = '/reception') {
    const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
    Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    const router = require('../../../client/node_modules/react-router-dom');
    const user = { id: 'u', username: 'ben', role: 'SAMPLE_RECEPTION', labId: 'LAB-1', lab: { id: 'LAB-1', country: 'GTM' } };
    const project = { id: 'p1', code: 'PRJ', name: 'Project one', status: 'ACTIVE' };
    const axios = { get: async url => ({ data: /projects/.test(url) ? [project] : /branding|policy/.test(url) ? {} : [] }), post: async () => ({ data: {} }) };
    const dialogs = [], cache = {}, showDialog = options => dialogs.push(options);
    const nothing = () => null;
    const load = filename => {
        if (cache[filename]) return cache[filename];
        const module = { exports: {} };
        vm.runInNewContext(esbuild.transformSync(fs.readFileSync(filename, 'utf8'), { loader: 'jsx', format: 'cjs', jsx: 'automatic' }).code, {
            module, exports: module.exports, console, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval,
            localStorage: dom.window.localStorage, window: dom.window, document: dom.window.document,
            require(name) {
                if (name === 'react') return React;
                if (name === 'react/jsx-runtime') return require('../../../client/node_modules/react/jsx-runtime');
                if (name === 'react-router-dom') return router;
                if (name === 'axios') return { __esModule: true, default: axios };
                if (name === 'lucide-react') return new Proxy({}, { get: () => nothing });
                if (name.includes('AuthContext')) return { useAuth: () => ({ user, token: 'x', hasPermission: () => true }) };
                if (name.includes('LanguageContext')) return { useLanguage: () => ({ t: es, language: 'es' }) };
                if (name.includes('DialogContext')) return { useDialog: () => ({ showDialog }) };
                if (name.includes('AnalysisCatalogueContext')) return { useAnalysisNames: () => code => code };
                if (name.endsWith('useLabNames')) return { __esModule: true, default: () => id => id };
                if (name.includes('useIntakeRules')) return { __esModule: true, default: () => ({ rules: null, loading: false, error: null }), intakeRulesErrorText: () => '' };
                if (name.includes('audioCues')) return { playSuccessChime() {}, playErrorBuzz() {}, playNoticeChime() {}, isAudioEnabled: () => false, setAudioEnabled() {} };
                if (name.endsWith('/BatchIntake')) return load(path.resolve(path.dirname(filename), name + '.jsx'));
                if (name.includes('/utils/')) return load(path.resolve(path.dirname(filename), name + '.js'));
                return Object.assign(() => null, { default: nothing });
            }
        });
        return cache[filename] = module.exports;
    };
    const Page = load(path.join(sourceRoot, 'pages/Reception.jsx')).default;
    const e = React.createElement;
    const root = require('../../../client/node_modules/react-dom/client').createRoot(document.getElementById('root'));
    await flush(() => root.render(e(router.MemoryRouter, { initialEntries: [address] },
        e(router.Link, { to: '/reception', id: 'menu' }, 'Menu'), e(router.Routes, null, e(router.Route, { path: '/reception', element: e(Page) })))));
    const text = () => document.getElementById('root').textContent;
    const click = node => flush(() => { expect(node).toBeTruthy(); node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
    view = {
        dialogs, text, menu: () => click(document.getElementById('menu')),
        press: words => click([...document.querySelectorAll('button')].find(node => node.textContent.includes(words))),
        type: (node, value) => flush(() => {
            Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(node, value);
            node.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        }),
        atStart: () => text().includes(es('receptionConsole.selectMode')),
        close: async () => { await flush(() => root.unmount()); dom.window.close(); }
    };
    return view;
}
afterEach(async () => { await view?.close(); view = null; for (const key of ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT']) delete global[key]; });

const box = es('batchReception.title');

test('an empty consignment screen: the menu goes straight back to the first screen, and it can be opened again', async () => {
    const page = await open('/reception?mode=CONSIGNMENT');
    expect(page.text()).toContain(box);
    await page.menu();
    expect(page.dialogs).toHaveLength(0);
    expect(page.atStart()).toBe(true);
    expect(page.text()).not.toContain(box);
    await page.menu();   // already on the first screen: nothing happens
    expect(page.atStart()).toBe(true);
});

test('a consignment with data: it asks first, and cancelling keeps what was typed', async () => {
    const page = await open('/reception?mode=CONSIGNMENT');
    const field = [...document.querySelectorAll('input')].find(node => node.type === 'text' && !node.value);
    await page.type(field, 'NOTE-1');
    await page.menu();
    expect(page.dialogs).toHaveLength(1);
    expect(page.dialogs[0]).toMatchObject({ type: 'confirm', title: es('reception.endSessionTitle'), message: es('reception.endSessionMsg') });
    expect(page.text()).toContain(box);
    expect([...document.querySelectorAll('input')].some(node => node.value === 'NOTE-1')).toBe(true);
    await flush(() => page.dialogs[0].onConfirm());
    expect(page.atStart()).toBe(true);
});

test('project and walk-in sessions without data also go back to the first screen', async () => {
    let page = await open('/reception?mode=WALK_IN');
    expect(page.atStart()).toBe(false);
    await page.menu();
    expect(page.dialogs).toHaveLength(0);
    expect(page.atStart()).toBe(true);
    await page.press(es('receptionConsole.projectSampleTitle'));
    expect(page.text()).toContain(es('receptionConsole.selectProjectSession'));
    await page.press('Project one');
    expect(page.atStart()).toBe(false);
    await page.menu();
    expect(page.dialogs).toHaveLength(0);
    expect(page.atStart()).toBe(true);
});

test('a walk-in sample with data: it asks before going back', async () => {
    const page = await open('/reception?mode=WALK_IN');
    await page.type(document.querySelector('input[type="number"]'), '350');
    await page.menu();
    expect(page.dialogs).toHaveLength(1);
    expect(page.atStart()).toBe(false);
});
