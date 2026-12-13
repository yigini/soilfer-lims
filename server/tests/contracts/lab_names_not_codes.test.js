'use strict';
// People see a laboratory's name (unique), never its internal code such as lab-gha01-mxgd7q8s.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const esbuild = require('../../../client/node_modules/esbuild');
const read = file => fs.readFileSync(path.resolve(__dirname, '../../../client/src', file), 'utf8');
const settle = () => new Promise(setImmediate);

function loadHook(get) {
    const module = { exports: {} };
    const code = esbuild.transformSync(read('hooks/useLabNames.js'), { loader: 'js', format: 'cjs' }).code;
    const effects = [];
    const react = { useState: initial => [initial, () => {}], useEffect: fn => { effects.push(fn); } };
    vm.runInNewContext(code, { module, exports: module.exports, require: dep => (dep === 'react' ? react : { get }) });
    return { ...module.exports, runEffects: () => effects.splice(0).forEach(fn => fn()) };
}

describe('lab names instead of lab codes', () => {
    test('the shared helper turns a lab id into its name, looks up labs missing from the directory, and falls back to the id', async () => {
        const get = jest.fn(async url => {
            if (url === '/api/labs/directory') return { data: [{ id: 'lab-gha01-mxgd7q8s', name: 'CSIR Soil Research Institute, Kumasi' }] };
            if (url === '/api/labs/lab-paused') return { data: { id: 'lab-paused', name: 'Paused Lab' } };
            throw new Error('not found');
        });
        const hook = loadHook(get);
        const labName = hook.default();
        hook.runEffects();
        expect(labName('lab-gha01-mxgd7q8s')).toBe('lab-gha01-mxgd7q8s'); // while loading
        await settle();
        expect(labName('lab-gha01-mxgd7q8s')).toBe('CSIR Soil Research Institute, Kumasi');
        expect(labName(null)).toBe(null);
        expect(labName('')).toBe('');
        expect(labName('lab-paused')).toBe('lab-paused');
        expect(labName('lab-gone')).toBe('lab-gone');
        await settle(); await settle();
        expect(labName('lab-paused')).toBe('Paused Lab');
        expect(labName('lab-gone')).toBe('lab-gone');
        expect(get.mock.calls.filter(([url]) => url === '/api/labs/directory')).toHaveLength(1);
        labName('lab-gone'); await settle();
        expect(get.mock.calls.filter(([url]) => url === '/api/labs/lab-gone')).toHaveLength(1);
    });

    test.each([
        ['pages/Reception.jsx', ["{t('reception.operator', 'Operator')} ({labName(user.labId) || 'Global'})", "({labName(user?.labId) || 'Desk'})",
            'belongs to ${labName(foreign.assignedLab)}', "You are currently in ${labName(user.labId)}", '` • Lab: ${labName(duplicateWarning.sample.assignedLab)}`']],
        ['components/dashboard/ReceptionDashboard.jsx', ['`Lab: ${labName(user.labId)}`']],
        ['components/dashboard/ManagerDashboard.jsx', ['{labName(user.labId) ||']],
        ['components/dashboard/OversightDashboard.jsx', ["labName(user.labId) || 'Your Scope'"]],
        ['components/workbench/WorkbenchShell.jsx', ['lab: labName(user?.labId)']],
        ['components/mobile/MobileMoreSheet.jsx', ['`• ${labName(user.labId)}`']],
        ['components/staff/AccessReviewModal.jsx', ['{labName(user.labId) ||']],
        ['pages/Profile.jsx', ['<Building2 size={14} /> {labName(user.labId)}', "{labName(user.labId) || t('accountProfile.globalAccess')}"]],
        ['pages/Users.jsx', ['{labName(u.labId)}']],
        ['pages/Projects.jsx', ['` · ${labName(p.labId)}`']],
        ['components/projects/LegacyBackfillModal.jsx', ['`(${labName(p.labId)})`']],
        ['components/projects/SamplesTab.jsx', ['{labName(sample.assignedLab || project?.labId) ||']],
        ['components/projects/OverviewTab.jsx', ['{labName(project?.labId) ||']],
        ['components/projects/LabsAndPeopleTab.jsx', ['{ lab: labName(project.labId) }']],
        ['components/projects/DataConnectionsTab.jsx', ['lab: labName(owner.labId)', '{labName(destinationLab) ||', '{labName(c.labId)}']],
        ['components/sample/SampleSummary.jsx', ['Lab: {labName(sample.assignedLab)}']],
        ['pages/SampleDetail.jsx', ["{labName(identity.assignedLab) || '—'}", "<span className=\"font-semibold\">{labName(identity.assignedLab) || '—'}</span>"]],
        ['components/sample/BulkAssignmentDialog.jsx', ['{labName(lab)}</option>']],
        ['components/qc/BatchInspectionModal.jsx', ['{labName(batch.labId) ||']],
        ['pages/help/AdminHelpEditor.jsx', ["({labName(user?.labId) || 'Default Lab'})", "{labName(user?.labId) || 'your lab'}"]],
        ['pages/admin/LabManagement.jsx', ['${labName(member.labId)}']],
        ['pages/help/HelpCentre.jsx', ["(${labName(user?.labId) || 'General'})", '${labName(user.labId)} (${user.labId})']],
        ['components/TranslationEditor.jsx', ["{t('adminDetails.ownLabStart')}{labName(user.labId)})"]],
    ])('%s shows the lab name', (file, snippets) => {
        const src = read(file);
        expect(src).toMatch(/^import useLabNames from '(\.\.\/)+hooks\/useLabNames';$/m);
        expect(src.match(/const labName = useLabNames\(\);/g)).toHaveLength(1);
        for (const snippet of snippets) expect(src).toContain(snippet);
    });

    test('the equipment drawer shows the lab name through the shared LabName component', () => {
        const src = read('components/equipment/EquipmentDetailDrawer.jsx');
        expect(src).toContain("import { LabName } from '../../hooks/useLabNames';");
        expect(src).toContain('<LabName id={asset.labId} fallback="—" />');
    });
});
