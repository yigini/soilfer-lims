'use strict';
// Samples page speed (27 Dec 2026): the list reads the large metadata columns once (held, withheld,
// order of last change) and filters withheld Expected samples by ID. Results must be the same as the
// plain text filter that the CSV export keeps, and any write must show on the next list.
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const listWhere = require('../../services/sampleListWhere');
const holds = require('../../services/sampleHoldService');
const { WITHHELD_KEY } = require('../../services/koboValidationSync');
const { createSampleFixture, createAuthTokenFixture } = require('../helpers/workflowFixtures');

const unique = Date.now();
const labId = `LAB-ONEPASS-${unique}`;
const tag = `ONEPASS-${unique}`;
let token;

const sample = (suffix, extra = {}) => createSampleFixture(prisma, { data: { id: `SMP-${tag}-${suffix}`, originalId: `FLD-${tag}-${suffix}`,
    assignedLab: labId, projectCode: 'SOILFER-US', country: 'GTM', status: 'EXPECTED', ...extra } });

beforeAll(async () => {
    await prisma.lab.create({ data: { id: labId, code: `LOP${String(unique).slice(-5)}`, name: 'One pass lab', country: 'GTM', isActive: true } });
    token = await createAuthTokenFixture(prisma, 'LAB_MANAGER', labId, ['GTM'], ['SOILFER-US']);
    await sample('A', { metadata: JSON.stringify({ kobo_id: 1 }) });
    await sample('B');
    await sample('W', { metadata: JSON.stringify({ kobo_id: 2, [WITHHELD_KEY]: { status: 'on_hold' } }) });
    await sample('R', { status: 'RECEIVED', labId: `LOP-${unique}-R`, metadata: JSON.stringify({ [WITHHELD_KEY]: { status: 'on_hold' } }) });
});

const list = query => request(app).get('/api/samples').query({ search: tag, limit: 50, ...query }).set('Authorization', `Bearer ${token}`);
const ids = res => res.body.data.map(row => row.id).sort();

test('withheld Expected samples are left out by ID, exactly as the text filter leaves them out', async () => {
    const res = await list({ view: 'expected' });
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual([`SMP-${tag}-A`, `SMP-${tag}-B`]);
    expect(res.body.meta.total).toBe(2);
    // A received sample with an old withheld mark is not withheld: only Expected samples are.
    // (Without a view, Expected samples with no field data at all, like B, stay hidden as before.)
    const all = await list({});
    expect(ids(all)).toEqual([`SMP-${tag}-A`, `SMP-${tag}-R`]);
    // The registry shows everything.
    expect(ids(await list({ view: 'registry' }))).toEqual([`SMP-${tag}-A`, `SMP-${tag}-B`, `SMP-${tag}-R`, `SMP-${tag}-W`]);

    const user = { id: 'test', role: 'SUPER_ADMIN', labId: null };
    for (const view of ['expected', 'daily', undefined]) {
        const query = { view, search: tag };
        const plain = await listWhere.build(prisma, user, query);
        const scanned = await listWhere.build(prisma, user, query, { scan: true });
        const pick = where => prisma.sample.findMany({ where, select: { id: true }, orderBy: { id: 'asc' } });
        expect(await pick(scanned.where)).toEqual(await pick(plain.where));
        expect(await pick(scanned.baseWhere)).toEqual(await pick(plain.baseWhere));
        expect(scanned.heldIds.sort()).toEqual(plain.heldIds.sort());
    }
});

test('the one pass is kept until something is written, then read again', async () => {
    const first = await listWhere.scanSamples(prisma);
    expect(await listWhere.scanSamples(prisma)).toBe(first);
    // A hold raised now shows on the very next list.
    const b = `SMP-${tag}-B`;
    await prisma.$transaction(tx => holds.raiseKoboHold(tx, { sampleId: b, actor: 'system:kobo-sync',
        marker: { reason: 'Conflicting survey evidence', status: holds.ACTIVE, updatedAt: new Date().toISOString() } }));
    const after = await listWhere.scanSamples(prisma);
    expect(after).not.toBe(first);
    expect(after.heldIds).toContain(b);
    const res = await list({ view: 'expected', held: 'true' });
    expect(ids(res)).toEqual([b]);
    // Released from Kobo: the withheld mark goes, and the sample is back in the Expected list.
    await prisma.sample.update({ where: { id: `SMP-${tag}-W` }, data: { metadata: JSON.stringify({ kobo_id: 2 }) } });
    expect(ids(await list({ view: 'expected' }))).toEqual([`SMP-${tag}-A`, b, `SMP-${tag}-W`].sort());
});

test('newest change first among samples of the same attention rank', async () => {
    await prisma.sample.update({ where: { id: `SMP-${tag}-A` }, data: { country: 'GTM' } });
    const res = await list({ view: 'expected' });
    const rows = res.body.data.filter(row => row.attentionRank === res.body.data.find(r => r.id === `SMP-${tag}-A`).attentionRank);
    expect(rows[0].id).toBe(`SMP-${tag}-A`);
});
