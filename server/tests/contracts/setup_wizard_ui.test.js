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
    const firstLab = read('components/setup/FirstLab.jsx');
    const koboSetup = read('components/setup/KoboSetup.jsx');

    test('the wizard has its own route, open to people who manage the lab', () => {
        expect(read('App.jsx')).toMatch(/path="\/setup\/wizard" element={<RequireAuth permission="MANAGE_BRANDING" bare><SetupWizard \/>/);
        expect(read('components/setup/SetupProgressCard.jsx')).toContain('to="/setup/wizard"');
    });

    test('a manager of a lab that is not ready lands in the wizard, until they choose later', () => {
        const card = read('components/setup/SetupProgressCard.jsx');
        // A lab that is already open (it pressed "Open the lab" or holds a sample) is never pulled back in.
        expect(card).toMatch(/if \(almost && !data\.opened && !setupLaterChosen\(user\.labId\)\) return <Navigate to="\/setup\/wizard" replace \/>;/);
        expect(card).toContain("hasPermission('MANAGE_BRANDING')");
        expect(shell).toMatch(/const leave = \(\) => \{ markSetupLater\(user\?\.labId \|\| labId \|\| NO_LAB\); navigate\('\/'\); \};/);
        const auth = read('context/AuthContext.jsx');
        expect(auth).toMatch(/const login = [\s\S]*?clearSetupLater\(\)/);
        expect(auth).toMatch(/const logout = [\s\S]*?clearSetupLater\(\)/);
    });

    test('deferral still lets the user leave setup when session storage is blocked', () => {
        const vm = require('node:vm');
        const moduleSource = read('components/setup/setupLater.js').replaceAll('export function', 'function').replaceAll('export const', 'const');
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
        for (const source of [steps, shell, labelTest, firstLab, koboSetup]) {
            for (const match of source.matchAll(/t\('(setupWizard\.[A-Za-z0-9_.]+)'/g)) keys.add(match[1]);
        }
        const stepKeys = [...steps.matchAll(/\{ key: '([a-zA-Z]+)',[^\n]*Component:/g)].map(match => match[1]);
        expect(stepKeys).toEqual(['welcome', 'version', 'lab', 'rules', 'tests', 'packages', 'qc', 'instruments', 'referenceSoils', 'team', 'connections', 'tryIt', 'ready']);
        for (const key of stepKeys) for (const part of ['short', 'question', 'why']) keys.add(`setupWizard.steps.${key}.${part}`);
        const skipNoteKeys = [...steps.matchAll(/\{ key: '([a-zA-Z]+)',[^\n]*\n\s+skipNote:/g)].map(match => match[1]);
        expect(skipNoteKeys).toEqual(['lab', 'rules', 'tests', 'packages', 'qc', 'instruments', 'referenceSoils', 'team']);
        for (const key of skipNoteKeys) keys.add(`setupWizard.steps.${key}.skipNote`);
        for (const state of ['ok', 'block', 'later', 'open']) keys.add(`setupWizard.state.${state}`);
        for (const kind of ['BALANCE', 'PH_METER', 'EC_METER', 'SPECTROMETER', 'OVEN', 'SHAKER', 'AUTO_ANALYZER', 'OTHER']) keys.add(`setupWizard.instruments.kinds.${kind}`);
        for (const code of ['BASIC', 'ISO17025_STRICT', 'ADVISORY']) for (const part of ['title', 'body']) keys.add(`setupWizard.rules.${code}.${part}`);
        for (const role of ['LAB_MANAGER', 'SAMPLE_RECEPTION', 'LAB_TECHNICIAN', 'AUDIT_USER']) keys.add(`setupWizard.team.jobs.${role}`);
        expect(keys.size).toBeGreaterThan(150);
        for (const locale of LOCALES) {
            const tree = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8'));
            const missing = [...keys].filter(key => typeof lookup(tree, key) !== 'string');
            expect({ locale, missing }).toEqual({ locale, missing: [] });
        }
    });

    test('a step that is not done offers only to skip it, and says what skipping means', () => {
        expect(shell).toContain("const notDone = status !== 'ok' && Boolean(step.readinessKey) && !(step.answerIsEnough && status) && !waiting;");
        expect(shell).toContain('const showNext = !last && !notDone && !step.ownsNext;');
        expect(shell).toMatch(/showSkip && status === 'block' && step\.skipNote/);
    });

    test('a page that only waits on invited people offers Next, not "Skip for now"', () => {
        const vm = require('node:vm');
        const source = read('components/setup/readinessText.js').replace(/^export /gm, '');
        const scope = {};
        vm.runInNewContext(`${source}; this.isWaitingOnSomeoneElse = isWaitingOnSomeoneElse;`, scope);
        const waiting = scope.isWaitingOnSomeoneElse;
        expect(waiting({ code: 'PERSON_TESTS', status: 'later', params: { invited: 1 } })).toBe(true);
        expect(waiting({ code: 'PERSON_TESTS', status: 'later', params: { invited: 0 } })).toBe(false);
        expect(waiting({ code: 'EVERYONE_SIGNED_IN', status: 'later', params: { count: 4 } })).toBe(true);
        expect(waiting({ code: 'INSTRUMENTS_ADDED', status: 'later', params: { count: 0 } })).toBe(false);
        expect(steps).toContain('return open.length > 0 && open.every(isWaitingOnSomeoneElse);');
        expect(shell).toContain('const waiting = Boolean(readiness.data) && waitsOnOthers(step, readiness.data);');
    });

    test('a printer test scan that matches is accepted without pressing Enter', () => {
        expect(labelTest).toContain('if (typed.trim() === code) check(null, typed);');
        expect(labelTest).toContain("if (!value || state === 'saving') return;");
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
        expect(steps).toMatch(/const next = \{ \.\.\.branding, logoUrl \};\s+await axios\.put\('\/api\/admin\/settings\/branding', actingLabId \? \{ \.\.\.next, labId: actingLabId \} : next\)/);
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

    test('a brand-new installation explains the first sign-in, and the first password screen speaks every language', () => {
        const login = read('pages/Login.jsx');
        expect(login).toContain("axios.get('/api/public/first-run')");
        expect(login).toContain('data-testid="first-run-notice"');
        const modal = read('components/ForcePasswordChangeModal.jsx');
        // The old sentence was wrong for a first sign-in: nobody "reset" a new administrator's password.
        expect(modal).not.toContain('reset by an administrator');
        const keys = new Set();
        for (const source of [login, modal]) for (const match of source.matchAll(/t\('((?:login\.firstRun|passwordChange)\.[A-Za-z0-9_.]+)'/g)) keys.add(match[1]);
        expect(keys.size).toBe(23);
        for (const locale of LOCALES) {
            const tree = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8'));
            const missing = [...keys].filter(key => typeof lookup(tree, key) !== 'string');
            expect({ locale, missing }).toEqual({ locale, missing: [] });
        }
    });

    test('setup never picks a laboratory for someone, and a new network makes its first one inside setup', () => {
        // A person who belongs to a lab sets up that lab; the address cannot point them at another.
        expect(shell).toContain('const labId = ownLabId || chosenLab?.id || null;');
        // With several labs nothing is chosen for a platform administrator; with none, the first is made here.
        expect(shell).toContain("? labs.find(lab => lab.id === requestedLabId) || (labs.length === 1 ? labs[0] : null) : null;");
        expect(shell).not.toContain('labs[0]?.id');
        expect(shell).toMatch(/if \(!labId\) \{[\s\S]{0,700}<FirstLab labs=\{labs\}/);
        expect(firstLab).toContain("await axios.post('/api/labs', { id, code, name: form.name.trim(), country: form.country.trim() });");
        // People who may only look (national users) get the read-only check page, not a wizard that fails on save.
        expect(shell).toContain("const canRun = user?.role === 'SUPER_ADMIN' || (user?.role === 'LAB_MANAGER' && Boolean(ownLabId));");
        expect(shell).toMatch(/if \(!canRun\) return <Navigate to=\{requestedLabId \? `\/setup\?labId=/);
        expect(read('pages/SetupReadiness.jsx')).toContain('{canRunWizard && (');
        // A platform administrator with no laboratory at all is taken to setup, and can say "later".
        const card = read('components/setup/SetupProgressCard.jsx');
        expect(card).toContain('if (platformAdmin && labCount === 0 && !setupLaterChosen(NO_LAB)) return <Navigate to="/setup/wizard" replace />;');
        expect(read('navigationConfig.js')).toMatch(/user\?\.role === 'SUPER_ADMIN' && !user\?\.labId\) \{\s+navItems\.push\(\{ icon: ClipboardList, label: t\('nav\.labSetup', 'Lab setup'\), path: '\/setup' \}\)/);
    });

    test('what a platform administrator saves in setup belongs to the chosen laboratory, never to every lab', () => {
        expect(shell).toContain('const actingLabId = ownLabId ? null : labId;');
        expect(shell).toContain('actingLabId={actingLabId}');
        expect(steps).toContain("axios.get('/api/admin/settings', scope)");
        expect(steps).toContain('...(actingLabId && { labId: actingLabId }) });');
        expect(steps.match(/\.\.\.\(actingLabId && \{ labId: actingLabId \}\)/g)).toHaveLength(2);
        expect(steps).toContain("axios.get('/api/equipment', actingLabId ? { params: { labId: actingLabId } } : undefined)");
    });

    test('the KoboToolbox step makes the project and the connection itself instead of sending the manager away', () => {
        expect(steps).toContain("{answer === 'YES' && <KoboSetup labId={labId} active={readiness.active} reload={reload} t={t} onDirty={onDirty} />}");
        // KoboToolbox refuses a laboratory that is not switched on, so the page says that first instead of failing after the form is filled in.
        expect(koboSetup).toMatch(/if \(!active\) \{[\s\S]*kobo-needs-switch-on[\s\S]*step: 'ready'/);
        for (const locale of ['en', 'fr', 'pt', 'es', 'es-419']) {
            const kobo = require(`../../../client/src/translations/${locale}.json`).setupWizard.kobo;
            for (const key of ['needsSwitchOnTitle', 'needsSwitchOn', 'goSwitchOn']) expect(kobo[key]).toBeTruthy();
        }
        expect(steps).not.toContain('it is done after setup');
        // A new project and its connection are made in one request; an existing project only gets the connection.
        expect(koboSetup).toMatch(/axios\.post\('\/api\/projects', \{ \.\.\.kobo, name: form\.name\.trim\(\), code, projectType: form\.kind, labId,\s+koboFormId: form\.formId\.trim\(\), koboApiToken: form\.token\.trim\(\) \}\)/);
        expect(koboSetup).toContain("axios.post(`/api/projects/${encodeURIComponent(target)}/kobo-connections`, { ...kobo, formId: form.formId.trim(), apiToken: form.token.trim() })");
        // The kind of project is the lab's choice; none is ticked for them.
        expect(koboSetup).toContain("const KINDS = ['SOILFER_V1', 'KOBO_LINKED'];");
        expect(koboSetup).toContain("kind: '', server: DEFAULT_SERVER");
        expect(koboSetup).toContain('const canSave = koboFilled && (!isNew || (form.name.trim() && code && form.kind));');
        expect(koboSetup).not.toMatch(/to="\/(admin|projects|policies|equipment)/);
    });

    test('a laboratory that is not switched on is never called open', () => {
        // A new laboratory switches on when it is opened, so the page only explains; a paused one is a stop for an administrator.
        expect(steps).toContain('if (!paused && !readiness.switchesOnWhenOpened) return null;');
        expect(steps).not.toMatch(/lifecycle-preview|targetState: 'ACTIVE'/);
        expect(steps).toContain('<SwitchOn readiness={readiness} t={t} />');
        for (const locale of LOCALES) {
            const switchOn = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8')).setupWizard.switchOn;
            expect(Object.keys(switchOn).sort()).toEqual(['auto', 'paused', 'title']);
        }
        const text = read('components/setup/readinessText.js');
        for (const code of ['LAB_SWITCHED_ON', 'KOBO_NOT_VERIFIED', 'KOBO_CONNECTED']) {
            for (const locale of LOCALES) {
                const tree = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8'));
                for (const state of ['done', 'todo']) expect(typeof lookup(tree, `setupReadiness.checks.${code}.${state}`)).toBe('string');
                expect(typeof lookup(tree, 'setupReadiness.checks.PERSON_SIGNS.waiting')).toBe('string');
                expect(typeof lookup(tree, 'setupReadiness.steps.switchOn')).toBe('string');
            }
            expect(text).toContain(`${code}: [`);
        }
    });

    test('an installation without the analysis catalogue says so instead of showing an empty list', () => {
        expect(steps).toMatch(/if \(!data\.analyses\.length\) \{\s+return <p role="alert" data-testid="analysis-catalogue-empty"/);
    });

    test('the first person added to a lab with nobody to sign results is its manager', () => {
        expect(steps).toContain("const first = needsManager && list.includes('LAB_MANAGER') ? 'LAB_MANAGER' : list.includes('LAB_TECHNICIAN') ? 'LAB_TECHNICIAN' : list[0] || '';");
    });
});

// CI builds the manual before Jest. Local runs can point to an existing build
// with LIMS_MANUAL_BUILD or run mdbook build docs/book first.
const manualBuild = process.env.LIMS_MANUAL_BUILD || path.resolve(__dirname, '../../../docs/book/book');
const printTest = process.env.GITHUB_ACTIONS === 'true' || fs.existsSync(manualBuild) ? test : test.skip;
printTest('all six printable cards fit a single portrait A4 page at 100% scale', () => {
    const script = path.resolve(__dirname, '../../../tools/docs/check_print_cards.cjs');
    require('node:child_process').execFileSync(process.execPath, [script, manualBuild], { timeout: 45000 });
}, 50000);
