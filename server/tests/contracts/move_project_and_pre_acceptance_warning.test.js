'use strict';
// 1. A sample registered without a project (walk-in) can be moved into its project from the
//    sample menu; the reason is kept in the history and the audit log.
// 2. Before acceptance (EXPECTED, RECEIVED...) a sample has no work yet, so the
//    "Order & Analysis Discrepancy" warning is not raised for it.
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { createSampleFixture, createAuthTokenFixture } = require('../helpers/workflowFixtures');

const unique = Date.now();
const lab = `LAB-MOVE-${unique}`;
const project = `MOVE-PROJECT-${unique}`;
const sampleId = `SMP-MOVE-${unique}`;
let manager, technician;

beforeAll(async () => {
    await prisma.lab.create({ data: { id: lab, code: `LMV${String(unique).slice(-5)}`, name: 'Move lab', country: 'GTM', isActive: true } });
    await prisma.project.create({ data: { id: project, code: project, name: 'Move target', labId: lab, status: 'ACTIVE' } });
    manager = await createAuthTokenFixture(prisma, 'LAB_MANAGER', lab, ['GTM'], [project]);
    technician = await createAuthTokenFixture(prisma, 'LAB_TECHNICIAN', lab, ['GTM'], [project]);
    await createSampleFixture(prisma, { data: { id: sampleId, originalId: `FIELD-${unique}`, labId: `ACC-${unique}`, assignedLab: lab,
        country: 'GTM', status: 'RECEIVED', metadata: JSON.stringify({ origin: 'DESK_WALKIN' }) } });
});

test('a manager moves a walk-in sample into a project, with the reason recorded', async () => {
    const res = await request(app).put(`/api/samples/${sampleId}/project`).set('Authorization', `Bearer ${manager}`)
        .send({ projectCode: project, reason: 'Walk-in sample from the Soilfer project' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ projectCode: project, projectId: project });
    const history = JSON.parse(res.body.history);
    expect(history[history.length - 1].note).toBe(`Project changed from none to ${project}: Walk-in sample from the Soilfer project`);
    const audit = await prisma.auditLog.findFirst({ where: { sampleId, action: 'PROJECT_CHANGE' } });
    expect(JSON.parse(audit.details)).toMatchObject({ from: null, to: project, reason: 'Walk-in sample from the Soilfer project' });
});

test('a technician cannot move samples between projects', async () => {
    const res = await request(app).put(`/api/samples/${sampleId}/project`).set('Authorization', `Bearer ${technician}`)
        .send({ projectCode: project, reason: 'try' });
    expect(res.status).toBe(403);
});

test('the warning is skipped before acceptance; the menu and dialog are on the sample page', () => {
    const service = fs.readFileSync(path.resolve(__dirname, '../../services/sampleWorkspaceService.js'), 'utf8');
    expect(service).toContain("const beforeAcceptance = ['EXPECTED', 'DRAFT', 'COLLECTED', 'RECEIVED', 'RECEIVED_REJECTED'].includes(sample.status);");
    expect(service).toContain('if (hasMismatch && !orderIntegrityWarning && !beforeAcceptance) {');
    const page = fs.readFileSync(path.resolve(__dirname, '../../../client/src/pages/SampleDetail.jsx'), 'utf8');
    expect(page).toContain("hasPermission?.('MANAGE_PROJECTS')");
    expect(page).toContain('data-testid="move-project"');
    expect(page).toContain("await axios.put(`/api/samples/${id}/project`, { projectCode, reason: reason.trim() });");
    expect(page).toContain('disabled={!moveProjectModal.projectCode || !moveProjectModal.reason.trim()}');
    for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
        const dict = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../client/src/translations/${locale}.json`), 'utf8')).sampleDetail;
        for (const key of ['moveProject', 'moveProjectHelp', 'moveProjectChoose', 'moveProjectReason', 'moveProjectConfirm', 'moveProjectDone']) {
            expect(typeof dict[key]).toBe('string');
        }
    }
});
