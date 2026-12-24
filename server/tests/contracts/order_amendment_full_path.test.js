// #607: the whole path through the API, from the first report to the revision:
// request, authorise, measure and accept the added analysis, approve again, issue.
const crypto = require('crypto');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { usersDb } = require('../../db');
const { ensureTestLab, generateToken } = require('../setup');
const { gateRecords } = require('../helpers/preparationRecords');
const { setFixtureQcRequirement } = require('../helpers/qcPolicyFixture');
const labId = 'LAB-ISSUE-607-PATH';

describe('#607: an added analysis reaches the revised report', () => {
    let manager, second, technician, technicianName, secondName;
    beforeAll(async () => {
        await ensureTestLab(labId, 'GTM');
        const suffix = crypto.randomUUID().slice(0, 8);
        const user = (name, role) => usersDb.create({ username: `${name}-607-${suffix}`, role, labId, countries: ['GTM'] });
        const other = user('second', 'LAB_MANAGER'), tech = user('tech', 'LAB_TECHNICIAN');
        manager = generateToken(user('manager', 'LAB_MANAGER'));
        second = generateToken(other);
        technician = generateToken(tech);
        technicianName = tech.username;
        secondName = other.username;
        await setFixtureQcRequirement(prisma, manager, labId);
    });
    async function call(method, path, token, body, status = 200) {
        const response = await request(app)[method](`/api${path}`).set('Authorization', `Bearer ${token}`).send(body);
        if (response.status !== status) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(response.body)}`);
        return response.body;
    }
    const itemFor = (sampleId, analysis) => prisma.workItem.findFirst({ where: { sampleId, analysis } });
    async function measureAndAccept(sampleId, analysis, value) {
        const { id } = await itemFor(sampleId, analysis);
        await call('post', '/work/assign', manager, { workItemIds: [id], assignee: technicianName });
        const saved = await call('post', '/workbench/batch-save', technician, { draft: false, entries: [{ workItemId: id, value }] });
        expect(saved.saved).toBe(1);
        const { submission } = await call('post', '/submissions', technician, { sampleId, type: 'FULL', workItemIds: [id] }, 201);
        const review = await call('post', `/submissions/${submission.id}/review`, manager, { decisions: [{ workItemId: id, decision: 'ACCEPT' }] });
        expect(review.errors).toEqual([]);
        expect((await itemFor(sampleId, analysis)).status).toBe('ACCEPTED');
    }
    const accepted = async sampleId => {
        const item = await itemFor(sampleId, 'PH_H2O');
        return { item, attempts: await prisma.workAttempt.findMany({ where: { workItemId: item.id }, orderBy: { id: 'asc' } }),
            results: await prisma.result.findMany({ where: { sampleId, param: 'PH_H2O' }, orderBy: { id: 'asc' } }) };
    };
    const reports = sampleId => prisma.report.findMany({ where: { sampleId }, orderBy: { version: 'asc' } });

    test('request, authorise, accept the new work, approve again and issue the revision', async () => {
        // First report, with pH only.
        const pass = { status: 'PASS' };
        const { id: sampleId } = await call('post', '/reception/intake', manager, { originalId: `PATH-607-${crypto.randomUUID()}`, labId,
            requiredAnalyses: ['PH_H2O'], isWalkIn: true, checklist: { items: { container: pass, label: pass, quantity: pass, condition: pass, coc: pass } } });
        await call('put', `/samples/${sampleId}/phase`, manager, { phase: 'DRYING', status: 'DONE', checklist: [true, true, true], records: gateRecords('DRYING') });
        await call('put', `/samples/${sampleId}/phase`, manager, { phase: 'PREPARATION', status: 'DONE', checklist: [true, true, true] });
        await measureAndAccept(sampleId, 'PH_H2O', '6.2');
        await call('post', `/samples/${sampleId}/approve`, manager);
        const generate = `/reports/generate/${sampleId}`;
        await call('post', generate, manager, {});
        const [first] = await reports(sampleId), before = await accepted(sampleId);
        expect(first).toMatchObject({ version: 1, revision: 0, status: 'PUBLISHED' });

        // One manager asks and another authorises.
        const { amendment } = await call('post', `/samples/${sampleId}/amendments`, manager,
            { type: 'ORDER', reason: 'Client asked for conductivity', addAnalyses: ['EC'] });
        await call('post', `/samples/${sampleId}/amendments/${amendment.id}/authorise`, second, { expectedVersion: amendment.version });
        expect((await prisma.sample.findUnique({ where: { id: sampleId } })).status).toBe('PROCESSING');

        // No revision while the work is open, nor when it is accepted but the sample is not approved again.
        const refused = async () => {
            expect(await call('post', generate, manager, { amendmentId: amendment.id }, 409)).toMatchObject({ code: 'SAMPLE_NOT_APPROVED' });
            expect(await reports(sampleId)).toEqual([first]);
        };
        await refused();
        await measureAndAccept(sampleId, 'EC', '1.5');
        await refused();

        await call('post', `/samples/${sampleId}/approve`, manager);
        await call('post', generate, manager, { amendmentId: amendment.id });

        // The revision replaces the first report and adds EC; the accepted pH is the same row.
        const [replaced, revised, ...more] = await reports(sampleId);
        expect(more).toEqual([]);
        expect(replaced).toMatchObject({ id: first.id, status: 'SUPERSEDED', content: first.content });
        expect(revised).toMatchObject({ version: 2, revision: 1, status: 'PUBLISHED', reportNumberBase: first.reportNumberBase,
            supersedesReportId: first.id, amendmentId: amendment.id, amendmentAuthorizedBy: secondName });
        const content = JSON.parse(revised.content);
        expect(content.amendment).toMatchObject({ type: 'ORDER', reason: 'Client asked for conductivity', removed: [] });
        expect(Object.fromEntries(content.amendment.comparison.changes.map(change => [change.analysisId, change.kind])))
            .toEqual({ PH_H2O: 'UNCHANGED', EC: 'ADDED' });
        expect(await accepted(sampleId)).toEqual(before);
        expect(await call('post', generate, manager, { amendmentId: amendment.id }, 409)).toMatchObject({ code: 'AMENDMENT_ALREADY_CONSUMED' });
    });
});
