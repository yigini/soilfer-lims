const fs = require('node:fs');
const path = require('node:path');

const clientRoot = path.resolve(__dirname, '../../../client/src');
const read = file => fs.readFileSync(path.join(clientRoot, file), 'utf8');
const LOCALES = ['en', 'fr', 'pt', 'es', 'es-419'];
const lookup = (tree, key) => key.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), tree);

describe('setup wizard screens', () => {
    const steps = read('components/setup/wizardSteps.jsx');
    const shell = read('pages/SetupWizard.jsx');
    const labelTest = read('components/setup/LabelTest.jsx');

    test('the wizard has its own route, open to people who manage the lab', () => {
        expect(read('App.jsx')).toMatch(/path="\/setup\/wizard" element={<RequireAuth permission="MANAGE_BRANDING" bare><SetupWizard \/>/);
        expect(read('components/setup/SetupProgressCard.jsx')).toContain('to="/setup/wizard"');
    });

    test('a manager of a lab that is not ready lands in the wizard, until they choose later', () => {
        const card = read('components/setup/SetupProgressCard.jsx');
        // A lab that is already open (it pressed "Open the lab" or holds a sample) is never pulled back in.
        expect(card).toMatch(/if \(almost && !data\.opened && !setupLaterChosen\(user\.labId\)\) return <Navigate to="\/setup\/wizard" replace \/>;/);
        expect(card).toContain("hasPermission('MANAGE_BRANDING')");
        expect(shell).toMatch(/const leave = \(\) => \{ markSetupLater\(user\?\.labId \|\| labId\); navigate\('\/'\); \};/);
        const auth = read('context/AuthContext.jsx');
        expect(auth).toMatch(/const login = [\s\S]*?clearSetupLater\(\)/);
        expect(auth).toMatch(/const logout = [\s\S]*?clearSetupLater\(\)/);
    });

    test('deferral still lets the user leave setup when session storage is blocked', () => {
        const vm = require('node:vm');
        const moduleSource = read('components/setup/setupLater.js').replaceAll('export function', 'function');
        const blockedStorage = () => { throw new Error('Storage unavailable'); };
        const scope = { sessionStorage: { setItem: blockedStorage, getItem: blockedStorage, removeItem: blockedStorage } };
        vm.runInNewContext(moduleSource, scope);
        scope.markSetupLater('LAB-A');
        expect(scope.setupLaterChosen('LAB-A')).toBe(true);
        expect(scope.setupLaterChosen('LAB-B')).toBe(false);
        scope.clearSetupLater();
        expect(scope.setupLaterChosen('LAB-A')).toBe(false);
    });

    test('every sentence the wizard shows is translated in every language', () => {
        const keys = new Set();
        for (const source of [steps, shell, labelTest]) {
            for (const match of source.matchAll(/t\('(setupWizard\.[A-Za-z0-9_.]+)'/g)) keys.add(match[1]);
        }
        const stepKeys = [...steps.matchAll(/\{ key: '([a-zA-Z]+)',[^\n]*Component:/g)].map(match => match[1]);
        expect(stepKeys).toEqual(['welcome', 'lab', 'rules', 'tests', 'packages', 'qc', 'instruments', 'referenceSoils', 'team', 'connections', 'tryIt', 'ready']);
        for (const key of stepKeys) for (const part of ['short', 'question', 'why']) keys.add(`setupWizard.steps.${key}.${part}`);
        const skipNoteKeys = [...steps.matchAll(/\{ key: '([a-zA-Z]+)',[^\n]*\n\s+skipNote:/g)].map(match => match[1]);
        expect(skipNoteKeys).toEqual(['lab', 'rules', 'tests', 'packages', 'qc', 'instruments', 'referenceSoils', 'team']);
        for (const key of skipNoteKeys) keys.add(`setupWizard.steps.${key}.skipNote`);
        for (const state of ['ok', 'block', 'later', 'open']) keys.add(`setupWizard.state.${state}`);
        for (const kind of ['BALANCE', 'PH_METER', 'EC_METER', 'SPECTROMETER', 'OVEN', 'SHAKER', 'AUTO_ANALYZER', 'OTHER']) keys.add(`setupWizard.instruments.kinds.${kind}`);
        for (const code of ['BASIC', 'ISO17025_STRICT', 'ADVISORY']) for (const part of ['title', 'body']) keys.add(`setupWizard.rules.${code}.${part}`);
        for (const role of ['LAB_MANAGER', 'SAMPLE_RECEPTION', 'LAB_TECHNICIAN', 'AUDIT_USER']) keys.add(`setupWizard.team.jobs.${role}`);
        expect(keys.size).toBeGreaterThan(90);
        for (const locale of LOCALES) {
            const tree = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8'));
            const missing = [...keys].filter(key => typeof lookup(tree, key) !== 'string');
            expect({ locale, missing }).toEqual({ locale, missing: [] });
        }
    });

    test('a step that is not done offers only to skip it, and says what skipping means', () => {
        expect(shell).toContain("const notDone = status !== 'ok' && Boolean(step.readinessKey) && !(step.answerIsEnough && status);");
        expect(shell).toContain('const showNext = !last && !notDone && !step.ownsNext;');
        expect(shell).toMatch(/showSkip && status === 'block' && step\.skipNote/);
    });

    test('leaving a page with unsaved typing asks first', () => {
        expect(shell).toContain('if (dirty && !force) { setPending(action); return; }');
        expect(shell).toContain("window.addEventListener('beforeunload', warn)");
        expect(steps).toMatch(/onDirty\?\.\(true\)/);
        // The lab form saves and moves on with one button.
        expect(steps).toMatch(/await reload\(\);\s+onNext\?\.\(\{ saved: true \}\);/);
    });

    test('the wizard keeps people inside it and asks instead of assuming', () => {
        // No links out to other pages from a step, apart from the readiness list's own fix links.
        expect(steps).not.toMatch(/to="\/(admin|projects|policies|equipment)/);
        // The only way out is the finish page, once the lab is open.
        expect(steps.match(/to="\/reception"/g)).toHaveLength(1);
        expect(steps).toMatch(/readiness\.opened && readiness\.ready && \([\s\S]{0,900}to="\/reception"/);
        // Instruments and people are added on the page, in the wizard's own words, not in the expert pop-ups.
        expect(steps).not.toMatch(/RegisterAssetModal|LogEventModal|InviteStaffModal/);
        expect(steps).toContain("axios.post('/api/staff/invitations'");
        expect(steps).toContain("axios.post('/api/equipment/events'");
        expect(steps).toContain("saveAnswer(labId, { kobo: value })");
        expect(steps).toContain("saveAnswer(labId, { labelPrinter: value })");
        expect(shell).toMatch(/axios\.post\(`\/api\/labs\/\$\{encodeURIComponent\(labId\)\}\/setup\/answers`, \{ opened: true \}\)/);
    });

    test('the lab ticks its own analyses, and reception offers only those', () => {
        expect(steps).toMatch(/axios\.put\(`\/api\/labs\/\$\{encodeURIComponent\(labId\)\}\/setup\/analyses`, \{ codes: chosenRows\.map\(row => row\.code\), methods: chosenMethods \}\)/);
        // A ticked analysis with several methods cannot be saved until one is chosen.
        expect(steps).toContain('disabled={saving || !chosenRows.length || needMethod.length > 0}');
        const reception = read('pages/Reception.jsx');
        expect(reception).toContain('gRes.data.filter(g => g.orderable && g.inScope !== false)');
        expect(reception).toContain('a.orderable && a.inScope !== false &&');
    });

    test('a lab manager can always find setup again in the menu', () => {
        expect(read('navigationConfig.js')).toMatch(/user\?\.role === 'LAB_MANAGER' && user\?\.labId\) \{\s+navItems\.push\(\{ icon: ClipboardList, label: t\('nav\.labSetup', 'Lab setup'\), path: '\/setup' \}\)/);
        expect(shell).toContain("if (readiness.data?.opened) { navigate('/'); return; }");
    });

    test('the lab page saves decimals through the audited policy route and keeps the rest of the branding', () => {
        expect(steps).toContain("const changes = [{ key: 'numbers.decimalSeparator', value: decimal }];");
        expect(steps).toMatch(/policies`, \{ changes, reason: WIZARD_REASON, expectedVersion: policy\.version \}/);
        // The logo is saved together with the branding that is already there, never instead of it.
        expect(steps).toMatch(/const next = \{ \.\.\.branding, logoUrl \};\s+await axios\.put\('\/api\/admin\/settings\/branding', next\)/);
    });

    test('the lab page shows the sample code the server worked out, and never builds one itself', () => {
        expect(steps).toContain('const code = readiness.sampleCode;');
        expect(steps).toContain('<SampleCodePreview readiness={readiness} t={t} />');
        expect(steps).not.toMatch(/\{SEQ|\{CHK\}/);
    });

    test('everyday quality control numbers can be changed inside the wizard, through the audited policy route', () => {
        const keys = ['qc.maxBatchSize', 'qc.blankPerBatch', 'qc.duplicateEvery', 'qc.lrmPerBatch', 'qc.crmEveryNBatches'];
        for (const key of keys) expect(steps).toContain(`['${key}',`);
        // Only what changed is sent, with the reason and the version the manager saw.
        expect(steps).toContain('.filter(row => row.value !== (policy.values[row.key] ?? null));');
        expect(steps).toMatch(/policies`, \{ changes, reason: WIZARD_REASON, expectedVersion: policy\.version \}\);\s+onDirty\?\.\(false\);\s+await reload\?\.\(\);/);
        // Limits come from the policy registry, and people who may not edit get no form.
        expect(steps).toContain('min={rule.min ?? 0} max={rule.max ?? undefined}');
        expect(steps).toContain('{policy.canEdit && <button');
        expect(steps).not.toContain('you can change each one after setup, on the Policies page');
        const names = [...keys.flatMap(key => [key.replace('.', '_'), `${key.replace('.', '_')}_help`]),
            'mode', 'mode_REQUIRED_BLOCKING', 'mode_REQUIRED_WARN', 'mode_ADVISORY', 'note', 'save', 'cancel', 'saved', 'open'];
        for (const locale of LOCALES) {
            const tree = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8'));
            for (const name of names) expect(typeof lookup(tree, `setupWizard.qc.edit.${name}`)).toBe('string');
        }
    });

    test('a calibration is recorded only with the result the manager attests', () => {
        expect(steps).not.toMatch(/outcome: 'PASS'/);
        expect(steps).toContain("const attested = dates => Boolean(dates.calibrated) && ['PASS', 'FAIL'].includes(dates.outcome);");
        expect(steps).toContain('if (attested(form) && id) await saveCalibration(id, form, t);');
        expect(steps).toContain('disabled={saving || !attested(calibrating)}');
        expect(steps).toMatch(/performedDate: dates\.calibrated, details: '', outcome: dates\.outcome,/);
        // The wizard does not decide how critical an instrument is; the register's default applies.
        expect(steps).not.toContain('criticality');
        for (const code of ['UNSURE', 'PASS', 'FAIL']) {
            for (const locale of LOCALES) {
                const tree = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8'));
                expect(typeof lookup(tree, `setupWizard.instruments.outcomes.${code}`)).toBe('string');
            }
        }
    });

    test('the wizard uses lab terms, not invented ones', () => {
        const en = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', 'en.json'), 'utf8'));
        const text = JSON.stringify([en.setupWizard, en.setupReadiness]);
        expect(text).not.toMatch(/check soil|certified soil|group of tests/i);
        expect(text).toContain('control sample');
        expect(text).toContain('certified reference material (CRM)');
    });

    test('rule choices are saved through the audited policy route with a reason', () => {
        expect(steps).toMatch(/axios\.patch\(`\/api\/labs\/\$\{encodeURIComponent\(labId\)\}\/policies`/);
        expect(steps).toContain('expectedVersion');
        expect(steps).toContain('WIZARD_REASON');
    });

    test('the printer test records only a matching scan and creates no sample', () => {
        expect(labelTest).toMatch(/axios\.post\(`\/api\/labs\/\$\{encodeURIComponent\(labId\)\}\/setup\/label-test`, \{ code, scanned: value \}\)/);
        expect(labelTest).toContain('if (value !== code)');
        expect(labelTest).not.toMatch(/\/api\/samples/);
    });
});
