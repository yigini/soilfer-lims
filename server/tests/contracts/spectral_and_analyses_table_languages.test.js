// The spectral library and the analyses table of a sample follow the selected language.
const fs = require('node:fs');
const path = require('node:path');
const { mountUi } = require('../helpers/qcWorksheetUi');
const { localeTranslator } = require('../helpers/clientTranslation');
const locales = ['en', 'es', 'es-419', 'fr', 'pt'];
const client = path.resolve(__dirname, '../../../client/src');
const packs = Object.fromEntries(locales.map(locale => [locale, require(`../../../client/src/translations/${locale}.json`)]));
const flat = (value, prefix = '') => Object.entries(value).flatMap(([key, text]) =>
    typeof text === 'string' ? [[prefix + key, text]] : flat(text, `${prefix}${key}.`));
const states = ['NOT_ASSIGNED', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'SUBMITTED', 'ACCEPTED', 'WAIVED', 'REPEAT_REQUIRED',
    'REANALYSIS_REQUIRED', 'ON_HOLD', 'CANCELLED', 'AWAITING_VERIFICATION'];

test('every text exists in the five languages with the same values', () => {
    const values = text => [...new Set([...text.matchAll(/\{(\w+)/g)].map(match => match[1]).filter(name => /^[a-z]/.test(name)))].sort();
    for (const group of ['spectralLibrary', 'workItemsTable']) {
        const english = Object.fromEntries(flat(packs.en[group]));
        for (const locale of locales) {
            const texts = Object.fromEntries(flat(packs[locale][group]));
            expect(Object.keys(texts)).toEqual(Object.keys(english));
            for (const key of ['count', 'total', 'sample', 'name', 'method', 'reason', 'source', 'page', 'analysis', 'modality'])
                for (const id of Object.keys(english)) expect([id, key, values(texts[id]).includes(key)]).toEqual([id, key, values(english[id]).includes(key)]);
        }
        const used = ['pages/SpectralLibrary.jsx', 'pages/SampleDetail.jsx', 'components/sample/WorkItemsTable.jsx', 'utils/workItemEvidence.js']
            .flatMap(file => [...fs.readFileSync(path.join(client, file), 'utf8').matchAll(new RegExp(`'${group}\\.([\\w.]+)'`, 'g'))].map(match => match[1]));
        expect(used.filter(key => !(key in english))).toEqual([]);
    }
});

test.each(locales)('%s: the analyses table shows its headers and states in the selected language', async locale => {
    const t = localeTranslator(locale);
    const items = [
        { id: 'a-dry', analysis: 'DRYING', category: 'Operational Gates', status: 'ASSIGNED' },
        { id: 'a-prep', analysis: 'PREPARATION', category: 'Operational Gates', status: 'ASSIGNED' },
        { id: 'a-spec', analysis: 'SPEC_VIS_NIR', category: 'Spectrometry & Radiometrics', status: 'ASSIGNED' },
        ...states.map((status, i) => ({ id: `a-${i}`, analysis: 'CLAY', category: 'Physical & Hydraulic Properties', status }))
    ].map(item => ({ ...item, sampleId: 'sample-one', assignedTo: 'tech1' }));
    const view = mountUi('components/sample/WorkItemsTable.jsx', { workItems: items, sampleId: 'sample-one', isGateOpen: false, loading: false },
        { user: { username: 'tech1', role: 'LAB_TECHNICIAN' }, translate: t });
    await view.render();
    const text = view.text(), table = key => t(`workItemsTable.${key}`);
    for (const key of ['colAnalysis', 'colMethod', 'colAssigned', 'colStatus', 'colResult', 'colUpdated', 'category.gates', 'locked', 'showingMine',
        'requiresDrying', 'prepPending', 'pendingGate', 'pendingSpectra', 'pendingResult', 'inWorkbench', 'state.NOT_ASSIGNED', 'state.REPEAT_REQUIRED',
        'state.CANCELLED', 'state.AWAITING_VERIFICATION']) expect(text).toContain(table(key));
    for (const status of ['ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'SUBMITTED', 'ACCEPTED', 'WAIVED', 'REANALYSIS_REQUIRED', 'ON_HOLD'])
        expect(text).toContain(t(`status.${status}`));
    // Names that come from the analysis catalogue stay as they are.
    expect(text).toContain('Physical & Hydraulic Properties');
    if (locale !== 'en') expect(text).not.toMatch(/Assigned|Pending|Status|Updated|Locked|Showing|Gates|Requires|TASK|Derived/);
    view.unmount();
});

test.each(locales)('%s: the spectral library shows its filters, headers and states in the selected language', async locale => {
    const t = localeTranslator(locale), library = (key, params) => t(`spectralLibrary.${key}`, params);
    const scans = ['PENDING', 'VALIDATED', 'APPROVED', 'REJECTED'].map((status, i) => ({ id: `scan-${i}`, sampleId: `sample-${i}`, labId: `LAB-${i}`,
        workItemId: `work-${i}`, modality: 'NIR', status, qcStatus: ['FAIL', 'PASS', 'WARN', 'PASS'][i], timestamp: '2026-12-21T10:00:00Z', metadata: {} }));
    const view = mountUi('pages/SpectralLibrary.jsx', {}, { user: { username: 'manager', role: 'LAB_MANAGER' }, translate: t,
        responses: { '/api/spectral': scans, '/api/spectral/stats': { total: 4, nir: 4, mir: 0, pending: 1, validated: 1, approved: 1, rejected: 1 } } });
    await view.render();
    await view.render();
    const text = view.text();
    for (const key of ['mirScans', 'pending', 'approved', 'allModalities', 'allStates', 'colLabId', 'colModality', 'colQc', 'colState', 'colDate', 'perPage',
        'reviewNow', 'state.PENDING', 'state.VALIDATED', 'state.APPROVED', 'state.REJECTED', 'qc.PASS', 'qc.WARN', 'qc.FAIL']) expect(text).toContain(library(key));
    expect(text).toContain(library('awaitingYou', { count: 1 }));
    expect(text).toContain(library('pageOf', { page: 1, total: 1 }));
    expect(text).toContain('LAB-1');
    if (locale !== 'en') expect(text).not.toMatch(/Pending|Awaiting|Approved|Rejected|Workflow|Status|Showing|Per page|Previous|Review Now|PASS|FAIL/);
    view.unmount();
});
