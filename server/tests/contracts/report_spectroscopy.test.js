// A certificate used to leave accepted spectra out without saying so: only reported values were printed.
const { freezeCertificatePresentation } = require('../../services/certificatePresentation');
const { assemble, markRevision } = require('../../services/reportSpectroscopy');
const { reportPresentationFixture, renderReportHtml, reportPdfTexts } = require('../helpers/reportPresentationFixture');
const labelsOf = locale => require(`../../locales/${locale}.json`).resultReports;
const row = overrides => ({ analysisId: 'SPEC_VIS_NIR', name: 'Vis-NIR spectroscopy', method: 'Diffuse reflectance', standard: 'SOP-02',
    quantities: ['ABSORBANCE'], instruments: ['Bruker Alpha'], recordedFrom: '2026-12-21T08:42:46.964Z', recordedTo: '2026-12-21T08:42:46.964Z', spectrumIds: ['S1'], ...overrides });

test.each(['en', 'es', 'es-419', 'fr', 'pt'])('the page and the PDF state the spectra in %s', async locale => {
    const labels = labelsOf(locale), text = labels.certificate, content = { ...reportPresentationFixture(locale, false), spectroscopy: [row()] };
    freezeCertificatePresentation(content);
    const html = renderReportHtml(content), pdf = (await reportPdfTexts(content)).join('\n');
    for (const output of [html, pdf]) {
        for (const phrase of [text.spectroscopyHeading, 'Vis-NIR spectroscopy', 'Diffuse reflectance · SOP-02', text.spectroscopyQuantities.ABSORBANCE,
            'Bruker Alpha', text.spectroscopyRecordedOn, '2026-12-21', text.spectroscopyNote]) expect(output).toContain(phrase);
        expect(output).not.toContain(text.notAccreditedLegend);
    }
    expect(Object.keys(text.spectroscopyQuantities)).toEqual(Object.keys(labelsOf('en').certificate.spectroscopyQuantities));
});

test('in the PDF the note stays on the page of the spectra, wherever the section falls', async () => {
    const PDFDocument = require('pdfkit'), addPage = PDFDocument.prototype.addPage;
    const breaks = new Set();
    for (let extra = 0; extra < 14; extra++) {
        const content = { ...reportPresentationFixture('en', false), spectroscopy: [row()] };
        const items = content.resultGroups[0].items;
        for (let i = 0; i < extra; i++) items.push({ ...items[0], param: `P${i}`, name: `Parameter ${i}` });
        freezeCertificatePresentation(content);
        const marks = [];
        PDFDocument.prototype.addPage = function (...args) { marks.push(this); return addPage.apply(this, args); };
        const text = PDFDocument.prototype.text, page = {};
        PDFDocument.prototype.text = function (value, ...args) { page[value] ??= marks.length; return text.call(this, value, ...args); };
        try { await require('../../services/pdfGenerator').generateReportPdfBuffer(content); }
        finally { PDFDocument.prototype.addPage = addPage; PDFDocument.prototype.text = text; }
        const { heading, rows, note } = content.presentation.spectroscopy;
        expect([page[heading], page[rows[0].name]]).toEqual([page[note], page[note]]);
        breaks.add(page[note]);
    }
    expect(breaks.size).toBeGreaterThan(1);
});

test('a certificate without spectra has no such section', async () => {
    const content = reportPresentationFixture('en', false);
    expect(freezeCertificatePresentation(content)).not.toHaveProperty('spectroscopy');
    expect(renderReportHtml(content)).not.toContain('report-spectroscopy');
    expect(await reportPdfTexts(content)).not.toContain('Spectroscopy');
});

test('a sample with only spectra is not described as unfinished or without results', async () => {
    const content = { ...reportPresentationFixture('en', false), resultGroups: [], evidence: {}, spectroscopy: [row({ instruments: [], quantities: ['UNVERIFIED'], method: null, standard: null })] };
    freezeCertificatePresentation(content);
    const html = renderReportHtml(content), pdf = (await reportPdfTexts(content)).join('\n');
    expect(html).not.toContain('No analysis results are available');
    expect(pdf).not.toContain('Analytical determinations in progress');
    for (const output of [html, pdf]) for (const phrase of ['Not stated in the source file', 'not recorded', 'Method not recorded']) expect(output).toContain(phrase);
});

test('an accredited laboratory makes no accreditation claim for the spectra', () => {
    const content = { ...reportPresentationFixture('en', false), spectroscopy: [row()], certificateExtras: { accreditation: { claim: true, state: 'ACCREDITED', reference: 'X-1' } } };
    expect(freezeCertificatePresentation(content).spectroscopy.note).toContain('not covered by the scope of accreditation');
});

test('a revision marks added and replaced spectra, also when the earlier report has no section', () => {
    const mark = (predecessor, own = row()) => { const content = { spectroscopy: [own] }; markRevision(content, predecessor); return content.spectroscopy[0].amendmentChange; };
    expect(mark({ workItems: [{ analysis: 'PH_H2O', status: 'ACCEPTED' }] })).toBe('ADDED');
    expect(mark({ workItems: [{ analysis: 'SPEC_VIS_NIR', status: 'ACCEPTED' }] })).toBeUndefined();
    expect(mark({ spectroscopy: [row()] })).toBeUndefined();
    expect(mark({ spectroscopy: [row({ spectrumIds: ['S0'] })] })).toBe('CHANGED');
    const content = { ...reportPresentationFixture('en', false), spectroscopy: [row({ amendmentChange: 'ADDED' })] };
    freezeCertificatePresentation(content);
    expect(renderReportHtml(content)).toContain('‡ Vis-NIR spectroscopy');
});

test('one row per accepted analysis; a method edited later and an unknown instrument are not named', async () => {
    const scan = (id, overrides) => ({ id, workItemId: 'W1', quantity: 'ABSORBANCE', timestamp: new Date('2026-12-21T08:00:00Z'), metadata: '{"instrument":"Unknown"}', equipment: null, ...overrides });
    const db = updatedAt => ({ methodology: { findMany: async () => [{ id: 'M', name: 'Method', standard: 'STD', updatedAt }] },
        spectralData: { findMany: async () => [scan('S1'), scan('S2', { timestamp: new Date('2026-12-22T08:00:00Z'), equipment: { name: 'Bruker', model: '' } })] } });
    const sample = { id: 'S', workItems: [{ id: 'W1', analysis: 'SPEC_VIS_NIR', status: 'ACCEPTED', methodologyId: 'M' },
        { id: 'W2', analysis: 'SPEC_MIR', status: 'CANCELLED' }, { id: 'W3', analysis: 'PH_H2O', status: 'ACCEPTED' }] };
    const rows = await assemble(db(new Date('2026-12-01')), sample, new Map());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ analysisId: 'SPEC_VIS_NIR', method: 'Method', standard: 'STD', instruments: ['Bruker'], quantities: ['ABSORBANCE'],
        recordedFrom: '2026-12-21T08:00:00.000Z', recordedTo: '2026-12-22T08:00:00.000Z', spectrumIds: ['S1', 'S2'] });
    expect((await assemble(db(new Date('2026-12-23')), sample, new Map()))[0]).toMatchObject({ method: null, standard: null });
});
