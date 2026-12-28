'use strict';
// UX audit (27 Dec 2026), reports half, wave 4:
// UX-007 chemical notation on the PDF certificate, UX-006 share link on a lab network without HTTPS,
// UX-010 a project code search finds the same samples in the table and in the download.
const crypto = require('crypto'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), zlib = require('node:zlib');
const request = require('supertest');
const React = require('../../../client/node_modules/react');
const esbuild = require('../../../client/node_modules/esbuild');
const { JSDOM } = require('jsdom');
const app = require('../../app');
const prisma = require('../../prisma');
const { usersDb } = require('../../db');
const { ensureTestLab, generateToken } = require('../setup');
const { createSampleFixture } = require('../helpers/workflowFixtures');
const { localeTranslator } = require('../helpers/clientTranslation');
const { generateReportPdfBuffer } = require('../../services/pdfGenerator');
const { fontsEmbedded } = require('../../services/pdfFonts');

// Every text mapping a PDF's fonts declare (ToUnicode maps), as lower-case hex code points.
function mappedCodePoints(pdf) {
    const text = pdf.toString('latin1'), points = new Set();
    for (const match of text.matchAll(/stream\r?\n/g)) {
        const start = match.index + match[0].length, end = text.indexOf('endstream', start);
        let body;
        try { body = zlib.inflateSync(pdf.subarray(start, end)).toString('latin1'); } catch { continue; }
        if (!body.includes('beginbfrange') && !body.includes('beginbfchar')) continue;
        for (const hex of body.matchAll(/<([0-9a-fA-F]{4,})>/g)) points.add(hex[1].toLowerCase().slice(-4));
    }
    return points;
}

describe('UX-007: chemical notation on the PDF certificate', () => {
    test('H₂O, NaHCO₃ and Ca²⁺ are drawn with an embedded font that has those characters', async () => {
        expect(fontsEmbedded).toBe(true);
        const pdf = await generateReportPdfBuffer({
            meta: { locale: 'en' }, sample: { id: 'UX-007-PDF', labId: 'UX-007-PDF' }, lab: { name: 'Notation lab' },
            resultGroups: [{ categoryName: 'Chemistry', items: [
                { param: 'PH_H2O', name: 'pH (H₂O)', value: '6.5', unit: 'pH_units', reportedValueSelectionId: 'r1', method: 'pH in H₂O 1:2.5' },
                { param: 'P_OLSEN', name: 'Olsen P (NaHCO₃)', value: '12', unit: 'mg/kg', reportedValueSelectionId: 'r2', method: 'NaHCO₃ extraction' },
                { param: 'CA_EXCH', name: 'Exchangeable Ca²⁺', value: '4.1', unit: 'cmol(+)/kg', reportedValueSelectionId: 'r3', method: 'NH₄OAc' }
            ] }]
        });
        const text = pdf.toString('latin1');
        expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+DejaVuSansCondensed/);
        expect(text).not.toMatch(/\/BaseFont \/Helvetica/);
        const points = mappedCodePoints(pdf);
        for (const character of ['₂', '₃', '₄', '²', '⁺']) expect(points).toContain(character.codePointAt(0).toString(16).padStart(4, '0'));
    });

    test('the bench worksheet PDF uses the same font', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../../services/workbenchWorksheetService.js'), 'utf8');
        expect(source).toContain('registerPdfFonts(doc)');
        expect(source).not.toContain('Helvetica');
        expect(fs.existsSync(path.resolve(__dirname, '../../assets/fonts/DejaVu-LICENSE.txt'))).toBe(true);
    });
});

describe('UX-006: share link when the browser blocks the clipboard', () => {
    let mounted;
    const flush = callback => React.act(async () => { await callback?.(); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); });
    async function mount({ clipboard }) {
        const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://lab.local/result-reports' });
        global.window = dom.window; global.document = dom.window.document; global.navigator = dom.window.navigator; global.IS_REACT_ACT_ENVIRONMENT = true;
        const t = localeTranslator('en');
        const report = { id: 'report-ux006', version: 1, status: 'PUBLISHED', sample: { id: 's1', labId: 'LAB-1', originalId: 'F-1' }, generatedAt: '2026-12-27T10:00:00Z', _count: { shareLinks: 0 } };
        const showDialog = jest.fn(), user = { username: 'manager', role: 'LAB_MANAGER', labId: 'lab' };
        const auth = { user, token: 'session' }, language = { t, language: 'en' }, dialog = { showDialog }, searchParams = [new URLSearchParams()];
        const axios = {
            get: jest.fn(async url => url.endsWith('/links') ? { data: [] } : { data: { reports: [report], pagination: { total: 1, page: 1, totalPages: 1 } } }),
            post: jest.fn(async () => ({ data: { publicUrl: 'http://lab.local/public/report/abc123', expiresAt: '2027-01-26T00:00:00Z' } })),
            isCancel: () => false
        };
        const browserNavigator = { clipboard, userAgent: 'jsdom' };
        const noop = () => null;
        const module = { exports: {} };
        vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.resolve(__dirname, '../../../client/src/pages/ResultReports.jsx'), 'utf8'),
            { loader: 'jsx', format: 'cjs', jsx: 'automatic' }).code, {
            module, exports: module.exports, console, URL, URLSearchParams, AbortController, Date, setTimeout, clearTimeout,
            window: dom.window, document: dom.window.document, navigator: browserNavigator,
            require(name) {
                if (name === 'react') return React;
                if (name === 'react/jsx-runtime') return require('../../../client/node_modules/react/jsx-runtime');
                if (name === 'axios') return axios;
                if (name === 'lucide-react') return new Proxy({}, { get: () => noop });
                if (name.includes('AuthContext')) return { useAuth: () => auth };
                if (name.includes('LanguageContext')) return { useLanguage: () => language };
                if (name.includes('DialogContext')) return { useDialog: () => dialog };
                if (name === 'react-router-dom') return { useSearchParams: () => searchParams };
                return noop;
            }
        });
        const root = require('../../../client/node_modules/react-dom/client').createRoot(document.getElementById('root'));
        mounted = { root, dom, axios, showDialog };
        await flush(() => root.render(React.createElement(module.exports.default, { initialReports: [report], initialPagination: { total: 1, page: 1, totalPages: 1 } })));
        const share = document.querySelector('[title="Share report"], [aria-label="Share report"]')
            || [...document.querySelectorAll('button')].find(node => /share/i.test(node.getAttribute('title') || node.textContent));
        await flush(() => share.click());
        const generate = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === 'Generate');
        await flush(() => generate.click());
        return mounted;
    }
    afterEach(async () => {
        if (mounted) { await flush(() => mounted.root.unmount()); mounted.dom.window.close(); mounted = null; }
        delete global.window; delete global.document; delete global.navigator; delete global.IS_REACT_ACT_ENVIRONMENT;
    });

    test('a blocked clipboard is not reported as a failed link; the link is shown to copy by hand', async () => {
        const view = await mount({ clipboard: { writeText: jest.fn(async () => { throw new Error('NotAllowedError'); }) } });
        expect(view.axios.post).toHaveBeenCalledWith('/api/reports/report-ux006/share', { expiresInDays: 30 });
        expect(view.showDialog).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
        expect(document.querySelector('[data-testid="share-link-created"]').textContent).toContain('Copy it from the box below');
        expect(document.querySelector('[data-testid="share-link-url"]').value).toBe('http://lab.local/public/report/abc123');
    });

    test('with a working clipboard the link is copied and still shown', async () => {
        const writeText = jest.fn(async () => {});
        await mount({ clipboard: { writeText } });
        expect(writeText).toHaveBeenCalledWith('http://lab.local/public/report/abc123');
        expect(document.querySelector('[data-testid="share-link-created"]').textContent).toContain('copied');
        expect(document.querySelector('[data-testid="share-link-url"]').value).toBe('http://lab.local/public/report/abc123');
    });
});

describe('UX-010: a project code search finds the same samples in the download', () => {
    const suffix = crypto.randomUUID().slice(0, 8), labId = `LAB-UX010-${suffix}`, project = `PRJ${suffix.toUpperCase()}`;
    let manager;
    beforeAll(async () => {
        await ensureTestLab(labId, 'GTM');
        manager = generateToken(usersDb.create({ username: `manager-ux010-${suffix}`, role: 'LAB_MANAGER', labId, countries: ['GTM'] }));
        for (const [index, code] of [project, project, 'OTHER'].entries()) {
            const id = `UX010-${suffix}-${index}`;
            await createSampleFixture(prisma, { data: { id, originalId: `F-${id}`, labId: `L-${id}`, assignedLab: labId, projectCode: code, status: 'APPROVED',
                approvedAt: new Date(), receptionDate: new Date(), requiredAnalyses: '["PH_H2O"]' } });
        }
    });

    test('the profile download keeps the samples of the searched project', async () => {
        const term = project.toLowerCase();
        const table = (await request(app).get('/api/data-results').set('Authorization', `Bearer ${manager}`)).body;
        const shown = table.data.filter(row => String(row.project).toLowerCase().includes(term));
        expect(shown).toHaveLength(2);
        const download = await request(app).get('/api/data-results').query({ format: 'profiles', search: term }).set('Authorization', `Bearer ${manager}`);
        expect(download.status).toBe(200);
        const rows = download.body.profiles.flatMap(profile => profile.rows);
        expect(rows.map(row => row.sampleId).sort()).toEqual(shown.map(row => row.id || row.sampleId).sort());
    });
});
