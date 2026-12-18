'use strict';
// Spectral batch upload: when files are refused (for example spectra for a sample whose results are
// already approved), the page must not say "Success". The receipt stays open, says how many were not
// saved, and gives the reason for each file in the user's language.
const fs = require('fs');
const path = require('path');

const client = file => fs.readFileSync(path.resolve(__dirname, '../../../client/src', file), 'utf8');
const upload = client('components/SpectraBatchUpload.jsx');

test('a batch with failed files does not count as a success', () => {
    expect(upload).toContain('if (onUploadSuccess && !(results.failed > 0)) onUploadSuccess(results);');
    expect(upload).not.toMatch(/setStep\(3\);\s*if \(onUploadSuccess\) onUploadSuccess\(\);/);
});

test('the receipt says no spectrum or some spectra were not saved, with a reason per file', () => {
    expect(upload).toContain("t('spectralUi.noneSaved'");
    expect(upload).toContain("t('spectralUi.someNotSaved'");
    expect(upload).toContain('AMENDMENT_WORKFLOW_REQUIRED');
    expect(upload).toContain('data-testid="spectral-upload-failures"');
    // QC entries without an error are not listed as failures.
    expect(upload).toContain('(uploadResult.errors || []).filter(row => row.error)');
});

test('the messages exist in every language', () => {
    for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
        const ui = JSON.parse(client(`translations/${locale}.json`)).spectralUi;
        for (const key of ['noneSaved', 'someNotSaved', 'notSavedHelp', 'failApprovedSample']) expect(typeof ui[key]).toBe('string');
    }
});
