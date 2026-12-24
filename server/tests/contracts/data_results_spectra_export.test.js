// Data Results: approved spectra can be downloaded with the chemistry of their samples.
const crypto = require('crypto');
const path = require('path');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { usersDb } = require('../../db');
const { ensureTestLab, generateToken } = require('../setup');
const { gateRecords } = require('../helpers/preparationRecords');
const { setFixtureQcRequirement } = require('../helpers/qcPolicyFixture');
const { createSampleFixture, createSamplesFixture, createWorkItemFixture, cleanupWorkflowFixtures } = require('../helpers/workflowFixtures');
const { mountUi } = require('../helpers/qcWorksheetUi');
const { localeTranslator } = require('../helpers/clientTranslation');
const esbuild = require('../../../client/node_modules/esbuild');
const XLSX = require('../../../client/node_modules/xlsx');
const { spectrumOf } = require('../../services/spectralResultExport');
const client = path.resolve(__dirname, '../../../client/src');
const load = file => {
    const module = { exports: {} };
    new Function('module', 'exports', esbuild.buildSync({ entryPoints: [path.join(client, file)], format: 'cjs', write: false }).outputFiles[0].text)(module, module.exports);
    return module.exports;
};
const tables = load('utils/spectraTables.js');
const plain = value => JSON.parse(JSON.stringify(value));

describe('spectra with chemistry in Data Results', () => {
    const suffix = crypto.randomUUID().slice(0, 8), labId = `LAB-SPECEXP-${suffix}`, otherLab = `${labId}-B`;
    let manager, technician, technicianName, otherManager, both, waiting, chemistryOnly;
    const wavelengths = Array.from({ length: 60 }, (_, i) => 400 + i);
    async function call(method, url, token, body, status = 200) {
        const response = await request(app)[method](`/api${url}`).set('Authorization', `Bearer ${token}`).send(body);
        if (response.status !== status) throw new Error(`${method} ${url}: ${response.status} ${JSON.stringify(response.body)}`);
        return response.body;
    }
    const get = (query, token = manager, status = 200) => call('get', `/data-results${query}`, token, undefined, status);
    const items = (sampleId, analysis) => prisma.workItem.findFirst({ where: { sampleId, analysis } });
    async function sampleWith(requiredAnalyses, value) {
        const pass = { status: 'PASS' };
        const { id } = await call('post', '/reception/intake', manager, { originalId: `SPECEXP-${crypto.randomUUID()}`, labId, requiredAnalyses, isWalkIn: true,
            checklist: { items: { container: pass, label: pass, quantity: pass, condition: pass, coc: pass } } });
        await call('put', `/samples/${id}/phase`, manager, { phase: 'DRYING', status: 'DONE', checklist: [true, true, true], records: gateRecords('DRYING') });
        await call('put', `/samples/${id}/phase`, manager, { phase: 'PREPARATION', status: 'DONE', checklist: [true, true, true] });
        const work = await prisma.workItem.findMany({ where: { sampleId: id, analysis: { in: requiredAnalyses } } });
        await call('post', '/work/assign', manager, { workItemIds: work.map(item => item.id), assignee: technicianName });
        if (value) {
            const item = await items(id, 'PH_H2O');
            await call('post', '/workbench/batch-save', technician, { draft: false, entries: [{ workItemId: item.id, value }] });
            const { submission } = await call('post', '/submissions', technician, { sampleId: id, type: requiredAnalyses.length > 1 ? 'PARTIAL' : 'FULL', workItemIds: [item.id] }, 201);
            await call('post', `/submissions/${submission.id}/review`, manager, { decisions: [{ workItemId: item.id, decision: 'ACCEPT' }] });
        }
        return prisma.sample.findUnique({ where: { id } });
    }
    beforeAll(async () => {
        await ensureTestLab(labId, 'GTM');
        await ensureTestLab(otherLab, 'GTM');
        const user = (name, role, lab = labId) => usersDb.create({ username: `${name}-spec-${suffix}`, role, labId: lab, countries: ['GTM'] });
        const tech = user('tech', 'LAB_TECHNICIAN');
        manager = generateToken(user('manager', 'LAB_MANAGER'));
        otherManager = generateToken(user('other', 'LAB_MANAGER', otherLab));
        technician = generateToken(tech);
        technicianName = tech.username;
        await setFixtureQcRequirement(prisma, manager, labId);
        both = await sampleWith(['PH_H2O', 'SPEC_VIS_NIR'], '6.2');
        waiting = await sampleWith(['SPEC_VIS_NIR']);
        chemistryOnly = await sampleWith(['PH_H2O'], '7.1');
        const scans = [both, waiting].map((sample, row) => ({ labId: sample.labId, wavelengths, values: wavelengths.map((_, i) => 0.2 + row / 10 + i / 1000),
            filename: 'table.csv', modality: 'NIR', quantity: 'ABSORBANCE' }));
        const csv = [['unique_id', ...wavelengths].join(','), ...scans.map(row => [row.labId, ...row.values].join(','))].join('\n');
        const uploaded = await request(app).post('/api/spectral/batch').set('Authorization', `Bearer ${technician}`)
            .attach('files', Buffer.from(csv), 'table.csv').field('scans', JSON.stringify(scans)).expect(200);
        expect(uploaded.body.results).toMatchObject({ success: 2, errors: [] });
        const scan = await prisma.spectralData.findFirst({ where: { sampleId: both.id } });
        await call('post', `/spectral/${scan.id}/review`, manager, { action: 'APPROVE' });
    });

    test('"Spectral only" lists the samples that have a spectrum, and the counts follow', async () => {
        const ids = body => [...new Set(body.data.map(row => row.sampleId))].sort();
        expect(ids(await get('?analysisType=SPECTRAL'))).toEqual([both.id, waiting.id].sort());
        expect(ids(await get(''))).toEqual([both.id, waiting.id, chemistryOnly.id].sort());
        const { stageCounts } = await get('?analysisType=SPECTRAL');
        expect(Object.values(stageCounts).reduce((sum, count) => sum + count, 0)).toBe(2);
    });

    test('a sample in analysis with accepted results is not shown as "no results yet"', async () => {
        // This is the state of an approved sample reopened by an order amendment.
        const make = async (status, analysis = 'PH_H2O') => {
            const id = `SPECEXP-${crypto.randomUUID()}`;
            await createSampleFixture(prisma, { data: { id, originalId: id, labId: id, assignedLab: otherLab, status: 'PROCESSING', receptionDate: new Date(), dryingStatus: 'DONE', preparationStatus: 'DONE' } });
            await createWorkItemFixture(prisma, { data: { id: `WI-${id}`, sampleId: id, analysis, status, assignedLab: otherLab } });
            return id;
        };
        const accepted = await make('ACCEPTED'), started = await make('IN_PROGRESS'), gate = await make('ACCEPTED', 'DRYING');
        const expected = { PARTLY_ACCEPTED: [accepted], PROCESSING: [started, gate].sort() };
        const { stageCounts } = await get('', otherManager);
        for (const [stage, ids] of Object.entries(expected)) {
            const { data } = await get(`?status=${stage}`, otherManager);
            expect([...new Set(data.map(row => row.sampleId))].sort()).toEqual(ids);
            expect(data.every(row => row.stage === stage)).toBe(true);
            expect(stageCounts[stage]).toBe(ids.length);
        }
    });

    test('the status conditions read the work items through their index by sample', async () => {
        const { startedAcceptedWhere, partlyAcceptedWhere } = require('../../services/sampleLifecycleStage');
        // The index only holds original work items, so the condition must ask for them.
        for (const where of [startedAcceptedWhere(), partlyAcceptedWhere()]) expect(where.workItems.some.duplicateOf).toBeNull();
    });

    test('the download has the approved spectrum with its chemistry, and nothing that is not approved', async () => {
        const body = await get('?format=spectra');
        expect(body.unreadable).toEqual([]);
        expect(body.groups).toHaveLength(1);
        const [group] = body.groups;
        expect(group).toMatchObject({ name: 'NIR absorbance', quantity: 'ABSORBANCE', axisUnit: 'WAVELENGTH_NM', axis: wavelengths });
        expect(group.rows).toHaveLength(1);
        expect(group.rows[0].sample).toMatchObject({ 'Lab ID': both.labId, 'Status': both.status, 'Status description': both.status });
        expect(group.rows[0].spectrum).toEqual(wavelengths.map((_, i) => 0.2 + i / 1000));
        const [header, line, ...more] = tables.spectraCsv(body, group).split('\r\n');
        expect(more).toEqual([]);
        const parsed = XLSX.utils.sheet_to_json(XLSX.read([header, line].join('\n'), { type: 'string', raw: true }).Sheets.Sheet1, { raw: false })[0];
        expect(parsed).toMatchObject({ 'Lab ID': both.labId, 'Y axis (measured quantity)': 'Absorbance', 'X axis': 'Wavelength (nm)', '400': '0.2', '459': '0.259' });
        const ph = Object.keys(parsed).find(key => /pH/.test(key) && key.includes('|'));
        expect(Number(parsed[ph])).toBeCloseTo(6.2);

        // The page filters apply; another laboratory gets nothing.
        expect((await get(`?format=spectra&search=${both.labId}`)).groups).toHaveLength(1);
        for (const query of ['&status=APPROVED', `&search=${waiting.labId}`, '&profile=none']) expect((await get(`?format=spectra${query}`)).groups).toEqual([]);
        expect((await get('?format=spectra', otherManager)).groups).toEqual([]);
    });

    test('absorbance and reflectance are never mixed: each row names its own quantity, and the page shows no unit', async () => {
        const first = await prisma.spectralData.findFirst({ where: { sampleId: both.id } });
        const extra = ['REFLECTANCE', 'UNVERIFIED'].map((quantity, i) => ({ ...first, workItemId: null, id: `quantity-${i}-${suffix}`, quantity,
            timestamp: new Date(new Date(first.timestamp).getTime() + 1000 * (i + 1)) }));
        await prisma.spectralData.createMany({ data: extra });
        try {
            const body = await get('?format=spectra');
            expect(body.groups.map(group => group.name)).toEqual(['NIR absorbance', 'NIR reflectance', 'NIR unverified']);
            // The same table goes to the CSV and to the sheet of the Excel file.
            const named = body.groups.map(group => [tables.spectraTable(body, group), XLSX.utils.sheet_to_json(XLSX.read(tables.spectraCsv(body, group), { type: 'string' }).Sheets.Sheet1, { header: 1 })]
                .map(([header, ...rows]) => rows.map(row => row[header.indexOf('Y axis (measured quantity)')])));
            expect(plain(named)).toEqual([['Absorbance'], ['Reflectance'], ['Not stated in the source file']].map(rows => [rows, rows]));
            const column = (await get('?analysisType=SPECTRAL')).columns.find(col => col.key === 'SPEC_VIS_NIR');
            expect(column.unit).toBeNull();
            expect(column.label).toBe(column.shortLabel);
            expect(column.label).not.toMatch(/reflectance|absorbance/i);
            const ph = (await get('')).columns.find(col => col.key === 'PH_H2O');
            expect(ph.label).toBe(ph.unit ? `${ph.shortLabel} (${ph.unit})` : ph.shortLabel);
        } finally { await prisma.spectralData.deleteMany({ where: { id: { in: extra.map(row => row.id) } } }); }
    });

    test('different axes stay in separate tables; too many or unreadable spectra are reported', async () => {
        const first = await prisma.spectralData.findFirst({ where: { sampleId: both.id } });
        let later = 0;
        const copy = (id, data) => prisma.spectralData.create({ data: { ...first, workItemId: null, id: `${id}-${suffix}`,
            timestamp: new Date(new Date(first.timestamp).getTime() + 1000 * ++later), ...data } });
        await copy('reversed', { wavelengths: JSON.stringify([...wavelengths].reverse()), values: JSON.stringify([...JSON.parse(first.values)].reverse()) });
        await copy('other-axis', { wavelengths: JSON.stringify(wavelengths.map(point => point + 0.5)) });
        await copy('broken', { wavelengths: '[400,401]' });
        await copy('control', { scanType: 'CONTROL' });
        await copy('old', { isCurrent: false });
        const body = await get('?format=spectra');
        expect(body.groups.map(group => [group.name, group.rows.length])).toEqual([['NIR absorbance', 2], ['NIR absorbance (2)', 1]]);
        expect(body.groups[0].rows[1].spectrum).toEqual(body.groups[0].rows[0].spectrum);
        expect(body.unreadable).toEqual([both.labId]);
        expect(await get('?format=spectra&limit=2', manager, 413)).toMatchObject({ code: 'TOO_MANY_SPECTRA', count: 4, limit: 2 });
    });

    test('too many spectra are refused before any sample, work item or spectrum is loaded', async () => {
        const reads = [];
        const spies = ['sample', 'spectralData'].map(model => {
            const original = prisma[model].findMany;
            return jest.spyOn(prisma[model], 'findMany').mockImplementation(args => { reads.push(args); return original.call(prisma[model], args); });
        });
        const values = jest.spyOn(require('../../services/reportedValueSelectionService'), 'readReportedSelection');
        try {
            await get('?format=spectra&limit=2', manager, 413);
        } finally { spies.forEach(spy => spy.mockRestore()); }
        expect(reads.length).toBeGreaterThan(0);
        for (const args of reads) {
            expect(args.include).toBeUndefined();
            expect(Object.keys(args.select).every(key => ['id', 'sampleId', 'labId'].includes(key))).toBe(true);
        }
        expect(values).not.toHaveBeenCalled();
        values.mockRestore();
    });

    test('with too many spectra, a profile filter still gives the ones of that profile', async () => {
        const { profiles } = await get('');
        const profile = encodeURIComponent(profiles.find(row => row.analysisCodes.includes('PH_H2O')).id);
        const other = await prisma.spectralData.findFirst({ where: { sampleId: waiting.id } });
        const extra = Array.from({ length: 3 }, (_, i) => ({ ...other, workItemId: null, status: 'APPROVED', id: `extra-${i}-${suffix}` }));
        await prisma.spectralData.createMany({ data: extra });
        const count = body => body.groups.reduce((sum, group) => sum + group.rows.length, 0) + body.unreadable.length;
        await get('?format=spectra&limit=4', manager, 413);
        expect(count(await get(`?format=spectra&limit=4&profile=${profile}`))).toBe(4);
        expect(await get(`?format=spectra&limit=3&profile=${profile}`, manager, 413)).toMatchObject({ code: 'TOO_MANY_SPECTRA', count: '3+' });
        await prisma.spectralData.deleteMany({ where: { id: { in: extra.map(row => row.id) } } });
    });

    test('more samples with spectra than one list may hold: every query stays within the limit', async () => {
        const lab = `${labId}-MANY`, total = 2100, name = `many-spec-${suffix}`;
        await ensureTestLab(lab, 'GTM');
        const many = generateToken(usersDb.create({ username: name, role: 'LAB_MANAGER', labId: lab, countries: ['GTM'] }));
        const now = Date.now(), ids = Array.from({ length: total }, (_, i) => `${lab}-${i}`);
        const pieces = Array.from({ length: Math.ceil(total / 300) }, (_, i) => ids.slice(i * 300, (i + 1) * 300));
        for (const piece of pieces) {
            await createSamplesFixture(prisma, { data: piece.map(id => ({ id, originalId: id, labId: id, assignedLab: lab, status: 'PROCESSING',
                receptionDate: new Date(now + Number(id.slice(lab.length + 1))) })) });
        }
        await prisma.spectralData.createMany({ data: ids.map(id => ({ id: `P-${id}`, sampleId: id, labId: lab, modality: 'NIR', filename: 'x.csv',
            timestamp: new Date(now), status: 'APPROVED' })) });
        const lists = [], longest = value => (Array.isArray(value) ? Math.max(value.length, ...value.map(longest), 0)
            : value && typeof value === 'object' && !(value instanceof Date) ? Math.max(0, ...Object.values(value).map(longest)) : 0);
        const spies = [['sample', 'findMany'], ['sample', 'count'], ['sample', 'groupBy'], ['spectralData', 'findMany']].map(([model, method]) => {
            const original = prisma[model][method];
            return jest.spyOn(prisma[model], method).mockImplementation(args => { lists.push(longest(args.where)); return original.call(prisma[model], args); });
        });
        try {
            const body = await get('?analysisType=SPECTRAL&status=PROCESSING', many);
            expect(body.stageCounts.PROCESSING).toBe(total);
            expect(body.data).toHaveLength(500);
            expect(body.data[0].sampleId).toBe(`${lab}-${total - 1}`);   // the newest first
            expect(await get('?format=spectra', many, 413)).toMatchObject({ code: 'TOO_MANY_SPECTRA', count: total, limit: 2000 });
            expect(Math.max(...lists)).toBeLessThanOrEqual(2000);
        } finally {
            spies.forEach(spy => spy.mockRestore());
            await prisma.spectralData.deleteMany({ where: { labId: lab } });
            for (const piece of pieces) await cleanupWorkflowFixtures(prisma, 'sample', piece);
        }
    }, 60000);
});

test('each value stays on its own wavelength', () => {
    expect(spectrumOf({ wavelengths: '[4000,600,2000]', values: '[1,2,3]' })).toEqual({ axis: [600, 2000, 4000], values: [2, 3, 1] });
    for (const scan of [{ wavelengths: null, values: null }, { wavelengths: '[1,2]', values: '[1]' }, { wavelengths: '["a"]', values: '[1]' }]) expect(spectrumOf(scan)).toBeNull();
});

describe('the page', () => {
    const chemistry = { sampleColumns: ['Lab ID', 'Status description'], profiles: [{ id: 'p', name: 'Basic', sheetName: 'Basic', sampleCount: 1,
        columns: [{ key: 'PH', label: 'pH | m | u', analysisCode: 'PH', analysisName: 'pH' }], rows: [{ values: { 'Lab ID': 'L1', 'Status description': 'APPROVED', PH: 6 } }] }] };
    const axis = Array.from({ length: 2151 }, (_, i) => 350 + i);
    const spectra = { sampleColumns: ['Lab ID', 'Status description'], scanColumns: ['Modality'], unreadable: [], groups: [{ name: 'NIR absorbance', axis,
        chemistryColumns: [{ key: 'k', label: 'pH, water' }], rows: [{ sample: { 'Lab ID': 'L1', 'Status description': 'APPROVED' }, scan: { Modality: 'NIR' }, chemistry: { k: 6 }, spectrum: axis.map(point => point / 10000) }] }] };
    async function page(locale, refuse) {
        const t = localeTranslator(locale), written = [], shown = [];
        const get = jest.fn(async (url, { params } = {}) => {
            if (params?.format === 'spectra') {
                if (refuse) throw Object.assign(new Error('413'), { response: { data: refuse } });
                return { data: plain(spectra) };
            }
            return { data: params?.format ? plain(chemistry) : url === '/api/projects' ? [] : { data: [], columns: [], profiles: [], stageCounts: {} } };
        });
        const view = mountUi('pages/DataResults.jsx', {}, { user: { username: 'daniel', role: 'LAB_MANAGER' }, translate: t, axios: { get }, modules: {
            xlsx: { ...XLSX, writeFile: book => written.push(XLSX.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }))) },
            '../utils/spectraTables': tables, '../utils/resultRowsBySample': load('utils/resultRowsBySample.js'),
            '../context/DialogContext': { useDialog: () => ({ showDialog: options => shown.push(options) }) }
        } });
        await view.render();
        const button = label => view.all().find(node => node.type === 'button' && JSON.stringify(node.props.children).includes(JSON.stringify(label)));
        return { t, view, get, written, shown, button };
    }

    test('Excel has the chemistry sheets, one sheet with every wavelength, and the methods', async () => {
        const { t, written, shown, button, view } = await page('es');
        await button(t('dataResults.exportExcel')).props.onClick();
        expect(shown).toEqual([]);
        expect(written[0].SheetNames).toEqual(['Basic', 'NIR absorbance', 'Methods']);
        const [header, row] = XLSX.utils.sheet_to_json(written[0].Sheets['NIR absorbance'], { header: 1 });
        expect(header).toEqual(['Lab ID', 'Status description', 'Modality', ...axis]);
        expect(row.slice(0, 4)).toEqual(['L1', t('dataResults.stages.APPROVED'), 'NIR', 0.035]);
        view.unmount();
    });

    test('too many spectra for Excel: the chemistry is saved and the user is told', async () => {
        const { t, written, shown, button, view } = await page('es', { code: 'TOO_MANY_SPECTRA', count: 900, limit: 400, error: 'x' });
        await button(t('dataResults.exportExcel')).props.onClick();
        expect(written[0].SheetNames).toEqual(['Basic', 'Methods']);
        expect(shown).toHaveLength(1);
        expect(shown[0]).toMatchObject({ title: t('dataResults.spectraLeftOutTitle'), message: expect.stringContaining('900') });
        view.unmount();
    });

    test('the CSV has chemistry and spectrum in one row, and quotes a comma', () => {
        const [header, row] = tables.spectraCsv(spectra, spectra.groups[0]).split('\r\n');
        expect(header.startsWith('Lab ID,Status description,Modality,"pH, water",350,351')).toBe(true);
        expect(row.startsWith('L1,APPROVED,NIR,6,0.035,0.0351')).toBe(true);
    });

    test.each(['en', 'es', 'es-419', 'fr', 'pt'])('%s has the new texts', locale => {
        const texts = require(`../../../client/src/translations/${locale}.json`).dataResults;
        for (const key of ['exportSpectra', 'exportSpectraHelp', 'noApprovedSpectra', 'tooManySpectra', 'spectraLeftOutTitle', 'unreadableTitle', 'unreadableSpectra']) expect(texts[key]).toEqual(expect.any(String));
        expect(texts.stages.PARTLY_ACCEPTED).toEqual(expect.any(String));
        expect(texts.stageGroups.incomplete).toEqual(expect.any(String));
        expect(localeTranslator(locale)('dataResults.tooManySpectra', { count: 900, limit: 400 })).toMatch(/900.*400/);
    });
});
