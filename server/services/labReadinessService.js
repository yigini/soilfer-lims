// Lab setup readiness: one read-only answer to "can a real sample go from
// reception to a signed certificate in this lab?". The setup wizard and the
// readiness page both walk this list. Every rule value is read from the lab's
// own policy (policyService / qcRuleService), never assumed here.
const { randomUUID } = require('node:crypto');
const prisma = require('../prisma');
const policyService = require('./policyService');
const catalogue = require('./cataloguePolicy');
const { resolveDefaultSelections } = require('./methodResolution');
const { resolveEquipmentRequirement } = require('./workbenchReadinessService');
const referenceRules = require('./referenceMaterialRules');
const { isNonMeasurement } = require('./workItemKinds');
const analysisScope = require('./labAnalysisScope');

// The name the local-mode installer gives the first lab (seed.js).
const PLACEHOLDER_LAB_NAMES = new Set(['My Laboratory']);

// Step order is the order the wizard walks.
const STEPS = ['lab', 'rules', 'tests', 'instruments', 'referenceSoils', 'team', 'connections', 'tryIt', 'switchOn'];

// ok: done. block: a real sample would get stuck. later: fine to finish after go-live.
const STATUS_RANK = { ok: 0, later: 1, block: 2 };

function parseJson(value, fallback) {
    if (value == null || value === '') return fallback;
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return fallback; }
}

function validTimezone(value) {
    if (typeof value !== 'string' || !value.trim()) return false;
    try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}

function check(step, code, status, params = {}, fix = null) {
    return { step, code, status, params, fix };
}

function labScope(lab) {
    return [{ labId: lab.id }, { labId: lab.code }, { labId: null }];
}

async function labChecks(db, lab) {
    const branding = parseJson(lab.branding, {}) || {};
    const support = await db.helpSupportConfig.findUnique({ where: { labId: lab.id } });
    const settingsFix = { path: '/admin/labs', query: { labId: lab.id, tab: 'settings' } };
    const brandingFix = { path: '/admin', query: { tab: 'branding' } };
    const name = typeof lab.name === 'string' ? lab.name.trim() : '';
    const contact = [branding.contactEmail, lab.email, support?.contactValue]
        .find(value => typeof value === 'string' && value.trim());
    return [
        check('lab', 'LAB_NAME', name && !PLACEHOLDER_LAB_NAMES.has(name) ? 'ok' : 'block', { name }, settingsFix),
        check('lab', 'LAB_TIMEZONE', validTimezone(lab.timezone) ? 'ok' : 'block', { timezone: lab.timezone || null }, settingsFix),
        check('lab', 'SUPPORT_CONTACT', contact ? 'ok' : 'block', {}, brandingFix),
        check('lab', 'LAB_LOGO', typeof branding.logoUrl === 'string' && branding.logoUrl.trim() ? 'ok' : 'later', {}, brandingFix)
    ];
}

async function ruleChecks(db, lab) {
    const policy = await db.labPolicy.findUnique({ where: { labId: lab.id } });
    return [check('rules', 'RULE_SET_CHOSEN', policy?.presetCode ? 'ok' : 'block',
        { presetCode: policy?.presetCode || null }, { path: '/lab-policies' })];
}

// The analyses a lab really runs are the ones its manager ticked in the wizard.
// A lab that has not answered falls back to every package its reception can see.
async function testChecks(db, lab, opened) {
    const fix = { path: '/setup/wizard', query: { step: 'tests' } };
    const scope = analysisScope.codesOf(lab);
    const inScope = codes => !scope || codes.every(code => scope.includes(code));
    const groups = await db.analysisGroup.findMany({ where: { OR: labScope(lab) }, orderBy: { name: 'asc' } });
    const usable = [], broken = [];
    for (const group of groups) {
        const codes = parseJson(group.analyses, null);
        if (!Array.isArray(codes) || !codes.length) { if (group.labId) broken.push(group.name); continue; }
        // A shared package that holds analyses this lab does not run is simply not offered to it.
        if (!inScope(codes)) { if (group.labId) broken.push(group.name); continue; }
        const selection = await catalogue.validateSelection(codes, { labId: lab.id, db });
        if (selection.valid) usable.push({ name: group.name, codes });
        else if (group.labId || !scope) broken.push(group.name);
    }
    const checks = [];
    // An open lab that never answered keeps working as before; a new lab is asked.
    if (scope || !opened) checks.push(check('tests', 'ANALYSES_CHOSEN', scope ? 'ok' : 'block', { count: scope?.length || 0 }, fix));
    checks.push(check('tests', 'TEST_GROUP', usable.length ? 'ok' : 'block', { count: usable.length }, fix));
    for (const name of broken) checks.push(check('tests', 'TEST_GROUP_NOT_ORDERABLE', usable.length ? 'later' : 'block', { name }, fix));
    return { checks, codes: scope || [...new Set(usable.flatMap(group => group.codes))] };
}

async function testsWithMethods(db, lab, codes) {
    if (!codes.length) return [];
    const [analyses, defaults] = await Promise.all([
        db.analysis.findMany({ where: { code: { in: codes } }, select: { code: true, name: true, unitCode: true } }),
        resolveDefaultSelections(codes, lab.id, db)
    ]);
    const byCode = new Map(analyses.map(row => [row.code, row]));
    return codes.map(code => ({ code, name: byCode.get(code)?.name || code, unit: byCode.get(code)?.unitCode || null,
        methodologyId: defaults.get(code)?.method?.id || null }));
}

function assetReady(view, now) {
    if (view.status !== 'IN_SERVICE') return false;
    if (['BLOCKED', 'NOT_CONFIGURED'].includes(view.readiness)) return false;
    const due = view.qualification?.nextCalibrationDueDate;
    if (view.qualification?.calibrationStatus === 'OVERDUE') return false;
    return !(due && new Date(due).getTime() < now.getTime());
}

async function instrumentChecks(db, lab, tests, now) {
    const fix = { path: '/equipment' };
    const checks = [];
    const qualification = require('./equipmentQualificationService');
    for (const test of tests) {
        const requirement = await resolveEquipmentRequirement(db, { analysis: test.code, methodologyId: test.methodologyId }, lab.id);
        if (!requirement.isRequired) continue;
        const assets = requirement.eligibleIds.length ? await db.equipmentAsset.findMany({
            where: { id: { in: requirement.eligibleIds }, labId: lab.id }, include: { qualification: true } }) : [];
        const views = await Promise.all(assets.map(asset => qualification.equipmentView(asset, { db, now })));
        const status = views.some(view => assetReady(view, now)) ? 'ok' : 'block';
        checks.push(check('instruments', assets.length ? 'INSTRUMENT_READY' : 'INSTRUMENT_LINKED', status,
            { test: test.name, analysisCode: test.code }, fix));
    }
    if (!checks.length) {
        const count = await db.equipmentAsset.count({ where: { labId: lab.id, status: 'IN_SERVICE' } });
        checks.push(check('instruments', 'INSTRUMENTS_ADDED', count ? 'ok' : 'later', { count }, fix));
    }
    return checks;
}

function hasCurrentValue(material, test) {
    return (material.values || []).some(value => value.analysisCode === test.code && !value.supersededAt &&
        (!value.methodologyId || value.methodologyId === test.methodologyId));
}

async function referenceChecks(db, lab, tests, now) {
    const fix = { path: '/admin', query: { tab: 'quality' } };
    const qcRules = require('./qcRuleService');
    const materials = await db.referenceMaterial.findMany({ where: { labId: lab.id, kind: { in: ['LRM', 'CRM'] } },
        include: { values: true, inventoryLot: true } });
    const usable = materials.filter(material => referenceRules.eligibility(material, now).eligible);
    // One line per kind of soil, listing the tests still missing a value, so a
    // lab running 30 tests sees one clear job rather than 30 rows.
    const needs = { LRM: { needed: 0, missing: [], severity: 'ok' }, CRM: { needed: 0, missing: [], severity: 'ok' } };
    for (const test of tests) {
        if (isNonMeasurement({ analysis: test.code })) continue;
        const context = { db, analysisCode: test.code, methodologyId: test.methodologyId };
        if (await policyService.get(lab.id, 'qc.requireBatchQc', context) === 'NOT_REQUIRED') continue;
        const mode = await policyService.get(lab.id, 'qc.mode', context);
        const severity = mode === 'REQUIRED_BLOCKING' ? 'block' : mode === 'REQUIRED_WARN' ? 'later' : null;
        if (!severity) continue;
        const rule = await qcRules.resolve(lab.id, test.code, context);
        for (const [kind, needed] of [['LRM', rule.resolved.lrmPerBatch.value > 0], ['CRM', rule.resolved.crmEveryNBatches.value > 0]]) {
            if (!needed) continue;
            needs[kind].needed += 1;
            if (usable.some(material => material.kind === kind && hasCurrentValue(material, test))) continue;
            needs[kind].missing.push({ name: test.name, analysisCode: test.code, unit: test.unit, methodologyId: test.methodologyId });
            if (STATUS_RANK[severity] > STATUS_RANK[needs[kind].severity]) needs[kind].severity = severity;
        }
    }
    return Object.entries(needs).filter(([, row]) => row.needed).map(([kind, row]) =>
        check('referenceSoils', kind === 'LRM' ? 'CHECK_SOIL_VALUE' : 'CERTIFIED_SOIL_VALUE', row.severity,
            { count: row.missing.length, needed: row.needed, tests: row.missing }, fix));
}

async function teamChecks(db, lab, now, mode) {
    const fix = { path: '/admin/labs', query: { labId: lab.id, tab: 'people' } };
    const users = await db.user.findMany({ where: { labId: lab.id, isActive: true }, select: { role: true, mustChangePassword: true } });
    const count = role => users.filter(user => user.role === role).length;
    const managers = count('LAB_MANAGER'), technicians = count('LAB_TECHNICIAN'), reception = count('SAMPLE_RECEPTION'), auditors = count('AUDIT_USER');
    const auditorAsked = mode === 'SIMPLE' && await require('./auditorReleaseService').stepOn(db, lab.id);
    const pending = users.filter(user => user.mustChangePassword).length;
    const invites = await db.staffInvitation.findMany({ where: { labId: lab.id, isConsumed: false, isRevoked: false, expiresAt: { gt: now } },
        select: { role: true } });
    const invited = role => invites.filter(row => row.role === role).length;
    const checks = [
        // A manager can receive samples and enter results too, so a missing
        // receptionist or technician slows the lab down but stops nothing.
        check('team', 'PERSON_SIGNS', managers ? 'ok' : 'block', { count: managers, invited: invited('LAB_MANAGER') }, fix),
        // The simple version has three jobs and the manager receives the samples,
        // so a simple laboratory is not asked for a reception person.
        ...(mode === 'SIMPLE' ? [] : [check('team', 'PERSON_RECEIVES', reception ? 'ok' : managers ? 'later' : 'block', { count: reception, invited: invited('SAMPLE_RECEPTION') }, fix)]),
        check('team', 'PERSON_TESTS', technicians ? 'ok' : managers ? 'later' : 'block', { count: technicians, invited: invited('LAB_TECHNICIAN') }, fix),
        // On the simple version no report leaves without the auditor's OK, and nobody else can
        // give it. So while that step is on, a laboratory without an auditor is not ready.
        ...(auditorAsked ? [check('team', 'PERSON_AUDITS', auditors ? 'ok' : 'block', { count: auditors, invited: invited('AUDIT_USER') }, fix)] : [])
    ];
    // review.secondPersonRequired is not enforced anywhere yet, so the check
    // does not ask a lab for a second signer on its behalf.
    // Someone invited who has not opened their link has not signed in either, so
    // "everyone has signed in" waits for them too.
    const notSignedIn = pending + invites.length;
    checks.push(check('team', 'EVERYONE_SIGNED_IN', notSignedIn ? 'later' : 'ok', { count: notSignedIn, invited: invites.length }, fix));
    return checks;
}

// Answers the manager gave in the wizard that no other record holds.
const SETUP_ANSWERS = { kobo: ['YES', 'NO'], labelPrinter: ['HAS', 'NONE'] };
function setupAnswers(lab) {
    const answers = parseJson(lab.settings, {})?.setupAnswers;
    return answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {};
}

async function connectionChecks(db, lab) {
    if (setupAnswers(lab).kobo !== 'YES') return [];
    // The wizard's own page makes the project and the connection, so the fix leads back there.
    const fix = { path: '/setup/wizard', query: { step: 'connections' } };
    const links = await db.koboConfig.findMany({ where: { labId: { in: [lab.id, lab.code].filter(Boolean) } }, select: { isActive: true } });
    if (!links.length) return [check('connections', 'KOBO_CONNECTED', 'later', {}, fix)];
    // A connection KoboToolbox did not accept is saved but switched off; it brings no samples until it is corrected.
    return [links.some(link => link.isActive) ? check('connections', 'KOBO_CONNECTED', 'ok', {}, fix) : check('connections', 'KOBO_NOT_VERIFIED', 'later', {}, fix)];
}

// In a network of labs, a platform administrator switches each new lab on.
// Until then reception cannot give a sample its code, so the lab is not ready.
// A laboratory that is switched off takes no samples. A new one (SETUP) switches itself on when
// its setup is finished and it is opened, so it only gets a note. One that was paused or closed
// is a real stop: a platform administrator has to switch it back on.
async function lifecycleStatus(db, lab) {
    if (lab.isActive) return 'ACTIVE';
    try { return (await require('./labLifecycleService').getLabOperationalState(lab.id, db))?.operationalStatus || null; } catch { return null; }
}
function switchOnChecks(lab, status) {
    if (lab.isActive || status === 'SETUP') return [];
    return [check('switchOn', 'LAB_SWITCHED_ON', 'block', { status }, { path: '/setup/wizard', query: { step: 'ready' } })];
}

async function tryItChecks(db, lab) {
    const fix = { path: '/setup/wizard', query: { step: 'tryIt' } };
    if (setupAnswers(lab).labelPrinter === 'NONE') return [check('tryIt', 'NO_LABEL_PRINTER', 'ok', {}, fix)];
    const printed = await db.labelPrintEvent.findFirst({ where: { sample: { OR: [{ assignedLab: lab.id }, { labId: lab.id }, { labId: lab.code }] } },
        select: { id: true } });
    const tested = parseJson(lab.settings, {})?.setupLabelTest;
    return [check('tryIt', 'LABEL_PRINTED', printed || tested?.at ? 'ok' : 'later', {}, fix)];
}

// A lab is "open" once its manager pressed "Open the lab" at the end of the
// wizard, or once it holds a sample. An open lab is never sent back into the
// wizard by itself; anything left stays on the dashboard card.
async function isOpened(db, lab) {
    if (parseJson(lab.settings, {})?.setupOpenedAt) return true;
    const sample = await db.sample.findFirst({ where: { OR: [{ assignedLab: lab.id }, { labId: lab.id }, { labId: lab.code }] }, select: { id: true } });
    return Boolean(sample);
}

async function saveSetup(user, labId, input, options = {}) {
    const db = options.db || prisma;
    const now = options.now || new Date();
    if (!canManage(user, labId)) throw Object.assign(new Error('You cannot set up this laboratory.'), { statusCode: 403, code: 'READINESS_FORBIDDEN' });
    const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const keys = Object.keys(body);
    const invalid = !keys.length || keys.some(key => key === 'opened' ? body.opened !== true : !SETUP_ANSWERS[key]?.includes(body[key]));
    if (invalid) throw Object.assign(new Error('That setup answer is not valid.'), { statusCode: 400, code: 'SETUP_ANSWER_INVALID' });
    if (body.opened && !(await evaluate(labId, { db, now })).ready) {
        throw Object.assign(new Error('This laboratory still has setup steps to finish before it can open.'), { statusCode: 409, code: 'SETUP_NOT_READY' });
    }
    return db.$transaction(async tx => {
        const lab = await tx.lab.findUnique({ where: { id: labId }, select: { id: true, settings: true } });
        if (!lab) throw Object.assign(new Error('Laboratory not found.'), { statusCode: 404, code: 'LAB_NOT_FOUND' });
        const stored = parseJson(lab.settings, {});
        const settings = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
        const answers = { ...(settings.setupAnswers && typeof settings.setupAnswers === 'object' ? settings.setupAnswers : {}) };
        for (const key of keys) if (key !== 'opened') answers[key] = body[key];
        settings.setupAnswers = answers;
        if (body.opened && !settings.setupOpenedAt) settings.setupOpenedAt = now.toISOString();
        // Opening a new laboratory is what switches it on; reception refuses samples before that.
        if (body.opened) await require('./labLifecycleService').activateAfterSetup(user, lab.id, tx);
        await tx.lab.update({ where: { id: lab.id }, data: { settings: JSON.stringify(settings) } });
        await tx.auditLog.create({ data: {
            id: randomUUID(), entity: 'LAB', entityId: lab.id, action: body.opened ? 'SETUP_OPENED' : 'SETUP_ANSWER',
            details: `Setup wizard: ${keys.map(key => `${key}=${body[key]}`).join(', ')}`, performedBy: user.username, labId: lab.id, timestamp: now
        } });
        return { answers, opened: Boolean(settings.setupOpenedAt) };
    });
}

// The wizard's printer test: a label that belongs to no sample is printed and
// scanned back. Only the fact that it worked is kept, on the lab and in the audit log.
const LABEL_TEST_CODE = /^TEST-[A-Z0-9]{6}$/;
async function recordLabelTest(user, labId, input, options = {}) {
    const db = options.db || prisma;
    const now = options.now || new Date();
    if (!canManage(user, labId)) throw Object.assign(new Error('You cannot set up this laboratory.'), { statusCode: 403, code: 'READINESS_FORBIDDEN' });
    const code = typeof input?.code === 'string' ? input.code.trim() : '';
    const scanned = typeof input?.scanned === 'string' ? input.scanned.trim() : '';
    if (!LABEL_TEST_CODE.test(code)) throw Object.assign(new Error('That is not a test label code.'), { statusCode: 400, code: 'LABEL_TEST_CODE_INVALID' });
    if (scanned !== code) throw Object.assign(new Error('The scanned code does not match the test label.'), { statusCode: 409, code: 'LABEL_TEST_MISMATCH' });
    return db.$transaction(async tx => {
        const lab = await tx.lab.findUnique({ where: { id: labId }, select: { id: true, settings: true } });
        if (!lab) throw Object.assign(new Error('Laboratory not found.'), { statusCode: 404, code: 'LAB_NOT_FOUND' });
        const settings = parseJson(lab.settings, {});
        const record = { at: now.toISOString(), by: user.username, code };
        await tx.lab.update({ where: { id: lab.id }, data: { settings: JSON.stringify({ ...(settings && typeof settings === 'object' ? settings : {}), setupLabelTest: record }) } });
        await tx.auditLog.create({ data: {
            id: randomUUID(), entity: 'LAB', entityId: lab.id, action: 'SETUP_LABEL_TEST',
            details: `Setup wizard: test label ${code} printed and scanned back`, performedBy: user.username, labId: lab.id, timestamp: now
        } });
        return record;
    });
}

function summarize(lab, checks, now) {
    const steps = STEPS.map(key => {
        const rows = checks.filter(row => row.step === key);
        const worst = rows.reduce((top, row) => STATUS_RANK[row.status] > STATUS_RANK[top] ? row.status : top, 'ok');
        return { key, status: worst, checks: rows };
    });
    const blocking = checks.filter(row => row.status === 'block').length;
    const later = checks.filter(row => row.status === 'later').length;
    // The wizard prefills its first step from these fields; same access as the roster.
    const profile = { name: lab.name, timezone: lab.timezone || null, email: lab.email || null, city: lab.city || null,
        address: lab.address || null, phone: lab.phone || null, country: lab.country || null };
    return { labId: lab.id, labName: lab.name, profile, evaluatedAt: now.toISOString(),
        ready: blocking === 0, result: blocking ? 'ALMOST' : later ? 'READY_WITH_LATER' : 'READY',
        counts: { block: blocking, later, ok: checks.length - blocking - later }, answers: setupAnswers(lab), steps };
}

// What the lab's next sample codes will look like, from its own numbering
// policy. Read-only: no counter is touched, so the preview costs no number.
async function sampleCodePreview(db, lab, now) {
    try {
        const { formatCode } = require('./sampleCodeService');
        const { publicationYear } = require('./reportNumberService');
        const format = await policyService.get(lab.id, 'sample.codeFormat', { db });
        const needsProject = format.includes('{PROJECT}');
        const year = publicationYear(now, lab.timezone);
        const make = sequence => formatCode(format, { labCode: lab.code, year, sequence, projectCode: needsProject ? 'PROJECT' : undefined });
        return { format, labCode: lab.code, examples: [make(1), make(2)], needsProject, hasCheck: format.includes('{CHK}'),
            hasYear: /\{YY(YY)?\}/.test(format) };
    } catch {
        return null;
    }
}

async function evaluate(labReference, options = {}) {
    const db = options.db || prisma;
    const now = options.now || new Date();
    const lab = await policyService.resolveLab(labReference, db);
    if (!lab) throw Object.assign(new Error('Laboratory not found.'), { statusCode: 404, code: 'LAB_NOT_FOUND' });
    const opened = await isOpened(db, lab);
    const status = await lifecycleStatus(db, lab);
    const tests = await testChecks(db, lab, opened);
    const withMethods = await testsWithMethods(db, lab, tests.codes);
    const mode = await require('./labModeService').modeOf(lab.id, { db });
    const checks = [
        ...await labChecks(db, lab),
        ...await ruleChecks(db, lab),
        ...tests.checks,
        ...await instrumentChecks(db, lab, withMethods, now),
        ...await referenceChecks(db, lab, withMethods, now),
        ...await teamChecks(db, lab, now, mode),
        ...await connectionChecks(db, lab),
        ...await tryItChecks(db, lab),
        ...switchOnChecks(lab, status)
    ];
    return { ...summarize(lab, checks, now), mode, opened, active: Boolean(lab.isActive), switchesOnWhenOpened: !lab.isActive && status === 'SETUP', sampleCode: await sampleCodePreview(db, lab, now) };
}

// Same access as the lab staff roster: platform admins, national users for
// their countries, and a lab manager for their own lab.
async function canView(user, labId, db = prisma) {
    if (!user) return false;
    if (user.role === 'SUPER_ADMIN') return true;
    if (user.role === 'LAB_MANAGER') return Boolean(user.labId) && user.labId === labId;
    if (user.role === 'MASTER_USER') {
        const lab = await db.lab.findUnique({ where: { id: labId }, select: { country: true } });
        const countries = Array.isArray(user.countries) ? user.countries : parseJson(user.countries, []);
        return Boolean(lab) && Array.isArray(countries) && countries.includes(lab.country);
    }
    return false;
}

// Changing a lab's setup is for the lab's own manager and for a platform
// administrator. A national user may look (canView) but answers nothing for the lab.
function canManage(user, labId) {
    if (!user) return false;
    if (user.role === 'SUPER_ADMIN') return true;
    return user.role === 'LAB_MANAGER' && Boolean(user.labId) && user.labId === labId;
}

module.exports = { evaluate, canView, canManage, recordLabelTest, saveSetup, sampleCodePreview, STEPS, PLACEHOLDER_LAB_NAMES };
