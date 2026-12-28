// Newton's wrong-status and wrong-data reports: #548 reversed depth, #559 release before
// the auditor's OK, #564 notifications naming the laboratory, #565 an assumed ACCEPTED,
// #566 a failed reference check shown as passed.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { gateRecords } = require('../helpers/preparationRecords');
const { ensureTestLab, generateToken, getAuthToken } = require('../setup');
const { usersDb } = require('../../db');
const policyService = require('../../services/policyService');
const { setFixtureQcRequirement } = require('../helpers/qcPolicyFixture');
const { createExecutionResultFixture } = require('../helpers/workAttemptFixtures');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');
const { reversedDepth } = require('../../services/intakeRulesService');

const LAB = 'LAB-NEWTON-STATUS', SIMPLE = 'LAB-NEWTON-SIMPLE';
const checklist = { items: { container: { status: 'PASS' }, label: { status: 'PASS' }, quantity: { status: 'PASS' },
    condition: { status: 'PASS' }, coc: { status: 'PASS' } } };
const as = token => ({ Authorization: `Bearer ${token}` });
const client = file => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../client/src', file), 'utf8');
    const esbuild = require('../../../client/node_modules/esbuild');
    const module = { exports: {} };
    vm.runInNewContext(esbuild.transformSync(source, { loader: 'jsx', format: 'cjs' }).code,
        { module, exports: module.exports, require: () => ({}) });
    return module.exports;
};

describe('Newton: statuses and data (#548 #559 #564 #565 #566)', () => {
    let manager, analyst, m, t;
    beforeAll(async () => {
        await ensureTestLab(LAB, 'NWS');
        const stamp = Date.now();
        manager = usersDb.create({ username: `mgr_nws_${stamp}`, name: 'Mary Manager', role: 'LAB_MANAGER', labId: LAB, countries: ['NWS'] });
        analyst = usersDb.create({ username: `tech_nws_${stamp}`, name: 'Tom Analyst', role: 'LAB_TECHNICIAN', labId: LAB });
        m = generateToken(manager); t = generateToken(analyst);
        await setFixtureQcRequirement(prisma, m, LAB);
    });
    afterAll(async () => { await prisma.$disconnect(); });

    const intake = (samplingDetails, extra = {}) => request(app).post('/api/reception/intake').set(as(m)).send({
        originalId: `NWS-${crypto.randomUUID().slice(0, 8)}`, receivedBy: manager.username, labId: LAB,
        requiredAnalyses: ['PH_H2O'], isWalkIn: true, checklist, receivedMass: 500, samplingDetails, ...extra });

    test('#548: a reversed or negative depth is refused even where depth is optional', async () => {
        for (const sampling of [{ depthTopCm: 20, depthBottomCm: 0 }, { depthType: '20-0' }, { depthTopCm: -5, depthBottomCm: 10 }]) {
            const refused = await intake(sampling);
            expect([refused.status, refused.body.code]).toEqual([400, 'INVALID_DEPTH_INTERVAL']);
        }
        const kept = await intake({ depthTopCm: 0, depthBottomCm: 20 });
        expect(kept.status).toBeLessThan(300);
        expect(await prisma.sample.findUnique({ where: { id: kept.body.id }, select: { depthTopCm: true, depthBottomCm: true } }))
            .toEqual({ depthTopCm: 0, depthBottomCm: 20 });
        // No depth at all is still fine where depth is optional.
        expect((await intake({})).status).toBeLessThan(300);
        expect([reversedDepth(20, 0), reversedDepth(0, 20), reversedDepth(10, 10), reversedDepth('', 5), reversedDepth('x', 5)])
            .toEqual([true, false, false, false, true]);
        // The reception screen says the same before sending.
        const { missingIntakeContext } = client('components/reception/IntakeContextFields.jsx');
        expect(missingIntakeContext({ depthTopCm: '20', depthBottomCm: '0' }, { context: {} }).map(([key, rule]) => [key, rule.label]))
            .toEqual([['samplingDepth', 'intakeRules.depthReversed']]);
        expect(missingIntakeContext({ depthTopCm: '0', depthBottomCm: '20' }, { context: {} })).toEqual([]);
    });

    test('#564: review notifications name the sample by its accession, never the laboratory', async () => {
        const received = await intake({ depthTopCm: 0, depthBottomCm: 20 });
        const sampleId = received.body.id;
        const sample = await prisma.sample.findUnique({ where: { id: sampleId } });
        for (const phase of ['DRYING', 'PREPARATION']) await request(app).put(`/api/samples/${sampleId}/phase`).set(as(m))
            .send({ phase, status: 'DONE', checklist: [true, true, true], ...(phase === 'DRYING' && { records: gateRecords('DRYING') }) });
        const item = (await request(app).get('/api/work').set(as(m)).query({ sampleId })).body.data.find(row => row.analysis === 'PH_H2O');
        await request(app).post('/api/work/assign').set(as(m)).send({ workItemIds: [item.id], assignee: analyst.username });
        await request(app).post('/api/workbench/batch-save').set(as(t)).send({ draft: false, entries: [{ workItemId: item.id, value: '7.0' }] });
        expect((await request(app).post('/api/submissions').set(as(t)).send({ sampleId, type: 'FULL', workItemIds: [item.id] })).status).toBe(201);
        // The bulk review on the review screen sent the bell Newton saw.
        const reviewed = await request(app).post('/api/work/review/bulk').set(as(m)).send({ workItemIds: [item.id], status: 'ACCEPTED' });
        expect(reviewed.status).toBe(200);
        const analystRow = await prisma.user.findUnique({ where: { username: analyst.username } });
        const bells = await prisma.notification.findMany({ where: { userId: analystRow.id, link: `/samples/${sampleId}` } });
        expect(bells.length).toBeGreaterThanOrEqual(2); // the assignment and the approval
        for (const bell of bells) {
            expect(bell.message).toContain(sample.labId);
            expect(bell.message).not.toMatch(new RegExp(`sample ${LAB}( |\\.|$)`));
        }
        expect(bells.map(bell => bell.title)).toContain('✓ Work Approved');
    });

    // A Simple-lab sample with every listed analysis ordered and only `accepted` of them accepted.
    async function simpleSample(token, { ordered = ['PH_H2O'], accepted = ordered, status = 'APPROVED' } = {}) {
        const managerRow = await prisma.user.findUnique({ where: { username: jwt.decode(token).username } });
        const sampleId = `SMP-NWQ-${crypto.randomUUID()}`;
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: SIMPLE, status,
            receptionDate: new Date(), dryingStatus: 'DONE', preparationStatus: 'DONE',
            ...(status === 'APPROVED' && { approvedBy: managerRow.username, approvedAt: new Date() }) } });
        await prisma.$transaction(tx => tx.sampleOrderRevision.create({ data: { id: `ORDER-NWQ-${crypto.randomUUID()}`, sampleId, version: 1, status: 'ACTIVE',
            reason: 'Retained publication measurement order context',
            lines: { create: ordered.map(analysis => ({ id: `LINE-NWQ-${crypto.randomUUID()}`, analysis, workItemId: null, isRequired: true, status: 'ACTIVE' })) } } }));
        const items = [];
        for (const analysis of accepted) {
            items.push(await createWorkItemFixture(prisma, { data: { id: `WI-NWQ-${crypto.randomUUID()}`, sampleId, analysis,
                methodologyId: analysis === 'PH_H2O' ? 'GLOSOLAN_PH_H2O' : null, status: 'ACCEPTED', result: '7.2', assignedLab: SIMPLE } }));
            await createExecutionResultFixture(prisma, { attemptStatus: 'ACCEPTED', data: { id: `RES-NWQ-${crypto.randomUUID()}`, sampleId, param: analysis,
                value: '7.2', numericValue: 7.2, isCurrent: true, isValid: true, flags: '[]' } });
        }
        for (const item of items) await require('../helpers/reportedSelectionFixture').selectReviewedFixtureItem(prisma, item.id, token);
        return sampleId;
    }
    async function simpleManager() {
        await ensureTestLab(SIMPLE, 'NWQ');
        const token = await getAuthToken('LAB_MANAGER', SIMPLE);
        const managerRow = await prisma.user.findUnique({ where: { username: jwt.decode(token).username } });
        if (await policyService.get(SIMPLE, 'workflow.mode') !== 'SIMPLE') {
            await policyService.change(managerRow, SIMPLE, { changes: [{ key: 'workflow.mode', value: 'SIMPLE' }], reason: 'Fixture: simple version' });
        }
        await setFixtureQcRequirement(prisma, token, SIMPLE, 'NOT_REQUIRED');
        return token;
    }

    test('#559: on the simple version the report page waits for the auditor before offering release', async () => {
        const token = await simpleManager();
        const sampleId = await simpleSample(token);
        const workspace = async () => (await request(app).get(`/api/samples/${sampleId}/workspace`).set(as(token))).body;
        const before = await workspace();
        expect(before.capabilities.canReleaseReport).toMatchObject({ allowed: false, code: 'AUDITOR_OK_REQUIRED' });
        // The next step no longer offers a release the server would refuse.
        expect(before.nextAction).toMatchObject({ action: 'AWAIT_AUDITOR', code: 'AUDITOR_OK_REQUIRED' });

        const auditor = await getAuthToken('AUDIT_USER', SIMPLE);
        expect((await request(app).post('/api/auditor/release').set(as(auditor)).send({ sampleIds: [sampleId], decision: 'OK' })).body.decided).toEqual([sampleId]);
        const after = await workspace();
        expect(after.capabilities.canReleaseReport.code).toBeUndefined();
        expect(after.capabilities.canReleaseReport.reason || '').not.toMatch(/auditor/i);
        expect(after.nextAction.action).toBe('RELEASE_REPORT');

        const source = fs.readFileSync(path.resolve(__dirname, '../../../client/src/pages/SampleDetail.jsx'), 'utf8');
        expect(source).toMatch(/\['AUDITOR_OK_REQUIRED', 'AUDITOR_SAID_NO'\]\.includes\(capabilities\.canReleaseReport\?\.code\)/);
        expect(source).toMatch(/nextAction\?\.action !== 'AWAIT_AUDITOR'/);
    });

    test('#559: an unfinished Simple-lab sample reads as unfinished, not as waiting for the auditor', async () => {
        const token = await simpleManager();
        const sampleId = await simpleSample(token, { ordered: ['PH_H2O', 'EC'], accepted: ['PH_H2O'], status: 'PROCESSING' });
        const body = (await request(app).get(`/api/samples/${sampleId}/workspace`).set(as(token))).body;
        expect(body.capabilities.canReleaseReport.allowed).toBe(false);
        expect(body.capabilities.canReleaseReport.code).toBeUndefined();
        expect(['AWAIT_AUDITOR', 'RELEASE_REPORT']).not.toContain(body.nextAction.action);
    });

    test('#565 #566: the inspection shows the current try as waiting and a failed check as failed', () => {
        const { reviewDecision, qcTone } = client('components/sample/EvidenceInspectionModal.jsx');
        // Try 1 was returned by admin; try 2 is submitted and not reviewed yet.
        expect(reviewDecision({ status: 'SUBMITTED', reviewedBy: 'admin', reviewDecision: null })).toEqual({ awaiting: true });
        expect(reviewDecision({ status: 'Submitted', reviewedBy: 'admin' })).toEqual({ awaiting: true });
        expect(reviewDecision({ status: 'ACCEPTED', reviewedBy: 'admin' })).toEqual({ decision: 'ACCEPTED', by: 'admin' });
        expect(reviewDecision({ status: 'QUESTIONED', reviewedBy: 'admin' })).toEqual({ decision: 'QUESTIONED', by: 'admin' });
        // No decision is ever assumed.
        expect(reviewDecision({ status: 'WAIVED', reviewedBy: 'admin' })).toEqual({ unreviewed: true });
        expect(['FAIL', 'QC_FAIL', 'WARN', 'QC_WARN', 'PASS', 'QC_PASS', 'NOT_REQUIRED', null].map(qcTone))
            .toEqual(['fail', 'fail', 'warn', 'warn', 'pass', 'pass', 'pass', 'none']);
        const translations = ['en', 'fr', 'es', 'es-419', 'pt'].map(lang => require(`../../../client/src/translations/${lang}.json`));
        for (const dictionary of translations) {
            expect(Object.keys(dictionary.attemptEvidence)).toEqual(expect.arrayContaining(['awaitingReview', 'decisionBy', 'referenceCheck']));
            expect(Object.keys(dictionary.reportRelease)).toEqual(['awaitingAuditor', 'auditorSaidNo', 'awaitingFinalApproval', 'issueAmended', 'issueAmendedTitle', 'issueAmendedConfirm']);
            expect(dictionary.intakeRules.depthReversed).toBeTruthy();
        }
    });
});
