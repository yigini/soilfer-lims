'use strict';
// Samples page: an ACCEPTED sample on which lab work has started (for example drying done,
// preparation in progress) is counted and filtered as "Ongoing", not "Accepted".
// The sample state itself stays ACCEPTED until drying and preparation are both complete.
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { statusFilterWhere, STARTED_WORK_ITEM_STATES } = require('../../services/sampleLifecycleStage');
const { createSampleFixture, createWorkItemFixture, createAuthTokenFixture } = require('../helpers/workflowFixtures');

const unique = Date.now();
const labId = `LAB-ONG-${unique}`;
const tag = `ONG-${unique}`;
let token;

beforeAll(async () => {
    await prisma.lab.create({ data: { id: labId, code: `LON${String(unique).slice(-5)}`, name: 'Ongoing lab', country: 'GTM', isActive: true } });
    token = await createAuthTokenFixture(prisma, 'LAB_MANAGER', labId, ['GTM'], ['SOILFER-US']);
    const sample = (suffix, status) => createSampleFixture(prisma, { data: { id: `SMP-${tag}-${suffix}`, originalId: `FLD-${tag}-${suffix}`,
        labId: `${tag}-${suffix}`, assignedLab: labId, projectCode: 'SOILFER-US', country: 'GTM', status } });
    const work = (suffix, analysis, status) => createWorkItemFixture(prisma, { data: { id: `WI-${tag}-${suffix}-${analysis}`,
        sampleId: `SMP-${tag}-${suffix}`, labId, analysis, status } });
    await sample('NEW', 'ACCEPTED');                 // nothing assigned
    await sample('ASG', 'ACCEPTED');                 // assigned, not started
    await work('ASG', 'DRYING', 'ASSIGNED');
    await sample('DRY', 'ACCEPTED');                 // drying done, preparation in progress
    await work('DRY', 'DRYING', 'COMPLETED');
    await work('DRY', 'PREPARATION', 'IN_PROGRESS');
    await sample('PRC', 'PROCESSING');               // drying and preparation complete
});

const list = query => request(app).get('/api/samples').query({ search: tag, limit: 50, ...query }).set('Authorization', `Bearer ${token}`);
const ids = res => res.body.data.map(row => row.id.replace(`SMP-${tag}-`, '')).sort();

test('the strip counts started ACCEPTED samples as Ongoing', async () => {
    const res = await list({ view: 'daily' });
    expect(res.status).toBe(200);
    expect(res.body.facets.lifecycle.ACCEPTED).toBe(2);
    expect(res.body.facets.lifecycle.ONGOING).toBe(2);
    expect(res.body.meta.total).toBe(4);
});

test('the Ongoing filter lists the started ACCEPTED sample with the processing ones', async () => {
    const res = await list({ status: 'PROCESSING,SUBMITTED_PARTIAL' });
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual(['DRY', 'PRC']);
    // The sample state is unchanged: still ACCEPTED.
    expect(res.body.data.find(row => row.id.endsWith('-DRY')).status).toBe('ACCEPTED');
});

test('the Accepted filter lists only samples with no work started', async () => {
    const res = await list({ status: 'ACCEPTED' });
    expect(ids(res)).toEqual(['ASG', 'NEW']);
    const both = await list({ status: 'ACCEPTED,PROCESSING' });
    expect(ids(both)).toEqual(['ASG', 'DRY', 'NEW', 'PRC']);
});

test('the CSV export holds the samples the list shows with the same filters (Ongoing + one lab)', async () => {
    const exportRows = viewFilters => request(app).post('/api/exports/data')
        .send({ type: 'LIST', includeUnapproved: false, viewFilters: { search: tag, ...viewFilters } })
        .set('Authorization', `Bearer ${token}`);
    const exported = res => res.body.data.map(row => row.ID.replace(`FLD-${tag}-`, '')).sort();

    // The page keeps its filters as comma-separated strings and passes its view.
    const ongoing = await exportRows({ view: 'daily', status: 'PROCESSING,SUBMITTED_PARTIAL', labs: labId });
    expect(ongoing.status).toBe(200);
    expect(exported(ongoing)).toEqual(['DRY', 'PRC']);
    const listed = await list({ view: 'daily', status: 'PROCESSING,SUBMITTED_PARTIAL', labs: labId });
    expect(exported(ongoing)).toEqual(ids(listed));

    expect(exported(await exportRows({ view: 'daily', status: 'ACCEPTED' }))).toEqual(['ASG', 'NEW']);
    expect(exported(await exportRows({ view: 'daily' }))).toEqual(['ASG', 'DRY', 'NEW', 'PRC']);
    // Another lab: nothing.
    expect(exported(await exportRows({ view: 'daily', labs: 'LAB-NOT-THIS-ONE' }))).toEqual([]);
});

test('filter rule without the database', () => {
    expect(statusFilterWhere(['RECEIVED'])).toEqual({ status: { in: ['RECEIVED'] } });
    expect(statusFilterWhere(['PROCESSING']).OR).toHaveLength(2);
    expect(statusFilterWhere(['ACCEPTED']).AND[1]).toHaveProperty('NOT');
    expect(STARTED_WORK_ITEM_STATES).not.toContain('ASSIGNED');
    expect(STARTED_WORK_ITEM_STATES).not.toContain('NOT_ASSIGNED');
});

test('help texts say Accepted has no work started and Ongoing has started work', () => {
    for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
        const tree = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../client/src/translations/${locale}.json`), 'utf8'));
        expect(tree.samplesSection.lifecycle.acceptedDesc).toBeTruthy();
        expect(tree.samplesSection.lifecycle.ongoingDesc).toBeTruthy();
    }
    const en = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../client/src/translations/en.json'), 'utf8'));
    expect(en.samplesSection.lifecycle.ongoingDesc).toMatch(/drying/i);
});
