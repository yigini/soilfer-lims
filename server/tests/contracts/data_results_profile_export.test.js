'use strict';
// Data Results export by analytical profile: samples with the same analyses, methods and units
// share one header; each result column names analysis, method and unit; different methods or
// units never share a column. The page filters by project (dropdown), profile and sample ID.
const fs = require('node:fs');
const path = require('node:path');
const { buildProfiles, fieldLocation, sheetSafe, SAMPLE_COLUMNS } = require('../../services/resultProfileExport');

const analyses = new Map([
    ['EC', { name: 'Electrical Conductivity (1:5)', units: 'dS/m' }],
    ['PH_H2O', { name: 'pH (H2O)', units: 'pH units' }],
    ['CLAY', { name: 'Clay', units: 'g/kg' }]
]);
const methods = new Map([
    ['M-EC-15', { name: 'Conductometry 1:5', standard: 'ISO 11265', lod: 0.01, loq: 0.03 }],
    ['M-EC-SP', { name: 'Saturated paste', standard: null }],
    ['M-PH', { name: 'pH in water 1:2.5', standard: 'ISO 10390' }],
    ['M-CLAY', { name: 'Pipette', standard: 'ISO 11277' }]
]);
const sample = (id, ecMethod, extra = {}) => ({
    id, originalId: `F-${id}`, labId: `L-${id}`, projectCode: 'P1', assignedLab: 'lab-1', status: 'ACCEPTED',
    requiredAnalyses: JSON.stringify(['EC', 'PH_H2O', 'CLAY']), analysisGroupIds: '[]',
    metadata: JSON.stringify({ kobo_id: 1, depth: 'D1', collected_at: '2025-12-10' }), latitude: 5.5, longitude: -0.2,
    workItems: [
        { analysis: 'EC', methodologyId: ecMethod, status: 'ACCEPTED' },
        { analysis: 'PH_H2O', methodologyId: 'M-PH', status: 'ASSIGNED' },
        { analysis: 'CLAY', methodologyId: 'M-CLAY', status: 'ASSIGNED' },
        { analysis: 'DRYING', methodologyId: null, status: 'COMPLETED' }
    ], ...extra
});
const build = (samples, reported = new Map(), groups = []) => buildProfiles({
    samples, reported, analyses, methods, groups, labNames: new Map([['lab-1', 'Ghana Lab']]),
    included: code => code !== 'DRYING', valueOf: result => Number(result.value)
});

test('samples with the same analyses, methods and units share one profile and header', () => {
    const reported = new Map([['A', { values: [{ param: 'EC', value: '0.42', unit: 'dS/m', methodologyId: 'M-EC-15' }] }]]);
    const groups = [{ id: 'G1', name: 'Soilfer basic', analyses: JSON.stringify(['PH_H2O', 'CLAY', 'EC']), labId: 'lab-1' }];
    const profiles = build([sample('A', 'M-EC-15'), sample('B', 'M-EC-15')], reported, groups);
    expect(profiles).toHaveLength(1);
    const [profile] = profiles;
    expect(profile).toMatchObject({ name: 'Soilfer basic', sheetName: 'Soilfer basic', sampleCount: 2 });
    expect(profile.columns.map(col => col.label)).toEqual([
        'Clay | Pipette (ISO 11277) | %',
        'Electrical Conductivity (1:5) | Conductometry 1:5 (ISO 11265) | dS/m',
        'pH (H2O) | pH in water 1:2.5 (ISO 10390) | pH units'
    ]);
    expect(profile.columns[1]).toMatchObject({ method: 'Conductometry 1:5', standard: 'ISO 11265', unit: 'dS/m', lod: 0.01, loq: 0.03 });
    const a = profile.rows.find(row => row.sampleId === 'A').values;
    expect(a).toMatchObject({ 'Project': 'P1', 'Origin': 'Kobo', 'Lab': 'Ghana Lab', 'Field sample ID': 'F-A', 'Lab ID': 'L-A',
        'Latitude': 5.5, 'Longitude': -0.2, 'Depth': 'D1', 'Sampling date': '2025-12-10', 'Results accepted': '1/3', EC: 0.42, CLAY: '' });
    expect(Object.keys(a).slice(0, SAMPLE_COLUMNS.length)).toEqual(SAMPLE_COLUMNS);
    expect(profile.columns.map(col => col.key)).not.toContain('DRYING');
});

test('a different method for one analysis makes a separate profile, never a shared column', () => {
    const profiles = build([sample('A', 'M-EC-15'), sample('B', 'M-EC-15'), sample('C', 'M-EC-SP')]);
    expect(profiles.map(profile => profile.sampleCount)).toEqual([2, 1]);
    expect(profiles[0].name).not.toEqual(profiles[1].name);
    expect(profiles[1].columns.find(col => col.key === 'EC').label).toBe('Electrical Conductivity (1:5) | Saturated paste | dS/m');
});

test('walk-in samples: origin, date and depth from the reception record; method not set is said plainly', () => {
    const walkIn = sample('W', null, { metadata: JSON.stringify({ origin: 'WALK_IN' }), latitude: null, longitude: null,
        receptionData: JSON.stringify({ samplingDetails: { date: '2026-12-12', depthTopCm: '0', depthBottomCm: '20' } }) });
    const [profile] = build([walkIn]);
    expect(profile.name).toBe('Profile 1');
    expect(profile.rows[0].values).toMatchObject({ 'Origin': 'Walk-in', 'Sampling date': '2026-12-12', 'Depth (cm)': '0-20', 'Latitude': '' });
    expect(profile.columns.find(col => col.key === 'EC').label).toBe('Electrical Conductivity (1:5) | method not set | dS/m');
    const { originOf } = require('../../services/resultProfileExport');
    expect(originOf({ metadata: JSON.stringify({ origin: 'NOT_IN_KOBO' }) })).toBe('Not in kobo');
    expect(fieldLocation({ metadata: 'not json' })).toEqual({ latitude: '', longitude: '', depth: '', depthCm: '', collectionDate: '' });
    expect(sheetSafe('A/B: very long analysis profile name [x]')).toBe('A B very long analysis profile');
});

describe('Data Results page', () => {
    const page = fs.readFileSync(path.resolve(__dirname, '../../../client/src/pages/DataResults.jsx'), 'utf8');
    const read = locale => JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../client/src/translations/${locale}.json`), 'utf8'));
    test('export asks the server for profiles; Excel has a sheet per profile and a Methods sheet; CSV needs one profile', () => {
        expect(page).toContain("format: 'profiles'");
        expect(page).toContain("XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(methodsTable), 'Methods')");
        expect(page).toContain("type === 'csv' && !profileFilter && profiles.length > 1");
    });
    test('the table shows one row per sample, with each analysis in its own column', () => {
        expect(page).toContain('setData(resultRowsBySample(res.data.data))');
        const helper = fs.readFileSync(path.resolve(__dirname, '../../../client/src/utils/resultRowsBySample.js'), 'utf8');
        // The client helper is an ES module; run its code as plain JavaScript here.
        const resultRowsBySample = new Function(helper.replace(/^export default .*$/m, '').replace('export function', 'function') + '\nreturn resultRowsBySample;')();
        const base = { sampleId: 'S1', labId: 'GHA01-26-0001426' };
        const rows = resultRowsBySample([
            { ...base, id: 'S1:a', SAND: 30 }, { ...base, id: 'S1:b', SILT: 40 },
            { ...base, id: 'S1:c', CLAY: 30, SPEC_MIR: { status: 'PENDING' } }, { ...base, id: 'S1:d', SPEC_MIR: 'Spectrum Uploaded' },
            { sampleId: 'S2', id: 'S2', SOC: { status: 'PENDING' } }
        ]);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({ id: 'S1', labId: 'GHA01-26-0001426', SAND: 30, SILT: 40, CLAY: 30, SPEC_MIR: 'Spectrum Uploaded' });
        expect(rows[1]).toMatchObject({ id: 'S2', SOC: { status: 'PENDING' } });
    });
    test('a status filter subsets the samples, in the table and in the downloads; a profile shows only its analyses', () => {
        const controller = fs.readFileSync(path.resolve(__dirname, '../../controllers/dataResultsController.js'), 'utf8');
        expect(controller).toContain('stageWhere ? { AND: [scopedWhere, stageWhere] } : scopedWhere');
        expect(controller).toContain('analysisCodes: columns.map(column => column.analysisCode)');
        expect(page).toContain('data-testid="data-results-status"');
        expect(page.match(/if \(statusFilter\) params\.status = statusFilter;/g)).toHaveLength(2);   // table and export
        expect(page).toContain('if (profileCodes && profileCodes.size) return profileCodes.has(key);');
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            expect(read(locale).dataResults).toEqual(expect.objectContaining({ statusFilter: expect.any(String), allStatuses: expect.any(String) }));
        }
    });
    test('result status: clear names in every language, grouped, with counts; the download keeps the code and adds the name', () => {
        const stage = require('../../services/sampleLifecycleStage');
        expect(stage.resultStage({ status: 'ACCEPTED', workItems: [] })).toBe('WAITING_TO_START');
        expect(stage.resultStage({ status: 'ACCEPTED', workItems: [{ status: 'IN_PROGRESS' }] })).toBe('IN_PREPARATION');
        expect(stage.resultStage({ status: 'SUBMITTED_FULL', workItems: [] })).toBe('SUBMITTED_FULL');
        expect(stage.resultStageWhere(['NOT_A_STATUS'])).toBeNull();
        expect(stage.resultStageWhere(['IN_PREPARATION', 'APPROVED']).OR).toEqual([stage.startedAcceptedWhere(), { status: { in: ['APPROVED'] } }]);
        expect(require('../../services/resultProfileExport').SAMPLE_COLUMNS).toEqual(expect.arrayContaining(['Status', 'Status description']));
        expect(page).toContain('<optgroup');
        // The Status cells and the sample column headers are written in the user's language.
        expect(page).toContain("? <span title={row.status}>{stageLabel(row.stage) || '-'}</span>");
        expect(page).toContain('{columnLabel(col)}');
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            for (const key of ['labId', 'originalId', 'project', 'stage', 'latitude', 'longitude', 'depth', 'depthCm', 'collectionDate'])
                expect(typeof read(locale).dataResults.columnLabels[key]).toBe('string');
        }
        expect(page).toContain('stageCounts[stage] ?? 0');
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const labels = read(locale).dataResults;
            for (const code of stage.RESULT_STAGES) expect(typeof labels.stages[code]).toBe('string');
            for (const group of ['noResults', 'inReview', 'final', 'sampleClosed']) expect(typeof labels.stageGroups[group]).toBe('string');
        }
    });
    test('project is a dropdown of existing projects; sample search is plain text; table shows field columns; analysis codes are real', () => {
        expect(page).toContain("axios.get('/api/projects')");
        expect(page).toContain('data-testid="data-results-project"');
        expect(page).not.toContain("projectCodePlaceholder");
        expect(page).not.toContain('datalist');
        expect(page).toContain("['country', 'receptionDate']");
        expect(page).toContain('value="P_OLSEN"');
        expect(page).toContain('value="PH_H2O"');
        expect(page).not.toMatch(/value="P_AVAIL"|value="PH"/);
    });
    test.each(['en', 'es', 'es-419', 'fr', 'pt'])('new texts exist in %s', locale => {
        const dict = read(locale).dataResults;
        for (const key of ['allProjects', 'profileFilter', 'allProfiles', 'searchSamplePlaceholder', 'csvNeedsProfile', 'exportEmpty']) {
            expect(typeof dict[key]).toBe('string');
        }
    });
});
