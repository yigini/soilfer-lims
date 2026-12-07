// Newton's certificate reports (#549, #550, #551, #562, #563): a walk-in sample received
// through the real reception, workbench, review and approval routes must reach the
// certificate with its own unit, methods, client and sampling details, and say nothing
// the laboratory did not record.
const { gateRecords } = require('../helpers/preparationRecords');
const { ensureTestLab, generateToken } = require('../setup');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { usersDb } = require('../../db');
const { setFixtureQcRequirement } = require('../helpers/qcPolicyFixture');
const { renderReportHtml, reportPdfTexts } = require('../helpers/reportPresentationFixture');
const { interpretParameter } = require('../../services/interpretationService');
const { extractClientInfo, extractLocationData } = require('../../services/reportAssembly');

const LAB = 'LAB-NEWTON-CERT';
const checklist = { items: { container: { status: 'PASS' }, label: { status: 'PASS' }, quantity: { status: 'PASS' },
    condition: { status: 'PASS' }, coc: { status: 'PASS' } } };

describe('certificate content from a walk-in intake (Newton #549 #550 #551 #562 #563)', () => {
    let content, html, pdf;

    beforeAll(async () => {
        await ensureTestLab(LAB, 'NWT');
        const stamp = Date.now();
        const manager = usersDb.create({ username: `mgr_nwt_${stamp}`, name: 'Mary Manager', role: 'LAB_MANAGER', labId: LAB, countries: ['NWT'] });
        const analyst = usersDb.create({ username: `tech_nwt_${stamp}`, name: 'Tom Analyst', role: 'LAB_TECHNICIAN', labId: LAB });
        const m = generateToken(manager), t = generateToken(analyst);
        const as = token => ({ Authorization: `Bearer ${token}` });
        await setFixtureQcRequirement(prisma, m, LAB);
        const intake = await request(app).post('/api/reception/intake').set(as(m)).send({
            originalId: `NWT-${stamp}`, receivedBy: manager.username, labId: LAB, requiredAnalyses: ['PH_H2O', 'EC'], isWalkIn: true, checklist,
            submitterDetails: { name: 'Amina', surname: 'Okafor', phone: '0000000000' },
            samplingDetails: { crop: 'Wheat', depthTopCm: 0, depthBottomCm: 20, date: '2026-12-03' } });
        expect(intake.status).toBeLessThan(300);
        const sampleId = intake.body.id;
        for (const phase of ['DRYING', 'PREPARATION']) {
            await request(app).put(`/api/samples/${sampleId}/phase`).set(as(m))
                .send({ phase, status: 'DONE', checklist: [true, true, true], ...(phase === 'DRYING' && { records: gateRecords('DRYING') }) });
        }
        const items = (await request(app).get('/api/work').set(as(m)).query({ sampleId })).body.data
            .filter(item => ['PH_H2O', 'EC'].includes(item.analysis));
        const ids = items.map(item => item.id);
        expect((await request(app).post('/api/work/assign').set(as(m)).send({ workItemIds: ids, assignee: analyst.username })).status).toBe(200);
        expect((await request(app).post('/api/workbench/batch-save').set(as(t)).send({ draft: false,
            entries: items.map(item => ({ workItemId: item.id, value: item.analysis === 'EC' ? '0.30' : '7.0' })) })).body.saved).toBe(2);
        const submission = await request(app).post('/api/submissions').set(as(t)).send({ sampleId, type: 'FULL', workItemIds: ids });
        expect(submission.status).toBe(201);
        await request(app).post(`/api/submissions/${submission.body.submission.id}/review`).set(as(m))
            .send({ decisions: ids.map(workItemId => ({ workItemId, decision: 'ACCEPT' })) });
        expect((await request(app).post(`/api/samples/${sampleId}/approve`).set(as(m))).status).toBe(200);
        const issued = await request(app).post(`/api/reports/generate/${sampleId}`).set(as(m)).send({});
        expect(issued.status).toBe(200);
        content = JSON.parse((await prisma.report.findUnique({ where: { id: issued.body.id } })).content);
        html = renderReportHtml(content);
        pdf = (await reportPdfTexts(content)).join('\n');
    }, 120000);
    afterAll(async () => { await prisma.$disconnect(); });

    const row = code => content.resultGroups.flatMap(group => group.items).find(item => item.param === code);

    test('#549: EC keeps the unit it was entered in, and its band is said in that unit', () => {
        expect([row('EC').value, row('EC').unit]).toEqual(['0.30', 'dS/m']);
        expect(row('EC').interpretation.label).toBe('Slightly Saline (0.2 - 0.4 dS/m)');
        expect(pdf).not.toMatch(/µS\/cm/);
        expect(html).not.toMatch(/µS\/cm/);
        // A result entered in µS/cm still reads in µS/cm.
        expect(interpretParameter('EC', 300, 'µS/cm').label).toBe('Slightly Saline (200 - 400 µS/cm)');
    });

    test('#550: each result keeps the method it was measured with', () => {
        expect(row('PH_H2O')).toMatchObject({ certificateMethodText: 'GLOSOLAN Potentiometry (1:2.5 H₂O)', methodVersion: '1' });
        expect(row('EC')).toMatchObject({ certificateMethodText: 'ISO 11265 Conductometry (1:5 Soil:Water)', methodVersion: '1' });
        expect(content.presentation.warnings.map(warning => warning.code)).not.toContain('REPORT_METHOD_NOT_RECORDED');
        expect(pdf).not.toMatch(/Method not recorded/);
        expect(html).not.toMatch(/Method not recorded/);
    });

    test('#551: no calibration or reagent traceability claim the laboratory did not record', () => {
        expect(pdf).not.toMatch(/calibrat|reagent/i);
        expect(html).not.toMatch(/calibrated instruments|analytical grade reagents/i);
    });

    test('#563: the PDF names the laboratory, the real client and no invented project', () => {
        expect(content.presentation.header.title).toBe(content.lab.name);
        expect(pdf).not.toMatch(/FOOD AND AGRICULTURE ORGANIZATION|Global Soil Doctors|General Intake|SOILFER \(/);
        expect(pdf).toMatch(/Amina Okafor/);
        expect(html).toMatch(/Amina Okafor/);
    });

    test('#562: name with surname, phone, crop and depth reach the certificate', () => {
        expect(content.client).toMatchObject({ fullName: 'Amina Okafor', firstName: 'Amina', surname: 'Okafor', phone: '0000000000' });
        expect(content.presentation.location.cropType).toBe('Wheat');
        expect(content.presentation.sampling.depthText).toBe('0–20 cm');
        expect(html).toMatch(/Wheat/);
        expect(html).toMatch(/0000000000/);
        expect(html).toMatch(/0–20 cm/);
        expect(pdf).toMatch(/0–20 cm/);
    });

    test('#562: the client and crop resolvers read every place reception keeps them', () => {
        const wrapped = value => ({ value, source: 'WALK_IN_INTAKE' });
        // Field data only (older records), with the wrapped values reception writes.
        expect(extractClientInfo({}, { submitterName: wrapped('Amina'), submitterSurname: wrapped('Okafor'), submitterPhone: wrapped('123') }, {}, {}))
            .toMatchObject({ fullName: 'Amina Okafor', phone: '123' });
        // A name that already carries the surname is not doubled.
        expect(extractClientInfo({}, {}, { submitterDetails: { name: 'Amina Okafor', surname: 'Okafor' } }, {}).fullName).toBe('Amina Okafor');
        // An explicit client name still wins.
        expect(extractClientInfo({}, { submitterName: wrapped('Amina') }, { clientName: 'Farm Co' }, {}).fullName).toBe('Farm Co');
        expect(extractLocationData({}, { samplingDetails: { crop: 'Maize' } }, {}).cropType).toBe('Maize');
        expect(extractLocationData({ cropType: wrapped('Rice') }, { samplingDetails: { crop: 'Maize' } }, {}).cropType).toBe('Rice');
    });
});
