// Guided practice sample: it describes one pretend sample from the lab's own
// setup and checks typed readings with the lab's real duplicate rule, and it
// never writes anything.
const fs = require('node:fs'), path = require('node:path');
const request = require('supertest'), jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const app = require('../../app'), prisma = require('../../prisma');
const { JWT_SECRET } = require('../../config/auth');
const practice = require('../../services/labPracticeService');

const token = user => `Bearer ${jwt.sign({ id: user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' })}`;
const clientRoot = path.resolve(__dirname, '../../../client/src');
const LOCALES = ['en', 'fr', 'pt', 'es', 'es-419'];
const lookup = (tree, key) => key.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), tree);

async function user(labId, role) {
    const id = randomUUID();
    return prisma.user.create({ data: { id, username: `pr-${id}`, email: `${id}@example.test`, password: 'fixture', role, labId, isActive: true, mustChangePassword: false } });
}

async function fixture({ count = 1, scope = true } = {}) {
    const labId = randomUUID();
    const codes = Array.from({ length: count }, (_, i) => `pr-${i}-${randomUUID()}`);
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'Practice fixture lab', country: 'TEST', timezone: 'Africa/Tunis',
        settings: scope ? JSON.stringify({ analysisScope: { codes }, setupAnswers: { labelPrinter: 'NONE' } }) : null } });
    for (const code of codes) {
        await prisma.analysis.create({ data: { code, name: `Practice fixture ${code.slice(0, 4)}`, units: 'mg/kg', unitCode: 'mg/kg', status: 'active', labId } });
    }
    await prisma.labPolicy.create({ data: { labId, presetCode: 'BASIC', updatedBy: 'fixture' } });
    return { labId, codes, manager: await user(labId, 'LAB_MANAGER') };
}

// Every table a real sample, batch, result or counter would touch.
async function footprint(labId) {
    const [samples, batches, results, sequences, audits, lab] = await Promise.all([
        prisma.sample.count(), prisma.batch.count(), prisma.result.count(),
        prisma.$queryRaw`SELECT COUNT(*) AS n FROM "LabSequence"`, prisma.auditLog.count(),
        prisma.lab.findUnique({ where: { id: labId } })
    ]);
    return JSON.stringify({ samples, batches, results, sequences: Number(sequences[0].n), audits, settings: lab.settings, updatedAt: lab.updatedAt });
}

describe('guided practice sample', () => {
    afterAll(async () => { await prisma.$disconnect(); });

    test('the practice sample is built from the lab\'s own setup', async () => {
        const f = await fixture({ count: 5 });
        await user(f.labId, 'LAB_TECHNICIAN');
        const res = await request(app).get(`/api/labs/${f.labId}/setup/practice`).set('Authorization', token(f.manager));
        expect(res.status).toBe(200);
        const kit = res.body;
        expect(kit.saved).toBe(false);
        expect(kit.lab.name).toBe('Practice fixture lab');
        expect(kit.labelPrinter).toBe('NONE');
        expect(kit.sampleCode.startsWith(`${f.labId}-`)).toBe(true);
        // Only analyses the lab ticked, and only a few of them.
        expect(kit.analyses).toHaveLength(practice.MAX_ANALYSES);
        expect(kit.analyses.every(row => f.codes.includes(row.code))).toBe(true);
        // The batch numbers and the duplicate limit are the lab's policy values, not constants.
        const policy = (await request(app).get(`/api/labs/${f.labId}/policies`).set('Authorization', token(f.manager))).body.values;
        expect(kit.batch).toEqual({ maxBatchSize: policy['qc.maxBatchSize'] ?? null, blanks: policy['qc.blankPerBatch'], duplicateEvery: policy['qc.duplicateEvery'],
            controlSamples: policy['qc.lrmPerBatch'], crmEvery: policy['qc.crmEveryNBatches'], qcMode: policy['qc.mode'] });
        expect(kit.analyses[0].duplicate.maxRpd).toBe(policy['qc.duplicateMaxRpd']);
        expect(kit.people).toEqual({ managers: 1, technicians: 1, reception: 0 });
        expect(kit.decimalSeparator).toBe(policy['numbers.decimalSeparator']);
    });

    test('a lab that has not chosen its analyses gets an empty practice sample', async () => {
        const f = await fixture({ scope: false });
        const kit = await practice.kit(f.labId);
        expect(kit.analyses).toEqual([]);
    });

    test('typed readings are checked with the lab\'s own duplicate limit', async () => {
        const f = await fixture();
        const send = body => request(app).post(`/api/labs/${f.labId}/setup/practice/check`).set('Authorization', token(f.manager)).send(body);
        const limit = (await practice.kit(f.labId)).analyses[0].duplicate.maxRpd;
        const close = await send({ analysisCode: f.codes[0], first: '10', second: '10.1' });
        expect(close.status).toBe(200);
        expect(close.body).toMatchObject({ saved: false, status: 'PASS', criterion: 'RPD', maxRpd: limit });
        const far = await send({ analysisCode: f.codes[0], first: '10', second: '30' });
        expect(far.body).toMatchObject({ status: 'FAIL', criterion: 'RPD', rpd: 100, maxRpd: limit });

        // The lab changes its own limit; the practice check follows it.
        const before = await request(app).get(`/api/labs/${f.labId}/policies`).set('Authorization', token(f.manager));
        const patched = await request(app).patch(`/api/labs/${f.labId}/policies`).set('Authorization', token(f.manager))
            .send({ changes: [{ key: 'qc.duplicateMaxRpd', value: 150 }], reason: 'Practice fixture', expectedVersion: before.body.version });
        expect(patched.status).toBe(200);
        expect((await send({ analysisCode: f.codes[0], first: '10', second: '30' })).body).toMatchObject({ status: 'PASS', maxRpd: 150 });

        expect((await send({ analysisCode: f.codes[0], first: 'abc', second: '30' })).body).toMatchObject({ status: 'FAIL', criterion: 'NOT_A_NUMBER' });
        expect((await send({ analysisCode: 'NOT-IN-THE-LIST', first: '1', second: '2' })).status).toBe(422);
        expect((await send({ analysisCode: f.codes[0], first: '1' })).status).toBe(400);
        expect((await send({ analysisCode: f.codes[0], first: '1', second: '2', sampleId: 'x' })).status).toBe(400);
        expect((await send({ analysisCode: f.codes[0], first: '1'.repeat(41), second: '2' })).status).toBe(400);
    });

    test('readings near the LOQ are judged like a real batch, with the LOQ kept on the analysis', async () => {
        const f = await fixture();
        // No method carries an LOQ here; it is set on the catalogue entry only.
        await prisma.analysis.update({ where: { code: f.codes[0] }, data: { loq: 2 } });
        const send = body => request(app).post(`/api/labs/${f.labId}/setup/practice/check`).set('Authorization', token(f.manager)).send(body);
        // Both readings are under 5 x LOQ: 1 against 1.5 is far apart as a percentage, but within the LOQ as a difference.
        const near = await send({ analysisCode: f.codes[0], first: '1', second: '1.5' });
        expect(near.body).toMatchObject({ status: 'PASS', criterion: 'ABSOLUTE_DIFFERENCE', absoluteDifference: 0.5, absMax: 2, rpd: null });
        expect((await send({ analysisCode: f.codes[0], first: '1', second: '4' })).body).toMatchObject({ status: 'FAIL', criterion: 'ABSOLUTE_DIFFERENCE' });
        // Well above the LOQ the percentage rule applies again.
        expect((await send({ analysisCode: f.codes[0], first: '50', second: '51' })).body).toMatchObject({ status: 'PASS', criterion: 'RPD' });

        // The near-LOQ multiplier is read for this analysis, so an analysis override is honoured.
        const before = await request(app).get(`/api/labs/${f.labId}/policies`).set('Authorization', token(f.manager));
        const patched = await request(app).patch(`/api/labs/${f.labId}/policies`).set('Authorization', token(f.manager))
            .send({ changes: [{ key: 'qc.duplicateNearLoqMultiplier', value: 30, analysisCode: f.codes[0] }], reason: 'Practice fixture', expectedVersion: before.body.version });
        expect(patched.status).toBe(200);
        expect((await send({ analysisCode: f.codes[0], first: '50', second: '51' })).body).toMatchObject({ status: 'PASS', criterion: 'ABSOLUTE_DIFFERENCE' });

        // Two "less than" readings pass as a pair, and the page has its own sentence for that.
        expect((await send({ analysisCode: f.codes[0], first: '<0.5', second: '<0.5' })).body).toMatchObject({ status: 'PASS', criterion: 'CENSORED_PAIR' });
        const page = fs.readFileSync(path.join(clientRoot, 'pages/SetupPractice.jsx'), 'utf8');
        expect(page).toContain("if (result.criterion === 'CENSORED_PAIR') return t('setupPractice.results.censoredPair',");
    });

    test('practising writes nothing: no sample, batch, result, counter, audit row or lab change', async () => {
        const f = await fixture({ count: 2 });
        const before = await footprint(f.labId);
        for (let i = 0; i < 3; i += 1) {
            await request(app).get(`/api/labs/${f.labId}/setup/practice`).set('Authorization', token(f.manager));
            await request(app).post(`/api/labs/${f.labId}/setup/practice/check`).set('Authorization', token(f.manager))
                .send({ analysisCode: f.codes[0], first: '5', second: '9' });
        }
        expect(await footprint(f.labId)).toBe(before);
    });

    test('only people who may set up this lab can open its practice sample', async () => {
        const f = await fixture(), other = await fixture();
        const technician = await user(f.labId, 'LAB_TECHNICIAN');
        const body = { analysisCode: f.codes[0], first: '1', second: '2' };
        for (const who of [other.manager, technician]) {
            expect((await request(app).get(`/api/labs/${f.labId}/setup/practice`).set('Authorization', token(who))).status).toBe(403);
            expect((await request(app).post(`/api/labs/${f.labId}/setup/practice/check`).set('Authorization', token(who)).send(body)).status).toBe(403);
        }
        expect((await request(app).get(`/api/labs/${f.labId}/setup/practice`)).status).toBe(401);
    });

    test('the practice page says it is practice, calls only the two practice routes, and is fully translated', () => {
        const page = fs.readFileSync(path.join(clientRoot, 'pages/SetupPractice.jsx'), 'utf8');
        expect(page).toContain('data-testid="practice-banner"');
        const calls = [...page.matchAll(/axios\.(get|post|put|patch|delete)\(`([^`]+)`/g)].map(match => `${match[1]} ${match[2]}`);
        expect(calls.sort()).toEqual(['get /api/labs/${encodeURIComponent(labId)}/setup/practice', 'post /api/labs/${encodeURIComponent(labId)}/setup/practice/check']);
        // The page never works out a limit or a difference itself; the server's answer is shown as it is.
        expect(page).not.toMatch(/Math\.abs|maxRpd\s*[<>]|rpd\s*[<>]/);
        const keys = new Set([...page.matchAll(/t\('(setupPractice\.[A-Za-z0-9_.]+)'/g)].map(match => match[1]));
        for (const stage of ['receive', 'label', 'batch', 'results', 'review', 'certificate']) for (const part of ['short', 'question']) keys.add(`setupPractice.stages.${stage}.${part}`);
        for (const key of ['practiceTitle', 'practiceBody', 'practice']) keys.add(`setupWizard.ready.${key}`);
        expect(keys.size).toBeGreaterThan(70);
        for (const locale of LOCALES) {
            const tree = JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8'));
            const missing = [...keys].filter(key => typeof lookup(tree, key) !== 'string');
            expect({ locale, missing }).toEqual({ locale, missing: [] });
        }
        const app = fs.readFileSync(path.join(clientRoot, 'App.jsx'), 'utf8');
        expect(app).toContain('<Route path="/setup/practice" element={<RequireAuth permission="MANAGE_BRANDING" bare><SetupPractice /></RequireAuth>} />');
    });
});
