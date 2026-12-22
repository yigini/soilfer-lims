// #607: whoever must act on an amendment is told, and the dashboard keeps counting it.
const { randomUUID } = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const request = require('supertest');
const app = require('../../app'), db = require('../../prisma');
const { usersDb } = require('../../db');
const { generateToken } = require('../setup');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');

let lab, daniel, maria, admin;
const person = async (name, role, labId) => {
    const user = usersDb.create({ username: `${name}-${randomUUID().slice(0, 8)}`, password: 'password', role, labId, countries: [], projects: [] });
    await db.user.update({ where: { id: user.id }, data: { mustChangePassword: false } });
    return { id: user.id, username: user.username, token: generateToken(user) };
};
beforeEach(async () => {
    lab = await db.lab.create({ data: { id: randomUUID(), code: randomUUID(), name: 'Owned notice laboratory', country: 'GTM' } });
    daniel = await person('daniel', 'LAB_MANAGER', lab.id);
    admin = await person('admin', 'SUPER_ADMIN', null);
});
async function approved() {
    const id = 'S607N-' + randomUUID().slice(0, 8).toUpperCase();
    const sample = await createSampleFixture(db, { data: { id, originalId: id, labId: id, assignedLab: lab.id, country: 'GTM', status: 'APPROVED',
        approvedBy: 'x', approvedAt: new Date(), requiredAnalyses: '["PH_H2O"]', dryingStatus: 'DONE', preparationStatus: 'DONE' } });
    await createWorkItemFixture(db, { data: { id: randomUUID(), sampleId: id, labId: lab.id, assignedLab: lab.id, analysis: 'PH_H2O', status: 'ACCEPTED' } });
    return sample;
}
const post = (url, who, body) => request(app).post(url).set('Authorization', `Bearer ${who.token}`).send(body);
const ask = (sample, who, extra = { type: 'ORDER', addAnalyses: ['SPEC_MIR'] }) =>
    post(`/api/samples/${sample.id}/amendments`, who, { reason: 'Client asked for {spectra}', idempotencyKey: 'k-' + sample.id, ...extra });
const allow = (sample, amendment, who) => post(`/api/samples/${sample.id}/amendments/${amendment.id}/authorise`, who, { expectedVersion: 1, idempotencyKey: 'a-' + sample.id });
const inbox = who => db.notification.findMany({ where: { userId: who.id }, orderBy: { createdAt: 'asc' } });
const home = async (who, query = {}) => (await request(app).get('/api/dashboard/home').query(query).set('Authorization', `Bearer ${who.token}`)).body;
const counter = body => body.metrics.find(metric => metric.key === 'manager.amendments');

test('a request reaches the lab manager once, with a link that opens the amendments', async () => {
    const sample = await approved(), response = await ask(sample, admin);
    expect(response.status).toBe(200);
    await ask(sample, admin); // the same command repeated
    const [notice, ...others] = await inbox(daniel);
    expect(others).toEqual([]);
    expect(notice).toMatchObject({ title: `Amendment to authorise: ${sample.labId}`, link: `/samples/${sample.id}?amendments=1`,
        titleCode: 'amendment.notice.requestedTitle', messageCode: 'amendment.notice.requestedAnalyses' });
    expect(JSON.parse(notice.messageParams)).toMatchObject({ user: admin.username, sample: sample.labId, reason: 'Client asked for {spectra}' });
    expect(await inbox(admin)).toEqual([]);
});

test('a manager who asks tells the other managers, or the administrators when there are none', async () => {
    const first = await approved(); await ask(first, daniel);
    expect(await inbox(daniel)).toEqual([]);
    expect(await inbox(admin)).toHaveLength(1);
    maria = await person('maria', 'LAB_MANAGER', lab.id);
    const second = await approved(); await ask(second, daniel, { type: 'REPORT' });
    expect(await inbox(maria)).toEqual([expect.objectContaining({ messageCode: 'amendment.notice.requested' })]);
    expect(await inbox(admin)).toHaveLength(1);
});

test('authorising tells the requester, and the managers that work waits to be assigned', async () => {
    const sample = await approved(), { amendment } = (await ask(sample, admin)).body;
    expect((await allow(sample, amendment, daniel)).status).toBe(200);
    expect((await inbox(admin)).map(row => row.titleCode)).toEqual(['amendment.notice.authorisedTitle']);
    expect((await inbox(daniel)).map(row => row.titleCode)).toEqual(['amendment.notice.requestedTitle', 'amendment.notice.assignTitle']);
    const plain = await approved(), record = (await ask(plain, admin, { type: 'REPORT' })).body.amendment;
    await allow(plain, record, daniel);
    expect((await inbox(daniel)).filter(row => row.titleCode === 'amendment.notice.assignTitle')).toHaveLength(1);
});

test('a refused request and a failed notice', async () => {
    const sample = await approved();
    expect((await ask(sample, admin, { type: 'ORDER', addAnalyses: ['PH_H2O'] })).status).toBe(409);
    expect(await inbox(daniel)).toEqual([]);
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    await require('../../services/amendmentNotificationService').notifyRequested(db, { id: 'x', sampleId: 'missing', type: 'ORDER' }, admin);
    expect(log).toHaveBeenCalled(); log.mockRestore();
});

test('the manager dashboard counts and lists what this person can authorise until it is done', async () => {
    expect(counter(await home(daniel)).value).toBe(0);
    const sample = await approved(), { amendment } = (await ask(sample, admin)).body;
    await ask(await approved(), daniel); // his own: needs another person
    expect(counter(await home(daniel))).toMatchObject({ value: 1, tone: 'problem' });
    const list = await request(app).get('/api/dashboard/queues/manager.amendments').set('Authorization', `Bearer ${daniel.token}`);
    expect(list.status).toBe(200);
    expect(list.body.rows).toEqual([expect.objectContaining({ title: sample.labId, route: `/samples/${sample.id}?amendments=1`, statusKey: 'amendment.status.PENDING' })]);
    await allow(sample, amendment, daniel);
    expect(counter(await home(daniel)).value).toBe(0);
    const outsider = await person('outsider', 'LAB_MANAGER', (await db.lab.create({ data: { id: randomUUID(), code: randomUUID(), name: 'Other', country: 'GTM' } })).id);
    expect(counter(await home(outsider)).value).toBe(0);
    expect(counter(await home(admin)).value).toBeGreaterThanOrEqual(1);
});

test('the list says when an amendment adds nothing', async () => {
    const sample = await approved(); await ask(sample, admin, { type: 'ORDER' });
    const list = await request(app).get('/api/dashboard/queues/manager.amendments').set('Authorization', `Bearer ${daniel.token}`);
    expect(list.body.rows).toEqual([expect.objectContaining({ status: 'Recorded only, adds no analyses', statusKey: 'amendment.recordOnlyStatus', tone: '' })]);
});

test('the notice about refused spectra points an approved sample to the order amendment', async () => {
    const sample = await approved();
    await require('../../services/spectralRequestService').notifyRefused(db, { id: admin.id, username: 'angela', labId: lab.id },
        [{ sampleId: sample.id, sampleDisplayId: sample.labId }]);
    const [notice] = await inbox(daniel);
    expect(notice.message).toContain(`Already approved: ${sample.labId}.`);
    expect(notice.message).toContain('request an order amendment');
    expect(notice.message).not.toContain('upload it yourself');
});

test.each(['en', 'es', 'es-419', 'fr', 'pt'])('the notices are written in %s', locale => {
    const texts = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../client/src/translations', locale + '.json'), 'utf8'));
    for (const key of ['requestedTitle', 'requested', 'requestedAnalyses', 'authorisedTitle', 'authorised', 'assignTitle', 'assign'])
        expect(texts.amendment.notice[key]).toContain('{sample}');
    expect(texts.amendment.recordOnlyStatus.trim()).not.toBe('');
    for (const key of ['repeatOpen', 'repeatDone']) expect(texts.amendment[key]).toContain('{reason}');
    expect(texts.dashboard.metrics.managerAmendments.trim()).not.toBe('');
});
