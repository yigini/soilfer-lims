'use strict';
// Samples page speed (27 Dec 2026): SampleListFact is kept by triggers on "Sample", filled in once for
// existing samples by its installer, and read by the samples list and the Kobo check instead of the
// large metadata columns. Results must be the same as the full reads they replace.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const prisma = require('../../prisma');
const holds = require('../../services/sampleHoldService');
const facts = require('../../services/sampleListFacts');
const listWhere = require('../../services/sampleListWhere');
const check = require('../../services/fieldRecordCheckService');
const { WITHHELD_KEY } = require('../../services/koboValidationSync');
const { loadSampleListFactsMigrationSource } = require('../../services/sampleListFactsMigrationSource');
const { installSampleListFacts, assertSampleListFactsStartupReady, MARKER } = require('../../scripts/install_sample_list_facts');
const samples = require('../../services/sampleStateService');
const { createSampleFixture } = require('../helpers/workflowFixtures');

const unique = Date.now();
const tag = `FACTS-${unique}`;
const project = `FACTSPRJ-${unique}`;
const dirs = [];
const factsSource = loadSampleListFactsMigrationSource();
afterAll(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });

const squash = sql => sql.replace(/\s+/g, ' ').trim();
const kobo = (id, extra = {}) => JSON.stringify({ kobo_id: id, sourceServerUrl: 'https://kf.example.org', sourceFormId: 'aForm', depth: 'D1', site_id: `S${id}`, ...extra });
const variants = [
    ['PLAIN', { metadata: kobo(1) }],
    ['NOMETA', {}],
    ['WITHHELD', { metadata: kobo(2, { [WITHHELD_KEY]: { status: 'on_hold' } }) }],
    ['WITHHELD-RECEIVED', { status: 'RECEIVED', labId: `LAB-${tag}-WR`, metadata: kobo(3, { [WITHHELD_KEY]: { status: 'on_hold' } }) }],
    ['HELD-META', { metadata: kobo(4, { provenanceHold: { status: 'ACTIVE' } }) }],
    ['RESOLVED-META', { metadata: kobo(5, { provenanceHold: { status: 'RESOLVED' } }) }],
    ['HELD-FIELD', { metadata: kobo(6), fieldMetadata: JSON.stringify({ provenanceHold: { value: 'OPEN' } }) }],
    ['BAD-JSON', { metadata: '{not json' }],
    ['CANCELLED', { status: 'CANCELLED', metadata: kobo(7) }]
];
const sampleId = suffix => `SMP-${tag}-${suffix}`;
const admin = { id: 'facts-admin', username: 'facts-admin', role: 'SUPER_ADMIN', labId: null };

beforeAll(async () => {
    for (const [suffix, extra] of variants) await createSampleFixture(prisma, { data: { id: sampleId(suffix), originalId: `FLD-${tag}-${suffix}`,
        assignedLab: 'LAB-GTM', projectCode: project, country: 'GTM', status: 'EXPECTED', ...extra } });
});

// A copy of the test database, made through SQLite's backup so the WAL is included.
async function copyDatabase() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lims-facts-'));
    dirs.push(dir);
    const file = path.join(dir, 'lab.db');
    const source = new Database(process.env.DATABASE_PATH, { readonly: true });
    try { await source.backup(file); } finally { source.close(); }
    return file;
}
const withDb = (file, run) => { const db = new Database(file); try { return run(db); } finally { db.close(); } };
// The same database as before this release: no facts objects, no receipt.
function uninstall(db) {
    db.exec(`DROP TRIGGER IF EXISTS "SampleListFact_sample_insert"; DROP TRIGGER IF EXISTS "SampleListFact_sample_update";
        DROP TRIGGER IF EXISTS "SampleListFact_sample_delete"; DROP TABLE IF EXISTS "SampleListFact"; DROP TABLE IF EXISTS "SampleListFactCounter";`);
    db.prepare('DELETE FROM "_schema_migrations" WHERE id = ?').run(MARKER);
}
// What the full read of "Sample" says, for comparison with the facts.
const expected = db => db.prepare(`SELECT s."id" AS id, CASE WHEN ${holds.heldSql('s', { hasHoldTable: false })} THEN 1 ELSE 0 END AS legacyHeld,
    CASE WHEN s."status" = 'EXPECTED' AND s."metadata" LIKE '%"${WITHHELD_KEY}"%' THEN 1 ELSE 0 END AS withheld, s."updatedAt" AS updatedAt
    FROM "Sample" s ORDER BY s."id"`).all();
const stored = db => db.prepare(`SELECT "sampleId" AS id, "legacyHeld", "withheld", "updatedAt" FROM "SampleListFact" WHERE "deleted" = 0 ORDER BY "sampleId"`).all();

test('the triggers and the one-off fill use exactly the held test of sampleHoldService', () => {
    const held = squash(holds.heldSql('NEW', { hasHoldTable: false }));
    const [triggers, fill] = factsSource.guardsSql.split('-- Existing samples');
    const inserts = triggers.split('CREATE TRIGGER').filter(sql => sql.includes('INSERT INTO "SampleListFact"'));
    expect(inserts).toHaveLength(2);
    for (const sql of inserts) expect(squash(sql)).toContain(`CASE WHEN ${held} THEN 1 ELSE 0 END`);
    expect(squash(fill)).toContain(`CASE WHEN ${squash(holds.heldSql('s', { hasHoldTable: false }))} THEN 1 ELSE 0 END`);
});

test('an existing lab is filled in once, every sample gets its facts, and a second run changes nothing', async () => {
    const file = await copyDatabase();
    withDb(file, uninstall);
    expect(installSampleListFacts({ dbPath: file })).toMatchObject({ classification: 'PRE_SAMPLE_LIST_FACTS', mode: 'DRY_RUN', totalChanges: 0 });
    const applied = installSampleListFacts({ dbPath: file, apply: true });
    const sampleCount = withDb(file, db => db.prepare('SELECT count(*) n FROM "Sample"').get().n);
    expect(applied).toMatchObject({ classification: 'COMPLETE_SAMPLE_LIST_FACTS', previousClassification: 'PRE_SAMPLE_LIST_FACTS', mode: 'APPLIED', backfilledCount: sampleCount });
    expect(applied.receipt).toMatchObject({ originalRowsPreserved: true, backfilledCount: sampleCount });
    withDb(file, db => {
        expect(stored(db)).toEqual(expected(db));
        const mine = Object.fromEntries(stored(db).filter(row => row.id.includes(tag)).map(row => [row.id.slice(`SMP-${tag}-`.length), [row.legacyHeld, row.withheld]]));
        expect(mine).toEqual({ PLAIN: [0, 0], NOMETA: [0, 0], WITHHELD: [0, 1], 'WITHHELD-RECEIVED': [0, 0], 'HELD-META': [1, 0],
            'RESOLVED-META': [0, 0], 'HELD-FIELD': [1, 0], 'BAD-JSON': [1, 0], CANCELLED: [0, 0] });
    });
    expect(installSampleListFacts({ dbPath: file, apply: true })).toMatchObject({ mode: 'NO_OP', totalChanges: 0 });
    expect(assertSampleListFactsStartupReady(file)).toMatchObject({ classification: 'COMPLETE_SAMPLE_LIST_FACTS', totalChanges: 0 });
});

test('inserts, updates and deletes of samples keep the facts exact, each with a newer version', async () => {
    const version = async () => (await prisma.$queryRawUnsafe(`SELECT "value" AS v FROM "SampleListFactCounter" WHERE id = 'samples'`))[0].v;
    const fact = async id => (await prisma.$queryRawUnsafe('SELECT * FROM "SampleListFact" WHERE "sampleId" = ?', id))[0];
    const v0 = Number(await version());
    await prisma.sample.update({ where: { id: sampleId('PLAIN') }, data: { metadata: kobo(1, { provenanceHold: { status: 'ACTIVE' } }) } });
    expect(await fact(sampleId('PLAIN'))).toMatchObject({ legacyHeld: 1, withheld: 0, deleted: 0, version: v0 + 1 });
    await prisma.sample.update({ where: { id: sampleId('PLAIN') }, data: { metadata: kobo(1, { [WITHHELD_KEY]: { status: 'on_hold' } }) } });
    expect(await fact(sampleId('PLAIN'))).toMatchObject({ legacyHeld: 0, withheld: 1, version: v0 + 2 });
    await prisma.sample.update({ where: { id: sampleId('PLAIN') }, data: { metadata: kobo(1) } });
    await createSampleFixture(prisma, { data: { id: sampleId('GONE'), originalId: `FLD-${tag}-GONE`, assignedLab: 'LAB-GTM', projectCode: project,
        country: 'GTM', status: 'EXPECTED', metadata: kobo(9) } });
    expect(await fact(sampleId('GONE'))).toMatchObject({ deleted: 0, version: v0 + 4 });
    await prisma.$transaction(tx => samples.removePreAnalyticSample(tx, [sampleId('GONE')], { actor: admin, reason: 'Duplicate registry entry' }));
    expect(await fact(sampleId('GONE'))).toMatchObject({ deleted: 1 });
    expect(Number((await fact(sampleId('GONE'))).version)).toBeGreaterThan(v0 + 4);
    const db = new Database(process.env.DATABASE_PATH, { readonly: true });
    try { expect(stored(db)).toEqual(expected(db)); } finally { db.close(); }
});

test('a partial, edited or pre-filled install is refused without writing', async () => {
    const edited = await copyDatabase();
    withDb(edited, db => db.exec(`DROP TRIGGER "SampleListFact_sample_delete"; CREATE TRIGGER "SampleListFact_sample_delete" AFTER DELETE ON "Sample" BEGIN SELECT 1; END;`));
    expect(() => installSampleListFacts({ dbPath: edited, apply: true })).toThrow(expect.objectContaining({ code: 'SAMPLE_LIST_FACTS_SCHEMA_MISMATCH' }));

    const partial = await copyDatabase();
    withDb(partial, db => db.exec('DROP TRIGGER "SampleListFact_sample_update"'));
    expect(() => installSampleListFacts({ dbPath: partial, apply: true })).toThrow(expect.objectContaining({ code: 'SAMPLE_LIST_FACTS_SCHEMA_MISMATCH' }));

    // Tables from schema.prisma alone are adopted only while empty.
    const prefilled = await copyDatabase();
    withDb(prefilled, db => { uninstall(db); db.exec(factsSource.schemaSql); db.exec(`INSERT INTO "SampleListFactCounter" VALUES ('samples', 7)`); });
    const before = fs.readFileSync(prefilled);
    expect(() => installSampleListFacts({ dbPath: prefilled, apply: true })).toThrow(expect.objectContaining({ code: 'SAMPLE_LIST_FACTS_SCHEMA_MISMATCH' }));
    expect(fs.readFileSync(prefilled).equals(before)).toBe(true);

    const fresh = await copyDatabase();
    withDb(fresh, db => { uninstall(db); db.exec(factsSource.schemaSql); });
    expect(installSampleListFacts({ dbPath: fresh, apply: true })).toMatchObject({ previousClassification: 'FRESH_PRISMA_SAMPLE_LIST_FACTS', classification: 'COMPLETE_SAMPLE_LIST_FACTS' });
    withDb(fresh, db => expect(stored(db)).toEqual(expected(db)));
});

test('the samples list reads the same held, withheld and order from the facts as from the full table', async () => {
    expect(await facts.factsReady(prisma)).toBe(true);
    await prisma.$transaction(tx => holds.raiseKoboHold(tx, { sampleId: sampleId('RESOLVED-META'), actor: 'system:kobo-sync',
        marker: { reason: 'Conflicting survey evidence', status: holds.ACTIVE, updatedAt: new Date().toISOString() } }));
    const fromFacts = await listWhere.readFacts(prisma), fromTable = await listWhere.readSamples(prisma);
    expect(fromFacts.heldIds.sort()).toEqual(fromTable.heldIds.sort());
    expect(fromFacts.heldIds).toContain(sampleId('RESOLVED-META'));
    expect(fromFacts.withheldIds.sort()).toEqual(fromTable.withheldIds.sort());
    expect([...fromFacts.order]).toEqual([...fromTable.order]);

    // Writes to other tables keep the pass; a sample change or a hold starts a new one.
    listWhere.clearScanCache();
    const first = await listWhere.scanSamples(prisma);
    await prisma.auditLog.create({ data: { id: `AUD-${tag}`, entity: 'TEST', entityId: tag, action: 'NOTE', performedBy: 'test', timestamp: new Date() } });
    expect(await listWhere.scanSamples(prisma)).toBe(first);
    await prisma.sample.update({ where: { id: sampleId('WITHHELD') }, data: { metadata: kobo(2) } });
    const second = await listWhere.scanSamples(prisma);
    expect(second).not.toBe(first);
    expect(second.withheldIds).not.toContain(sampleId('WITHHELD'));
    const hold = await prisma.sampleHold.findFirst({ where: { sampleId: sampleId('RESOLVED-META'), resolvedAt: null } });
    await prisma.$transaction(tx => holds.resolveHold(tx, { sampleId: sampleId('RESOLVED-META'), holdId: hold.id, reason: 'Checked',
        actor: admin }));
    const third = await listWhere.scanSamples(prisma);
    expect(third).not.toBe(second);
    expect(third.heldIds).not.toContain(sampleId('RESOLVED-META'));
});

test('the Kobo check keeps its records and re-reads only changed samples, with the same result as a full read', async () => {
    // The cache keeps only the fields the check reads, so flags and needsChecking are compared.
    const checked = rows => rows.map(row => ({ key: row.key, hostSampleId: row.hostSampleId, sampleId: row.sampleId, siteId: row.siteId,
        flags: row.flags, needsChecking: row.needsChecking, swapWith: row.swapWith, suggestedId: row.suggestedId }));
    const plain = async () => checked((await check.checkProject(prisma, { projectCode: project })).rows);
    const cached = async () => checked((await check.checkProject(prisma, { projectCode: project, records: (await check.cachedRecords(prisma))(project) })).rows);
    check.clearRecordCache();
    expect(await cached()).toEqual(await plain());
    expect((await cached()).map(row => row.hostSampleId)).not.toContain(sampleId('CANCELLED'));

    const spy = jest.spyOn(prisma, '$queryRawUnsafe');
    await prisma.sample.update({ where: { id: sampleId('PLAIN') }, data: { metadata: kobo(1, { site_id: 'S99' }) } });
    await createSampleFixture(prisma, { data: { id: sampleId('NEW'), originalId: `FLD-${tag}-NEW`, assignedLab: 'LAB-GTM', projectCode: project,
        country: 'GTM', status: 'EXPECTED', metadata: kobo(8) } });
    await prisma.$transaction(tx => samples.transitionSample(sampleId('WITHHELD-RECEIVED'), 'CANCELLED', admin, 'Not collected', {}, tx));
    spy.mockClear();
    const after = await cached();
    const reads = spy.mock.calls.map(([sql]) => sql).filter(sql => /FROM "Sample"/.test(sql));
    spy.mockRestore();
    // One read of the three changed samples, none of the whole table.
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatch(/"id" IN \(\?,\?,\?\)/);
    expect(after).toEqual(await plain());
    expect(after.find(row => row.hostSampleId === sampleId('PLAIN')).siteId).toBe('S99');
    expect(after.map(row => row.hostSampleId)).toContain(sampleId('NEW'));
    expect(after.map(row => row.hostSampleId)).not.toContain(sampleId('WITHHELD-RECEIVED'));

    await prisma.$transaction(tx => samples.removePreAnalyticSample(tx, [sampleId('NEW')], { actor: admin, reason: 'Duplicate registry entry' }));
    expect((await cached()).map(row => row.hostSampleId)).not.toContain(sampleId('NEW'));
    expect(await cached()).toEqual(await plain());
});
