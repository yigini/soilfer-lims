// Pip's UX audit, Dec 2026, reports: UX-004 issue an authorised amendment, UX-013 no release offer
// before final approval, UX-014 released samples leave the auditor's page.
const crypto = require('crypto'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const React = require('../../../client/node_modules/react');
const esbuild = require('../../../client/node_modules/esbuild');
const { JSDOM } = require('jsdom');
const app = require('../../app');
const prisma = require('../../prisma');
const { getAuthToken, ensureTestLab } = require('../setup');
const policyService = require('../../services/policyService');
const { createExecutionResultFixture } = require('../helpers/workAttemptFixtures');
const { createSampleFixture, createSamplesFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');
const { setFixtureQcRequirement } = require('../helpers/qcPolicyFixture');
const { localeTranslator } = require('../helpers/clientTranslation');

const id = prefix => `${prefix}-${crypto.randomUUID()}`;
const SIMPLE = 'LAB-UX014', FULL = 'LAB-UX013';

describe('UX-013 and UX-014 on the server', () => {
    const tokens = {};
    const call = (token, method, url, body) => { const sent = request(app)[method](url).set('Authorization', `Bearer ${token}`); return body === undefined ? sent : sent.send(body); };
    async function people(labId, simple) {
        await ensureTestLab(labId, 'GTM');
        const set = {};
        for (const role of ['LAB_MANAGER', 'AUDIT_USER']) set[role] = await getAuthToken(role, labId);
        if (simple) {
            const manager = await prisma.user.findUnique({ where: { username: jwt.decode(set.LAB_MANAGER).username } });
            if (await policyService.get(labId, 'workflow.mode') !== 'SIMPLE')
                await policyService.change(manager, labId, { changes: [{ key: 'workflow.mode', value: 'SIMPLE' }], reason: 'Fixture: simple version' });
        }
        tokens[labId] = set;
    }
    // One reviewed pH result; the sample is APPROVED (final approval done) or still PROCESSING.
    async function sample(labId, status = 'APPROVED') {
        const token = tokens[labId].LAB_MANAGER;
        const sampleId = id('SMP-UX'), workItemId = id('WI-UX');
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: labId, status,
            receptionDate: new Date(), dryingStatus: 'DONE', preparationStatus: 'DONE',
            ...(status === 'APPROVED' && { approvedBy: jwt.decode(token).username, approvedAt: new Date() }) } });
        const item = await createWorkItemFixture(prisma, { data: { id: workItemId, sampleId, analysis: 'PH_H2O', methodologyId: 'GLOSOLAN_PH_H2O', status: 'ACCEPTED', result: '7.2', assignedLab: labId } });
        await prisma.$transaction(tx => tx.sampleOrderRevision.create({ data: { id: id('ORDER-UX'), sampleId, version: 1, status: 'ACTIVE',
            reason: 'UX audit fixture order', lines: { create: { id: id('LINE-UX'), analysis: 'PH_H2O', workItemId: null, isRequired: true, status: 'ACTIVE' } } } }));
        await createExecutionResultFixture(prisma, { attemptStatus: 'ACCEPTED', data: { id: id('RES-UX'), sampleId, param: 'PH_H2O', value: '7.2',
            numericValue: 7.2, isCurrent: true, isValid: true, flags: '[]' } });
        await setFixtureQcRequirement(prisma, token, labId, 'NOT_REQUIRED');
        await require('../helpers/reportedSelectionFixture').selectReviewedFixtureItem(prisma, item.id, token);
        return sampleId;
    }
    beforeAll(async () => { await people(SIMPLE, true); await people(FULL, false); });

    test('UX-014: once its certificate is released, a sample leaves the auditor\'s page', async () => {
        const sampleId = await sample(SIMPLE), other = await sample(SIMPLE);
        const yes = await call(tokens[SIMPLE].AUDIT_USER, 'post', '/api/auditor/release', { sampleIds: [sampleId, other], decision: 'OK' });
        expect(yes.body.decided.sort()).toEqual([sampleId, other].sort());
        const made = await call(tokens[SIMPLE].LAB_MANAGER, 'post', `/api/reports/generate/${sampleId}`, {});
        expect(made.status).toBe(200);
        const page = (await call(tokens[SIMPLE].LAB_MANAGER, 'get', '/api/auditor/release')).body;
        const listed = [...page.waiting, ...page.refused, ...page.ready].map(row => row.sampleId);
        expect(listed).not.toContain(sampleId);
        expect(page.ready.map(row => row.sampleId)).toContain(other);
    });

    test('UX-014: a sample approved again after an amendment comes back until its new version is published', async () => {
        const { view } = require('../../services/auditorReleaseService');
        const manager = jwt.decode(tokens[SIMPLE].LAB_MANAGER);
        const sampleId = await sample(SIMPLE);
        const firstApproval = new Date(Date.now() - 60 * 60 * 1000);
        await prisma.sample.update({ where: { id: sampleId }, data: { approvedAt: firstApproval } });
        await prisma.report.create({ data: { id: crypto.randomUUID(), sampleId, labId: SIMPLE, version: 1, status: 'PUBLISHED', generatedBy: 'fixture',
            generatedAt: firstApproval, publishedAt: new Date(firstApproval.getTime() + 60 * 1000) } });
        const listed = async () => { const page = await view(manager); return [...page.waiting, ...page.refused, ...page.ready].map(row => row.sampleId); };
        expect(await listed()).not.toContain(sampleId);
        // A scientific or order amendment: the sample is approved again, after v1 was published.
        await prisma.sample.update({ where: { id: sampleId }, data: { approvedAt: new Date() } });
        expect(await listed()).toContain(sampleId);
        // Once v2 is published for the new approval, it leaves the page again.
        await prisma.report.create({ data: { id: crypto.randomUUID(), sampleId, labId: SIMPLE, version: 2, status: 'PUBLISHED', generatedBy: 'fixture',
            generatedAt: new Date(), publishedAt: new Date(Date.now() + 1000) } });
        expect(await listed()).not.toContain(sampleId);
    });

    test('UX-014: released samples never crowd new ones out of the 500-row page', async () => {
        const { view } = require('../../services/auditorReleaseService');
        const manager = jwt.decode(tokens[SIMPLE].LAB_MANAGER);
        const fresh = await sample(SIMPLE);
        // 600 older approved samples that already have a published certificate.
        const old = Array.from({ length: 600 }, (_, index) => ({ id: id(`OLD-${index}`), approvedAt: new Date(Date.UTC(2020, 0, 1, 0, index)) }));
        await createSamplesFixture(prisma, { data: old.map(row => ({ id: row.id, originalId: row.id, labId: row.id, assignedLab: SIMPLE, status: 'APPROVED',
            approvedAt: row.approvedAt, createdAt: row.approvedAt })) });
        await prisma.report.createMany({ data: old.map(row => ({ id: crypto.randomUUID(), sampleId: row.id, labId: SIMPLE, version: 1, status: 'PUBLISHED',
            generatedBy: 'fixture', generatedAt: row.approvedAt, publishedAt: row.approvedAt })) });
        const page = await view(manager);
        const listed = [...page.waiting, ...page.refused, ...page.ready].map(row => row.sampleId);
        expect(listed).toContain(fresh);
        expect(listed.some(value => value.startsWith('OLD-'))).toBe(false);
    });

    test('UX-013: reviewed results without final approval are not offered for release', async () => {
        const waiting = await sample(FULL, 'PROCESSING');
        const workspace = (await call(tokens[FULL].LAB_MANAGER, 'get', `/api/samples/${waiting}/workspace`)).body;
        expect(workspace.capabilities.canReleaseReport).toMatchObject({ allowed: false, code: 'FINAL_APPROVAL_REQUIRED' });
        const approved = await sample(FULL, 'APPROVED');
        const ready = (await call(tokens[FULL].LAB_MANAGER, 'get', `/api/samples/${approved}/workspace`)).body;
        expect(ready.capabilities.canReleaseReport.allowed).toBe(true);
        expect(ready.capabilities.canReleaseReport.code).toBeUndefined();
    });
});

describe('UX-004 and UX-013 on the sample Reports tab', () => {
    let mounted, errors;
    const flush = callback => React.act(async () => { await callback?.(); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); });
    async function mount({ sample, workspace, amendments = [] }) {
        const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost/?tab=reports' });
        global.window = dom.window; global.document = dom.window.document; global.navigator = dom.window.navigator; global.IS_REACT_ACT_ENVIRONMENT = true;
        dom.window.HTMLElement.prototype.scrollIntoView = () => {};
        const t = localeTranslator('en'), cache = {};
        const user = { id: 'manager', username: 'manager', role: 'LAB_MANAGER', labId: 'lab' };
        const axios = { get: jest.fn(async url => {
            if (url.endsWith('/workspace')) return { data: workspace };
            if (url.endsWith('/detail')) return { data: { sample, workItems: [], auditLog: [] } };
            if (url.endsWith('/amendments')) return { data: { amendments } };
            if (url === '/api/reports/report-3') return { data: { id: 'report-3', version: 3 } };
            if (url === '/api/reports/sample/' + sample.id) return { data: null };
            if (/branding|config|policy/.test(url)) return { data: {} };
            return { data: [] };
        }), post: jest.fn(async () => ({ data: { id: 'report-3', version: 3 } })) };
        const noop = () => null;
        const navigate = jest.fn(), showDialog = jest.fn(), location = { pathname: '/samples/x', search: '?tab=reports' }, subscribeToEvent = () => () => {};
        function load(filename) {
            if (cache[filename]) return cache[filename];
            const module = { exports: {} };
            vm.runInNewContext(esbuild.transformSync(fs.readFileSync(filename, 'utf8'), { loader: 'jsx', format: 'cjs', jsx: 'automatic' }).code, {
                module, exports: module.exports, console, URL, URLSearchParams, Date, setTimeout, clearTimeout, setInterval, clearInterval,
                localStorage: dom.window.localStorage, window: dom.window, document: dom.window.document, requestAnimationFrame: callback => callback(),
                require(name) {
                    if (name === 'react') return React;
                    if (name === 'react/jsx-runtime') return require('../../../client/node_modules/react/jsx-runtime');
                    if (name.endsWith('useLabNames')) return { __esModule: true, default: () => value => value };
                    if (name === 'axios') return axios;
                    if (name === 'lucide-react') return new Proxy({}, { get: () => noop });
                    if (name.includes('AuthContext')) return { useAuth: () => ({ user, token: 'session', hasPermission: () => true }) };
                    if (name.includes('LanguageContext')) return { useLanguage: () => ({ t, language: 'en' }) };
                    if (name.includes('DialogContext')) return { useDialog: () => ({ showDialog }) };
                    if (name.includes('NotificationContext')) return { useNotifications: () => ({ subscribeToEvent }) };
                    if (name.includes('AnalysisCatalogueContext')) return { useAnalysisNames: () => code => code };
                    if (name === 'react-router-dom') return { Link: ({ to, children, ...props }) => React.createElement('a', { href: to, ...props }, children),
                        useParams: () => ({ id: sample.id }), useNavigate: () => navigate, useLocation: () => location };
                    if (name.includes('workItemEvidence')) return { workItemEvidenceText: () => '' };
                    if (/i18nHelper/.test(name)) return load(path.resolve(path.dirname(filename), name + '.js'));
                    return Object.assign(function ChildBoundary() { return null; }, { ProfileReferenceSummary: noop });
                }
            });
            return cache[filename] = module.exports;
        }
        const Component = load(path.resolve(__dirname, '../../../client/src/pages/SampleDetail.jsx')).default;
        const root = require('../../../client/node_modules/react-dom/client').createRoot(document.getElementById('root'));
        mounted = { root, dom, axios };
        await flush(() => root.render(React.createElement(Component, { initialSample: sample, initialWorkspace: workspace })));
        return mounted;
    }
    beforeEach(() => { errors = jest.spyOn(console, 'error').mockImplementation((...args) => { if (process.env.UX_DEBUG) process.stderr.write(String(args[0]).slice(0, 400) + '\n'); }); });
    afterEach(async () => {
        if (mounted) { await flush(() => mounted.root.unmount()); mounted.dom.window.close(); mounted = null; }
        errors.mockRestore(); delete global.window; delete global.document; delete global.navigator; delete global.IS_REACT_ACT_ENVIRONMENT;
    });

    test('UX-004: an authorised amendment gets an "Issue amended report" button that sends its id', async () => {
        const sample = { id: 'sample-ux004', originalId: 'FIELD-2026-013', status: 'APPROVED', requiredAnalyses: '["PH_H2O"]' };
        const workspace = { workItems: [], currentReleasedReport: { id: 'report-2', version: 2 }, counters: { accepted: 1, ordered: 1, submitted: 0 },
            capabilities: { canReleaseReport: { allowed: true }, canAmend: { allowed: true } }, nextAction: { action: 'VIEW_REPORT', label: 'View Report v2' } };
        const view = await mount({ sample, workspace, amendments: [
            { id: 'amend-pending', type: 'CLERICAL', status: 'PENDING', canIssueRevision: false },
            { id: 'amend-ok', type: 'CLERICAL', status: 'APPROVED', canIssueRevision: true, reason: 'Contact reference' }] });
        expect(view.axios.get).toHaveBeenCalledWith('/api/samples/sample-ux004/amendments', expect.anything());
        expect(document.querySelector('[data-testid="issue-amended-report-amend-pending"]')).toBeNull();
        const issue = document.querySelector('[data-testid="issue-amended-report-amend-ok"]');
        expect(issue).not.toBeNull();
        expect(issue.textContent).toContain('replaces v2');
        await flush(() => issue.click());
        const confirm = [...document.querySelectorAll('button')].find(node => /confirm|issue/i.test(node.textContent) && node !== issue && !node.dataset.testid);
        expect(confirm).toBeDefined();
        await flush(() => confirm.click());
        expect(view.axios.post).toHaveBeenCalledWith('/api/reports/generate/sample-ux004', { amendmentId: 'amend-ok' }, expect.anything());
    });

    test('UX-013: before final approval the tab says so and the release button stays off', async () => {
        const sample = { id: 'sample-ux013', originalId: 'FIELD-2026-020', status: 'PROCESSING', requiredAnalyses: '["PH_H2O"]' };
        const workspace = { workItems: [], counters: { accepted: 1, ordered: 1, submitted: 0 },
            capabilities: { canReleaseReport: { allowed: false, code: 'FINAL_APPROVAL_REQUIRED', reason: 'Final approval is needed before release' } } };
        await mount({ sample, workspace });
        expect(document.querySelector('[data-release-final-approval]')).not.toBeNull();
        expect(document.body.textContent).not.toContain('Ready for official release');
        const release = [...document.querySelectorAll('button')].find(node => node.textContent.includes('Authorize & release report'));
        expect(release.disabled).toBe(true);
    });
});
