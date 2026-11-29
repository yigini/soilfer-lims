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

// The name the local-mode installer gives the first lab (seed.js).
const PLACEHOLDER_LAB_NAMES = new Set(['My Laboratory']);

// Step order is the order the wizard walks.
const STEPS = ['lab', 'rules', 'tests', 'instruments', 'referenceSoils', 'team', 'tryIt'];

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

// The tests a lab really runs are the tests in the groups its reception orders from.
async function testChecks(db, lab) {
    const fix = { path: '/admin', query: { tab: 'analysis' } };
    const groups = await db.analysisGroup.findMany({ where: { OR: labScope(lab) }, orderBy: { name: 'asc' } });
    const usable = [], broken = [];
    for (const group of groups) {
        const codes = parseJson(group.analyses, null);
        if (!Array.isArray(codes) || !codes.length) { broken.push(group.name); continue; }
        const selection = await catalogue.validateSelection(codes, { labId: lab.id, db });
        (selection.valid ? usable : broken).push(selection.valid ? { name: group.name, codes } : group.name);
    }
    const codes = [...new Set(usable.flatMap(group => group.codes))];
    const checks = [check('tests', 'TEST_GROUP', usable.length ? 'ok' : 'block', { count: usable.length }, fix)];
    for (const name of broken) checks.push(check('tests', 'TEST_GROUP_NOT_ORDERABLE', usable.length ? 'later' : 'block', { name }, fix));
    return { checks, codes };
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

async function teamChecks(db, lab, now) {
    const fix = { path: '/admin/labs', query: { labId: lab.id, tab: 'people' } };
    const users = await db.user.findMany({ where: { labId: lab.id, isActive: true }, select: { role: true, mustChangePassword: true } });
    const count = role => users.filter(user => user.role === role).length;
    const managers = count('LAB_MANAGER'), technicians = count('LAB_TECHNICIAN'), reception = count('SAMPLE_RECEPTION');
    const secondPerson = await policyService.get(lab.id, 'review.secondPersonRequired', { db });
    const pending = users.filter(user => user.mustChangePassword).length;
    const invites = await db.staffInvitation.findMany({ where: { labId: lab.id, isConsumed: false, isRevoked: false, expiresAt: { gt: now } },
        select: { role: true } });
    const invited = role => invites.filter(row => row.role === role).length;
    const checks = [
        // A manager can receive samples and enter results too, so a missing
        // receptionist or technician slows the lab down but stops nothing.
        check('team', 'PERSON_SIGNS', managers ? 'ok' : 'block', { count: managers }, fix),
        check('team', 'PERSON_RECEIVES', reception ? 'ok' : managers ? 'later' : 'block', { count: reception, invited: invited('SAMPLE_RECEPTION') }, fix),
        check('team', 'PERSON_TESTS', technicians ? 'ok' : managers ? 'later' : 'block', { count: technicians, invited: invited('LAB_TECHNICIAN') }, fix)
    ];
    if (secondPerson) checks.push(check('team', 'SECOND_SIGNER', managers >= 2 ? 'ok' : 'later', { count: managers }, fix));
    checks.push(check('team', 'EVERYONE_SIGNED_IN', pending ? 'later' : 'ok', { count: pending }, fix));
    return checks;
}

async function tryItChecks(db, lab) {
    const printed = await db.labelPrintEvent.findFirst({ where: { sample: { OR: [{ assignedLab: lab.id }, { labId: lab.id }, { labId: lab.code }] } },
        select: { id: true } });
    const tested = parseJson(lab.settings, {})?.setupLabelTest;
    return [check('tryIt', 'LABEL_PRINTED', printed || tested?.at ? 'ok' : 'later', {}, { path: '/setup/wizard', query: { step: 'tryIt' } })];
}

// The wizard's printer test: a label that belongs to no sample is printed and
// scanned back. Only the fact that it worked is kept, on the lab and in the audit log.
const LABEL_TEST_CODE = /^TEST-[A-Z0-9]{6}$/;
async function recordLabelTest(user, labId, input, options = {}) {
    const db = options.db || prisma;
    const now = options.now || new Date();
    if (!await canView(user, labId, db)) throw Object.assign(new Error('You cannot set up this laboratory.'), { statusCode: 403, code: 'READINESS_FORBIDDEN' });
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
        counts: { block: blocking, later, ok: checks.length - blocking - later }, steps };
}

async function evaluate(labReference, options = {}) {
    const db = options.db || prisma;
    const now = options.now || new Date();
    const lab = await policyService.resolveLab(labReference, db);
    if (!lab) throw Object.assign(new Error('Laboratory not found.'), { statusCode: 404, code: 'LAB_NOT_FOUND' });
    const tests = await testChecks(db, lab);
    const withMethods = await testsWithMethods(db, lab, tests.codes);
    const checks = [
        ...await labChecks(db, lab),
        ...await ruleChecks(db, lab),
        ...tests.checks,
        ...await instrumentChecks(db, lab, withMethods, now),
        ...await referenceChecks(db, lab, withMethods, now),
        ...await teamChecks(db, lab, now),
        ...await tryItChecks(db, lab)
    ];
    return summarize(lab, checks, now);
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

module.exports = { evaluate, canView, recordLabelTest, STEPS, PLACEHOLDER_LAB_NAMES };
