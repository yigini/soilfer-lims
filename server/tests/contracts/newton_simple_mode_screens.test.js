// Newton's Simple-mode screen reports: #553 next action and bench notes, #556 batch controls,
// #557 deep link to a sent task, #558 skipped preparation counted as pending,
// #560 invite list (YY, 7 Dec 2026: manager, analyst and auditor only), #561 auditor home.
const fs = require('fs'), path = require('path'), vm = require('vm');
const request = require('supertest'), jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const app = require('../../app'), prisma = require('../../prisma');
const { JWT_SECRET } = require('../../config/auth');
const policy = require('../../services/policyService');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');

const token = user => `Bearer ${jwt.sign({ id: user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' })}`;
const call = (who, method, url, body) => {
    const sent = request(app)[method](url).set('Authorization', token(who));
    return body === undefined ? sent : sent.send(body);
};
const clientSource = file => fs.readFileSync(path.resolve(__dirname, '../../../client/src', file), 'utf8');
const clientModule = file => {
    const esbuild = require('../../../client/node_modules/esbuild');
    const module = { exports: {} };
    vm.runInNewContext(esbuild.transformSync(clientSource(file), { loader: 'jsx', format: 'cjs' }).code,
        { module, exports: module.exports, require: () => ({}) });
    return module.exports;
};

async function person(labId, role) {
    const id = randomUUID();
    return prisma.user.create({ data: { id, username: `nsm-${id}`, name: `Person ${id.slice(0, 4)}`, email: `${id}@example.test`,
        password: 'fixture', role, labId, isActive: true, mustChangePassword: false } });
}
async function lab({ simple = true } = {}) {
    const labId = `NSM-${randomUUID()}`;
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'Newton simple fixture lab', country: 'TEST', timezone: 'Africa/Tunis', isActive: true } });
    const manager = await person(labId, 'LAB_MANAGER');
    if (simple) await policy.change(manager, labId, { changes: [{ key: 'workflow.mode', value: 'SIMPLE' }], reason: 'Fixture: simple version' });
    return { labId, manager, analyst: await person(labId, 'LAB_TECHNICIAN'), auditor: await person(labId, 'AUDIT_USER') };
}
async function sampleWithWork(labId, { status = 'ACCEPTED', analyses = ['PH_H2O', 'EC'] } = {}) {
    const sampleId = `nsm-${randomUUID()}`;
    await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: labId, country: 'TEST', status,
        requiredAnalyses: JSON.stringify(analyses) } });
    const ids = {};
    for (const analysis of ['DRYING', 'PREPARATION', ...analyses]) {
        ids[analysis] = `nsmi-${randomUUID()}`;
        await createWorkItemFixture(prisma, { data: { id: ids[analysis], sampleId, assignedLab: labId, analysis, status: 'NOT_ASSIGNED' } });
    }
    return { sampleId, ids };
}

describe('Newton: simple-mode screens (#553 #556 #557 #558 #560 #561)', () => {
    afterAll(async () => { await prisma.$disconnect(); });

    test('#558: on the simple version a drying step recorded before the switch still reads as completed', async () => {
        const f = await lab();
        const sampleId = `nsm-${randomUUID()}`;
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: f.labId, country: 'TEST', status: 'PROCESSING',
            dryingStatus: 'DONE', preparationStatus: 'DONE', requiredAnalyses: JSON.stringify(['PH_H2O']) } });
        const receipt = JSON.stringify({ receiptId: `RCPT-${randomUUID()}`, schemaVersion: '1', checklist: [{ step: 'oven', done: true }] });
        await createWorkItemFixture(prisma, { data: { id: `nsmi-${randomUUID()}`, sampleId, assignedLab: f.labId, analysis: 'DRYING', status: 'COMPLETED', result: receipt } });
        await createWorkItemFixture(prisma, { data: { id: `nsmi-${randomUUID()}`, sampleId, assignedLab: f.labId, analysis: 'PREPARATION', status: 'WAIVED' } });
        await createWorkItemFixture(prisma, { data: { id: `nsmi-${randomUUID()}`, sampleId, assignedLab: f.labId, analysis: 'PH_H2O', status: 'IN_PROGRESS', assignedTo: f.analyst.username } });

        const gates = (await call(f.manager, 'get', `/api/samples/${sampleId}/workspace`)).body.operationalGates;
        expect(gates).toMatchObject({ simpleVersion: true, drying: { notRecorded: false }, preparation: { notRecorded: true } });
        // The workbench carries the same per-step answer, so the inspector does not guess from the lab mode.
        const queue = (await call(f.analyst, 'get', '/api/workbench/queue').query({ sampleId })).body;
        const groups = Array.isArray(queue) ? queue : (queue.groups || queue.data || []);
        const item = groups.flatMap(group => group.items || []).find(row => row.sampleId === sampleId && row.analysis === 'PH_H2O');
        expect(item).toBeDefined();
        expect(item.gatesNotRecorded).toEqual({ drying: false, preparation: true });
        const inspector = clientSource('components/workbench/WorkbenchInspector.jsx');
        expect(inspector).toMatch(/simpleVersion && selectedItem\.gatesNotRecorded\?\.drying/);
        expect(inspector).toMatch(/simpleVersion && selectedItem\.gatesNotRecorded\?\.preparation/);
    });

    test('#553 #558: the sample asks to pass the analyses, not to assign or chase drying; skipped steps read as not recorded', async () => {
        const f = await lab(), s = await sampleWithWork(f.labId);
        const before = (await call(f.manager, 'get', `/api/samples/${s.sampleId}/workspace`)).body;
        expect(before.nextAction).toMatchObject({ action: 'ASSIGN', simple: true, label: 'Pass 2 analysis(es) to the shared workbench' });
        expect(before.counters.unassigned).toBe(2);
        const analytical = before.workItems.filter(item => ['PH_H2O', 'EC'].includes(item.analysis));
        expect(analytical.flatMap(item => item.blockers)).not.toEqual(expect.arrayContaining([expect.stringMatching(/Prerequisite (Drying|Sample Preparation)/)]));
        expect(before.operationalGates).toMatchObject({ simpleVersion: true, drying: { notRecorded: false }, preparation: { notRecorded: false } });

        const passed = await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [s.ids.PH_H2O, s.ids.EC] });
        expect(passed.status).toBe(200);
        const after = (await call(f.manager, 'get', `/api/samples/${s.sampleId}/workspace`)).body;
        expect(after.operationalGates).toMatchObject({ allGatesPassed: true, drying: { notRecorded: true }, preparation: { notRecorded: true } });
        expect(after.nextAction.action).not.toBe('PREPARATION');

        // The sample list counts only the analyses: the skipped steps are not pending work.
        const list = (await call(f.manager, 'get', '/api/samples').query({ view: 'registry', limit: 200, search: s.sampleId })).body;
        const row = (list.data || list.samples || []).find(sample => sample.id === s.sampleId);
        expect(row.workItemProgress.total).toBe(2);
        expect(row.workItemProgress.items.map(item => item.analysis).sort()).toEqual(['EC', 'PH_H2O']);

        const page = clientSource('pages/SampleDetail.jsx');
        expect(page).toMatch(/operationalGates\?\.drying\?\.notRecorded/);
        expect(page).toMatch(/operationalGates\?\.preparation\?\.notRecorded/);
        expect(page).toMatch(/nextAction\.simple\) navigate\('\/shared-workbench'\)/);
        expect(clientSource('components/workbench/WorkbenchInspector.jsx')).toMatch(/workbenchUi\.notRecordedSimple/);
    });

    test('#553: the full version keeps its assignment and preparation wording', async () => {
        const f = await lab({ simple: false }), s = await sampleWithWork(f.labId);
        const view = (await call(f.manager, 'get', `/api/samples/${s.sampleId}/workspace`)).body;
        expect(view.nextAction).toMatchObject({ action: 'ASSIGN', label: 'Assign 4 unassigned task(s) to technician' });
        expect(view.nextAction.simple).toBeUndefined();
        expect(view.operationalGates.simpleVersion).toBe(false);
    });

    test('#561: the auditor home of a simple lab shows the approvals waiting for the OK first', async () => {
        const f = await lab();
        const sampleId = `nsm-${randomUUID()}`;
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: f.labId, country: 'TEST',
            status: 'APPROVED', approvedBy: f.manager.username, approvedAt: new Date() } });
        const home = (await call(f.auditor, 'get', '/api/dashboard/home')).body;
        expect(home.metrics.slice(0, 2).map(metric => metric.key)).toEqual(['audit.auditorOk', 'audit.references']);
        expect(home.metrics[0].value).toBeGreaterThanOrEqual(1);
        const queue = (await call(f.auditor, 'get', '/api/dashboard/queues/audit.auditorOk')).body;
        expect(queue.rows.find(row => row.key === sampleId)).toMatchObject({ route: '/auditor-ok', statusKey: 'dashboard.rows.waitingForOk' });
        // The full version's auditor home is unchanged.
        const full = await lab({ simple: false });
        const fullHome = (await call(full.auditor, 'get', '/api/dashboard/home')).body;
        expect(fullHome.metrics.map(metric => metric.key)).toEqual(['audit.exceptions', 'audit.qc', 'audit.history']);

        const { getRoleConfig } = clientModule('utils/dashboardConfig.js');
        expect(getRoleConfig('AUDIT_USER', (key, fallback) => fallback, { simple: true }).primaryAction.route).toBe('/auditor-ok');
        expect(getRoleConfig('AUDIT_USER').primaryAction.route).toBe('/admin/audit');
    });

    test('#553: simple bench notes speak of the shared workbench and the reference sample, not batches of 40', () => {
        const { getRoleConfig } = clientModule('utils/dashboardConfig.js');
        const t = (key, fallback) => fallback;
        const simple = getRoleConfig('LAB_TECHNICIAN', t, { simple: true }).shiftNotes.items.join(' ');
        expect(simple).not.toMatch(/40 samples|drying and preparation checklists/);
        expect(simple).toMatch(/reference sample/);
        expect(getRoleConfig('LAB_TECHNICIAN', t).shiftNotes.items.join(' ')).toMatch(/40 samples/);
    });

    test('#560: a simple lab invites only a manager, an analyst or an auditor', async () => {
        const f = await lab();
        const admin = await person(null, 'SUPER_ADMIN');
        const offered = (await call(admin, 'get', `/api/access/assignable-roles?labId=${encodeURIComponent(f.labId)}`)).body;
        expect(offered.assignableRoles.map(role => role.key).sort()).toEqual(['AUDIT_USER', 'LAB_MANAGER', 'LAB_TECHNICIAN']);
        expect(offered.unmanageableRoles.find(role => role.key === 'SAMPLE_RECEPTION').reason).toMatch(/three jobs/);
        const refused = await call(admin, 'post', '/api/staff/invitations', { email: `${randomUUID()}@example.test`, role: 'SAMPLE_RECEPTION', labId: f.labId });
        expect([refused.status, refused.body.code]).toEqual([400, 'SIMPLE_ROLE_NOT_OFFERED']);
        const ok = await call(admin, 'post', '/api/staff/invitations', { email: `${randomUUID()}@example.test`, role: 'LAB_TECHNICIAN', labId: f.labId });
        expect(ok.status).toBe(201);
        // The full version keeps every role.
        const full = await lab({ simple: false });
        const all = (await call(admin, 'get', `/api/access/assignable-roles?labId=${encodeURIComponent(full.labId)}`)).body;
        expect(all.assignableRoles.map(role => role.key)).toEqual(expect.arrayContaining(['SAMPLE_RECEPTION', 'VIEWER']));
    });

    test('#556 #557: the simple workbench has no runs or batch controls, and a link to a sent task shows that task', () => {
        const shell = clientSource('components/workbench/WorkbenchShell.jsx');
        expect(shell).toMatch(/\.\.\.\(simpleVersion \? \[\] : \[\{ id: 'runs'/);
        expect(shell).toMatch(/activeTab === 'runs' && !simpleVersion && <MyRunsPanel/);
        const worksheet = clientSource('components/workbench/WorksheetArea.jsx');
        expect(worksheet).toMatch(/\{!simpleVersion && <button[\s\S]{0,200}open-batch-modal-btn/);
        expect(worksheet).toMatch(/!isSpectral && !isOperationalGate && !simpleVersion && <label/);
        // A hidden selection is never replaced by another sample, and a sent target is shown.
        expect(worksheet).toMatch(/visibleItems\.find\(i => i\.workItemId === selectedItemId\) \|\| null;/);
        expect(worksheet).toMatch(/if \(deepLinkFinished\) setShowFinished\(true\)/);
        for (const lang of ['en', 'fr', 'es', 'es-419', 'pt']) {
            const d = require(`../../../client/src/translations/${lang}.json`);
            for (const key of ['workbenchUi.linkedTaskFinished', 'workbenchUi.notRecordedSimple', 'sampleDetail.simple.passLabel',
                'dashboard.metrics.auditAuditorOk', 'dashboard.rows.referenceMissing', 'dashboard.simple.analyst.note2', 'dashboard.units.analyses']) {
                expect([lang, key, key.split('.').reduce((node, part) => node?.[part], d)]).toEqual([lang, key, expect.any(String)]);
            }
        }
    });
});
