'use strict';

// #588: the Kobo import creates a sample only for a depth the form says was collected, records
// that evidence, and recognises the bag photo by the project's own question or a known name.
// #590 (pure checks): a record for a depth never collected and two sites carrying each other's
// sticker get their own flags.

const koboService = require('../../services/koboService');
const { categorizePhoto, isBagPhotoQuestion } = require('../../services/koboPhotoCategory');
const fieldIds = require('../../services/projectFieldIdService');
const { recordsFromSample, checkRecords, FLAGS } = require('../../services/fieldRecordCheckService');

const SITE = 'GHA0001-1-1C';
const transform = submission => koboService.transformSubmission({ _id: 1, site_id: SITE, _submission_time: '2026-12-01T10:00:00', ...submission }, null, 'LAB')
    .map(s => ({ id: s.original_id, depth: s.depth, evidence: s.depthEvidence }));

describe('#588 import: which depths were collected', () => {
    test('rule 1: a topsoil-only site gives one D1 sample and no made-up D2', () => {
        const samples = transform({ sampling_succeeded: 'yes', 'grp/subsoil_at_point': 'no', barcode_d1: SITE + '-T' });
        expect(samples).toEqual([{ id: SITE + '-T', depth: 'D1', evidence: { collected: true, barcode: true, depthLabel: false, collectedAnswer: 'yes' } }]);
        // "Sampling succeeded" alone, with no subsoil question at all, is not evidence of a subsoil bag.
        expect(transform({ sampling_succeeded: 'yes' }).map(s => s.id)).toEqual([SITE + '_D1']);
    });

    test('rule 2: subsoil "yes" with no barcode still gives <site>_D2', () => {
        const samples = transform({ sampling_succeeded: 'yes', 'grp/subsoil_at_point': 'yes', barcode_d1: SITE + '-T' });
        expect(samples.map(s => [s.id, s.depth])).toEqual([[SITE + '-T', 'D1'], [SITE + '_D2', 'D2']]);
        expect(samples[1].evidence).toEqual({ collected: true, barcode: false, depthLabel: false, collectedAnswer: 'yes' });
    });

    test('rule 3: a barcode or a depth label counts as collected at that depth, in any language', () => {
        expect(transform({ barcode_d2: SITE + '-S' }).map(s => [s.id, s.depth])).toEqual([[SITE + '-S', 'D2']]);
        expect(transform({ d2_text: '30-50 cm' })[0]).toMatchObject({ id: SITE + '_D2', evidence: { collected: true, depthLabel: true, collectedAnswer: null } });
        // Answers in the pilot languages; one "yes" among several subsoil questions is enough.
        for (const answer of ['sí', 'oui', 'sim', 'Yes']) {
            expect(koboService.depthEvidence({ subsuelo_punto: answer }).D2.collected).toBe(true);
        }
        expect(koboService.depthEvidence({ 'g/subsoil_a': 'no', 'g/subsoil_b': 'yes' }).D2.collectedAnswer).toBe('yes');
        expect(koboService.depthEvidence({ 'g/subsoil_a': 'non', 'g/subsoil_b': 'não' }).D2).toEqual({ collected: false, barcode: false, depthLabel: false, collectedAnswer: 'no' });
        // A question that only starts with another word is not a subsoil question.
        expect(koboService.depthEvidence({ notes_subsoil: 'yes' }).D2.collected).toBe(false);
    });

    test('nothing collected: no samples are made up', () => {
        expect(transform({ sampling_succeeded: 'no' })).toEqual([]);
        expect(koboService.depthEvidence({}).D1).toEqual({ collected: false, barcode: false, depthLabel: false, collectedAnswer: null });
    });
});

describe('#588 the bag photo', () => {
    test('is recognised by known names, on the question itself and not its group', () => {
        for (const q of ['photo_sample', 'grp/foto_muestra', 'grp/top_sub_labels', 'grp/bag_photo', 'grp/bolsas', 'grp/labels', 'grp/etiqueta', 'grp/barcode_photo_1']) {
            expect([q, isBagPhotoQuestion(q)]).toEqual([q, true]);
            expect(categorizePhoto(q)).toBe('sample');
        }
        for (const q of ['photo_north', 'bags_group/photo_soil', 'grp/site_photo', 'grp/landscape']) expect([q, isBagPhotoQuestion(q)]).toEqual([q, false]);
        expect(categorizePhoto('photo_north')).toBe('north');
        expect(categorizePhoto('grp/picture_1')).toBe('site_photo');
        expect(categorizePhoto('participant_signature')).toBe('participant_signature');
        expect(categorizePhoto(null)).toBe('other');
    });

    test('is the project\'s own question when the project names one', () => {
        expect(isBagPhotoQuestion('grp/my_pic', 'my_pic')).toBe(true);
        expect(isBagPhotoQuestion('grp/my_pic', 'grp/my_pic')).toBe(true);
        // With a question named, known names no longer count.
        expect(isBagPhotoQuestion('photo_sample', 'my_pic')).toBe(false);
        expect(categorizePhoto('grp/my_pic', 'my_pic')).toBe('sample');
        expect(categorizePhoto('grp/my_pic')).toBe('other');
    });

    test('the project rule is saved trimmed, empty means "by name", and odd names are refused', () => {
        expect(fieldIds.normalizeFieldIdRules({ bagPhotoQuestion: '  grp/top_sub_labels ' }).bagPhotoQuestion).toBe('grp/top_sub_labels');
        expect(fieldIds.normalizeFieldIdRules({ bagPhotoQuestion: '' }).bagPhotoQuestion).toBeNull();
        expect(fieldIds.normalizeFieldIdRules({}).bagPhotoQuestion).toBeNull();
        expect(() => fieldIds.normalizeFieldIdRules({ bagPhotoQuestion: 'photo sample' })).toThrow(/Kobo question name/);
        expect(() => fieldIds.normalizeFieldIdRules({ bagPhotoQuestion: 'a'.repeat(201) })).toThrow(/too long/);
        expect(fieldIds.normalizeFieldIdRules({ correctionsNeedApproval: 1 }).correctionsNeedApproval).toBe(true);
        expect(fieldIds.fieldIdRulesFor({ code: 'X', projectType: 'SOILFER_V1' })).toMatchObject({ bagPhotoQuestion: null, correctionsNeedApproval: false });
    });

    test('Check Kobo records sees a photo stored before the rule changed as the bag photo', () => {
        const SOILFER = fieldIds.fieldIdRulesFor({ code: 'X', projectType: 'SOILFER_V1' });
        const stored = (attachments, rules) => checkRecords(recordsFromSample({ id: 's', originalId: SITE + '-T', status: 'EXPECTED',
            metadata: JSON.stringify({ kobo_id: 1, site_id: SITE, depth: 'D1', sourceFormId: 'f', attachments }) }), rules)[0];
        const old = [{ category: 'site_photo', question: 'grp/top_sub_labels', filename: 'b.jpg' }];
        const row = stored(old, SOILFER);
        expect(row.flags).not.toContain(FLAGS.NO_BAG_PHOTO);
        expect(row.photos[0].category).toBe('sample');
        // The project's own question wins over a known name.
        const own = stored(old, { ...SOILFER, bagPhotoQuestion: 'bag_pic' });
        expect(own.flags).toContain(FLAGS.NO_BAG_PHOTO);
        expect(stored([{ category: 'other', question: 'grp/bag_pic' }], { ...SOILFER, bagPhotoQuestion: 'bag_pic' }).flags).not.toContain(FLAGS.NO_BAG_PHOTO);
    });
});

describe('#590 checks: depth not collected, sites swapped', () => {
    const SOILFER = fieldIds.fieldIdRulesFor({ code: 'X', projectType: 'SOILFER_V1' });
    const stored = (id, originalId, meta) => ({ id, originalId, status: 'EXPECTED',
        metadata: JSON.stringify({ sourceServerUrl: 'https://kf.example.test', sourceFormId: 'formA', attachments: [], ...meta }) });
    const rowsFor = samples => checkRecords(samples.flatMap(recordsFromSample), SOILFER);
    const notCollected = { collected: false, barcode: false, depthLabel: false, collectedAnswer: 'no' };

    test('a made-up subsoil record at a topsoil-only site is "not collected" only: no bag ID, photo or suggested ID', () => {
        const rows = rowsFor([
            stored('a', SITE + '-T', { kobo_id: 1, site_id: SITE, depth: 'D1', depthEvidence: { collected: true, barcode: true, depthLabel: false, collectedAnswer: 'yes' } }),
            stored('b', SITE + '_D2', { kobo_id: 1, site_id: SITE, depth: 'D2', depthEvidence: notCollected })
        ]);
        const d2 = rows.find(r => r.sampleId === 'b');
        expect(d2).toMatchObject({ flags: [FLAGS.DEPTH_NOT_COLLECTED], suggestedId: null, needsChecking: true });
        expect(d2.depthEvidence).toEqual(notCollected);
        // Without stored evidence (imported before #588) nothing is assumed: it stays "No bag ID".
        const legacy = rowsFor([stored('c', SITE + '_D2', { kobo_id: 1, site_id: SITE, depth: 'D2' })])[0];
        expect(legacy.flags).toContain(FLAGS.NO_BAG_ID);
        expect(legacy.flags).not.toContain(FLAGS.DEPTH_NOT_COLLECTED);
        expect(legacy.suggestedId).toBe(SITE + '-S');
    });

    test('two sites carrying each other\'s topsoil sticker are one SITES_SWAPPED pair', () => {
        const rows = rowsFor([
            stored('a', 'GHA0022-3-1C-T', { kobo_id: 1, site_id: 'GHA0022-2-1C', depth: 'D1' }),
            stored('b', 'GHA0022-2-1C-T', { kobo_id: 2, site_id: 'GHA0022-3-1C', depth: 'D1' }),
            // Different depths are not a pair: each keeps its own mismatch.
            stored('c', 'GHA0030-2-1C-T', { kobo_id: 3, site_id: 'GHA0030-1-1C', depth: 'D1' }),
            stored('d', 'GHA0030-1-1C-S', { kobo_id: 4, site_id: 'GHA0030-2-1C', depth: 'D2' }),
            // A mismatch with no partner stays a plain mismatch.
            stored('e', 'GHA0040-9-1C-T', { kobo_id: 5, site_id: 'GHA0040-1-1C', depth: 'D1' })
        ]);
        const [a, b] = ['a', 'b'].map(id => rows.find(r => r.sampleId === id));
        expect(a.idFlags).toEqual([FLAGS.SITES_SWAPPED]);
        expect(b.idFlags).toEqual([FLAGS.SITES_SWAPPED]);
        expect([a.swapWith, b.swapWith]).toEqual([b.id, a.id]);
        for (const id of ['c', 'd', 'e']) {
            expect(rows.find(r => r.sampleId === id)).toMatchObject({ idFlags: [FLAGS.ID_SITE_MISMATCH], swapWith: null });
        }
    });

    test('a pair where one side was confirmed is no longer shown as swapped', () => {
        const rows = rowsFor([
            stored('a', 'GHA0022-3-1C-T', { kobo_id: 1, site_id: 'GHA0022-2-1C', depth: 'D1', fieldCheckConfirmed: { flags: [FLAGS.ID_SITE_MISMATCH] } }),
            stored('b', 'GHA0022-2-1C-T', { kobo_id: 2, site_id: 'GHA0022-3-1C', depth: 'D1' })
        ]);
        expect(rows.find(r => r.sampleId === 'b')).toMatchObject({ idFlags: [FLAGS.ID_SITE_MISMATCH], swapWith: null });
    });
});

describe('#590 client wiring', () => {
    const read = file => require('fs').readFileSync(require('path').resolve(__dirname, '../../../client/src', file), 'utf8');

    test('a swap with the bag that holds the typed ID sends that ID, so the server can check it', () => {
        expect(read('pages/FieldCheck.jsx')).toMatch(/swapWithHolder && \{ partnerRecordId: holder\.id, newId: holder\.fieldSampleId \}/);
    });

    test('the Samples list has a "Kobo record to check" filter chip', () => {
        expect(read('components/samples/SamplesFilterBar.jsx')).toMatch(/id: 'koboCheck'[^\n]*param: 'koboCheck', value: 'true'[^\n]*facetKey: 'KOBO_CHECK'/);
    });

    test('the new screens are translated in every language', () => {
        const get = (o, k) => k.split('.').reduce((a, p) => (a && typeof a === 'object' ? a[p] : undefined), o);
        const keys = ['fieldCheck.cardTitle', 'fieldCheck.cardCount', 'fieldCheck.reread', 'fieldCheck.rereadDone', 'fieldCheck.exportErrors',
            'fieldCheck.resolve.correctSite', 'fieldCheck.resolve.holderHelp', 'fieldCheck.resolve.siteFixScope', 'fieldCheck.resolve.managerOnly',
            'fieldCheck.flags.SITES_SWAPPED', 'fieldCheck.flags.DEPTH_NOT_COLLECTED', 'fieldCheck.depth.D1', 'fieldCheck.depth.D2',
            'samples.attention.koboCheck', 'samplesSection.filterBar.koboCheck', 'projects.fieldIds.bagPhotoQuestion', 'projects.fieldIds.correctionsNeedApproval'];
        for (const lang of ['en', 'fr', 'pt', 'es', 'es-419']) {
            const dict = JSON.parse(read(`translations/${lang}.json`));
            for (const key of keys) expect([lang, key, typeof get(dict, key)]).toEqual([lang, key, 'string']);
            // Placeholders match the English text.
            const holes = s => (s.match(/\{\w+\}/g) || []).sort();
            const en = JSON.parse(read('translations/en.json'));
            for (const key of keys) expect([lang, key, holes(get(dict, key))]).toEqual([lang, key, holes(get(en, key))]);
        }
    });
});
