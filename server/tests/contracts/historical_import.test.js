const path = require('path');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { usersDb } = require('../../db');
const { ensureTestLab, generateToken } = require('../setup');
const { cleanupWorkflowFixtures, createSamplesFixture } = require('../helpers/workflowFixtures');
const { createResultsFixture } = require('../../services/resultWriteService');
const { mountUi } = require('../helpers/qcWorksheetUi');
const { localeTranslator } = require('../helpers/clientTranslation');
const historical = require('../../services/historicalImportService');

const LAB = 'LAB-HIST', OTHER = 'LAB-HIST-OTHER', P = 'HISTIMP';
const manager = { id: 'hist-manager', username: 'hist_manager', role: 'LAB_MANAGER', labId: LAB };
const technician = { id: 'hist-tech', username: 'hist_tech', role: 'LAB_TECHNICIAN', labId: LAB };
const post = (url, body, user = manager, status = 200) => request(app).post(url).set('Authorization', `Bearer ${generateToken(user)}`).send(body)
    .then(res => { if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`); return res.body; });
const get = (url, user = manager, status = 200) => request(app).get(url).set('Authorization', `Bearer ${generateToken(user)}`)
    .then(res => { if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`); return res.body; });
const samplesHere = () => prisma.sample.findMany({ where: { originalId: { startsWith: P } }, include: { results: true } });

const mapping = {
    checked: true, sampleIdColumn: 'Code', decimal: ',', sourceFile: 'old.csv',
    fieldColumns: { latitude: 'Lat', longitude: 'Lon', depthRange: 'Depth', collectionDate: 'Date' },
    columnMappings: [{ column: 'OC', analysisCode: 'HIST_OC', methodologyId: 'hist-oc-1', unitCode: 'pct_mass' }]
};
const row = (n, more = {}) => ({ Code: `${P}-${n}`, Lat: '5,61', Lon: '-0,19', Depth: '0-20', Date: '12/03/2015', OC: '1,25', __row: n + 1, ...more });

beforeAll(async () => {
    await ensureTestLab(LAB, 'Ghana');
    await ensureTestLab(OTHER, 'Ghana');
    for (const user of [manager, technician]) {
        await prisma.user.deleteMany({ where: { OR: [{ id: user.id }, { username: user.username }] } });
        await usersDb.create({ ...user, password: 'x', email: `${user.username}@example.com`, name: user.username, status: 'ACTIVE' });
    }
    for (const unit of [{ code: 'g/kg', display: 'g/kg', quantityKind: 'MASS_FRACTION', factorToBase: 1 }, { code: 'pct_mass', display: '% (mass)', quantityKind: 'MASS_FRACTION', factorToBase: 10 }]) {
        await prisma.unit.upsert({ where: { code: unit.code }, create: unit, update: {} });
    }
    await prisma.analysis.upsert({ where: { code: 'HIST_OC' }, create: { code: 'HIST_OC', name: 'Historical organic carbon', units: 'g/kg', unitCode: 'g/kg', status: 'active' }, update: {} });
    for (const id of ['hist-oc-1', 'hist-oc-2']) {
        await prisma.methodology.upsert({ where: { id }, create: { id, name: id, analysisCode: 'HIST_OC', isDefault: id === 'hist-oc-1' }, update: {} });
    }
});
const clean = async () => {
    const ids = (await samplesHere()).map(sample => sample.id);
    if (!ids.length) return;
    await prisma.result.deleteMany({ where: { sampleId: { in: ids } } });
    await cleanupWorkflowFixtures(prisma, 'sample', ids, { single: false });
};
afterAll(async () => {
    await clean();
    await prisma.methodology.deleteMany({ where: { analysisCode: 'HIST_OC' } });
    await prisma.analysis.deleteMany({ where: { code: 'HIST_OC' } });
    await prisma.user.deleteMany({ where: { id: { in: [manager.id, technician.id] } } });
});

describe('reading the file', () => {
    test.each([[',', 'a,b\n"x, ""y""",2'], [';', '\uFEFFa;b\r\n"x, ""y""";2\r\n'], ['\t', 'a\tb\n"x, ""y"""\t2']])('separator %j', (delimiter, text) => {
        expect(historical.readDelimited(text)).toEqual({ delimiter, headers: ['a', 'b'], rows: [{ a: 'x, "y"', b: '2' }] });
    });
    test('dates: exact, month or year; impossible ones are refused', () => {
        expect(['2015-03-12', '12/03/2015', '2015-3', '2015', '31/02/2015', '2999', 'x'].map(historical.parseDate)).toEqual(['2015-03-12', '2015-03-12', '2015-03', '2015', null, null, null]);
    });
    test('units convert only between the same kind of quantity', () => {
        const u = (code, quantityKind, factorToBase) => ({ code, quantityKind, factorToBase });
        expect(historical.unitFactor(u('pct_mass', 'MASS_FRACTION', 10), u('g/kg', 'MASS_FRACTION', 1))).toBe(10);
        expect(historical.unitFactor(u('%', 'RATIO', 10), u('g/kg', 'MASS_FRACTION', 1))).toBe(10);
        expect(historical.unitFactor(u('dS/m', 'CONDUCTIVITY', 1), u('g/kg', 'MASS_FRACTION', 1))).toBeNull();
        expect(historical.unitFactor(u('pH', 'DIMENSIONLESS', 1), u('index', 'DIMENSIONLESS', 1))).toBeNull();
    });
    test('the preview returns every row, finds the sample columns and leaves the method empty when there are several', async () => {
        const csvText = ['Sample_ID;Latitude;Longitude;Depth;Date;HIST_OC', ...Array.from({ length: 25 }, (_, i) => `${P}-${i};5,61;-0,19;0-20;2015;1,2`)].join('\n');
        const body = await post('/api/import/preview', { csvText });
        expect(body).toMatchObject({ delimiter: ';', decimal: ',', totalRows: 25, suggestions: { sampleIdColumn: 'Sample_ID',
            fields: { latitude: 'Latitude', longitude: 'Longitude', depthRange: 'Depth', collectionDate: 'Date' } } });
        expect(body.rows).toHaveLength(25);
        expect(body.previewRows).toHaveLength(10);
        expect(body.suggestions.columns.find(column => column.column === 'HIST_OC')).toEqual({ column: 'HIST_OC', analysisCode: 'HIST_OC', methodologyId: '', unitCode: '' });
        expect(body.analyses.find(analysis => analysis.code === 'HIST_OC').fileUnits.map(unit => unit.code)).toEqual(expect.arrayContaining(['g/kg', 'pct_mass']));
    });
    test('repeated column names are refused', async () => {
        expect(await post('/api/import/preview', { csvText: 'a,a\n1,2' }, manager, 422)).toMatchObject({ code: 'IMPORT_HEADER_REPEATED', columns: ['a'] });
    });
});

describe('checking and saving', () => {
    beforeEach(clean);
    const save = (rows, more = {}, user, status) => post('/api/import/execute', { ...mapping, importId: 'import-0001', rows, ...more }, user, status);

    test('the check writes nothing and says why each row is refused', async () => {
        await save([row(90)]);
        const body = await post('/api/import/execute', { ...mapping, dryRun: true, rows: [row(1), row(2), row(2, { __row: 9 }), row(90), row(3, { Lat: '95' }), row(4, { OC: 'abc' }),
            row(5, { Date: '40/40/2015' }), row(6, { OC: '' }), row(7, { Lon: '' }), row(8, { Depth: '20-10' }), row(10, { Code: '' })] });
        expect(body).toMatchObject({ readySamples: 1, readyResults: 1, readyRows: [2] });
        expect(body.rejected.map(item => item.errors.map(error => error.code).join())).toEqual(['DUPLICATE_IN_FILE', 'DUPLICATE_IN_FILE', 'ALREADY_IN_LIMS', 'COORDINATES_INVALID',
            'VALUE_UNREADABLE', 'DATE_UNREADABLE', 'NO_VALUES', 'COORDINATES_INCOMPLETE', 'DEPTH_INVALID', 'ID_REQUIRED']);
        expect(await samplesHere()).toHaveLength(1);
    });

    test('saves the sample data and the result in the unit of the analysis, and keeps what the file said', async () => {
        expect(await save([row(1), row(2, { OC: '<0,125' })])).toMatchObject({ importedSamples: 2, importedResults: 2, rejected: [] });
        const [first, second] = (await samplesHere()).sort((a, b) => a.originalId.localeCompare(b.originalId));
        expect(first).toMatchObject({ assignedLab: LAB, status: 'APPROVED', latitude: 5.61, longitude: -0.19, depthTopCm: 0, depthBottomCm: 20, approvedAt: null });
        expect(JSON.parse(first.metadata)).toMatchObject({ origin: 'HISTORICAL', collectionDate: '2015-03-12' });
        expect(JSON.parse(first.receptionData)).toMatchObject({ isLegacy: true, importId: 'import-0001', sourceFile: 'old.csv', recorded: [{ value: '1,25', unit: 'pct_mass' }] });
        expect(first.results).toEqual([expect.objectContaining({ param: 'HIST_OC', numericValue: 12.5, unit: 'g/kg', provenance: 'IMPORTED', methodologyId: 'hist-oc-1' })]);
        expect(second.results[0]).toMatchObject({ censoring: 'BELOW_LOQ' });
        expect(second.results[0].value).toMatch(/^<\s*1\.25/);
        expect(await prisma.auditLog.count({ where: { action: 'IMPORT_LEGACY_DATA', entityId: 'import-0001', labId: LAB } })).toBeGreaterThan(0);
    });

    test('the same part sent twice is not repeated; another import never touches an existing sample', async () => {
        await save([row(1)]);
        expect(await save([row(1), row(2)])).toMatchObject({ importedSamples: 1, alreadySaved: 1, alreadySavedResults: 1, rejected: [] });
        const again = await save([row(1, { OC: '9' })], { importId: 'import-0002' });
        expect(again).toMatchObject({ importedSamples: 0, rejected: [{ errors: [{ code: 'ALREADY_IN_LIMS' }] }] });
        expect((await samplesHere()).flatMap(sample => sample.results)).toHaveLength(2);
    });

    test('refuses a wrong unit, a method of another analysis, too many rows, another laboratory and a user without permission', async () => {
        const with_ = change => ({ columnMappings: [{ ...mapping.columnMappings[0], ...change }] });
        expect(await save([row(1)], with_({ unitCode: 'pH' }), manager, 422)).toMatchObject({ code: 'IMPORT_UNIT_MISMATCH', column: 'OC' });
        expect(await save([row(1)], with_({ methodologyId: 'nope' }), manager, 422)).toMatchObject({ code: 'IMPORT_METHOD_UNAVAILABLE' });
        expect(await save([row(1)], { fieldColumns: { siteName: 'OC' } }, manager, 422)).toMatchObject({ code: 'IMPORT_COLUMN_TWICE' });
        expect(await save(Array.from({ length: 201 }, (_, i) => row(i)), {}, manager, 413)).toMatchObject({ code: 'IMPORT_TOO_MANY_ROWS' });
        await save([row(1)], { labId: OTHER }, manager, 403);
        await save([row(1)], {}, technician, 403);
        expect(await samplesHere()).toHaveLength(0);
    });

    test('a project that takes its samples from Kobo is refused; one that accepts files is used', async () => {
        const base = { name: 'Historical', status: 'ACTIVE' };
        await prisma.project.deleteMany({ where: { code: { in: ['HISTKOBO', 'HISTOPEN'] } } });
        await prisma.project.create({ data: { ...base, id: 'hist-kobo', code: 'HISTKOBO', templateId: 'SOILFER_V1', assignedLabIds: JSON.stringify([LAB]) } });
        await prisma.project.create({ data: { ...base, id: 'hist-open', code: 'HISTOPEN', templateId: 'GENERIC', assignedLabIds: JSON.stringify([LAB]) } });
        expect(await save([row(1)], { projectCode: 'HISTKOBO' }, manager, 422)).toMatchObject({ code: 'IMPORT_PROJECT_CLOSED' });
        await save([row(1)], { projectCode: 'HISTOPEN' });
        expect((await samplesHere())[0]).toMatchObject({ projectCode: 'HISTOPEN' });
        await clean();
        await prisma.project.deleteMany({ where: { code: { in: ['HISTKOBO', 'HISTOPEN'] } } });
    });

    test('Data Results and its downloads show the values as historical', async () => {
        await save([row(1)]);
        const page = await get('/api/data-results?origin=HISTORICAL');
        const mine = page.data.find(item => item.originalId === `${P}-1`);
        expect(mine).toMatchObject({ historical: true, HIST_OC: 12.5 });
        expect(page).toMatchObject({ totalSamples: expect.any(Number), shownSamples: expect.any(Number) });
        expect((await get('/api/data-results?origin=LIMS')).data.some(item => item.originalId === `${P}-1`)).toBe(false);
        const profiles = (await get('/api/data-results?format=profiles&origin=HISTORICAL')).profiles;
        const values = profiles.flatMap(profile => profile.rows).map(item => item.values).find(item => Object.values(item).includes(`${P}-1`));
        expect(values).toMatchObject({ Origin: 'Historical', 'Status description': 'HISTORICAL', 'Results accepted': '', 'Sampling date': '2015-03-12', Latitude: 5.61 });
        expect(Object.values(values)).toContain(12.5);
    });
});

test('a chemistry download with too many samples is refused before any sample is loaded', async () => {
    const count = jest.spyOn(prisma.sample, 'count').mockResolvedValue(41000), load = jest.spyOn(prisma.sample, 'findMany');
    try {
        expect(await get('/api/data-results?format=profiles', manager, 413)).toMatchObject({ code: 'TOO_MANY_SAMPLES', count: 41000, limit: 5000 });
        expect(load).not.toHaveBeenCalled();
    } finally { count.mockRestore(); load.mockRestore(); }
});

const exported = (body, status = 200) => post('/api/exports/data', { type: 'WET_CHEM', ...body }, manager, status);

test('the export of the Reports page has the same limit, checked before any sample is loaded', async () => {
    const count = jest.spyOn(prisma.sample, 'count').mockResolvedValue(5001), load = jest.spyOn(prisma.sample, 'findMany');
    try {
        for (const type of ['WET_CHEM', 'SPECTRAL']) expect(await exported({ type }, 413)).toMatchObject({ code: 'TOO_MANY_SAMPLES', count: 5001, limit: 5000 });
        expect(load).not.toHaveBeenCalled();
    } finally { count.mockRestore(); load.mockRestore(); }
});

test('the export reads the samples in pieces and holds every one with its imported value', async () => {
    const lab = await prisma.lab.findUnique({ where: { id: LAB } }), ids = Array.from({ length: 620 }, (_, i) => `${P}-PIECE-${i}`);
    const load = jest.spyOn(prisma.sample, 'findMany');
    try {
        await createSamplesFixture(prisma, { data: ids.map(id => ({ id, originalId: id, projectCode: 'HISTPIECE', country: lab.country, assignedLab: LAB, status: 'APPROVED' })) });
        await createResultsFixture(prisma, { data: ids.map((id, i) => ({ id: `${id}-R`, sampleId: id, param: 'HIST_OC', value: String(i + 1), numericValue: i + 1, unit: '%',
            provenance: 'IMPORTED', isCurrent: true })) });
        load.mockClear();
        const { data, meta } = await exported({ viewFilters: { projects: { HISTPIECE: true } } });
        expect(meta.recordCount).toBe(620);
        expect(new Set(data.map(row => row['Sample ID'])).size).toBe(620);
        expect(data.every(row => row.HIST_OC !== undefined && row.hist_oc_flag === 'IMPORTED')).toBe(true);
        // The plain lists have no limit, but are read in pieces too.
        for (const type of ['LIST', 'REGISTER']) expect((await exported({ type, viewFilters: { projects: { HISTPIECE: true } } })).data).toHaveLength(620);
        const queries = load.mock.calls.map(([query]) => query);
        expect(queries.filter(query => !query.where.id?.in).every(query => Object.keys(query.select).join() === 'id')).toBe(true);
        for (const query of queries.filter(query => query.where.id?.in)) expect(query.where.id.in.length).toBeLessThanOrEqual(500);
    } finally {
        load.mockRestore();
        await prisma.result.deleteMany({ where: { sampleId: { in: ids } } });
        await cleanupWorkflowFixtures(prisma, 'sample', ids);
    }
});

describe('the page', () => {
    test('the side menu shows it only to the roles that may import', () => {
        const esbuild = require('../../../client/node_modules/esbuild'), module = { exports: {} };
        new Function('module', 'exports', esbuild.buildSync({ entryPoints: [path.resolve(__dirname, '../../../client/src/navigationConfig.js')], format: 'cjs', write: false }).outputFiles[0].text)(module, module.exports);
        const shown = role => module.exports.buildNavItems({ role, labId: LAB }).some(item => item.path === '/admin/legacy-import');
        const { ROLES, hasPermission } = require('../../config/roles');
        const roles = [...new Set([...Object.values(ROLES || {}).filter(role => typeof role === 'string'), 'SUPER_ADMIN', 'MASTER_USER', 'PROJECT_MANAGER', 'LAB_MANAGER', 'SAMPLE_RECEPTION', 'LAB_TECHNICIAN', 'AUDIT_USER', 'VIEWER'])];
        for (const role of roles) expect({ role, shown: shown(role) }).toEqual({ role, shown: hasPermission({ role }, 'RECEIVE_SAMPLE') });
    });

    const preview = { headers: ['Code', 'OC', 'Notes'], decimal: '.', totalRows: 120, previewRows: [{ Code: 'A1', OC: '1.2', Notes: 'x' }],
        rows: Array.from({ length: 120 }, (_, i) => ({ Code: `A${i}`, OC: '1.2', Notes: 'x' })),
        analyses: [{ code: 'HIST_OC', name: 'Organic carbon', unitCode: 'g/kg', fileUnits: [{ code: 'g/kg', display: 'g/kg' }, { code: 'pct_mass', display: '%' }] }],
        methods: [{ id: 'm1', name: 'M1', analysisCode: 'HIST_OC' }, { id: 'm2', name: 'M2', analysisCode: 'HIST_OC' }],
        suggestions: { sampleIdColumn: 'Code', fields: {}, columns: [{ column: 'Code' }, { column: 'OC', analysisCode: 'HIST_OC', methodologyId: '', unitCode: '' }, { column: 'Notes', analysisCode: '', methodologyId: '', unitCode: '' }] } };
    async function open(locale, execute) {
        const t = localeTranslator(locale), calls = [];
        const axios = { get: jest.fn(async url => ({ data: url === '/api/labs' ? [{ id: LAB, code: 'H', name: 'Lab' }] : [] })),
            post: jest.fn(async (url, body) => { if (url.endsWith('preview')) return { data: preview }; calls.push(body); return { data: await execute(body, calls.length) }; }) };
        const view = mountUi('pages/admin/LegacyImport.jsx', {}, { user: manager, translate: t, axios,
            modules: { 'react-router-dom': { Link: () => null }, '../../context/LanguageContext': { useLanguage: () => ({ t }) } } });
        await view.render();
        const act = async (id, value) => { const { onChange, onClick } = view.find(id).props; await (onChange ? onChange({ target: { value } }) : onClick()); await view.render(); };
        view.all().find(node => node.type === 'textarea').props.onChange({ target: { value: 'x' } });
        await view.render();
        await act('historical-read');
        return { t, view, act, calls };
    }
    const saved = body => (body.dryRun ? { readySamples: 119, readyResults: 119, readyRows: body.rows.slice(1).map(item => item.__row),
        rejected: [{ row: 2, originalId: 'A0', errors: [{ code: 'ALREADY_IN_LIMS', value: 'A0' }] }], warnings: [] }
        : { importedSamples: body.rows.length, importedResults: body.rows.length, alreadySaved: 0, alreadySavedResults: 0, rejected: [] });

    test('asks for method and unit, ignores the other columns, and saves every accepted row in parts', async () => {
        const { t, view, act, calls } = await open('es', saved);
        expect(view.find('historical-check').props.disabled).toBe(true);
        expect(view.find('historical-missing')).toBeTruthy();
        await act('historical-method-OC', 'm2');
        await act('historical-unit-OC', 'pct_mass');
        await act('historical-check');
        expect(calls[0]).toMatchObject({ checked: true, dryRun: true, columnMappings: [{ column: 'OC', analysisCode: 'HIST_OC', methodologyId: 'm2', unitCode: 'pct_mass' }] });
        expect(calls[0].rows).toHaveLength(120);
        expect(view.text()).toContain(t('legacyImport.reasons.ALREADY_IN_LIMS'));
        await act('historical-save');
        expect(calls.slice(1).map(body => body.rows.length)).toEqual([50, 50, 19]);
        expect(view.text()).toContain(t('legacyImport.done', { samples: 119, results: 119 }));
        view.unmount();
    });

    test('after a failure, saving again sends the same import; a change asks for a new check', async () => {
        let fail = true;
        const { t, view, act, calls } = await open('fr', body => {
            if (!body.dryRun && body.rows[0].__row > 50 && fail) { fail = false; throw Object.assign(new Error('net'), { response: { data: { code: 'IMPORT_PROJECT_CLOSED' } } }); }
            return saved(body);
        });
        await act('historical-method-OC', 'm1');
        await act('historical-unit-OC', 'g/kg');
        await act('historical-check');
        await act('historical-save');
        expect(view.text()).toContain(t('legacyImport.errors.IMPORT_PROJECT_CLOSED'));
        await act('historical-save');
        expect(new Set(calls.slice(1).map(body => body.importId)).size).toBe(1);
        expect(view.find('historical-done')).toBeTruthy();
        view.unmount();
    });

    test('changing a column after the check removes the check', async () => {
        const { view, act } = await open('en', saved);
        await act('historical-method-OC', 'm1');
        await act('historical-unit-OC', 'g/kg');
        await act('historical-check');
        expect(view.find('historical-save')).toBeTruthy();
        await act('historical-unit-OC', 'pct_mass');
        expect(view.find('historical-save')).toBeFalsy();
        view.unmount();
    });

    test('the five languages have the same texts', () => {
        const flat = (value, prefix = '') => Object.entries(value).flatMap(([key, text]) => (typeof text === 'object' ? flat(text, `${prefix}${key}.`) : [`${prefix}${key}`])).sort();
        const texts = locale => require(path.resolve(__dirname, `../../../client/src/translations/${locale}.json`));
        for (const locale of ['es', 'es-419', 'fr', 'pt']) {
            expect(flat(texts(locale).legacyImport)).toEqual(flat(texts('en').legacyImport));
            expect(texts(locale).dataResults.stages.HISTORICAL).toEqual(expect.any(String));
            for (const key of ['historical', 'historicalHelp', 'originFilter', 'allOrigins', 'originLims', 'limited', 'tooManySamples']) expect(texts(locale).dataResults[key]).toEqual(expect.any(String));
        }
    });
});
