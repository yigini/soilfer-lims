const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

describe('#504 courier batch import of Kobo samples with duplicated Sample IDs', () => {
    test('the hold error says when the conflict comes from the Kobo source', () => {
        const src = read('server/services/intakePreparationService.js');
        expect(src).toMatch(/const sourceConflict = require\('\.\/sampleHoldService'\)\.legacyHoldState\(sample\)\.active;/);
        expect(src).toMatch(/code: 'AMBIGUOUS_PROVENANCE_HOLD',\s*sourceConflict,/);
    });

    test('the delivery box names the held IDs and says how to fix them', () => {
        const src = read('client/src/components/reception/BatchIntake.jsx');
        expect(src).toMatch(/\['AMBIGUOUS_PROVENANCE_HOLD', 'SAMPLE_HELD'\]\.includes\(row\.code\)/);
        expect(src).toMatch(/t\('batchIntake\.koboConflictIds', \{ count: koboIds\.length, ids: koboIds\.join\(', '\) \}\)/);
        expect(src).toMatch(/t\('batchIntake\.heldIds'/);
        for (const locale of ['en', 'fr', 'pt', 'es', 'es-419']) {
            const pack = JSON.parse(read(`client/src/translations/${locale}.json`));
            expect(pack.batchIntake.koboConflictIds).toContain('{ids}');
            expect(pack.batchIntake.heldIds).toContain('{ids}');
        }
        expect(JSON.parse(read('client/src/translations/en.json')).batchIntake.koboConflictIds).toMatch(/KoboToolbox/);
    });

    test('the user guide explains the three steps', () => {
        const doc = read('docs/book/src/reception/receive-consignment-box.md');
        expect(doc).toMatch(/## Receiving a Box of KoboToolbox Samples/);
        expect(doc).toMatch(/Find and correct ID mistakes in KoboToolbox/);
        expect(doc).toMatch(/Bring the samples into the project/);
        expect(doc).toMatch(/Receive the box/);
    });
});
