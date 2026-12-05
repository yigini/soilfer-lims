// Simple mode: the auditor's OK is a laboratory setting (YY, 3 Dec 2026).
// On (the default): no report before the auditor's yes, and setup asks for an auditor.
// Off: the manager's approval is final and the certificate says it was not audited.
const fs = require('fs'), path = require('path');
const request = require('supertest'), jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const app = require('../../app'), prisma = require('../../prisma');
const { JWT_SECRET } = require('../../config/auth');
const policy = require('../../services/policyService');
const readiness = require('../../services/labReadinessService');
const { registry } = require('../../config/policyRegistry');

const token = user => `Bearer ${jwt.sign({ id: user.id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' })}`;
const call = (who, method, url, body) => {
    const sent = request(app)[method](url).set('Authorization', token(who));
    return body === undefined ? sent : sent.send(body);
};
async function person(labId, role, name) {
    const id = randomUUID();
    return prisma.user.create({ data: { id, username: `as-${id}`, name: name || `Person ${id.slice(0, 4)}`, email: `${id}@example.test`, password: 'fixture', role, labId,
        isActive: true, mustChangePassword: false, countries: JSON.stringify(['TEST']) } });
}
async function lab({ simple = true, auditorStep, auditor = true } = {}) {
    const labId = `AS-${randomUUID().slice(0, 8)}`;
    await prisma.lab.create({ data: { id: labId, code: labId, name: 'Auditor step fixture lab', country: 'TEST', timezone: 'Africa/Tunis' } });
    const manager = await person(labId, 'LAB_MANAGER');
    const changes = [...(simple ? [{ key: 'workflow.mode', value: 'SIMPLE' }] : []), ...(auditorStep === undefined ? [] : [{ key: 'workflow.simpleAuditorOk', value: auditorStep }])];
    if (changes.length) await policy.change(manager, labId, { changes, reason: 'Fixture settings' });
    return { labId, manager, anna: await person(labId, 'LAB_TECHNICIAN'), auditor: auditor ? await person(labId, 'AUDIT_USER', 'Fatma Auditor') : null };
}
const checklist = { items: Object.fromEntries(['container', 'label', 'quantity', 'condition', 'coc'].map(name => [name, { status: 'PASS' }])) };

// A sample goes the whole simple way through the real routes and ends approved by the manager.
async function approved(f) {
    const intake = await call(f.manager, 'post', '/api/reception/intake', { originalId: `AS-${randomUUID()}`, receivedBy: f.manager.username,
        labId: f.labId, requiredAnalyses: ['PH_H2O'], isWalkIn: false, checklist });
    const sampleId = intake.body.id, item = await prisma.workItem.findFirst({ where: { sampleId, analysis: 'PH_H2O' } });
    await call(f.manager, 'post', '/api/work/shared/pass', { workItemIds: [item.id] });
    await call(f.anna, 'post', `/api/work/${item.id}/take`, {});
    await call(f.anna, 'post', '/api/workbench/batch-save', { draft: false, entries: [{ workItemId: item.id, value: '7.2' }] });
    const handed = await call(f.anna, 'post', '/api/submissions', { sampleId, type: 'FULL', workItemIds: [item.id] });
    await call(f.anna, 'post', '/api/simple-qc/reference', { analysis: 'PH_H2O', expected: 6.5, measured: 6.5 });
    const accepted = await call(f.manager, 'post', `/api/submissions/${handed.body.submission.id}/review`, { decisions: [{ workItemId: item.id, decision: 'ACCEPT' }] });
    expect([accepted.status, accepted.body.errors]).toEqual([200, []]);
    expect((await call(f.manager, 'post', `/api/samples/${sampleId}/approve`)).status).toBe(200);
    return sampleId;
}
const generate = (f, sampleId) => call(f.manager, 'post', `/api/reports/generate/${sampleId}`, {});
const certificate = async sampleId => JSON.parse((await prisma.report.findFirst({ where: { sampleId, status: 'PUBLISHED' } })).content).presentation;
const english = JSON.parse(fs.readFileSync(path.join(__dirname, '../../locales/en.json'), 'utf8')).resultReports;
const teamCheck = async (labId, code) => (await readiness.evaluate(labId)).steps.find(step => step.key === 'team').checks.find(row => row.code === code);

describe('simple mode: the auditor step is a laboratory setting', () => {
    afterAll(async () => { await prisma.$disconnect(); });

    test('it is a per-laboratory setting and every laboratory starts with the auditor step on', async () => {
        expect(registry['workflow.simpleAuditorOk']).toMatchObject({ type: 'boolean', scope: 'LAB', presets: { ISO17025_STRICT: true, BASIC: true, ADVISORY: true } });
        const f = await lab();
        expect((await call(f.manager, 'get', '/api/auditor/release')).body).toMatchObject({ stepOff: false });
    });

    test('on: the certificate names the auditor who checked it', async () => {
        const f = await lab(), sampleId = await approved(f);
        expect((await generate(f, sampleId)).body.code).toBe('AUDITOR_OK_REQUIRED');
        await call(f.auditor, 'post', '/api/auditor/release', { sampleIds: [sampleId], decision: 'OK' });
        expect((await generate(f, sampleId)).status).toBe(200);
        const shown = await certificate(sampleId);
        expect(shown.auditorCheck).toMatchObject({ status: 'AUDITED', by: f.auditor.username, name: 'Fatma Auditor' });
        expect(shown.auditorCheck.text).toBe(english.auditorChecked.replace('{{name}}', 'Fatma Auditor').replace('{{date}}', shown.auditorCheck.date.slice(0, 10)));
        expect(shown.qcStatement.startsWith(shown.auditorCheck.text)).toBe(true);
    });

    test('off: the manager\'s approval is final, nobody is asked, and the certificate says "not audited"', async () => {
        const f = await lab({ auditorStep: false }), sampleId = await approved(f);
        for (const who of [f.manager, f.auditor]) {
            expect((await call(who, 'get', '/api/auditor/release')).body).toMatchObject({ stepOff: true, canDecide: false, waiting: [], refused: [], ready: [] });
        }
        const answer = await call(f.auditor, 'post', '/api/auditor/release', { sampleIds: [sampleId], decision: 'OK' });
        expect([answer.status, answer.body.code]).toEqual([409, 'AUDITOR_STEP_OFF']);
        expect(await prisma.auditLog.count({ where: { sampleId, action: { in: ['AUDITOR_OK', 'AUDITOR_NO'] } } })).toBe(0);

        expect((await generate(f, sampleId)).status).toBe(200);
        const shown = await certificate(sampleId);
        expect(shown.auditorCheck).toEqual({ status: 'NOT_AUDITED', text: english.auditorNotAudited });
        expect(shown.qcStatement.startsWith(english.auditorNotAudited)).toBe(true);
    });

    // #478 with #536: the new certificate (version 2) keeps the auditor line, and the
    // missing-method rule still stops the issue on a simple laboratory with the step off.
    test('off: a version 2 certificate still says "not audited", and a result with no method still blocks', async () => {
        const { renderReportHtml, reportPdfTexts } = require('../helpers/reportPresentationFixture');
        const f = await lab({ auditorStep: false }), sampleId = await approved(f);
        expect((await generate(f, sampleId)).status).toBe(200);
        const content = JSON.parse((await prisma.report.findFirst({ where: { sampleId, status: 'PUBLISHED' } })).content);
        expect(content.presentation).toMatchObject({ version: 2, blocking: [], auditorCheck: { status: 'NOT_AUDITED', text: english.auditorNotAudited } });
        expect(content.presentation.qcStatement.startsWith(english.auditorNotAudited)).toBe(true);
        expect(renderReportHtml(content).replace(/&#x27;/g, "'")).toContain(english.auditorNotAudited);
        expect((await reportPdfTexts(content)).join('\n')).toContain(english.auditorNotAudited);

        const second = await approved(f);
        await prisma.workItem.updateMany({ where: { sampleId: second }, data: { methodologyId: null } });
        await prisma.result.updateMany({ where: { sampleId: second }, data: { methodologyId: null } });
        const blocked = await generate(f, second);
        expect([blocked.status, blocked.body.code]).toEqual([409, 'REPORT_METHOD_REQUIRED']);
        // The certificate names the analysis as the catalogue calls it (#533 renamed it).
        const phName = (await prisma.analysis.findUnique({ where: { code: 'PH_H2O' } })).name;
        expect(blocked.body.error || blocked.body.message).toContain(phName);
        expect(await prisma.report.count({ where: { sampleId: second } })).toBe(0);
    });

    test('switching it off and on again: the rule of the moment the report is made counts', async () => {
        const f = await lab(), first = await approved(f), second = await approved(f);
        expect((await generate(f, first)).body.code).toBe('AUDITOR_OK_REQUIRED');
        await policy.change(f.manager, f.labId, { changes: [{ key: 'workflow.simpleAuditorOk', value: false }], reason: 'Our auditor left' });
        expect((await generate(f, first)).status).toBe(200);
        expect((await certificate(first)).auditorCheck.status).toBe('NOT_AUDITED');
        await policy.change(f.manager, f.labId, { changes: [{ key: 'workflow.simpleAuditorOk', value: true }], reason: 'A new auditor joined' });
        expect((await generate(f, second)).body.code).toBe('AUDITOR_OK_REQUIRED');
        // Only the manager changes the setting, and each change is in the audit log with its reason.
        await expect(policy.change(f.auditor, f.labId, { changes: [{ key: 'workflow.simpleAuditorOk', value: false }], reason: 'x' })).rejects.toMatchObject({ statusCode: 403 });
        const reasons = (await prisma.auditLog.findMany({ where: { labId: f.labId, action: 'UPDATE_POLICY' }, orderBy: { timestamp: 'asc' } })).map(row => JSON.parse(row.details).reason);
        expect(reasons).toEqual(expect.arrayContaining(['Our auditor left', 'A new auditor joined']));
    });

    test('setup: a simple laboratory with the auditor step on is not ready without an auditor', async () => {
        const f = await lab({ auditor: false });
        expect(await teamCheck(f.labId, 'PERSON_AUDITS')).toMatchObject({ status: 'block', params: { count: 0, invited: 0 } });
        await person(f.labId, 'AUDIT_USER');
        expect(await teamCheck(f.labId, 'PERSON_AUDITS')).toMatchObject({ status: 'ok', params: { count: 1 } });
        // With the step off, or on the full version, nobody asks for an auditor.
        const off = await lab({ auditor: false, auditorStep: false });
        expect(await teamCheck(off.labId, 'PERSON_AUDITS')).toBeUndefined();
        const full = await lab({ simple: false, auditor: false });
        expect(await teamCheck(full.labId, 'PERSON_AUDITS')).toBeUndefined();
    });

    test('a laboratory on the full version is not touched: no auditor line on its certificate', async () => {
        const text = fs.readFileSync(path.join(__dirname, '../../services/certificatePresentation.js'), 'utf8');
        expect(text).toContain('if (auditorRelease?.simple) {');
        expect(text).toContain('...(auditorCheck && { auditorCheck })');
        const f = await lab({ simple: false });
        expect(await require('../../services/auditorReleaseService').assertReleased(prisma, { id: 'none', assignedLab: f.labId })).toEqual({ required: false, simple: false });
    });

    test('every sentence is there in all five languages', () => {
        const client = file => fs.readFileSync(path.join(__dirname, '../../../client/src', file), 'utf8');
        const at = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);
        const holes = text => (text.match(/\{\{?[a-z]+\}?\}/gi) || []).sort();
        const clientKeys = ['auditorOk.stepOff', 'auditorOk.stepOffManager', 'setupReadiness.checks.PERSON_AUDITS.done', 'setupReadiness.checks.PERSON_AUDITS.todo',
            'setupReadiness.checks.PERSON_AUDITS.waiting', 'policies.keys.workflow_simpleAuditorOk', 'policies.help.workflow_simpleAuditorOk',
            'referenceSample.passDiff', 'referenceSample.failDiff', 'referenceSample.savedFailDiff', 'simpleAdvice.referenceDiff'];
        const serverKeys = ['resultReports.auditorNotAudited', 'resultReports.auditorChecked', 'policies.keys.workflow_simpleAuditorOk', 'policies.help.workflow_simpleAuditorOk'];
        const page = client('pages/AuditorOk.jsx');
        for (const key of clientKeys.slice(0, 2)) expect(page).toContain(`'${key}'`);
        for (const [keys, read] of [[clientKeys, locale => JSON.parse(client(`translations/${locale}.json`))],
            [serverKeys, locale => JSON.parse(fs.readFileSync(path.join(__dirname, '../../locales', `${locale}.json`), 'utf8'))]]) {
            const base = read('en');
            for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
                const tree = read(locale);
                for (const key of keys) {
                    expect([locale, key, typeof at(tree, key)]).toEqual([locale, key, 'string']);
                    if (!key.startsWith('setupReadiness')) expect([locale, key, holes(at(tree, key))]).toEqual([locale, key, holes(at(base, key))]);
                    if (locale !== 'en') expect([locale, key, at(tree, key) !== at(base, key)]).toEqual([locale, key, true]);
                }
            }
        }
    });
});
