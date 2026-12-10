'use strict';

// #580: every Kobo field record is its own row, and ID mistakes are flagged.
// Pure checks on stored sample metadata; no database needed.

const { recordsFromSample, checkRecords, summarize, FLAGS } = require('../../services/fieldRecordCheckService');
const fieldIds = require('../../services/projectFieldIdService');

const SERVER = 'https://kf.example.test', FORM = 'formA';
const bag = [{ category: 'sample', filename: 'bags.jpg' }];

function sample(id, originalId, meta, status = 'EXPECTED') {
    return { id, originalId, status, metadata: JSON.stringify({ sourceServerUrl: SERVER, sourceFormId: FORM, attachments: bag, ...meta }) };
}

const SOILFER = fieldIds.fieldIdRulesFor({ code: 'X', projectType: 'SOILFER_V1' });

function rowsFor(samples, rules = SOILFER) {
    return checkRecords(samples.flatMap(recordsFromSample), rules);
}
const find = (rows, id, depth) => rows.find(r => r.fieldSampleId === id && r.depth === depth && !r.hidden) || rows.find(r => r.fieldSampleId === id && r.depth === depth);

describe('#580 Kobo field record check', () => {
    test('a sample that did not come from Kobo gives no record', () => {
        expect(recordsFromSample({ id: 's', originalId: 'A', metadata: JSON.stringify({ source: 'DESK' }) })).toEqual([]);
        expect(recordsFromSample({ id: 's', originalId: 'A', metadata: 'not json' })).toEqual([]);
    });

    test('a clean site gives two rows and no flags', () => {
        const rows = rowsFor([
            sample('s1', 'GHA0100-1-1C-T', { kobo_id: 1, site_id: 'GHA0100-1-1C', depth: 'D1' }),
            sample('s2', 'GHA0100-1-1C-S', { kobo_id: 1, site_id: 'GHA0100-1-1C', depth: 'D2' })
        ]);
        expect(rows).toHaveLength(2);
        expect(rows.every(r => r.flags.length === 0 && !r.needsChecking && r.suggestedId === null)).toBe(true);
    });

    test('error 2: topsoil ID entered twice shows the hidden subsoil as its own row with a suggested ID', () => {
        const rows = rowsFor([sample('s1', 'GHA0288-3-1C-T', {
            kobo_id: 40109, site_id: 'GHA0288-3-1C', depth: 'D1',
            intraSubDuplicates: [{ sourceServerUrl: SERVER, sourceFormId: FORM, depth: 'D2', site_id: 'GHA0288-3-1C', kobo_submission_id: 40109, attachments: bag, reason: 'INTRA_SUBMISSION_DUPLICATE_BARCODE' }]
        })]);
        expect(rows).toHaveLength(2);
        const sub = rows.find(r => r.hidden);
        expect(sub).toMatchObject({ depth: 'D2', fieldSampleId: 'GHA0288-3-1C-T', sampleId: null, hostSampleId: 's1', hiddenReason: 'SAME_ID_IN_SUBMISSION', needsChecking: true, suggestedId: 'GHA0288-3-1C-S', sameIdCount: 2 });
        expect(sub.flags).toEqual([FLAGS.SAME_ID_TOP_SUB, FLAGS.SUFFIX_DEPTH_MISMATCH]);
        const top = rows.find(r => !r.hidden);
        expect(top.flags).toEqual([FLAGS.SAME_ID_TOP_SUB]);
        expect(top.needsChecking).toBe(true);
    });

    test('error 3: the same ID at two sites shows both records, flagged, with the second hidden', () => {
        const rows = rowsFor([sample('s1', 'GHA0190-1-1C-T', {
            kobo_id: 10, site_id: 'GHA0190-1-1C', depth: 'D1',
            conflictingSubmissions: [{ occurrenceKey: `${SERVER}:${FORM}:11:D1`, kobo_id: 11, site_id: 'GHA0190-2-1C', depth: 'D1', attachments: bag }]
        })]);
        expect(rows).toHaveLength(2);
        const second = rows.find(r => r.hidden);
        expect(second).toMatchObject({ siteId: 'GHA0190-2-1C', koboId: '11', hiddenReason: 'ID_USED_BY_ANOTHER_SUBMISSION', suggestedId: 'GHA0190-2-1C-T' });
        expect(second.flags).toEqual([FLAGS.DUPLICATE_ID, FLAGS.ID_SITE_MISMATCH]);
        expect(rows.find(r => !r.hidden).flags).toEqual([FLAGS.DUPLICATE_ID]);
    });

    test('a revised copy of the same submission is not another record', () => {
        const rows = rowsFor([sample('s1', 'GHA0001-1-1C-T', {
            kobo_id: 5, site_id: 'GHA0001-1-1C', depth: 'D1',
            conflictingSubmissions: [{ occurrenceKey: `${SERVER}:${FORM}:5:D1`, kobo_id: 5, depth: 'D1', reason: 'PRIMARY_OCCURRENCE_REVISED_EVIDENCE' }]
        })]);
        expect(rows).toHaveLength(1);
        expect(rows[0].flags).toEqual([]);
    });

    test('error 1: a site recorded twice with different bag IDs is flagged on all four rows', () => {
        const rows = rowsFor([
            sample('a1', 'GHA0402-3-1C-T', { kobo_id: 20, site_id: 'GHA0402-3-1C', depth: 'D1' }),
            sample('a2', 'GHA0402-3-1C-S', { kobo_id: 20, site_id: 'GHA0402-3-1C', depth: 'D2' }),
            sample('b1', 'GHA0402-3-1C-T2', { kobo_id: 21, site_id: 'GHA0402-3-1C', depth: 'D1' }),
            sample('b2', 'GHA0402-3-1C-S2', { kobo_id: 21, site_id: 'GHA0402-3-1C', depth: 'D2' })
        ]);
        expect(rows.every(r => r.flags.includes(FLAGS.DUPLICATE_SITE))).toBe(true);
    });

    test('errors 4-8: site mismatch, swapped suffix, made-up ID, wrong format and no bag photo', () => {
        const rows = rowsFor([
            sample('m', 'GHA0310-1-1C-T', { kobo_id: 30, site_id: 'GHA0301-1-1C', depth: 'D1' }),
            sample('x', 'GHA0500-1-1C-S', { kobo_id: 31, site_id: 'GHA0500-1-1C', depth: 'D1' }),
            sample('g', 'GHA0414-1-1G_D2', { kobo_id: 32, site_id: 'GHA0414-1-1G', depth: 'D2' }),
            sample('f', 'GHA0600-1-1C-X', { kobo_id: 33, site_id: 'GHA0600-1-1C', depth: 'D1' }),
            sample('p', 'GHA0700-1-1C-T', { kobo_id: 34, site_id: 'GHA0700-1-1C', depth: 'D1', attachments: [{ category: 'north' }] })
        ]);
        expect(find(rows, 'GHA0310-1-1C-T', 'D1').flags).toEqual([FLAGS.ID_SITE_MISMATCH]);
        expect(find(rows, 'GHA0310-1-1C-T', 'D1').suggestedId).toBe('GHA0301-1-1C-T');
        expect(find(rows, 'GHA0500-1-1C-S', 'D1').flags).toEqual([FLAGS.SUFFIX_DEPTH_MISMATCH]);
        expect(find(rows, 'GHA0414-1-1G_D2', 'D2').flags).toEqual([FLAGS.NO_BAG_ID]);
        expect(find(rows, 'GHA0414-1-1G_D2', 'D2').suggestedId).toBe('GHA0414-1-1G-S');
        expect(find(rows, 'GHA0600-1-1C-X', 'D1').flags).toEqual([FLAGS.BAD_ID_FORMAT]);
        expect(find(rows, 'GHA0700-1-1C-T', 'D1').flags).toEqual([FLAGS.NO_BAG_PHOTO]);
        const summary = summarize(rows);
        // #585: the record that only lacks a bag photo is a warning, not something to check.
        expect(summary).toMatchObject({ totalRecords: 5, flaggedRecords: 5, needsChecking: 4, hiddenRecords: 0, idErrorRecords: 4, evidenceOnlyRecords: 1 });
        expect(summary.byFlag[FLAGS.NO_BAG_ID]).toBe(1);
    });

    test('accepted samples keep their flags but are not in "needs checking"; received ones still are (audit 7517922774)', () => {
        const meta = { kobo_id: 30, site_id: 'GHA0301-1-1C', depth: 'D1' };
        const accepted = rowsFor([sample('m', 'GHA0310-1-1C-T', meta, 'ACCEPTED')]);
        expect(accepted[0].flags).toEqual([FLAGS.ID_SITE_MISMATCH]);
        expect(accepted[0].needsChecking).toBe(false);
        expect(rowsFor([sample('m', 'GHA0310-1-1C-T', meta, 'RECEIVED')])[0].needsChecking).toBe(true);
    });

    test('row ids are stable across reads', () => {
        const s = sample('s1', 'A-T', { kobo_id: 1, site_id: 'A', depth: 'D1' });
        expect(recordsFromSample(s)[0].id).toBe(recordsFromSample(s)[0].id);
    });

    describe('per-project rules', () => {
        test('a generic project only gets the checks that need no naming rule', () => {
            const rules = fieldIds.fieldIdRulesFor({ code: 'GEN', projectType: 'OPEN_INTAKE' });
            expect(rules).toMatchObject({ suffixes: {}, requireSitePrefix: false, requireBagPhoto: false, source: 'TEMPLATE' });
            const rows = rowsFor([sample('m', 'ANY-CODE', { kobo_id: 1, site_id: 'SITE9', depth: 'D1', attachments: [] })], rules);
            expect(rows[0].flags).toEqual([]);
            expect(rows[0].suggestedId).toBeNull();
        });

        test('saved project rules replace the template defaults', () => {
            const policyConfig = fieldIds.withFieldIdRules(null, { suffixes: { D1: '/A', d2: '/B' }, requireSitePrefix: true, pattern: '^[A-Z0-9/-]+$' });
            const rules = fieldIds.fieldIdRulesFor({ code: 'P', projectType: 'SOILFER_V1', policyConfig });
            expect(rules).toMatchObject({ suffixes: { D1: '/A', D2: '/B' }, requireSitePrefix: true, requireBagPhoto: false, source: 'PROJECT' });
            const rows = rowsFor([sample('m', 'S1/B', { kobo_id: 1, site_id: 'S1', depth: 'D1' })], rules);
            expect(rows[0].flags).toEqual([FLAGS.SUFFIX_DEPTH_MISMATCH]);
            expect(rows[0].suggestedId).toBe('S1/A');
        });

        test('clearing saved rules goes back to the template and keeps other settings', () => {
            const start = JSON.stringify({ sample: { layerDepths: { D1: { topCm: 0, bottomCm: 20 } } } });
            const saved = fieldIds.withFieldIdRules(start, { suffixes: { D1: '-T' } });
            expect(JSON.parse(saved).sample.layerDepths).toBeDefined();
            const cleared = fieldIds.withFieldIdRules(saved, null);
            expect(JSON.parse(cleared)).toEqual(JSON.parse(start));
            expect(fieldIds.withFieldIdRules(start, null)).toBe(start);
        });

        test('bad rules are refused', () => {
            expect(() => fieldIds.normalizeFieldIdRules({ pattern: '([' })).toThrow(/regular expression/);
            expect(() => fieldIds.normalizeFieldIdRules({ suffixes: { '1bad': '-T' } })).toThrow(/layer code/);
            expect(() => fieldIds.normalizeFieldIdRules('x')).toThrow();
            for (const risky of ['(a+)+$', '^(\\w+)*x', '(a|b)\\1', '(?=a)b']) expect(() => fieldIds.normalizeFieldIdRules({ pattern: risky })).toThrow(/too complex/);
            expect(fieldIds.normalizeFieldIdRules({ pattern: '^GHA\\d{4}-\\d-\\d[A-Z]-[TS]$' }).pattern).toBe('^GHA\\d{4}-\\d-\\d[A-Z]-[TS]$');
        });
    });
});
