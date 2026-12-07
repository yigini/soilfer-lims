// Newton's display reports: #552 collection date missing from the label, #554 district and
// area shown under the wrong place names, #555 metadata editor opening blank, #567 analysis
// code search, #568 review cards calling configured work an "Unconfigured parameter".
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { ensureTestLab, getAuthToken } = require('../setup');
const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');

const LAB = 'LAB-NEWTON-DISPLAY';
const as = token => ({ Authorization: `Bearer ${token}` });
const esbuild = require('../../../client/node_modules/esbuild');
const clientFile = file => path.resolve(__dirname, '../../../client/src', file);
// Load a client module; relative imports are loaded the same way, anything else is stubbed.
function clientModule(file, cache = {}) {
    if (cache[file]) return cache[file].exports;
    const module = { exports: {} };
    cache[file] = module;
    const code = esbuild.transformSync(fs.readFileSync(file, 'utf8'), { loader: file.endsWith('.jsx') ? 'jsx' : 'js', format: 'cjs' }).code;
    vm.runInNewContext(code, { module, exports: module.exports, console, require: mod => {
        if (mod.startsWith('.') && /utils\/(fieldMetadataFields|analysisSearch)$/.test(mod)) return clientModule(path.resolve(path.dirname(file), mod + '.js'), cache);
        if (mod === 'react') return { useState: v => [v, () => {}], useEffect() {}, useRef: v => ({ current: v }), useMemo: f => f(), useCallback: f => f, createElement() {} };
        return new Proxy({}, { get: () => () => null });
    } });
    return module.exports;
}
const fields = clientModule(clientFile('utils/fieldMetadataFields.js'));
const checklist = { items: { container: { status: 'PASS' }, label: { status: 'PASS' }, quantity: { status: 'PASS' },
    condition: { status: 'PASS' }, coc: { status: 'PASS' } } };

describe('Newton: display (#552 #554 #555 #567 #568)', () => {
    let token, sampleId;
    beforeAll(async () => {
        await ensureTestLab(LAB, 'NWD');
        token = await getAuthToken('LAB_MANAGER', LAB, ['NWD']);
        // A text-only walk-in, entered the way Newton entered it.
        const response = await request(app).post('/api/reception/intake').set(as(token)).send({
            originalId: `NWD-${crypto.randomUUID().slice(0, 8)}`, receivedBy: jwt.decode(token).username, labId: LAB,
            requiredAnalyses: ['PH_H2O'], isWalkIn: true, checklist, receivedMass: 500,
            submitterDetails: { name: 'Newton', organization: 'QA Org', phone: '+000' },
            samplingDetails: { date: '2026-12-03', district: 'QA Test District', areaVillage: 'QA Test Area', siteName: 'QA Farm',
                landmark: 'Big tree', captureMethod: 'TEXT_ONLY', depthType: '0-20', purpose: 'Research', isComposite: false } });
        expect(response.status).toBeLessThan(300);
        sampleId = response.body.sample?.id || response.body.sampleId || response.body.id;
        expect(sampleId).toBeTruthy();
    });
    afterAll(async () => { await prisma.$disconnect(); });

    const detail = async () => {
        const body = (await request(app).get(`/api/samples/${sampleId}/detail`).set(as(token))).body;
        return body.sample || body;
    };

    test('#552: the label shows the saved collection date', async () => {
        const source = fs.readFileSync(clientFile('components/common/LabelPrintDialog.jsx'), 'utf8');
        const helpers = { exports: {} };
        vm.runInNewContext(source.slice(source.indexOf('const parseJsonSafely'), source.indexOf('export const StandardLabelCard'))
            .replace(/export const (\w+)\s*=/g, 'const $1 = exports.$1 ='), { console, exports: helpers.exports, ...fields });
        expect(helpers.exports.resolveCollectionDate(await detail())).toBe('2026-12-03');
        // Stored as an entry ({ value, source }) or only in the reception record.
        expect(helpers.exports.resolveCollectionDate({ fieldMetadata: JSON.stringify({ collectionDate: { value: '2026-12-04', source: 'MANUAL_EDIT' } }) })).toBe('2026-12-04');
        expect(helpers.exports.resolveCollectionDate({ receptionData: JSON.stringify({ samplingDetails: { date: '2026-12-05' } }) })).toBe('2026-12-05');
    });

    test('#554: district and area keep the meaning they were entered with', async () => {
        const meta = fields.parseFieldMetadata((await detail()).fieldMetadata);
        expect(fields.fieldEntry(meta, 'district')).toMatchObject({ key: 'district', value: 'QA Test District' });
        expect(fields.fieldEntry(meta, 'areaVillage')).toMatchObject({ key: 'areaVillage', value: 'QA Test Area' });
        const card = fs.readFileSync(clientFile('components/sample/FieldMetadataCard.jsx'), 'utf8');
        expect(card).toMatch(/district\.key === 'admin1' \? 'Region' : 'District \/ County'/);
        expect(card).toMatch(/areaVillage\.key === 'admin2' \? 'District' : 'Area \/ Village'/);
        expect(card).not.toMatch(/label="Region" value=\{admin1/);
        // Imported admin levels still read as admin levels.
        expect(fields.fieldEntry({ admin1: { value: 'North' } }, 'district')).toMatchObject({ key: 'admin1', value: 'North' });
    });

    test('#555: the editor opens with the stored values and writes edits where the card reads them', async () => {
        const sample = await detail();
        const meta = fields.parseFieldMetadata(sample.fieldMetadata);
        expect(fields.fieldValue(meta, 'organization')).toBe('QA Org');
        expect(fields.fieldValue(meta, 'collectionDate')).toBe('2026-12-03');
        expect(fields.fieldValue(meta, 'depthType')).toBe('0-20');
        expect(fields.fieldValue(meta, 'samplingPurpose')).toBe('Research');
        expect(fields.compositeAnswer(sample, meta)).toBe('false');
        expect(fields.compositeAnswer({ fieldMetadata: { profileReference: { relation: 'COMPOSITE' } } })).toBe('true');
        expect(fields.fieldValue(meta, 'captureMethod')).toBe('TEXT_ONLY');
        expect(fields.fieldValue(meta, 'siteName')).toBe('QA Farm');
        expect(fields.fieldValue(meta, 'landmark')).toBe('Big tree');

        const editor = clientModule(clientFile('components/sample/MetadataEditorModal.jsx'));
        const original = { district: 'QA Test District', samplingPurpose: 'Research', isComposite: 'false' };
        const edits = editor.editedMetadata(meta, { ...original, district: 'New District', isComposite: 'true' }, original);
        expect(edits).toEqual({ district: 'New District', admin1: 'New District', isComposite: true });
        // The edit lands on the key the Field Data card reads first.
        const after = { ...meta, ...Object.fromEntries(Object.entries(edits).map(([key, value]) => [key, { value, source: 'MANUAL_EDIT' }])) };
        expect(fields.fieldEntry(after, 'district')).toMatchObject({ value: 'New District', source: 'MANUAL_EDIT' });

        const source = fs.readFileSync(clientFile('components/sample/MetadataEditorModal.jsx'), 'utf8');
        expect(source).toMatch(/captureMethod=\{formData\.captureMethod/);
        expect(source).toMatch(/district=\{formData\.district\}/);
        expect(source).toMatch(/areaVillage=\{formData\.areaVillage\}/);
    });

    test('#567: an analysis is found by its code or its name', () => {
        const { analysisMatches } = clientModule(clientFile('utils/analysisSearch.js'));
        const ph = { code: 'PH_H2O', name: 'Soil pH' };
        for (const query of ['PH_H2O', ' ph_h2o ', 'PH H2O', 'h2o', 'pH', 'soil ph']) expect(analysisMatches(ph, query, 'Soil pH (Water)')).toBe(true);
        for (const query of ['', '   ', 'nitrogen']) expect(analysisMatches(ph, query, 'Soil pH (Water)')).toBe(false);
        const reception = fs.readFileSync(clientFile('pages/Reception.jsx'), 'utf8');
        expect(reception).toMatch(/analysisMatches\(a, searchAnalysis/);
        expect(reception).not.toMatch(/a\.name\.toLowerCase\(\)\.includes\(searchAnalysis/);
    });

    test('#568: review cards name the analyses submitted, not the submission type', async () => {
        const manager = jwt.decode(token).username;
        const sid = `nwd-${crypto.randomUUID()}`, subId = `SUB-NWD-${crypto.randomUUID()}`;
        await createSampleFixture(prisma, { data: { id: sid, originalId: sid, labId: sid, assignedLab: LAB, status: 'PROCESSING' } });
        await prisma.submission.create({ data: { id: subId, sampleId: sid, assignedLab: LAB, labId: LAB, type: 'FULL', status: 'PENDING_REVIEW',
            submittedBy: manager, workItemCount: 2 } });
        for (const analysis of ['PH_H2O', 'EC']) {
            await createWorkItemFixture(prisma, { data: { id: `WI-NWD-${crypto.randomUUID()}`, sampleId: sid, analysis, status: 'SUBMITTED', assignedLab: LAB, submissionId: subId } });
        }
        const listed = (await request(app).get('/api/submissions').query({ status: 'PENDING_REVIEW', sampleId: sid }).set(as(token))).body;
        const row = listed.find(sub => sub.id === subId);
        expect(row.analyses.sort()).toEqual(['EC', 'PH_H2O']);

        const queue = fs.readFileSync(clientFile('pages/ManagerQueue.jsx'), 'utf8');
        expect(queue).toMatch(/types: \[\.\.\.\(sub\.analyses \|\| \[\]\)\]/);
        expect(queue).not.toMatch(/types: \[sub\.type\]/);
        expect(queue).not.toMatch(/groups\[sId\]\.types\.push\(sub\.type\)/);
    });
});
