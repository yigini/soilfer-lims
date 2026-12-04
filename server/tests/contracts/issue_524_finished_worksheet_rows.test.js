const crypto = require('crypto');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { getAuthToken, ensureTestLab } = require('../setup');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');
const { mountUi, nodes, content } = require('../helpers/qcWorksheetUi');
const { localeTranslator } = require('../helpers/clientTranslation');

const id = prefix => `${prefix}-${crypto.randomUUID()}`;
const labId = 'LAB-524-FINISHED';

describe('#520/#524: finished and removed tasks stay out of My Work', () => {
    let managerToken, sampleId, openId, acceptedId, waivedId;

    beforeAll(async () => {
        await ensureTestLab(labId, 'TEST');
        managerToken = await getAuthToken('LAB_MANAGER', labId, ['TEST'], ['SOILFER-US']);
        const manager = require('jsonwebtoken').decode(managerToken).username;
        const analyses = [id('AN524O'), id('AN524A'), id('AN524W')];
        for (const code of analyses) await prisma.analysis.create({ data: { code, name: `#524 ${code}`, units: 'pH units', status: 'active' } });
        sampleId = id('SMP524');
        await createSampleFixture(prisma, { data: { id: sampleId, originalId: sampleId, labId: sampleId, assignedLab: labId,
            status: 'ACCEPTED', receptionDate: new Date(), dryingStatus: 'DONE', preparationStatus: 'DONE' } });
        [openId, acceptedId, waivedId] = [id('WI524O'), id('WI524A'), id('WI524W')];
        await createWorkItemFixture(prisma, { data: { id: openId, sampleId, analysis: analyses[0], assignedLab: labId, assignedTo: manager, status: 'ASSIGNED', version: 0 } });
        await createWorkItemFixture(prisma, { data: { id: acceptedId, sampleId, analysis: analyses[1], assignedLab: labId, assignedTo: manager, status: 'ACCEPTED',
            reviewedBy: 'daniel', reviewedAt: new Date('2026-12-01T11:22:00Z'), version: 3 } });
        await createWorkItemFixture(prisma, { data: { id: waivedId, sampleId, analysis: analyses[2], assignedLab: labId, assignedTo: manager, status: 'WAIVED',
            waiveReason: 'Removed from order v2', version: 1 } });
    });

    test('a sample deep link lists only the open task', async () => {
        const res = await request(app).get('/api/workbench/queue').query({ sampleId }).set('Authorization', `Bearer ${managerToken}`);
        expect(res.status).toBe(200);
        const ids = res.body.groups.flatMap(group => group.items.map(item => item.workItemId));
        expect(ids).toContain(openId);
        expect(ids).not.toContain(acceptedId);
        expect(ids).not.toContain(waivedId);
        expect(res.body.target).toEqual({ sampleId, status: 'OK' });
    });

    test('an explicitly opened accepted task comes with a read-only summary', async () => {
        const res = await request(app).get('/api/workbench/queue').query({ workItemId: acceptedId }).set('Authorization', `Bearer ${managerToken}`);
        expect(res.status).toBe(200);
        const item = res.body.groups.flatMap(group => group.items).find(row => row.workItemId === acceptedId);
        expect(item.closedRecord).toEqual(expect.objectContaining({ status: 'ACCEPTED', reviewedBy: 'daniel' }));
        expect(new Date(item.closedRecord.reviewedAt).toISOString()).toBe('2026-12-01T11:22:00.000Z');
    });

    test('Sent & Completed still lists accepted and waived tasks', async () => {
        const res = await request(app).get('/api/workbench/queue').query({ view: 'completed' }).set('Authorization', `Bearer ${managerToken}`);
        const ids = res.body.groups.flatMap(group => group.items.map(item => item.workItemId));
        expect(ids).toEqual(expect.arrayContaining([acceptedId, waivedId]));
    });
});

describe('#524: worksheet shows finished rows read-only', () => {
    const row = (workItemId, status, extra = {}) => ({ workItemId, sampleId: workItemId, sampleDisplayId: workItemId, analysis: 'PH_H2O', status,
        readiness: status === 'ASSIGNED' ? { isReady: true } : { isReady: false, blockers: ['ITEM_SEALED'], reasons: [`Work item is already sealed (${status})`] },
        numberFormat: { decimal: '.', thousands: null }, ...extra });
    const accepted = () => row('done', 'ACCEPTED', { currentResult: '5.5', currentUnit: 'pH units',
        closedRecord: { status: 'ACCEPTED', reviewedBy: 'daniel', reviewedAt: '2026-12-01T11:22:00Z' } });
    const mount = items => mountUi('components/workbench/WorksheetArea.jsx', {
        activeGroup: { analysis: 'PH_H2O', unit: 'pH units', items }, allGroups: [{ analysis: 'PH_H2O', items }], onSelectGroup: jest.fn()
    }, { user: { role: 'LAB_MANAGER' }, translate: localeTranslator('en') });
    const summaries = view => view.all().filter(node => typeof node.type === 'function' && node.type.name === 'ClosedItemSummary');

    test('finished rows are hidden behind a toggle when open work is on the sheet', async () => {
        const view = mount([row('open', 'ASSIGNED'), accepted()]);
        await view.render();
        expect(view.find('closed-status-done')).toBeUndefined();
        const toggle = view.find('toggle-finished-rows');
        expect(content(toggle)).toBe('Show finished (1)');
        toggle.props.onClick();
        await view.render();
        expect(content(view.find('closed-status-done'))).toContain('Accepted');
        expect(view.all().find(node => node.type === 'input' && node.props['aria-label'] === 'Select done').props.disabled).toBe(true);
    });

    test('an all-finished sheet shows value, reviewer and date, with no input and no Blocked label', async () => {
        const view = mount([accepted()]);
        await view.render();
        expect(view.find('toggle-finished-rows')).toBeUndefined();
        expect(view.all().filter(node => node.type === view.children['./NumericEditor'])).toHaveLength(0);
        expect(view.text()).not.toContain('Blocked');
        const [summary] = summaries(view);
        const text = content(nodes(summary.type(summary.props)));
        expect(text).toContain('5.5 pH units');
        expect(text).toMatch(/Accepted by daniel on .*2026/);
    });

    test('reviewers get a one-click link to the review page and Inspect selects the row', async () => {
        const view = mount([row('open', 'ASSIGNED'), row('second', 'ASSIGNED')]);
        await view.render();
        expect(view.find('workbench-review-link').props.href).toBe('/manager-queue');
        view.find('inspect-second').props.onClick();
        await view.render();
        const inspector = view.all().find(node => node.type === view.children['./WorkbenchInspector']);
        expect(inspector.props.selectedItem.workItemId).toBe('second');
    });

    test('all five locales carry the new worksheet words', () => {
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const words = require(`../../../client/src/translations/${locale}.json`).workbenchUi;
            for (const key of ['closedAcceptedBy', 'closedAcceptedByName', 'closedSentOn', 'closedRemoved', 'closedNoValue', 'closedReason', 'showFinished', 'hideFinished', 'reviewResultsLink'])
                expect(words[key]).toEqual(expect.any(String));
            for (const status of ['SUBMITTED', 'ACCEPTED', 'WAIVED', 'CANCELLED']) expect(words[`closedStatus${status}`]).toEqual(expect.any(String));
        }
    });
});
