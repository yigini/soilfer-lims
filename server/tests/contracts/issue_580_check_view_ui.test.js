'use strict';
// #580 step 2: the check view, the site under the sample ID, and field data open for expected samples.
const fs = require('node:fs'), path = require('node:path');
const read = file => fs.readFileSync(path.resolve(__dirname, '../../../client/src', file), 'utf8');

describe('#580 check before reception: client wiring', () => {
    test('the check view has its own reception route and is linked from Reception', () => {
        expect(read('App.jsx')).toMatch(/path="\/reception\/field-check" element={<RequireAuth permission="RECEIVE_SAMPLE"><FieldCheck \/>/);
        expect(read("pages/Reception.jsx")).toMatch(/<Link to="\/reception\/field-check"/);
    });

    test('the check view lists flagged rows by site, with photos through the media proxy and a side panel', () => {
        const src = read('pages/FieldCheck.jsx');
        expect(src).toMatch(/\/api\/kobo\/field-check/);
        // Audit 7516002640: never one media request per row. Only the side panel (one selected row) asks.
        expect(src.match(/useKoboMediaUrls\(/g)).toHaveLength(1);
        const panel = src.slice(src.indexOf('const SidePanel = '), src.indexOf('export default function FieldCheck'));
        expect(panel).toMatch(/useKoboMediaUrls\(\{ id: row\.hostSampleId/);
        expect(src).toMatch(/\{selected && <SidePanel /);
        expect(src).toMatch(/data-testid="field-check-panel"/);
        expect(src).not.toMatch(/src=\{(photo|bag)\.download/);
    });

    test('national users without a home lab choose the lab', () => {
        const src = read('pages/FieldCheck.jsx');
        expect(src).toMatch(/const needsLabPicker = !isGlobal && !user\?\.labId;/);
        expect(src).toMatch(/data-testid="field-check-lab"/);
    });

    test('the site is shown under the sample ID on the sample page, the Samples list and the reception search', () => {
        expect(read('pages/SampleDetail.jsx')).toMatch(/data-testid="sample-header-site"/);
        expect(read('components/samples/SamplesTable.jsx')).toMatch(/data-testid="expected-row-site"/);
        expect(read('pages/Reception.jsx')).toMatch(/data-testid="expected-search-site"/);
    });

    test('an expected sample opens on Sample & request with the field data shown', () => {
        const src = read('pages/SampleDetail.jsx');
        expect(src).toMatch(/sample\.status !== 'EXPECTED'/);
        expect(src).toMatch(/setActiveTab\('request'\);\s*\n\s*setShowFieldMetadataState\(true\);/);
        expect(src).toMatch(/localStorage\.setItem\('sampleDetail\.showFieldMetadata'/);
    });

    test('step 3: a record is fixed from the side panel with a reason, and corrections export as CSV', () => {
        const src = read('pages/FieldCheck.jsx');
        expect(src).toMatch(/axios\.post\('\/api\/kobo\/field-check\/resolve'/);
        expect(src).toMatch(/data-testid="field-check-resolve"/);
        for (const action of ['CORRECT_ID', 'MARK_DUPLICATE', 'CANCEL', 'CONFIRM']) expect(src).toContain(`'${action}'`);
        expect(src).toMatch(/data-testid="field-check-csv"/);
        // #590: read as text so a click with no corrections yet can say so instead of saving an empty file.
        expect(src).toMatch(/responseType: 'text'/);
    });

    test('step 3: each project can block reception of bags with a record to check', () => {
        expect(read('components/projects/ProjectActionsModal.jsx')).toMatch(/blockReception: value\.blockReception/);
    });
});
