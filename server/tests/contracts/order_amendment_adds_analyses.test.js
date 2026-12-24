// #607: an order amendment that names analyses adds them to an approved sample
// without repeating accepted work or withdrawing the issued report.
const crypto = require('crypto');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { createExecutionResultFixture } = require('../helpers/workAttemptFixtures');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');
const { getAuthToken, ensureTestLab } = require('../setup');
const { setFixtureQcRequirement } = require('../helpers/qcPolicyFixture');
const samples = require('../../services/sampleStateService');
const { resolveRevisionAmendment } = require('../../services/reportRevisionService');
const id = prefix => `${prefix}-${crypto.randomUUID()}`;
const labId = 'LAB-ISSUE-607';
const decode = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

describe('#607: order amendment adds analyses to an approved sample', () => {
    let token, actor, other;
    beforeAll(async () => {
        await ensureTestLab(labId, 'GTM');
        token = await getAuthToken('LAB_MANAGER', labId);
        await setFixtureQcRequirement(prisma, token, labId);
        actor = decode(token);
        other = { ...actor, username: 'second-manager-607', name: 'Second manager' };
    });
    const command = require('../../services/sampleAmendmentCommandService').command;
    const ask = (sampleId, input, who = other) => command(prisma, { sampleId, actor: who, input });
    const allow = (sampleId, amendment, who = actor) => command(prisma, { sampleId, amendmentId: amendment.id, actor: who, authorise: true,
        input: { expectedVersion: amendment.version } });
    const add = (codes, extra = {}) => ({ type: 'ORDER', reason: 'Client asked for spectroscopy', addAnalyses: codes, ...extra });
    const generate = (sampleId, body = {}) => request(app).post(`/api/reports/generate/${sampleId}`).set('Authorization', `Bearer ${token}`).send(body);
    const list = async sampleId => (await request(app).get(`/api/samples/${sampleId}/amendments`).set('Authorization', `Bearer ${token}`)).body.amendments;
    async function sample({ report = false } = {}) {
        const sampleId = id('SMP-607');
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: labId, requiredAnalyses: '["PH_H2O"]',
            status: 'APPROVED', approvedBy: 'retained-approver', approvedAt: new Date(Date.now() - 60000) } });
        const item = await createWorkItemFixture(prisma, { data: { id: id('WI-607'), sampleId, analysis: 'PH_H2O', methodologyId: 'GLOSOLAN_PH_H2O', status: 'ACCEPTED' } });
        await prisma.sampleOrderRevision.create({ data: { id: id('ORDER-607'), sampleId, version: 1, status: 'ACTIVE', reason: 'Initial order',
            requestedBy: 'system:fixture', lines: { create: [{ id: id('LINE-607'), analysis: 'PH_H2O', workItemId: null, status: 'ACTIVE', isRequired: true }] } } });
        await createExecutionResultFixture(prisma, { attemptStatus: 'ACCEPTED', data: { id: id('R-607'), sampleId, param: 'PH_H2O', value: '6.2', numericValue: 6.2,
            isCurrent: true, isValid: true } });
        await require('../helpers/reportedSelectionFixture').selectReviewedFixtureItem(prisma, item.id, token);
        if (report) expect((await generate(sampleId)).status).toBe(200);
        return sampleId;
    }
    const state = async sampleId => ({
        sample: await prisma.sample.findUnique({ where: { id: sampleId } }),
        items: await prisma.workItem.findMany({ where: { sampleId }, orderBy: { id: 'asc' } }),
        attempts: await prisma.workAttempt.findMany({ where: { workItem: { sampleId } }, orderBy: { id: 'asc' } }),
        results: await prisma.result.findMany({ where: { sampleId }, orderBy: { id: 'asc' } }),
        reports: await prisma.report.findMany({ where: { sampleId }, orderBy: { version: 'asc' } }),
        orders: await prisma.sampleOrderRevision.findMany({ where: { sampleId }, orderBy: { version: 'asc' } }),
        amendments: await prisma.sampleAmendment.findMany({ where: { sampleId }, orderBy: { id: 'asc' } })
    });

    test('a request changes nothing until it is authorised', async () => {
        const sampleId = await sample(), before = await state(sampleId);
        const { amendment } = await ask(sampleId, add(['SPEC_MIR']));
        const after = await state(sampleId);
        expect({ ...after, amendments: [] }).toEqual(before);
        expect(amendment).toMatchObject({ type: 'ORDER', status: 'PENDING', version: 1 });
        expect(JSON.parse(amendment.requestPayload)).toEqual({ contract: '210-v1', addAnalyses: ['SPEC_MIR'] });
    });

    test('authorising adds only the new work and keeps accepted results and the issued report', async () => {
        const sampleId = await sample({ report: true }), before = await state(sampleId);
        const { amendment } = await ask(sampleId, add(['SPEC_MIR']));
        const outcome = await allow(sampleId, amendment), after = await state(sampleId);
        expect(outcome.addedAnalyses).toEqual(['SPEC_MIR']);
        expect(after.sample.status).toBe('PROCESSING');
        expect(JSON.parse(after.sample.requiredAnalyses)).toEqual(['PH_H2O', 'SPEC_MIR']);
        const previous = before.items.map(item => item.id);
        expect(after.items.filter(item => previous.includes(item.id))).toEqual(before.items);
        expect(after.items.filter(item => !previous.includes(item.id))).toEqual([expect.objectContaining({ analysis: 'SPEC_MIR', status: 'NOT_ASSIGNED' })]);
        expect(after.attempts).toEqual(before.attempts);
        expect(after.results).toEqual(before.results);
        expect(after.reports).toEqual(before.reports);
        expect(after.orders.map(row => row.status)).toEqual(['SUPERSEDED', 'ACTIVE']);
        expect(after.amendments[0]).toMatchObject({ status: 'APPROVED', version: 2, authorizedBy: actor.username, priorApprovedBy: 'retained-approver' });
        const audit = await prisma.auditLog.findFirst({ where: { sampleId, action: 'SAMPLE_AMENDMENT_AUTHORISED' } });
        expect(JSON.parse(audit.details)).toMatchObject({ amendmentId: amendment.id, addAnalyses: ['SPEC_MIR'], revisionId: after.orders[1].id });
        expect(await prisma.auditLog.count({ where: { sampleId, action: 'ORDER_AMENDMENT_AUTHORISED' } })).toBe(1);
        // The sample cannot be approved or its report revised before the new work is accepted.
        const early = await request(app).post(`/api/samples/${sampleId}/approve`).set('Authorization', `Bearer ${token}`).send({});
        expect(early.status).toBeGreaterThanOrEqual(400);
        const revision = await generate(sampleId, { amendmentId: amendment.id });
        expect(revision.status).toBe(409);
        expect(revision.body.code).toBe('SAMPLE_NOT_APPROVED');
        // The publication gate answers first. The revision rule refuses on its own too: while the
        // sample is open, and for an approval given before the amendment was authorised.
        for (const row of [after.sample, before.sample]) {
            await expect(prisma.$transaction(tx => resolveRevisionAmendment(tx, { sample: row, amendmentId: amendment.id })))
                .rejects.toMatchObject({ statusCode: 409, code: 'AMENDMENT_NOT_COMPLETE' });
        }
        expect((await state(sampleId)).reports).toEqual(before.reports);
    });

    test('the second-person rule applies and a refusal writes nothing', async () => {
        const sampleId = await sample(), { amendment } = await ask(sampleId, add(['SPEC_MIR']), actor), before = await state(sampleId);
        await expect(allow(sampleId, amendment)).rejects.toMatchObject({ code: 'AMENDMENT_SECOND_PERSON_REQUIRED' });
        expect(await state(sampleId)).toEqual(before);
    });

    test.each([
        ['an analysis already ordered', add(['PH_H2O']), 'AMENDMENT_ANALYSES_PRESENT'],
        ['no analyses', add([]), 'AMENDMENT_ANALYSES_REQUIRED'],
        ['an unknown analysis', add(['NOT_IN_CATALOGUE']), 'INVALID_ANALYSIS_SELECTION'],
        ['another amendment type', add(['SPEC_MIR'], { type: 'REPORT' }), 'AMENDMENT_INPUT_INVALID']
    ])('a request with %s is refused without writes', async (_name, input, code) => {
        const sampleId = await sample(), before = await state(sampleId);
        await expect(ask(sampleId, input)).rejects.toMatchObject({ code });
        expect(await state(sampleId)).toEqual(before);
    });

    test('a second request for the same analysis cannot be authorised once the first reopened the sample', async () => {
        const sampleId = await sample(), first = await ask(sampleId, add(['SPEC_MIR'])), second = await ask(sampleId, add(['SPEC_MIR']));
        await allow(sampleId, first.amendment);
        const before = await state(sampleId);
        await expect(allow(sampleId, second.amendment)).rejects.toMatchObject({ code: 'AMENDMENT_SAMPLE_UNAVAILABLE' });
        expect(await state(sampleId)).toEqual(before);
    });

    test.each([undefined, {}])('nobody can reopen an approved sample with the action name alone (%p)', async amendmentCapability => {
        const sampleId = await sample();
        await expect(prisma.$transaction(tx => samples.transitionSample(sampleId, 'PROCESSING', actor, 'forged', {}, tx,
            { action: 'ORDER_AMENDMENT_AUTHORISED', amendmentCapability }))).rejects.toMatchObject({ code: 'AMENDMENT_CAPABILITY_REQUIRED' });
        expect((await state(sampleId)).sample.status).toBe('APPROVED');
    });

    test('a failed audit rolls back the whole authorisation', async () => {
        const sampleId = await sample(), { amendment } = await ask(sampleId, add(['SPEC_MIR'])), before = await state(sampleId);
        await prisma.$executeRawUnsafe(`CREATE TRIGGER fail_607 BEFORE INSERT ON AuditLog WHEN NEW.action='SAMPLE_AMENDMENT_AUTHORISED' AND NEW.sampleId='${sampleId}' BEGIN SELECT RAISE(ABORT,'OWNED_607'); END;`);
        try { await expect(allow(sampleId, amendment)).rejects.toThrow(); }
        finally { await prisma.$executeRawUnsafe('DROP TRIGGER fail_607'); }
        expect(await state(sampleId)).toEqual(before);
    });

    test('the list names the one amendment that can issue the next revision', async () => {
        const sampleId = await sample({ report: true });
        const line = await prisma.workItem.findFirst({ where: { sampleId, analysis: 'PH_H2O' } });
        const recorded = await ask(sampleId, { type: 'ORDER', reason: 'Recorded only' });
        await allow(sampleId, recorded.amendment);
        expect((await list(sampleId)).map(row => [row.type, row.canIssueRevision])).toEqual([['ORDER', true]]);
        const retest = await ask(sampleId, { type: 'SCIENTIFIC', reason: 'Client retest', reasonCode: 'CLIENT_RETEST', selectedWorkItemIds: [line.id] });
        await allow(sampleId, retest.amendment);
        const rows = await list(sampleId);
        expect(rows.find(row => row.type === 'SCIENTIFIC').canIssueRevision).toBe(true);
        expect(rows.find(row => row.type === 'ORDER').canIssueRevision).toBe(false);
    });
});
