'use strict';

// The Samples page asks for the Kobo check flags each time it opens. With tens of thousands of Kobo
// records and many IDs that do not match their site, the "two sites swapped" search compared every
// mismatched record with every other record: 41,000 records with 10,000 mismatches took about 11 s and
// held up the whole server, so the Samples page took 30 s to load (26 Dec 2026, 1.28.1).

const { checkRecords, FLAGS } = require('../../services/fieldRecordCheckService');
const { SOILFER_RULES } = require('../../services/projectFieldIdService');

function records(count, mismatched) {
    const list = [];
    for (let i = 0; i < count; i++) {
        const site = `GHA${String(Math.floor(i / 2)).padStart(5, '0')}`;
        const depth = i % 2 ? 'D2' : 'D1';
        const stem = i < mismatched ? `X${site}` : site;
        list.push({ id: `s${i}`, key: `sub${Math.floor(i / 2)}:${depth}`, siteId: site, depth, fieldSampleId: stem + (depth === 'D1' ? '-T' : '-S'), photos: [] });
    }
    return list;
}

describe('Kobo check with many records', () => {
    test('41,000 records with 10,000 site mismatches are checked in well under the old 11 s', () => {
        const started = Date.now();
        const rows = checkRecords(records(41000, 10000), SOILFER_RULES);
        const elapsed = Date.now() - started;
        expect(rows).toHaveLength(41000);
        expect(rows.filter(row => row.idFlags.includes(FLAGS.ID_SITE_MISMATCH))).toHaveLength(10000);
        expect(elapsed).toBeLessThan(4000);
    });

    test('a swapped pair is still found among many records', () => {
        const list = records(20000, 5000);
        list.push(
            { id: 'a', key: 'subA:D1', siteId: 'GHA0022-2-1C', depth: 'D1', fieldSampleId: 'GHA0022-3-1C-T', photos: [] },
            { id: 'b', key: 'subB:D1', siteId: 'GHA0022-3-1C', depth: 'D1', fieldSampleId: 'GHA0022-2-1C-T', photos: [] }
        );
        const rows = checkRecords(list, SOILFER_RULES);
        const [a, b] = ['a', 'b'].map(id => rows.find(row => row.id === id));
        expect([a.swapWith, b.swapWith]).toEqual(['b', 'a']);
        expect(a.idFlags).toEqual([FLAGS.SITES_SWAPPED]);
        expect(b.idFlags).toEqual([FLAGS.SITES_SWAPPED]);
    });
});

describe('Kobo check flags for the Samples list', () => {
    const { sampleIdsNeedingCheck, clearNeedsCheckCache, markNeedsCheckStale } = require('../../services/fieldRecordCheckService');
    test('the list never waits for a refresh it can serve from the last check; a Kobo sync marks it old', async () => {
        let runs = 0, release;
        const fakePrisma = { koboConfig: { findMany: async () => { runs++; if (release) await release; return []; } }, project: { findFirst: async () => null } };
        clearNeedsCheckCache();
        const first = await sampleIdsNeedingCheck(fakePrisma);
        expect(runs).toBe(1);
        expect(await sampleIdsNeedingCheck(fakePrisma)).toEqual(first);
        expect(runs).toBe(1);
        // A sync brought new records: the old flags are still served at once, and a fresh check starts.
        let open; release = new Promise(resolve => { open = resolve; });
        markNeedsCheckStale();
        expect(await sampleIdsNeedingCheck(fakePrisma)).toEqual(first);
        expect(runs).toBe(2);
        // Others opening the page meanwhile share that one check.
        expect(await sampleIdsNeedingCheck(fakePrisma)).toEqual(first);
        expect(runs).toBe(2);
        open(); release = null;
        await new Promise(resolve => setImmediate(resolve));
        // The fresh result is kept: the next lists use it without another check.
        await sampleIdsNeedingCheck(fakePrisma);
        await sampleIdsNeedingCheck(fakePrisma);
        expect(runs).toBe(2);
        // Fixing a record clears the flags: the next list waits for a fresh check.
        clearNeedsCheckCache();
        await sampleIdsNeedingCheck(fakePrisma);
        expect(runs).toBe(3);
    });
});
