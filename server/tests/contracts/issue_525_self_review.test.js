const { createExecutionResultFixture } = require('../helpers/workAttemptFixtures');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const policyService = require('../../services/policyService');
const { setFixtureQcRequirement } = require('../helpers/qcPolicyFixture');
const { getAuthToken, ensureTestLab } = require('../setup');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');

const id = prefix => `${prefix}-${crypto.randomUUID()}`;

// #525: whoever recorded or submitted a result cannot review it. A simple-mode
// lab may, with a written reason, and the review is flagged as a self-review.
describe('#525: separation of duties in result review', () => {
    const fullLab = 'LAB-525-FULL', simpleLab = 'LAB-525-SIMPLE';
    const tokens = {};
    const name = token => jwt.decode(token).username;
    const post = (token, path, body) => request(app).post(path).set('Authorization', `Bearer ${token}`).send(body);

    beforeAll(async () => {
        for (const labId of [fullLab, simpleLab]) {
            await ensureTestLab(labId, 'TEST');
            tokens[labId] = { manager: await getAuthToken('LAB_MANAGER', labId), admin: await getAuthToken('SUPER_ADMIN', labId) };
            await setFixtureQcRequirement(prisma, tokens[labId].manager, labId);
        }
        const manager = jwt.decode(tokens[simpleLab].manager);
        if (await policyService.get(simpleLab, 'workflow.mode') !== 'SIMPLE')
            await policyService.change(manager, simpleLab, { changes: [{ key: 'workflow.mode', value: 'SIMPLE' }], reason: 'Fixture: simple version for #525' });
        // This contract is about who reviews, not QC: the simple version's daily reference sample (#531) is off here.
        if (await policyService.get(simpleLab, 'qc.simpleReferenceSample') !== 'OFF')
            await policyService.change(manager, simpleLab, { changes: [{ key: 'qc.simpleReferenceSample', value: 'OFF' }], reason: 'Fixture: no reference sample for #525' });
    });

    // A submitted pH result; `author` is recorded as the person who submitted it.
    async function submitted(labId, author) {
        const sampleId = id('S-525');
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: labId,
            status: 'PROCESSING', dryingStatus: 'DONE', preparationStatus: 'DONE' } });
        const item = await createWorkItemFixture(prisma, { data: { id: id('WI-525'), sampleId, analysis: 'PH_H2O', assignedLab: labId,
            status: 'SUBMITTED', result: '5.5', history: '[]' } });
        await prisma.$transaction(tx => tx.sampleOrderRevision.create({ data: { id: id('ORDER-525'), sampleId, version: 1, status: 'ACTIVE',
            reason: 'Owned #525 order context', requestedBy: 'system:fixture',
            lines: { create: [{ id: id('LINE-525'), analysis: 'PH_H2O', workItemId: null, status: 'ACTIVE', isRequired: true }] } } }));
        await createExecutionResultFixture(prisma, { attemptStatus: 'SUBMITTED', data: { id: id('R-525'), sampleId, param: 'PH_H2O',
            value: '5.5', numericValue: 5.5, isCurrent: true, isValid: true, flags: '[]' } });
        if (author) await prisma.auditLog.create({ data: { id: id('AUD-525'), entity: 'WORKITEM', entityId: item.id, action: 'WORKITEM_STATUS_TRANSITION',
            performedBy: author, sampleId, labId, analysisCode: 'PH_H2O', before: '{"status":"COMPLETED"}', after: '{"status":"SUBMITTED"}' } });
        return item;
    }
    const state = async item => prisma.workItem.findUnique({ where: { id: item.id } });

    test.each(['manager', 'admin'])('a full lab refuses a %s accepting or returning their own result', async role => {
        const token = tokens[fullLab][role];
        const item = await submitted(fullLab, name(token));
        for (const status of ['ACCEPTED', 'REANALYSIS_REQUIRED']) {
            const res = await post(token, `/api/work/${item.id}/review`, { status, reasonCode: 'REVIEW_OUTLIER', note: 'Own work' });
            expect(res.status).toBe(403);
            expect(res.body.code).toBe('SELF_REVIEW_FORBIDDEN');
            expect(res.body.error).toMatch(/different reviewer/i);
        }
        expect((await state(item)).status).toBe('SUBMITTED');
        expect(await prisma.reviewDecision.count({ where: { workItemId: item.id } })).toBe(0);
    });

    test('a full lab refuses a written reason too: only another reviewer can accept', async () => {
        const token = tokens[fullLab].manager;
        const item = await submitted(fullLab, name(token));
        const res = await post(token, `/api/work/${item.id}/review`, { status: 'ACCEPTED', selfReviewReason: 'I am the only analyst today' });
        expect(res.body.code).toBe('SELF_REVIEW_FORBIDDEN');
    });

    test('bulk review accepts the others and lists own results as needing another reviewer', async () => {
        const token = tokens[fullLab].manager;
        const own = await submitted(fullLab, name(token)), other = await submitted(fullLab, 'someone_else_525');
        const res = await post(token, '/api/work/review/bulk', { workItemIds: [own.id, other.id], status: 'ACCEPTED' });
        expect(res.status).toBe(200);
        expect(res.body.results).toEqual([expect.objectContaining({ workItemId: other.id, status: 'ACCEPTED' })]);
        expect(res.body.errors).toEqual([{ workItemId: own.id, code: 'SELF_REVIEW_FORBIDDEN', needsAnotherReviewer: true }]);
        expect((await state(own)).status).toBe('SUBMITTED');
        expect((await state(other)).status).toBe('ACCEPTED');
    });

    test('bulk review of only own results says plainly why nothing was accepted', async () => {
        const token = tokens[fullLab].manager;
        const own = await submitted(fullLab, name(token));
        const res = await post(token, '/api/work/review/bulk', { workItemIds: [own.id], status: 'ACCEPTED' });
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('SELF_REVIEW_FORBIDDEN');
    });

    test('a simple lab asks for a reason, then accepts and flags the self-review', async () => {
        const token = tokens[simpleLab].manager, reviewer = name(token);
        const item = await submitted(simpleLab, reviewer);
        const refused = await post(token, `/api/work/${item.id}/review`, { status: 'ACCEPTED' });
        expect(refused.status).toBe(400);
        expect(refused.body.code).toBe('SELF_REVIEW_REASON_REQUIRED');
        expect((await post(token, `/api/work/${item.id}/review`, { status: 'ACCEPTED', selfReviewReason: 'short' })).body.code)
            .toBe('SELF_REVIEW_REASON_REQUIRED');

        const res = await post(token, `/api/work/${item.id}/review`, { status: 'ACCEPTED', selfReviewReason: 'I am the only analyst in the lab today' });
        expect(res.status).toBe(200);
        const after = await state(item);
        expect(after.status).toBe('ACCEPTED');
        expect(JSON.parse(after.history)).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'SELF_REVIEW', status: 'ACCEPTED',
            reason: 'I am the only analyst in the lab today', changedBy: reviewer })]));
        expect(await prisma.auditLog.count({ where: { entityId: item.id, action: 'SELF_REVIEW', performedBy: reviewer } })).toBe(1);

        const workspace = await request(app).get(`/api/samples/${item.sampleId}/workspace`).set('Authorization', `Bearer ${token}`);
        const row = workspace.body.workItems.find(w => w.id === item.id);
        expect(row.selfReview).toEqual(expect.objectContaining({ action: 'SELF_REVIEW', reason: 'I am the only analyst in the lab today' }));
    });

    test('another reviewer in a simple lab needs no reason and leaves no flag', async () => {
        const token = tokens[simpleLab].manager;
        const item = await submitted(simpleLab, 'someone_else_525');
        const res = await post(token, `/api/work/${item.id}/review`, { status: 'ACCEPTED' });
        expect(res.status).toBe(200);
        expect(JSON.parse((await state(item)).history).some(entry => entry.action === 'SELF_REVIEW')).toBe(false);
    });

    test('all five locales carry the self-review words', () => {
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const words = require(`../../../client/src/translations/${locale}.json`).selfReview;
            for (const key of ['title', 'message', 'placeholder', 'confirm', 'forbidden', 'flag']) expect(words[key]).toEqual(expect.any(String));
            for (const code of ['SELF_REVIEW_FORBIDDEN', 'SELF_REVIEW_REASON_REQUIRED']) expect(words.errors[code]).toEqual(expect.any(String));
        }
    });
});
