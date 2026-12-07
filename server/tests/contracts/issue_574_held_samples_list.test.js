'use strict';
// #574: samples with an open hold (for example duplicate Kobo IDs) are flagged, counted and
// filterable in the Samples list, Expected included, and drop out once the hold is resolved.
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../app');
const prisma = require('../../prisma');
const holds = require('../../services/sampleHoldService');
const { createSampleFixture, createAuthTokenFixture } = require('../helpers/workflowFixtures');

const unique = Date.now();
const labId = `LAB-574-${unique}`;
const tag = `574-${unique}`;
let token, actor, kobo, legacy;

beforeAll(async () => {
    await prisma.lab.create({ data: { id: labId, code: `L574${String(unique).slice(-5)}`, name: 'Held list lab', country: 'GTM', isActive: true } });
    token = await createAuthTokenFixture(prisma, 'LAB_MANAGER', labId, ['GTM'], ['SOILFER-US']);
    actor = jwt.decode(token);
    const sample = (suffix, extra = {}) => createSampleFixture(prisma, { data: { id: `SMP-${tag}-${suffix}`, originalId: `FLD-${tag}-${suffix}`,
        assignedLab: labId, projectCode: 'SOILFER-US', country: 'GTM', status: 'EXPECTED',
        fieldMetadata: JSON.stringify({ site_id: `S-${suffix}` }), ...extra } });
    await sample('A');
    await sample('B');
    kobo = await sample('K');
    legacy = await sample('L', { metadata: JSON.stringify({ provenanceHold: { status: holds.ACTIVE, reason: 'Legacy conflict' } }) });
    await sample('R', { status: 'RECEIVED', labId: `L574-${unique}-R` });
    await prisma.$transaction(tx => holds.raiseKoboHold(tx, { sampleId: kobo.id, actor: 'system:kobo-sync',
        marker: { reason: 'Multiple field submissions claimed this barcode with conflicting survey evidence', status: holds.ACTIVE, updatedAt: new Date().toISOString() } }));
});

const list = query => request(app).get('/api/samples').query({ search: tag, limit: 50, ...query }).set('Authorization', `Bearer ${token}`);
const mine = res => res.body.data.filter(row => String(row.id).startsWith(`SMP-${tag}`));

test('the Expected list counts held samples and puts them first in attention order', async () => {
    const res = await list({ view: 'expected' });
    expect(res.status).toBe(200);
    expect(res.body.meta.total).toBe(4);
    expect(res.body.facets.lifecycle.HELD).toBe(2);
    const rows = mine(res);
    expect(rows.slice(0, 2).map(row => row.id).sort()).toEqual([kobo.id, legacy.id].sort());
    const koboRow = rows.find(row => row.id === kobo.id);
    expect(koboRow).toMatchObject({ held: true, attentionRank: -1 });
    expect(koboRow.holds.find(hold => !hold.resolvedAt)).toMatchObject({ type: 'PROVENANCE' });
    expect(rows.find(row => row.id.endsWith('-A')).held).toBe(false);
});

test('held=true limits the list to held samples, and the count matches the result', async () => {
    const res = await list({ view: 'expected', held: 'true' });
    expect(res.status).toBe(200);
    expect(mine(res).map(row => row.id).sort()).toEqual([kobo.id, legacy.id].sort());
    expect(res.body.meta.total).toBe(2);
    expect(res.body.facets.lifecycle.HELD).toBe(res.body.meta.total);
    // The count follows the other filters too: no held sample is in the intake queue.
    const intake = await list({ status: 'RECEIVED', held: 'true' });
    expect(intake.body.meta.total).toBe(0);
    expect(intake.body.facets.lifecycle.HELD).toBe(0);
    // The view counts above the list are unchanged by the held filter.
    expect(res.body.views.expected).toBe(4);
});

test('once the hold is resolved the sample is no longer flagged or counted', async () => {
    const open = await prisma.sampleHold.findFirst({ where: { sampleId: kobo.id, resolvedAt: null } });
    await prisma.$transaction(tx => holds.resolveHold(tx, { sampleId: kobo.id, holdId: open.id, actor, reason: 'Field team confirmed the right record' }));
    const res = await list({ view: 'expected' });
    expect(res.body.facets.lifecycle.HELD).toBe(1);
    expect(mine(res).find(row => row.id === kobo.id).held).toBe(false);
    const heldOnly = await list({ view: 'expected', held: 'true' });
    expect(mine(heldOnly).map(row => row.id)).toEqual([legacy.id]);
});

test('the list shows a held badge, a held filter chip, and the words in every language', () => {
    const client = file => fs.readFileSync(path.resolve(__dirname, '../../../client/src', file), 'utf8');
    expect(client('components/samples/SamplesTable.jsx')).toContain("t('samples.attention.held', 'Held')");
    expect(client('components/samples/SamplesFilterBar.jsx')).toContain("param: 'held', value: 'true'");
    expect(client('pages/Samples.jsx')).toContain("searchParams.get('held')");
    for (const locale of ['en', 'fr', 'pt', 'es', 'es-419']) {
        const tree = JSON.parse(client(`translations/${locale}.json`));
        expect(typeof tree.samples.attention.held).toBe('string');
        expect(typeof tree.samplesSection.filterBar.held).toBe('string');
        expect(typeof tree.sampleHolds.types.PROVENANCE).toBe('string');
    }
});
