const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('../../../client/node_modules/esbuild');

const clientRoot = path.resolve(__dirname, '../../../client/src');
const read = file => fs.readFileSync(path.join(clientRoot, file), 'utf8');
const LOCALES = ['en', 'fr', 'pt', 'es', 'es-419'];
const packs = Object.fromEntries(LOCALES.map(locale => [locale, require(`../../../client/src/translations/${locale}.json`)]));
const lookup = (tree, key) => key.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), tree);

function loadReadinessText() {
    const { code } = transformSync(read('components/setup/readinessText.js'), { loader: 'js', format: 'cjs' });
    const module = { exports: {} };
    new Function('module', 'exports', 'require', code)(module, module.exports, require);
    return module.exports;
}

describe('#508 setup wizard team step', () => {
    const steps = read('components/setup/wizardSteps.jsx');
    const { checkText, isWaitingOnInvite } = loadReadinessText();
    const t = jest.fn((key, params, fallback) => `${key}|${JSON.stringify(params)}|${fallback}`);

    test('a role with only a pending invitation reads as waiting, not as nobody added', () => {
        const row = { code: 'PERSON_RECEIVES', status: 'later', params: { count: 0, invited: 1 } };
        expect(isWaitingOnInvite(row)).toBe(true);
        expect(checkText(t, row)).toMatch(/^setupReadiness\.checks\.PERSON_RECEIVES\.waiting\|/);
        expect(isWaitingOnInvite({ ...row, params: { count: 0, invited: 0 } })).toBe(false);
        expect(isWaitingOnInvite({ ...row, status: 'ok', params: { count: 1, invited: 1 } })).toBe(false);
        expect(checkText(t, { ...row, params: { count: 0, invited: 0 } })).toMatch(/\.todo\|/);
    });

    test('every role in the step can wait on an invitation', () => {
        for (const code of ['PERSON_SIGNS', 'PERSON_RECEIVES', 'PERSON_TESTS']) {
            expect(isWaitingOnInvite({ code, status: 'block', params: { invited: 2 } })).toBe(true);
        }
        expect(fs.readFileSync(path.resolve(__dirname, '../../services/labReadinessService.js'), 'utf8'))
            .toContain("check('team', 'PERSON_SIGNS', managers ? 'ok' : 'block', { count: managers, invited: invited('LAB_MANAGER') }, fix)");
    });

    test('the step looks again when the user comes back, while invitations wait, and on request', () => {
        expect(steps).toContain("window.addEventListener('focus', onBack)");
        expect(steps).toContain("document.addEventListener('visibilitychange', onBack)");
        expect(steps).toMatch(/if \(!pending\.length\) return undefined;\s*const timer = setInterval/);
        expect(steps).toContain('axios.get(`/api/staff/invitations?labId=${lab}`)');
        expect(steps).toContain("t('setupWizard.team.refresh', 'Check again')");
        expect(steps).toContain('/reissue`');
        expect(steps).toContain('/revoke`');
    });
});

describe('#490 recommended next action', () => {
    const page = read('pages/SampleDetail.jsx');

    test('Open worksheet goes to this sample in the workbench, otherwise it moves to Work & results', () => {
        expect(page).toContain("else if (canOpenWorksheet) navigate(`/workbench?sampleId=${encodeURIComponent(sample?.id || id)}`);");
        expect(page).toContain('else focusWorkSection();');
        expect(page).toContain("canOpenWorksheet ? t('sampleDetail.openWorksheet', 'Open worksheet') : t('sampleDetail.viewWorkAndResults', 'View work & results')");
        expect(page).toMatch(/el\.scrollIntoView\?\.\(/);
    });
});

describe('#493 analysis plan', () => {
    const tab = read('components/projects/AnalysisPlanTab.jsx');

    test('one control chooses the package, and the duplicates are gone', () => {
        expect(tab.match(/onClick=\{\(\) => onOpenConfigurePlan\(\)\}/g)).toHaveLength(1);
        expect(tab).not.toContain("t('projects.plan.configurePlan'");
        expect(tab).not.toContain("navigate('/admin/methods')}\n                                        className=\"inline-flex");
    });

    test('lab managers can create a package and hand it straight to the project', () => {
        expect(tab).toContain("hasPermission?.('MANAGE_ANALYSES')");
        expect(tab).toContain('onOpenConfigurePlan({ bundle: group.id })');
        expect(tab).toContain("export const PACKAGES_ADMIN_PATH = '/admin?tab=lab-config&view=groups';");
        expect(read('components/projects/CreatePackageModal.jsx')).toContain("axios.post('/api/config/groups', { id, name: name.trim(), analyses: codes })");
        expect(read('components/projects/ProjectActionsModal.jsx')).toContain("setEditBundle(initialBundle || project?.defaultAnalysisBundle || '');");
        expect(read('components/AnalysisConfig.jsx')).toContain("['analyses', 'groups', 'categories'].includes(requested)");
    });
});

test('#493 the new package offers only analyses this lab runs and reception can order', () => {
    const source = read('components/projects/CreatePackageModal.jsx')
        .replace(/^import .*$/gm, '').replace(/export default function[\s\S]*$/, '');
    const { code } = transformSync(source, { loader: 'jsx', format: 'cjs' });
    const module = { exports: {} };
    new Function('module', 'exports', 'require', code)(module, module.exports, require);
    const { offeredHere } = module.exports;
    expect(offeredHere({ code: 'PH', isActive: true, inScope: true, orderable: true })).toBe(true);
    expect(offeredHere({ code: 'PH' })).toBe(true);
    expect(offeredHere({ code: 'CEC', inScope: false, orderable: true })).toBe(false);
    expect(offeredHere({ code: 'OC', inScope: true, orderable: false })).toBe(false);
    expect(offeredHere({ code: 'OLD', isActive: false })).toBe(false);
    expect(read('components/projects/CreatePackageModal.jsx')).toContain('.filter(offeredHere)');
});

describe('#489 spectral upload', () => {
    test('the quantity menu says what physical quantity means', () => {
        const upload = read('components/SpectraBatchUpload.jsx');
        expect(upload).toContain("t('spectralWorkflow.physicalQuantityHelp'");
        expect(upload).toContain("t('spectralWorkflow.physicalQuantityYAxis', 'Physical quantity (Y-axis)')");
    });
});

test('new words exist in all five languages', () => {
    const keys = [
        'samples.deleteBlockedAccepted', 'samples.deleteBlockedResults', 'samples.deleteBlockedWork', 'samples.deleteBlockedCustody',
        'samples.deleteSomeBlocked', 'samples.deleteOnlyIntakeHint',
        'sampleDetail.openWorksheet', 'sampleDetail.viewWorkAndResults',
        'setupReadiness.checks.PERSON_SIGNS.waiting', 'setupReadiness.checks.PERSON_RECEIVES.waiting', 'setupReadiness.checks.PERSON_TESTS.waiting',
        'setupWizard.team.pending', 'setupWizard.team.newLink', 'setupWizard.team.cancelInvite', 'setupWizard.team.newLinkHint', 'setupWizard.team.refresh',
        'projects.plan.createPackage', 'projects.plan.createPackageHint', 'projects.plan.packageName', 'projects.plan.packageAnalyses',
        'projects.plan.savePackage', 'projects.plan.createPackageFailed', 'projects.plan.noAnalysesInScope', 'projects.plan.openLabSetup', 'projects.plan.cannotCreatePackage', 'projects.plan.createPackageWhere',
        'spectralWorkflow.physicalQuantityYAxis', 'spectralWorkflow.physicalQuantityHelp'
    ];
    for (const locale of LOCALES) {
        for (const key of keys) expect([locale, key, typeof lookup(packs[locale], key)]).toEqual([locale, key, 'string']);
    }
});
