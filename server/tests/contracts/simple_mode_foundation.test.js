// Simple mode, part 1: a laboratory's version (SIMPLE or ADVANCED) is one of its
// own audited policy settings. It changes what the laboratory sees, never its data.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const request = require('supertest'), jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const app = require('../../app'), prisma = require('../../prisma');
const { JWT_SECRET } = require('../../config/auth');
const { registry, PRESETS } = require('../../config/policyRegistry');
const labMode = require('../../services/labModeService');
const readiness = require('../../services/labReadinessService');

const token = user => `Bearer ${jwt.sign({ id: user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' })}`;
const clientRoot = path.resolve(__dirname, '../../../client/src');
const read = file => fs.readFileSync(path.join(clientRoot, file), 'utf8');
const LOCALES = ['en', 'fr', 'pt', 'es', 'es-419'];
const lookup = (tree, key) => key.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), tree);

async function user(labId, role) {
    const id = randomUUID();
    return prisma.user.create({ data: { id, username: `sm-${id}`, email: `${id}@example.test`, password: 'fixture', role, labId, isActive: true, mustChangePassword: false } });
}
async function fixture() {
    const labId = randomUUID();
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'Simple mode fixture lab', country: 'TEST', timezone: 'Africa/Tunis' } });
    return { labId, manager: await user(labId, 'LAB_MANAGER'), analyst: await user(labId, 'LAB_TECHNICIAN'), auditor: await user(labId, 'AUDIT_USER') };
}
const getMode = (labId, who) => request(app).get(`/api/labs/${labId}/mode`).set('Authorization', token(who));
async function setMode(labId, who, value, reason = 'Laboratory chose its version') {
    const policy = await request(app).get(`/api/labs/${labId}/policies`).set('Authorization', token(who));
    return request(app).patch(`/api/labs/${labId}/policies`).set('Authorization', token(who))
        .send({ changes: [{ key: 'workflow.mode', value }], reason, expectedVersion: policy.body.version });
}

function loadClientModule(file) {
    let code = read(file);
    code = code.replace(/export\s+const\s+([a-zA-Z0-9_$]+)\s*=/g, 'const $1 = exports.$1 =');
    code = code.replace(/export\s+function\s+([a-zA-Z0-9_$]+)/g, 'exports.$1 = $1; function $1');
    const context = { exports: {}, console, Array, Object, String, Boolean };
    vm.runInNewContext(code, context);
    return context.exports;
}

describe('simple mode: the laboratory version', () => {
    afterAll(async () => { await prisma.$disconnect(); });

    test('it is a per-laboratory policy and every preset starts on the full version', () => {
        const definition = registry['workflow.mode'];
        expect(definition).toMatchObject({ type: 'enum', scope: 'LAB', allowedValues: ['SIMPLE', 'ADVANCED'] });
        for (const preset of PRESETS) expect(definition.presets[preset]).toBe('ADVANCED');
    });

    test('a laboratory that never chose works with the full version, and writes nothing to find out', async () => {
        const f = await fixture();
        const res = await getMode(f.labId, f.manager);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ labId: f.labId, mode: 'ADVANCED', canSwitch: true, roles: null });
        expect(await labMode.isSimple(f.labId)).toBe(false);
        expect(await prisma.labPolicy.count({ where: { labId: f.labId } })).toBe(0);
        expect(await labMode.modeOf(null)).toBe('ADVANCED');
    });

    test('everyone in the laboratory can read the version; only the manager can change it', async () => {
        const f = await fixture();
        for (const who of [f.analyst, f.auditor]) {
            const res = await getMode(f.labId, who);
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ mode: 'ADVANCED', canSwitch: false });
            expect((await setMode(f.labId, who, 'SIMPLE')).status).toBe(403);
        }
        expect(await labMode.modeOf(f.labId)).toBe('ADVANCED');
    });

    test('the manager switches to simple and back; each change is audited with its reason and no data moves', async () => {
        const f = await fixture();
        const before = await Promise.all([prisma.sample.count(), prisma.result.count(), prisma.workItem.count()]);
        const simple = await setMode(f.labId, f.manager, 'SIMPLE', 'We are a small lab');
        expect(simple.status).toBe(200);
        expect(simple.body.values['workflow.mode']).toBe('SIMPLE');
        const seen = await getMode(f.labId, f.analyst);
        expect(seen.body).toMatchObject({ mode: 'SIMPLE', canSwitch: false, roles: ['LAB_MANAGER', 'LAB_TECHNICIAN', 'AUDIT_USER'] });
        const simpleCheck = await readiness.evaluate(f.labId);
        expect(simpleCheck.mode).toBe('SIMPLE');
        // Reception is not a job on the simple version, so the team step does not ask for one.
        const teamCodes = check => check.steps.find(step => step.key === 'team').checks.map(row => row.code);
        // The auditor gives the final OK on the simple version, so the team step asks for one (YY, 3 Dec 2026).
        expect(teamCodes(simpleCheck)).toEqual(['PERSON_SIGNS', 'PERSON_TESTS', 'PERSON_AUDITS', 'EVERYONE_SIGNED_IN']);

        const back = await setMode(f.labId, f.manager, 'ADVANCED', 'We need every module now');
        expect(back.status).toBe(200);
        expect((await getMode(f.labId, f.manager)).body).toMatchObject({ mode: 'ADVANCED', canSwitch: true, roles: null });
        const fullCheck = await readiness.evaluate(f.labId);
        expect(fullCheck.mode).toBe('ADVANCED');
        expect(teamCodes(fullCheck)).toEqual(['PERSON_SIGNS', 'PERSON_RECEIVES', 'PERSON_TESTS', 'EVERYONE_SIGNED_IN']);

        const logs = await prisma.auditLog.findMany({ where: { labId: f.labId, action: 'UPDATE_POLICY' }, orderBy: { timestamp: 'asc' } });
        expect(logs).toHaveLength(2);
        expect(logs.map(row => JSON.parse(row.details))).toEqual([
            expect.objectContaining({ kind: 'LAB_POLICY_CHANGE', reason: 'We are a small lab', changedKeys: ['workflow.mode'] }),
            expect.objectContaining({ kind: 'LAB_POLICY_CHANGE', reason: 'We need every module now', changedKeys: ['workflow.mode'] })
        ]);
        expect(logs.every(row => row.performedBy === f.manager.username)).toBe(true);
        expect(await Promise.all([prisma.sample.count(), prisma.result.count(), prisma.workItem.count()])).toEqual(before);
    });

    test('one laboratory on simple leaves the others on their own version', async () => {
        const a = await fixture(), b = await fixture();
        expect((await setMode(a.labId, a.manager, 'SIMPLE')).status).toBe(200);
        expect(await labMode.modeOf(a.labId)).toBe('SIMPLE');
        expect(await labMode.modeOf(b.labId)).toBe('ADVANCED');
        // A manager cannot read or change another laboratory's version.
        expect((await getMode(a.labId, b.manager)).status).toBe(403);
        expect((await setMode(a.labId, b.manager, 'ADVANCED')).status).toBe(403);
        expect(await labMode.modeOf(a.labId)).toBe('SIMPLE');
    });

    test('a change needs a reason and a known version name', async () => {
        const f = await fixture();
        expect((await setMode(f.labId, f.manager, 'BASIC')).status).toBe(400);
        expect((await setMode(f.labId, f.manager, 'SIMPLE', ' ')).status).toBe(400);
        expect(await labMode.modeOf(f.labId)).toBe('ADVANCED');
        expect((await getMode(randomUUID(), f.manager)).status).toBe(404);
    });
});

describe('simple mode: what people see', () => {
    const { buildNavItems, SIMPLE_MODE_HIDDEN_PATHS } = loadClientModule('navigationConfig.js');
    const paths = (user, options) => buildNavItems(user, (key, fallback) => fallback, {}, options).map(item => item.path.split('?')[0]);

    test('the simple menu only leaves pages out; the full menu is unchanged', () => {
        expect([...SIMPLE_MODE_HIDDEN_PATHS]).toEqual(['/data-results', '/admin/legacy-import', '/spectral-library', '/inventory', '/admin/labs', '/admin']);
        for (const role of ['LAB_MANAGER', 'LAB_TECHNICIAN', 'AUDIT_USER', 'SAMPLE_RECEPTION']) {
            const person = { role, labId: 'LAB-1' };
            const full = paths(person), same = paths(person, { simple: false }), short = paths(person, { simple: true });
            expect(same).toEqual(full);
            // The simple version adds two pages: the shared workbench and the auditor's OK.
            const added = ['/shared-workbench', '/auditor-ok'];
            expect(short.filter(item => !added.includes(item))).toEqual(full.filter(item => !SIMPLE_MODE_HIDDEN_PATHS.includes(item)));
            expect(short.includes('/auditor-ok')).toBe(['LAB_MANAGER', 'AUDIT_USER'].includes(role));
            expect(full).not.toContain('/auditor-ok');
            expect(short.includes('/shared-workbench')).toBe(['LAB_MANAGER', 'LAB_TECHNICIAN'].includes(role));
            expect(full).not.toContain('/shared-workbench');
        }
    });

    test('the three jobs keep the pages their work needs', () => {
        expect(paths({ role: 'LAB_MANAGER', labId: 'LAB-1' }, { simple: true })).toEqual(
            ['/', '/projects', '/reception', '/samples', '/shared-workbench', '/manager-queue', '/qa', '/auditor-ok', '/result-reports', '/equipment', '/users', '/setup', '/lab-policies', '/about']);
        expect(paths({ role: 'LAB_TECHNICIAN', labId: 'LAB-1' }, { simple: true })).toEqual(
            ['/', '/samples', '/shared-workbench', '/my-work', '/workbench', '/result-reports', '/equipment', '/projects', '/lab-policies', '/about']);
        expect(paths({ role: 'AUDIT_USER', labId: 'LAB-1' }, { simple: true })).toEqual(
            ['/', '/projects', '/samples', '/qa', '/auditor-ok', '/result-reports', '/equipment', '/lab-policies', '/about']);
    });

    test('people who belong to no laboratory always get the full menu', () => {
        const admin = { role: 'SUPER_ADMIN' };
        expect(paths(admin, { simple: true })).toEqual(paths(admin));
    });

    test('the menu follows the laboratory setting read from the server, and hides nothing when it cannot be read', () => {
        const context = read('context/LabModeContext.jsx');
        expect(context).toContain('axios.get(`/api/labs/${encodeURIComponent(labId)}/mode`)');
        expect(context).toMatch(/catch \{\s+\/\/ When the answer cannot be read, nothing is hidden\.\s+setState\(ADVANCED\);/);
        expect(context).not.toMatch(/localStorage|sessionStorage/);
        expect(read('main.jsx')).toMatch(/<AuthProvider>[\s\S]*<LabModeProvider>[\s\S]*<App \/>[\s\S]*<\/LabModeProvider>/);
        expect(read('App.jsx')).toContain('}, { simple: Boolean(labMode?.simple) });');
    });

    test('the wizard asks which version, and the Lab setup page can switch at any time', () => {
        const steps = read('components/setup/wizardSteps.jsx');
        expect(steps).toMatch(/\{ key: 'welcome',[^\n]*\n\s+\{ key: 'version', short: 'Version',[^\n]*Component: VersionStep \},\n\s+\{ key: 'lab',/);
        expect(steps).toContain("<LabVersionChoice labId={labId} mode={readiness.mode || 'ADVANCED'} t={t} reason={VERSION_REASON_SETUP} onChanged={reload} />");
        // The simple version offers three jobs when inviting the team.
        expect(steps).toContain("const SIMPLE_JOBS = ['LAB_MANAGER', 'LAB_TECHNICIAN', 'AUDIT_USER'];");
        expect(steps).toContain('.filter(role => !simple || SIMPLE_JOBS.includes(role));');
        const page = read('pages/SetupReadiness.jsx');
        expect(page).toContain('<LabVersionChoice labId={labId} mode={data.mode} t={t} reason={VERSION_REASON_SWITCH} onChanged={reload} />');
        const choice = read('components/setup/LabVersion.jsx');
        // Saved through the audited policy route with a reason, never a second store.
        expect(choice).toContain("changes: [{ key: 'workflow.mode', value: next }], reason, expectedVersion: policy.data.version");
        expect(choice).toContain('announceLabModeChange();');
        expect(read('components/lab/LabPolicies.jsx')).toContain("if ((payload.changes || []).some(change => change.key === 'workflow.mode')) announceLabModeChange();");
    });

    test('every new sentence is there in all five languages', () => {
        const keys = new Set(['policies.keys.workflow_mode', 'policies.help.workflow_mode', 'policies.options.SIMPLE', 'policies.options.ADVANCED',
            'setupWizard.steps.version.short', 'setupWizard.steps.version.question', 'setupWizard.steps.version.why',
            'labVersion.SIMPLE.title', 'labVersion.SIMPLE.tag', 'labVersion.SIMPLE.body', 'labVersion.ADVANCED.title', 'labVersion.ADVANCED.body']);
        for (const file of ['components/setup/LabVersion.jsx', 'pages/SetupReadiness.jsx']) {
            for (const match of read(file).matchAll(/t\('(labVersion\.[A-Za-z0-9_.]+)'/g)) keys.add(match[1]);
        }
        expect(keys.size).toBeGreaterThanOrEqual(18);
        const english = JSON.parse(read('translations/en.json'));
        for (const locale of LOCALES) {
            const tree = JSON.parse(read(`translations/${locale}.json`));
            const missing = [...keys].filter(key => typeof lookup(tree, key) !== 'string' || !lookup(tree, key).trim());
            expect({ locale, missing }).toEqual({ locale, missing: [] });
            if (locale !== 'en') {
                const untranslated = [...keys].filter(key => !key.endsWith('.short') && lookup(tree, key) === lookup(english, key));
                expect({ locale, untranslated }).toEqual({ locale, untranslated: [] });
            }
            const server = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../locales', `${locale}.json`), 'utf8'));
            for (const key of ['policies.keys.workflow_mode', 'policies.help.workflow_mode', 'policies.options.SIMPLE', 'policies.options.ADVANCED']) {
                expect(lookup(server, key)).toBe(lookup(tree, key));
            }
        }
    });
});
