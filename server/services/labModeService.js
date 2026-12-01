// Simple mode: one per-laboratory setting, `workflow.mode`, read from the same
// audited policy store as every other laboratory rule. Nothing here stores a
// second copy, so the Policies page, the setup wizard and this service can never
// disagree about which version a laboratory works with.
const policyService = require('./policyService');
const { hasPermission } = require('../config/roles');

const MODES = Object.freeze({ SIMPLE: 'SIMPLE', ADVANCED: 'ADVANCED' });

// The three jobs of simple mode and the existing role each one is.
// Simple mode adds no roles; it only offers fewer of them.
const SIMPLE_ROLES = Object.freeze({ manager: 'LAB_MANAGER', analyst: 'LAB_TECHNICIAN', auditor: 'AUDIT_USER' });

async function modeOf(labReference, context = {}) {
    if (!labReference) return MODES.ADVANCED;
    return policyService.get(labReference, 'workflow.mode', context);
}

async function isSimple(labReference, context = {}) {
    return await modeOf(labReference, context) === MODES.SIMPLE;
}

// What a signed-in person may know about their laboratory's version.
async function view(user, labReference, context = {}) {
    const db = context.db || require('../prisma');
    const lab = await policyService.resolveLab(labReference, db);
    await policyService.assertScope(user, lab, false, db);
    const resolved = await policyService.resolve(lab.id, 'workflow.mode', { ...context, db });
    let canSwitch = hasPermission(user, 'MANAGE_LAB_POLICIES');
    if (canSwitch) {
        try { await policyService.assertScope(user, lab, true, db); } catch { canSwitch = false; }
    }
    return { labId: lab.id, mode: resolved.value, policyVersion: resolved.version, canSwitch,
        roles: resolved.value === MODES.SIMPLE ? Object.values(SIMPLE_ROLES) : null };
}

module.exports = { MODES, SIMPLE_ROLES, modeOf, isSimple, view };
