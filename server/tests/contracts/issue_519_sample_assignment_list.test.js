'use strict';
// #519: the Samples list says who each sample's work is with, so a manager sees what still needs assigning.
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { createSampleFixture, createWorkItemFixture, createAuthTokenFixture } = require('../helpers/workflowFixtures');
const { summarizeAssignment } = require('../../services/sampleAssignmentSummary');

describe('assignment summary', () => {
    const item = (status, assignedTo, name) => ({ status, assignedTo: assignedTo || null, assignee: assignedTo ? { name } : null });

    test('no work, or only cancelled and waived work, has nothing to assign', () => {
        expect(summarizeAssignment([])).toEqual({ state: 'NO_WORK', waiting: 0, total: 0, people: [] });
        expect(summarizeAssignment([item('CANCELLED'), item('WAIVED', 'ana', 'Ana')]).state).toBe('NO_WORK');
    });

    test('work that waits for someone is not assigned; some waiting is partly assigned', () => {
        expect(summarizeAssignment([item('NOT_ASSIGNED'), item('PENDING')])).toMatchObject({ state: 'NOT_ASSIGNED', waiting: 2, total: 2 });
        expect(summarizeAssignment([item('NOT_ASSIGNED'), item('ASSIGNED', 'ana', 'Ana Silva')]))
            .toEqual({ state: 'PARTIAL', waiting: 1, total: 2, people: [{ username: 'ana', name: 'Ana Silva' }] });
    });

    test('when nothing waits any more it is assigned, and each person is named once', () => {
        const summary = summarizeAssignment([item('IN_PROGRESS', 'ana', 'Ana'), item('COMPLETED', 'luis', null), item('ASSIGNED', 'ana', 'Ana')]);
        expect(summary).toEqual({ state: 'ASSIGNED', waiting: 0, total: 3, people: [{ username: 'ana', name: 'Ana' }, { username: 'luis', name: 'luis' }] });
    });
});

describe('GET /api/samples shows the assignment', () => {
    const unique = Date.now();
    const labId = `LAB-519-${unique}`;
    let managerToken, viewerToken, tech;

    beforeAll(async () => {
        await prisma.lab.create({ data: { id: labId, code: `L519${String(unique).slice(-5)}`, name: 'Assignment lab', country: 'GTM', isActive: true } });
        managerToken = await createAuthTokenFixture(prisma, 'LAB_MANAGER', labId, ['GTM'], ['SOILFER-US']);
        viewerToken = await createAuthTokenFixture(prisma, 'EXTERNAL_VIEWER', labId, ['GTM'], ['SOILFER-US']);
        tech = await prisma.user.create({ data: { id: `tech-519-${unique}`, username: `tech519_${unique}`, name: 'Ana Silva',
            email: `tech519_${unique}@example.test`, password: 'x', role: 'LAB_TECHNICIAN', labId, isActive: true } });
        const sample = (suffix) => createSampleFixture(prisma, { data: { id: `SMP-519-${unique}-${suffix}`, originalId: `FLD-519-${unique}-${suffix}`,
            labId: `L519-${unique}-${suffix}`, assignedLab: labId, projectCode: 'SOILFER-US', country: 'GTM', status: 'PROCESSING' } });
        const waiting = await sample('W');
        const partly = await sample('P');
        await createWorkItemFixture(prisma, { data: { id: `WI-519-${unique}-W1`, sampleId: waiting.id, analysis: 'PH_H2O', status: 'NOT_ASSIGNED', assignedLab: labId } });
        await createWorkItemFixture(prisma, { data: { id: `WI-519-${unique}-P1`, sampleId: partly.id, analysis: 'PH_H2O', status: 'ASSIGNED', assignedTo: tech.username, assignedLab: labId } });
        await createWorkItemFixture(prisma, { data: { id: `WI-519-${unique}-P2`, sampleId: partly.id, analysis: 'SOC', status: 'NOT_ASSIGNED', assignedLab: labId } });
    });

    const rows = async token => {
        const res = await request(app).get('/api/samples').query({ search: `519-${unique}`, limit: 50 }).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        return Object.fromEntries(res.body.data.filter(row => String(row.id).startsWith(`SMP-519-${unique}`)).map(row => [row.id.slice(-1), row.assignment]));
    };

    test('a manager sees which samples still wait for someone, and who has the rest', async () => {
        const assignment = await rows(managerToken);
        expect(assignment.W).toEqual({ state: 'NOT_ASSIGNED', waiting: 1, total: 1, people: [] });
        expect(assignment.P).toEqual({ state: 'PARTIAL', waiting: 1, total: 2, people: [{ username: tech.username, name: 'Ana Silva' }] });
    });

    test('people outside the lab see the state, not the names of lab staff', async () => {
        const res = await request(app).get('/api/samples').query({ search: `519-${unique}`, limit: 50 }).set('Authorization', `Bearer ${viewerToken}`);
        expect(res.status).toBe(200);
        const mine = res.body.data.filter(item => String(item.id).startsWith(`SMP-519-${unique}`));
        expect(mine.length).toBeGreaterThan(0);
        for (const row of mine) expect(row.assignment).toMatchObject({ people: [] });
        expect(mine.find(row => row.id.endsWith('-P')).assignment.state).toBe('PARTIAL');
    });

    test('the Samples table has an "Assigned to" column in every language', () => {
        const table = fs.readFileSync(path.resolve(__dirname, '../../../client/src/components/samples/SamplesTable.jsx'), 'utf8');
        expect(table).toContain("t('samples.table.assignedTo', 'Assigned to')");
        expect(table).toContain('<AssignmentCell assignment={sample.assignment} t={t} />');
        for (const locale of ['en', 'fr', 'pt', 'es', 'es-419']) {
            const tree = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../client/src/translations/${locale}.json`), 'utf8'));
            expect(typeof tree.samples.table.assignedTo).toBe('string');
            for (const key of ['notAssigned', 'partial', 'assigned', 'waiting', 'more']) expect(typeof tree.samples.assignment[key]).toBe('string');
        }
    });
});
