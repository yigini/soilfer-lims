// Simple mode, part 3: the reference sample reading, the reason the manager writes when
// it is missing or failed, and the advice shown to the manager and the auditor.
// Every step below goes through the same routes the screens use.
const fs = require('fs'), path = require('path');
const request = require('supertest'), jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const app = require('../../app'), prisma = require('../../prisma');
const { JWT_SECRET } = require('../../config/auth');
const policy = require('../../services/policyService');
const { registry } = require('../../config/policyRegistry');

const token = user => `Bearer ${jwt.sign({ id: user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' })}`;
const call = (who, method, url, body) => {
    const sent = request(app)[method](url).set('Authorization', token(who));
    return body === undefined ? sent : sent.send(body);
};
async function person(labId, role) {
    const id = randomUUID();
    return prisma.user.create({ data: { id, username: `rs-${id}`, name: `Person ${id.slice(0, 4)}`, email: `${id}@example.test`, password: 'fixture', role, labId,
        isActive: true, mustChangePassword: false, countries: JSON.stringify(['TEST']) } });
}
async function lab({ simple = true, changes = [] } = {}) {
    const labId = `RS-${randomUUID().slice(0, 8)}`;
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'Reference sample fixture lab', country: 'TEST', timezone: 'Africa/Tunis' } });
    const manager = await person(labId, 'LAB_MANAGER');
    const all = [...(simple ? [{ key: 'workflow.mode', value: 'SIMPLE' }] : []), ...changes];
    if (all.length) await policy.change(manager, labId, { changes: all, reason: 'Fixture settings' });
    return { labId, manager, anna: await person(labId, 'LAB_TECHNICIAN'), auditor: await person(labId, 'AUDIT_USER') };
}
const checklist = { items: Object.fromEntries(['container', 'label', 'quantity', 'condition', 'coc'].map(name => [name, { status: 'PASS' }])) };

// A sample goes the whole simple way up to the manager's desk: received, passed, taken,
// measured and handed in. Returns what the manager needs to accept it.
async function handedIn(f, value = '7.2') {
    const intake = await call(f.manager, 'post', '/api/reception/intake', { originalId: `RS-${randomUUID()}`, receivedBy: f.manager.username,
        labId: f.labId, requiredAnalyses: ['PH_H2O'], isWalkIn: false, checklist });
    expect(intake.status).toBe(200);
    const sampleId = intake.body.id;
    const item = await prisma.workItem.findFirst({ where: { sampleId, analysis: 'PH_H2O' } });
    if (f.simple !== false) {
        expect((await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [item.id] })).body.passed).toEqual([item.id]);
        expect((await call(f.anna, 'post', `/api/work/${item.id}/take`, {})).status).toBe(200);
    }
    const saved = await call(f.anna, 'post', '/api/workbench/batch-save', { draft: false, entries: [{ workItemId: item.id, value }] });
    expect([saved.status, saved.body.saved]).toEqual([200, 1]);
    const handed = await call(f.anna, 'post', '/api/submissions', { sampleId, type: 'FULL', workItemIds: [item.id] });
    expect(handed.status).toBe(201);
    return { sampleId, itemId: item.id, submissionId: handed.body.submission.id };
}
const accept = (f, work, reason) => call(f.manager, 'post', `/api/submissions/${work.submissionId}/review`,
    { decisions: [{ workItemId: work.itemId, decision: 'ACCEPT' }], ...(reason && { qcAcknowledgement: { reason } }) });
const readingOf = (who, body) => call(who, 'post', '/api/simple-qc/reference', body);
const status = async id => (await prisma.workItem.findUnique({ where: { id } })).status;

describe('simple mode: reference sample and advice', () => {
    afterAll(async () => { await prisma.$disconnect(); });

    test('the reference sample is a laboratory setting and every laboratory starts with "required"', async () => {
        expect(registry['qc.simpleReferenceSample']).toMatchObject({ type: 'enum', scope: 'LAB', allowedValues: ['REQUIRED', 'OPTIONAL', 'OFF'],
            presets: { ISO17025_STRICT: 'REQUIRED', BASIC: 'REQUIRED', ADVISORY: 'REQUIRED' } });
        const f = await lab();
        expect((await call(f.anna, 'get', '/api/simple-qc/reference')).body).toMatchObject({ labId: f.labId, setting: 'REQUIRED', canRecord: true });
    });

    test('the whole simple way: reading written down, result accepted, auditor says yes, report made', async () => {
        const f = await lab(), work = await handedIn(f);
        // Without today's reading the manager cannot accept without saying why.
        const early = await accept(f, work);
        expect([early.status, early.body.code]).toEqual([409, 'QC_ACKNOWLEDGEMENT_REQUIRED']);
        expect(await status(work.itemId)).toBe('SUBMITTED');
        const before = (await call(f.manager, 'get', `/api/simple-qc/advice/${work.sampleId}`)).body;
        expect(before).toMatchObject({ suggestion: 'NEEDS_REASON', results: [{ analysis: 'PH_H2O', notes: ['REFERENCE_MISSING'], suggestion: 'NEEDS_REASON', reference: null }] });

        const bench = (await call(f.anna, 'get', '/api/simple-qc/reference')).body;
        expect(bench.analyses.find(row => row.analysis === 'PH_H2O')).toMatchObject({ mine: true, today: null, lastExpected: null });
        const written = await readingOf(f.anna, { analysis: 'PH_H2O', expected: '6.50', measured: '6,45' });
        expect(written.status).toBe(200);
        expect(written.body).toMatchObject({ analysis: 'PH_H2O', day: bench.today, expected: 6.5, measured: 6.45, recoveryPct: 99.2, verdict: 'PASS', recordedBy: f.anna.username });
        const after = (await call(f.anna, 'get', '/api/simple-qc/reference')).body;
        expect(after.analyses.find(row => row.analysis === 'PH_H2O')).toMatchObject({ today: { verdict: 'PASS' }, lastExpected: 6.5 });

        expect((await call(f.manager, 'get', `/api/simple-qc/advice/${work.sampleId}`)).body).toMatchObject({ suggestion: 'ACCEPT',
            results: [{ notes: [], suggestion: 'ACCEPT', reference: { expected: 6.5, measured: 6.45, verdict: 'PASS' }, managerReason: null }] });
        const accepted = await accept(f, work);
        expect([accepted.status, accepted.body.errors]).toEqual([200, []]);
        expect(await status(work.itemId)).toBe('ACCEPTED');
        expect((await call(f.manager, 'post', `/api/samples/${work.sampleId}/approve`)).status).toBe(200);
        expect((await call(f.manager, 'post', `/api/reports/generate/${work.sampleId}`, {})).body.code).toBe('AUDITOR_OK_REQUIRED');
        // The auditor sees the same advice before answering.
        expect((await call(f.auditor, 'get', `/api/simple-qc/advice/${work.sampleId}`)).body.suggestion).toBe('ACCEPT');
        expect((await call(f.auditor, 'post', '/api/auditor/release', { sampleIds: [work.sampleId], decision: 'OK' })).body.decided).toEqual([work.sampleId]);
        expect((await call(f.manager, 'post', `/api/reports/generate/${work.sampleId}`, {})).status).toBe(200);
    });

    test('a failed reading stops acceptance until the manager writes the reason, and the reason stays with the result', async () => {
        const f = await lab(), work = await handedIn(f);
        const failed = await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 5.2, blank: 0.4 });
        expect(failed.body).toMatchObject({ verdict: 'FAIL', recoveryPct: 80, minRecoveryPct: 90, maxRecoveryPct: 110, blank: 0.4, blankVerdict: 'HIGH' });
        const refused = await accept(f, work);
        expect([refused.status, refused.body.code]).toEqual([409, 'QC_ACKNOWLEDGEMENT_REQUIRED']);
        expect((await call(f.manager, 'get', `/api/simple-qc/advice/${work.sampleId}`)).body.results[0]).toMatchObject({
            notes: ['REFERENCE_FAILED', 'BLANK_HIGH'], suggestion: 'NEEDS_REASON' });

        const reason = 'Reference soil jar was nearly empty; the new jar reads 6.48 and the samples were read after it.';
        const accepted = await accept(f, work, reason);
        expect([accepted.status, accepted.body.errors]).toEqual([200, []]);
        const result = await prisma.result.findFirst({ where: { sampleId: work.sampleId, param: 'PH_H2O', isCurrent: true } });
        const trail = await prisma.auditLog.findMany({ where: { entity: 'RESULT', entityId: result.id, action: 'QC_GATE_ACKNOWLEDGED' } });
        expect(trail).toHaveLength(1);
        expect(trail[0].performedBy).toBe(f.manager.username);
        expect(JSON.parse(trail[0].details)).toMatchObject({ reason, gate: { value: 'FAIL', mode: 'REQUIRED_WARN', evaluationId: failed.body.id } });
        // The auditor sees what failed and why the manager accepted it, and can still say no.
        expect((await call(f.manager, 'post', `/api/samples/${work.sampleId}/approve`)).status).toBe(200);
        const seen = (await call(f.auditor, 'get', `/api/simple-qc/advice/${work.sampleId}`)).body;
        expect(seen).toMatchObject({ suggestion: 'LOOK_AGAIN', results: [{ notes: ['REFERENCE_FAILED', 'BLANK_HIGH'], suggestion: 'LOOK_AGAIN',
            managerReason: reason, managerReasonBy: f.manager.username }] });
        expect((await call(f.auditor, 'post', '/api/auditor/release', { sampleIds: [work.sampleId], decision: 'OK' })).body.decided).toEqual([work.sampleId]);
        // The written reason is the evidence the report asks for.
        expect((await call(f.manager, 'post', `/api/reports/generate/${work.sampleId}`, {})).status).toBe(200);
    });

    test('a missing reading can also be accepted with a written reason, and a second reading replaces the first', async () => {
        const f = await lab(), work = await handedIn(f);
        const blank = await accept(f, work, '   ');
        expect([blank.status, blank.body.code]).toEqual([409, 'QC_ACKNOWLEDGEMENT_REQUIRED']);
        expect((await accept(f, work, 'The reference soil has not arrived yet; pH meter checked with buffers 4 and 7.')).status).toBe(200);
        expect(await status(work.itemId)).toBe('ACCEPTED');

        const next = await handedIn(f);
        expect((await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 5 })).body.verdict).toBe('FAIL');
        expect((await accept(f, next)).body.code).toBe('QC_ACKNOWLEDGEMENT_REQUIRED');
        // Measured again after cleaning the electrode: the latest reading of the day counts.
        expect((await readingOf(f.manager, { analysis: 'PH_H2O', expected: 6.5, measured: 6.6, note: 'Electrode cleaned' })).body).toMatchObject({ verdict: 'PASS', note: 'Electrode cleaned' });
        expect((await accept(f, next)).status).toBe(200);
        expect((await call(f.auditor, 'get', '/api/simple-qc/reference')).body.recent.map(row => row.verdict)).toEqual(['PASS', 'FAIL']);
    });

    test('the check belongs to the moment of acceptance: nothing that comes later can leave a report stuck', async () => {
        // Accepted with a good reading; a bad reading written afterwards does not reopen it.
        const f = await lab(), work = await handedIn(f);
        await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 6.5 });
        expect((await accept(f, work)).status).toBe(200);
        expect((await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 3 })).body.verdict).toBe('FAIL');
        expect((await call(f.manager, 'post', `/api/samples/${work.sampleId}/approve`)).status).toBe(200);
        expect((await call(f.manager, 'get', `/api/simple-qc/advice/${work.sampleId}`)).body.results[0]).toMatchObject({ notes: [], suggestion: 'ACCEPT', reference: { measured: 6.5 } });
        await call(f.auditor, 'post', '/api/auditor/release', { sampleIds: [work.sampleId], decision: 'OK' });
        expect((await call(f.manager, 'post', `/api/reports/generate/${work.sampleId}`, {})).status).toBe(200);
        // The later bad reading does count for work that is still on the manager's desk.
        const next = await handedIn(f);
        expect((await accept(f, next)).body.code).toBe('QC_ACKNOWLEDGEMENT_REQUIRED');

        // Accepted while the reading was optional; the laboratory then makes it required.
        const g = await lab({ changes: [{ key: 'qc.simpleReferenceSample', value: 'OPTIONAL' }] }), old = await handedIn(g);
        expect((await accept(g, old)).status).toBe(200);
        await policy.change(g.manager, g.labId, { changes: [{ key: 'qc.simpleReferenceSample', value: 'REQUIRED' }], reason: 'We have a reference soil now' });
        expect((await call(g.manager, 'post', `/api/samples/${old.sampleId}/approve`)).status).toBe(200);
        expect((await call(g.manager, 'get', `/api/simple-qc/advice/${old.sampleId}`)).body.results[0]).toMatchObject({ notes: ['REFERENCE_MISSING'], suggestion: 'LOOK_AGAIN' });
        await call(g.auditor, 'post', '/api/auditor/release', { sampleIds: [old.sampleId], decision: 'OK' });
        expect((await call(g.manager, 'post', `/api/reports/generate/${old.sampleId}`, {})).status).toBe(200);
        expect((await accept(g, await handedIn(g))).body.code).toBe('QC_ACKNOWLEDGEMENT_REQUIRED');
    });

    test('pH is judged by distance from the known value (0.3 pH units unless the laboratory says otherwise), not by a percentage', async () => {
        expect(registry['qc.simpleReferencePhMaxDifference']).toMatchObject({ type: 'number', scope: 'LAB', unit: 'pH',
            presets: { ISO17025_STRICT: 0.3, BASIC: 0.3, ADVISORY: 0.3 } });
        const f = await lab(), work = await handedIn(f);
        // 6.0 against a known 6.5 is 92.3%: inside 90 to 110%, but half a pH unit away.
        const far = await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 6.0 });
        expect(far.body).toMatchObject({ rule: 'DIFFERENCE', difference: 0.5, maxDifference: 0.3, recoveryPct: 92.3, verdict: 'FAIL' });
        expect((await accept(f, work)).body.code).toBe('QC_ACKNOWLEDGEMENT_REQUIRED');
        expect((await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 6.8 })).body).toMatchObject({ difference: 0.3, verdict: 'PASS' });
        expect((await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 6.81 })).body.verdict).toBe('FAIL');
        expect((await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 6.25 })).body).toMatchObject({ difference: 0.25, verdict: 'PASS' });
        expect((await accept(f, work)).status).toBe(200);
        // Other analyses keep the laboratory's percentage window.
        expect((await readingOf(f.anna, { analysis: 'EC', expected: 1.41, measured: 1.3 })).body).toMatchObject({ rule: 'RECOVERY', recoveryPct: 92.2, verdict: 'PASS', difference: null });
        // The laboratory's own distance.
        const wide = await lab({ changes: [{ key: 'qc.simpleReferencePhMaxDifference', value: 0.6 }] });
        expect((await readingOf(wide.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 6.0 })).body).toMatchObject({ maxDifference: 0.6, verdict: 'PASS' });
    });

    test('the laboratory can make the reading optional or switch it off, and advisory QC never stops the manager', async () => {
        const optional = await lab({ changes: [{ key: 'qc.simpleReferenceSample', value: 'OPTIONAL' }] }), a = await handedIn(optional);
        expect((await call(optional.manager, 'get', `/api/simple-qc/advice/${a.sampleId}`)).body.results[0]).toMatchObject({ notes: ['REFERENCE_NOT_RECORDED'], suggestion: 'ACCEPT' });
        expect((await accept(optional, a)).status).toBe(200);
        // Optional does not mean ignored: a reading that was written down and failed still needs a reason.
        const b = await handedIn(optional);
        await readingOf(optional.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 4 });
        expect((await accept(optional, b)).body.code).toBe('QC_ACKNOWLEDGEMENT_REQUIRED');

        const off = await lab({ changes: [{ key: 'qc.simpleReferenceSample', value: 'OFF' }] }), c = await handedIn(off);
        await readingOf(off.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 4 });
        expect((await call(off.manager, 'get', `/api/simple-qc/advice/${c.sampleId}`)).body.results[0]).toMatchObject({ notes: [], suggestion: 'ACCEPT' });
        expect((await accept(off, c)).status).toBe(200);

        const advisory = await lab({ changes: [{ key: 'qc.mode', value: 'ADVISORY' }] }), d = await handedIn(advisory);
        expect((await call(advisory.manager, 'get', `/api/simple-qc/advice/${d.sampleId}`)).body.results[0]).toMatchObject({ notes: ['REFERENCE_MISSING'], suggestion: 'LOOK_AGAIN' });
        expect((await accept(advisory, d)).status).toBe(200);
    });

    test('range checks: an impossible value is refused at the bench, an unusual one is pointed out as advice', async () => {
        const f = await lab({ changes: [{ key: 'results.typicalMin', value: 4.5, analysisCode: 'PH_H2O' }, { key: 'results.typicalMax', value: 8.5, analysisCode: 'PH_H2O' }] });
        const intake = await call(f.manager, 'post', '/api/reception/intake', { originalId: `RS-${randomUUID()}`, receivedBy: f.manager.username,
            labId: f.labId, requiredAnalyses: ['PH_H2O'], isWalkIn: false, checklist });
        const item = await prisma.workItem.findFirst({ where: { sampleId: intake.body.id, analysis: 'PH_H2O' } });
        await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [item.id] });
        await call(f.anna, 'post', `/api/work/${item.id}/take`, {});
        const impossible = await call(f.anna, 'post', '/api/workbench/batch-save', { draft: false, entries: [{ workItemId: item.id, value: '19' }] });
        expect(impossible.body.saved).toBe(0);
        expect(JSON.stringify(impossible.body)).toContain('ABOVE_MAX');
        expect(await prisma.result.count({ where: { sampleId: intake.body.id } })).toBe(0);

        const work = await handedIn(f, '9.4');
        await readingOf(f.anna, { analysis: 'PH_H2O', expected: 6.5, measured: 6.5 });
        expect((await call(f.manager, 'get', `/api/simple-qc/advice/${work.sampleId}`)).body).toMatchObject({ suggestion: 'LOOK_AGAIN',
            results: [{ value: '9.4', notes: ['OUTSIDE_TYPICAL_RANGE'], suggestion: 'LOOK_AGAIN' }] });
        // Advice only: the manager decides.
        expect((await accept(f, work)).status).toBe(200);
    });

    test('who writes and who reads, and what a reading must contain', async () => {
        const f = await lab(), other = await lab(), work = await handedIn(f);
        const good = { analysis: 'PH_H2O', expected: 6.5, measured: 6.5 };
        expect((await readingOf(f.auditor, good)).status).toBe(403);
        for (const [body, code] of [[{ ...good, analysis: 'NOT_AN_ANALYSIS' }, 'REFERENCE_ANALYSIS_UNKNOWN'], [{ ...good, analysis: 'DRYING' }, 'REFERENCE_ANALYSIS_UNKNOWN'],
            [{ ...good, measured: 'abc' }, 'REFERENCE_NUMBER_REQUIRED'], [{ ...good, expected: '' }, 'REFERENCE_NUMBER_REQUIRED'], [{ ...good, expected: 0 }, 'REFERENCE_EXPECTED_ZERO'],
            [{ ...good, blank: 'x' }, 'REFERENCE_NUMBER_REQUIRED'], [{ ...good, day: '2999-01-01' }, 'REFERENCE_DAY_INVALID'], [{ ...good, day: '2020-01-01' }, 'REFERENCE_DAY_INVALID'],
            [{ ...good, day: 'yesterday' }, 'REFERENCE_DAY_INVALID'], [{ ...good, note: 'x'.repeat(501) }, 'REFERENCE_NOTE_TOO_LONG']]) {
            const refused = await readingOf(f.anna, body);
            expect([refused.status, refused.body.code]).toEqual([400, code]);
        }
        expect(await prisma.auditLog.count({ where: { labId: f.labId, action: 'REFERENCE_SAMPLE_RECORDED' } })).toBe(0);
        // A reading belongs to its own laboratory: the neighbour's reading does not count here.
        expect((await readingOf(other.anna, good)).status).toBe(200);
        expect((await accept(f, work)).body.code).toBe('QC_ACKNOWLEDGEMENT_REQUIRED');
        expect((await call(f.manager, 'get', '/api/simple-qc/reference')).body.recent).toEqual([]);
        // Advice is for the manager and the auditor of the sample's own laboratory.
        expect((await call(f.anna, 'get', `/api/simple-qc/advice/${work.sampleId}`)).body.code).toBe('ADVICE_FORBIDDEN');
        for (const who of [other.manager, other.auditor]) {
            const hidden = await call(who, 'get', `/api/simple-qc/advice/${work.sampleId}`);
            expect([hidden.status, hidden.body.code]).toEqual([404, 'SAMPLE_NOT_FOUND']);
        }
        expect((await call(f.manager, 'get', '/api/simple-qc/advice/no-such-sample')).status).toBe(404);
    });

    test('a laboratory on the full version keeps its batch QC and has no reference sample page', async () => {
        const f = await lab({ simple: false });
        f.simple = false;
        for (const [method, url, body] of [['get', '/api/simple-qc/reference'], ['post', '/api/simple-qc/reference', { analysis: 'PH_H2O', expected: 6.5, measured: 6.5 }],
            ['get', '/api/simple-qc/advice/anything']]) {
            const refused = await call(f.manager, method, url, body);
            expect([url, refused.status, refused.body.code]).toEqual([url, 409, 'SIMPLE_MODE_REQUIRED']);
        }
        const intake = await call(f.manager, 'post', '/api/reception/intake', { originalId: `RS-${randomUUID()}`, receivedBy: f.manager.username,
            labId: f.labId, requiredAnalyses: ['PH_H2O'], isWalkIn: false, checklist });
        const result = { sampleId: intake.body.id, param: 'PH_H2O', createdAt: new Date() };
        expect(await require('../../services/qcGateService').forResult(result)).toMatchObject({ value: 'NO_BATCH', mode: 'REQUIRED_BLOCKING', required: true });
    });

    const client = file => fs.readFileSync(path.join(__dirname, '../../../client/src', file), 'utf8');

    test('the screens use the three routes and keep nothing in the browser', () => {
        const card = client('components/simple/ReferenceSampleCard.jsx'), advice = client('components/simple/SimpleAdvice.jsx');
        for (const used of ["axios.get('/api/simple-qc/reference')", "axios.post('/api/simple-qc/reference'"]) expect(card).toContain(used);
        expect(advice).toContain('axios.get(`/api/simple-qc/advice/${encodeURIComponent(sampleId)}`)');
        for (const text of [card, advice]) expect(text).not.toMatch(/localStorage|sessionStorage/);
        expect(client('pages/SharedWorkbench.jsx')).toContain('<ReferenceSampleCard');
        expect(client('pages/AuditorOk.jsx')).toContain('<SimpleAdvice');
        expect(client('pages/SampleDetail.jsx')).toContain('<SimpleAdvice');
    });

    test('every sentence exists in all five languages, with the same placeholders', () => {
        const keys = new Set(['policies.keys.qc_simpleReferenceSample', 'policies.help.qc_simpleReferenceSample', 'policies.options.OPTIONAL']);
        for (const file of ['components/simple/ReferenceSampleCard.jsx', 'components/simple/SimpleAdvice.jsx']) {
            for (const match of client(file).matchAll(/'((?:referenceSample|simpleAdvice)\.[A-Za-z0-9_.]+)'/g)) keys.add(match[1]);
        }
        for (const note of ['REFERENCE_FAILED', 'REFERENCE_MISSING', 'REFERENCE_NOT_RECORDED', 'BLANK_HIGH', 'BATCH_QC', 'OUTSIDE_TYPICAL_RANGE', 'BELOW_LOQ', 'BELOW_LOD',
            'ABOVE_RANGE', 'OVERRIDE_APPROVED']) keys.add(`simpleAdvice.notes.${note}`);
        for (const suggestion of ['ACCEPT', 'LOOK_AGAIN', 'NEEDS_REASON']) keys.add(`simpleAdvice.suggestion.${suggestion}`);
        for (const key of ['policies.keys.qc_simpleReferencePhMaxDifference', 'policies.help.qc_simpleReferencePhMaxDifference']) keys.add(key);
        expect(keys.size).toBeGreaterThan(35);
        const at = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);
        const holes = text => (text.match(/\{[a-z]+\}/gi) || []).sort();
        const english = JSON.parse(client('translations/en.json'));
        for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
            const tree = JSON.parse(client(`translations/${locale}.json`));
            for (const key of keys) {
                expect([locale, key, typeof at(tree, key)]).toEqual([locale, key, 'string']);
                expect([locale, key, holes(at(tree, key))]).toEqual([locale, key, holes(at(english, key))]);
            }
            if (locale !== 'en') expect(at(tree, 'referenceSample.lead')).not.toBe(at(english, 'referenceSample.lead'));
            const server = JSON.parse(fs.readFileSync(path.join(__dirname, '../../locales', `${locale}.json`), 'utf8'));
            for (const key of ['policies.keys.qc_simpleReferenceSample', 'policies.help.qc_simpleReferenceSample', 'policies.options.OPTIONAL',
                'policies.keys.qc_simpleReferencePhMaxDifference', 'policies.help.qc_simpleReferencePhMaxDifference']) {
                expect([locale, key, typeof at(server, key)]).toEqual([locale, key, 'string']);
            }
        }
    });
});
