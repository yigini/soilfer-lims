// #478 (Luis, 27 Nov 2026): accreditation per lab and method, FAO and USDA texture
// class, uncertainty column, §7.8 fields, opinions apart, client language, blocking rules.
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { classifyTexture } = require('../../services/textureClass');
const { executedMethods } = require('../../services/reportContentEvidence');
const { freezeCertificatePresentation } = require('../../services/certificatePresentation');
const extrasService = require('../../services/certificateExtras');
const registry = require('../../config/policyRegistry');
const { reportPresentationFixture, renderReportHtml, reportPdfTexts } = require('../helpers/reportPresentationFixture');
const locale = code => require('../../locales/' + code + '.json').resultReports;

const pct = (sand, silt, clay, unit = '%') => ({ SAND: { value: sand, unit }, SILT: { value: silt, unit }, CLAY: { value: clay, unit } });

describe('texture class (USDA and FAO 2006)', () => {
    test.each([
        [92, 5, 3, 'S', 'S'], [82, 12, 6, 'LS', 'LS'], [65, 25, 10, 'SL', 'SL'], [40, 40, 20, 'L', 'L'], [20, 65, 15, 'SiL', 'SiL'],
        [5, 88, 7, 'Si', 'Si'], [60, 15, 25, 'SCL', 'SCL'], [33, 34, 33, 'CL', 'CL'], [10, 55, 35, 'SiCL', 'SiCL'], [52, 6, 42, 'SC', 'SC'],
        [5, 47, 48, 'SiC', 'SiC'], [30, 20, 50, 'C', 'C'], [15, 15, 70, 'C', 'HC']
    ])('%s/%s/%s sand/silt/clay is USDA %s and FAO %s', (sand, silt, clay, usda, fao) => {
        const result = classifyTexture(pct(sand, silt, clay), 2);
        expect(result).toMatchObject({ state: 'CLASSIFIED', rescaled: false, usda: { code: usda }, fao: { code: fao } });
    });
    test('a sum inside the lab tolerance is scaled to 100 %, outside it no class is given', () => {
        expect(classifyTexture(pct(39.5, 39.5, 20), 2)).toMatchObject({ state: 'CLASSIFIED', rescaled: true, sumPct: 99, usda: { code: 'L' } });
        expect(classifyTexture(pct(39.5, 39.5, 20), 0.5)).toEqual({ state: 'SUM_OUT_OF_RANGE', sumPct: 99, tolerancePct: 0.5 });
        expect(classifyTexture(pct(50, 30, 30), 2).state).toBe('SUM_OUT_OF_RANGE');
    });
    test('g/kg is read as tenths of a percent; unknown units and gaps never fall back to Loam', () => {
        expect(classifyTexture(pct(400, 400, 200, 'g/kg'), 2)).toMatchObject({ usda: { code: 'L' } });
        expect(classifyTexture(pct(40, 40, 20, 'mg/kg'), 2)).toEqual({ state: 'INCOMPLETE' });
        expect(classifyTexture({ SAND: { value: 40, unit: '%' }, SILT: { value: 40, unit: '%' } }, 2)).toEqual({ state: 'INCOMPLETE' });
    });
});

test('a result recorded without a batch takes the method row of the same, untouched version', () => {
    const source = { param: 'PH', methodologyId: 'm1', attemptId: 'a1' }, done = '2026-11-10T10:00:00Z';
    const methods = [{ id: 'm1', version: 2, name: 'pH in water 1:2.5', standard: 'ISO 10390', updatedAt: new Date('2026-11-01T00:00:00Z') }];
    const attempt = revision => [{ id: 'a1', executedMethodRevision: revision, createdAt: new Date(done) }];
    expect(executedMethods([source], attempt('2'), [], methods)).toEqual([{ param: 'PH', methodologyId: 'm1',
        methodVersion: '2', method: 'pH in water 1:2.5', standard: 'ISO 10390', reference: null }]);
    // Another version, no version, or a row changed after the work is never named.
    expect(executedMethods([source], attempt('1'), [], methods)[0].method).toBeNull();
    expect(executedMethods([source], attempt(null), [], methods)[0].method).toBeNull();
    expect(executedMethods([source], attempt('2'), [], [])[0].method).toBeNull();
    expect(executedMethods([source], attempt('2'), [], [{ ...methods[0], updatedAt: new Date('2026-11-11T00:00:00Z') }])[0].method).toBeNull();
});

test('every new setting is per lab, off or empty by default, and missing methods block by default', () => {
    for (const preset of registry.PRESETS) expect(Object.fromEntries(['report.labAccredited', 'report.accreditationReference', 'report.methodAccredited',
        'report.accreditationMarkOnMixedReports', 'report.methodUncertainty', 'report.missingMethod', 'report.samplingByLab']
        .map(key => [key, registry.definition(key).presets[preset]]))).toEqual({ 'report.labAccredited': false, 'report.accreditationReference': null,
        'report.methodAccredited': false, 'report.accreditationMarkOnMixedReports': false, 'report.methodUncertainty': null,
        'report.missingMethod': 'BLOCK', 'report.samplingByLab': false });
    expect(registry.definition('report.methodAccredited').scope).toBe('LAB+METHOD');
    expect(registry.definition('report.methodUncertainty').scope).toBe('LAB+METHOD');
    expect(registry.valid('report.accreditationReference', 'TUNAC 1-0123')).toBe(true);
    expect(registry.valid('report.accreditationReference', '   ')).toBe(false);
    expect(registry.valid('report.accreditationReference', 'x'.repeat(201))).toBe(false);
});

describe('certificate language: client first, then the lab', () => {
    const db = ({ project, lab, global }) => ({ project: { findUnique: async () => project }, lab: { findFirst: async () => lab },
        systemSetting: { findUnique: async () => global } });
    test.each([
        [{ project: { policyConfig: JSON.stringify({ report: { language: 'pt' } }) }, lab: { branding: '{"defaultLanguage":"fr"}' } }, 'pt'],
        [{ project: { policyConfig: '{}' }, lab: { branding: '{"defaultLanguage":"fr"}' } }, 'fr'],
        [{ project: null, lab: { branding: '{"defaultLanguage":"xx"}' }, global: { branding: '{"defaultLanguage":"es-419"}' } }, 'es-419'],
        [{ project: null, lab: null, global: null }, 'en']
    ])('%# resolves to %s', async (rows, expected) => {
        expect(await extrasService.reportLocale(db(rows), { projectCode: 'P', assignedLab: 'L' })).toBe(expected);
    });
    test('the project setting is validated and can go back to the lab default', () => {
        const set = extrasService.withReportLanguage('{"sample":{"layerDepths":{}}}', 'fr');
        expect(JSON.parse(set)).toEqual({ sample: { layerDepths: {} }, report: { language: 'fr' } });
        expect(JSON.parse(extrasService.withReportLanguage(set, null))).toEqual({ sample: { layerDepths: {} } });
        expect(() => extrasService.withReportLanguage(set, 'de')).toThrow(expect.objectContaining({ code: 'PROJECT_REPORT_LANGUAGE_INVALID' }));
    });
});

function fixture(code = 'en', accreditation = {}) {
    const content = reportPresentationFixture(code, false);
    const items = content.resultGroups[0].items;
    items.push({ param: 'PH', name: 'pH (water)', value: '6.4', unit: '', basis: 'AIR_DRY', method: 'pH in water', methodVersion: 1,
        executedMethods: [{ param: 'PH', method: 'pH in water', methodVersion: 1 }], flags: [],
        uncertainty: { state: 'EXPANDED', mode: 'EXPANDED_ABSOLUTE', value: 0.2, coverageFactor: 2, relativePct: null }, decimalPlaces: 1,
        interpretation: { rating: 'LOW', label: 'Slightly acid', advisory: 'Consider liming.' } });
    for (const item of items) item.accredited = accreditation.all ? true : item.param === 'PH';
    content.sample.reportEvidence = { receiptDate: '2026-11-10T08:00:00.000Z', analysisStart: '2026-11-12T08:00:00.000Z', analysisEnd: '2026-11-14T08:00:00.000Z',
        intakeNonconformities: ['Bag arrived torn'] };
    content.certificateExtras = { version: 1, missingMethod: 'BLOCK',
        accreditation: { claim: accreditation.claim ?? true, state: accreditation.state ?? 'MIXED_CONFIRMED', reference: 'TUNAC 1-0123' },
        texture: classifyTexture(pct(60, 25, 15), 2), sampling: { byLab: false, date: '2026-11-01', depthTopCm: 0, depthBottomCm: 20 } };
    return content;
}

test.each(['en', 'fr', 'pt', 'es', 'es-419'])('a %s certificate shows the extras in the viewer and the PDF, in the report language', async code => {
    const labels = locale(code), text = labels.certificate, content = fixture(code);
    const p = freezeCertificatePresentation(content);
    expect(p).toMatchObject({ version: 2, showUncertainty: true, blocking: [], deviations: ['Bag arrived torn'],
        accreditation: { claim: true, reference: 'TUNAC 1-0123' }, measurementsHeading: text.measurementsAccredited,
        dates: { receipt: '2026-11-10', analysisText: '2026-11-12 – 2026-11-14' }, sampling: { byLab: false, dateText: '2026-11-01', depthText: '0–20 cm' },
        opinion: [{ param: 'PH', label: 'Slightly acid', advice: 'Consider liming.' }] });
    expect(content.resultGroups[0].items.map(item => item.accreditationMark)).toEqual(['*', '*', '*', '']);
    const html = renderReportHtml(content), pdf = (await reportPdfTexts(content)).join('\n');
    for (const output of [html, pdf]) {
        for (const phrase of [text.accreditationStatement.replace('{{reference}}', 'TUNAC 1-0123'), text.notAccreditedLegend,
            `${text.textureUsda}: ${labels.textureClasses.SL}`, `${text.textureFao}: ${labels.textureClasses.SL}`, text.samplingClientSupplied,
            text.opinionHeading, 'Bag arrived torn', '2026-11-12 – 2026-11-14', '± 0.2']) expect(output).toContain(phrase);
        // Opinions stay out of the results: no per-row interpretation line.
        expect(output).not.toContain(`${labels.interpretation}:`);
        expect(output).not.toMatch(/FOOD AND AGRICULTURE ORGANIZATION|FAO SoilFER Programme|General Intake/);
    }
    expect(html).toContain(text.accreditationBadge);
    expect(html).toContain(text.uncertainty);
    if (code !== 'en') expect(html).not.toContain('Client Information');
});

test('no uncertainty value, no column; no claim, no mark, heading or statement', async () => {
    const content = fixture('en', { claim: false, state: 'MIXED_NOT_CONFIRMED' });
    content.resultGroups[0].items.at(-1).uncertainty = { state: 'NOT_STATED' };
    const p = freezeCertificatePresentation(content), text = locale('en').certificate;
    expect(p.showUncertainty).toBe(false);
    expect(p.accreditation).toEqual({ state: 'MIXED_NOT_CONFIRMED', claim: false });
    expect(p.warnings.map(row => row.code)).toContain('REPORT_ACCREDITATION_MARK_LEFT_OUT');
    expect(content.resultGroups[0].items.every(item => item.accreditationMark === '')).toBe(true);
    const html = renderReportHtml(content), pdfTexts = await reportPdfTexts(content), pdf = pdfTexts.join('\n');
    for (const output of [html, pdf]) expect(output).not.toMatch(/ISO\/IEC 17025|TUNAC/);
    expect(html).not.toContain(text.uncertainty);
    expect(pdfTexts).not.toContain(locale('en').expandedUncertainty);
    expect(html).toContain(text.measurements);
});

test('an all-accredited certificate shows the mark with no asterisks; a missing reference makes no claim', () => {
    const all = fixture('en', { all: true, state: 'ALL_ACCREDITED' });
    const p = freezeCertificatePresentation(all);
    expect(p.accreditation.legend).toBeNull();
    expect(all.resultGroups[0].items.every(item => item.accreditationMark === '')).toBe(true);
    const missing = fixture('en', { claim: false, state: 'REFERENCE_MISSING' });
    expect(freezeCertificatePresentation(missing).warnings.map(row => row.code)).toContain('REPORT_ACCREDITATION_REFERENCE_MISSING');
});

test('texture out of the lab tolerance says why, and the PDF drops the old render-time texture box', async () => {
    const content = fixture('fr');
    content.certificateExtras.texture = classifyTexture(pct(50, 30, 30), 2);
    const p = freezeCertificatePresentation(content);
    expect(p.texture.note).toBe(locale('fr').certificate.textureSumOutOfRange.replace('{{sum}}', '110').replace('{{tolerance}}', '2'));
    const pdf = (await reportPdfTexts(content)).join('\n');
    expect(pdf).toContain(p.texture.note);
    expect(pdf).not.toMatch(/SOIL METROLOGY|USDA Soil Texture Class/);
});

test('generation with an accredited lab and method freezes the claim; a recorded method version names the method', async () => {
    const { qcGateFixture } = require('../helpers/qcGateFixture');
    const { createSampleFixture, createWorkItemFixture } = require('../helpers/workflowFixtures');
    const { appendReportedSelection } = require('../../services/reportedValueSelectionService');
    const { withQcRunHttp } = require('../helpers/qcRunHttpHarness');
    const f = await qcGateFixture({ status: 'ACCEPTED', criteria: { blankPerBatch: 0, lrmPerBatch: 0, duplicateEvery: 0, crmEveryNBatches: 0, ccvEvery: 0 } });
    try {
        const at = new Date('2026-11-17T12:00:00Z');
        await f.db.user.update({ where: { username: f.actor.username }, data: { name: 'Owned Full Issuer' } });
        const project = await f.db.project.create({ data: { id: randomUUID(), code: 'P478-' + randomUUID().slice(0, 8), name: 'Client project', status: 'ACTIVE',
            client: 'Owned client', policyConfig: JSON.stringify({ report: { language: 'fr' } }) } });
        const sample = await createSampleFixture(f.db, { data: { id: randomUUID(), originalId: randomUUID(), assignedLab: f.labId, projectCode: project.code,
            status: 'APPROVED', approvedBy: f.actor.username, approvedAt: at, dryingStatus: 'DONE', preparationStatus: 'DONE', receptionDate: at } });
        const item = await createWorkItemFixture(f.db, { data: { id: randomUUID(), sampleId: sample.id, labId: f.labId, analysis: f.analysisCode,
            methodologyId: f.method.id, status: 'ACCEPTED', result: '7', history: '[]' } });
        await f.db.sampleOrderRevision.create({ data: { id: randomUUID(), sampleId: sample.id, version: 1, status: 'ACTIVE',
            reason: 'Owned certificate extras fixture', lines: { create: { id: randomUUID(), analysis: f.analysisCode, workItemId: null, isRequired: true, status: 'ACTIVE' } } } });
        // The attempt keeps only the executed method version, as a result recorded outside a batch does.
        const result = await f.result(item);
        const method = await f.db.methodology.findUnique({ where: { id: f.method.id } });
        expect((await f.db.workAttempt.findUnique({ where: { id: result.attemptId } })).executedMethodRevision).toBe(String(method.version));
        await f.db.$transaction(tx => appendReportedSelection(tx, item, f.actor));
        await f.db.auditLog.create({ data: { id: randomUUID(), entity: 'SAMPLE', entityId: sample.id, sampleId: sample.id, action: 'SAMPLE_APPROVED',
            performedBy: f.actor.username, timestamp: at, after: JSON.stringify({ approval: { username: f.actor.username, name: 'Owned Reviewer',
                role: f.actor.role, approvedAt: at.toISOString() } }) } });
        await f.setPolicy([{ key: 'report.labAccredited', value: true }, { key: 'report.accreditationReference', value: 'TUNAC 1-0123' },
            { key: 'report.methodAccredited', value: true, analysisCode: f.analysisCode, methodologyId: f.method.id }]);
        await withQcRunHttp(f.db, f.actor, async (app, token) => {
            const issued = await request(app).post('/api/reports/generate/' + sample.id).set('Authorization', 'Bearer ' + token).send({});
            expect(issued.status).toBe(200);
            expect(issued.body.warnings.map(row => row.code)).not.toContain('REPORT_METHOD_NOT_RECORDED');
            const content = JSON.parse((await f.db.report.findUnique({ where: { id: issued.body.id } })).content);
            expect(content.meta.locale).toBe('fr');
            expect(content.certificateExtras.accreditation).toMatchObject({ state: 'ALL_ACCREDITED', claim: true, accredited: [f.analysisCode] });
            expect(content.presentation).toMatchObject({ version: 2, locale: 'fr', accreditation: { claim: true, reference: 'TUNAC 1-0123' } });
            expect(content.resultGroups[0].items[0].certificateMethodText).toBe(method.name);
            const pdf = (await reportPdfTexts(content)).join('\n');
            expect(pdf).toContain(locale('fr').certificate.accreditationStatement.replace('{{reference}}', 'TUNAC 1-0123'));
            expect(pdf).toContain(locale('fr').certificate.certificateTitle);
        }, { reports: true });
    } finally { await f.close(); }
});
