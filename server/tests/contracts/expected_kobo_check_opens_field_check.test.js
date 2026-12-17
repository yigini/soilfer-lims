'use strict';
// Samples → Expected arrivals: a sample with a Kobo record to check cannot be received, so clicking its row
// opens Check Kobo records on that record. Once resolved, the page offers the way on to the sample workspace.
const fs = require('node:fs'), path = require('node:path');
const read = file => fs.readFileSync(path.resolve(__dirname, '../../../client/src', file), 'utf8');

describe('expected sample with a Kobo record to check opens Check Kobo records', () => {
    const table = read('components/samples/SamplesTable.jsx');
    const page = read('pages/FieldCheck.jsx');

    test('the row of an expected sample with a Kobo check goes to Check Kobo records, other rows to the workspace', () => {
        const body = table.slice(table.indexOf('const rowTarget = '), table.indexOf('const handleRowClick'));
        const rowTarget = new Function(`${body}; return rowTarget;`)();
        expect(rowTarget({ id: 's1', status: 'EXPECTED', koboCheck: true, projectCode: 'GHA SOILFER' }))
            .toBe('/reception/field-check?project=GHA%20SOILFER&sample=s1');
        expect(rowTarget({ id: 's2', status: 'EXPECTED', koboCheck: false, projectCode: 'P' })).toBe('/samples/s2');
        expect(rowTarget({ id: 's3', status: 'RECEIVED', koboCheck: true, projectCode: 'P' })).toBe('/samples/s3');
        expect(table).toMatch(/onClick=\{\(e\) => handleRowClick\(e, sample\)\} onKeyDown=\{\(e\) => handleRowKeyDown\(e, sample\)\}/);
        expect(table).toMatch(/&sample=\$\{encodeURIComponent\(sample\.id\)\}` \}\);/);
    });

    test('Check Kobo records opens the record of the sample named in the address and then offers the workspace', () => {
        expect(page).toMatch(/const focusSample = params\.get\('sample'\) \|\| '';/);
        expect(page).toMatch(/if \(row\) setSelectedId\(row\.id\);/);
        expect(page).toMatch(/r\.sampleId === focusSample \|\| r\.hostSampleId === focusSample\) && r\.needsChecking/);
        expect(page).toMatch(/data-testid="field-check-focus-pending"/);
        expect(page).toMatch(/data-testid="field-check-focus-resolved"/);
        expect(page).toMatch(/<Link to=\{`\/samples\/\$\{encodeURIComponent\(focusSample\)\}`\}[^>]*data-testid="field-check-focus-open"/);
    });

    test('the new texts exist in every language', () => {
        for (const loc of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const focus = JSON.parse(read(`translations/${loc}.json`)).fieldCheck.focus;
            expect(Object.keys(focus).sort()).toEqual(['openSample', 'pending', 'resolved']);
            expect(focus.pending).toContain('{id}');
            expect(focus.resolved).toContain('{id}');
        }
    });
});
