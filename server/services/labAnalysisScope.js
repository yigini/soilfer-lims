// The analyses a lab says it runs. The manager ticks them in the setup wizard;
// readiness, reception and the wizard's later steps then ask only about those.
// A lab that never answered keeps the old behaviour: every package it can see.
const { randomUUID } = require('node:crypto');
const prisma = require('../prisma');
const catalogue = require('./cataloguePolicy');
const { resolveDefaultSelections, isAvailable } = require('./methodResolution');

const MAX_CODES = 400;

function parseJson(value, fallback) {
    if (value == null || value === '') return fallback;
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return fallback; }
}

function fail(statusCode, code, message, extra = {}) {
    return Object.assign(new Error(message), { statusCode, code, ...extra });
}

// The saved list, or null when the lab has not answered yet.
function codesOf(lab) {
    const codes = parseJson(lab?.settings, {})?.analysisScope?.codes;
    return Array.isArray(codes) && codes.length && codes.every(code => typeof code === 'string') ? codes : null;
}

async function forLab(labId, db = prisma) {
    if (!labId) return null;
    const lab = await db.lab.findUnique({ where: { id: labId }, select: { settings: true } });
    return codesOf(lab);
}

function visibleTo(labId) {
    return { OR: [{ labId }, { labId: null }] };
}

// Everything the tick list shows: each analysis the lab could run, the methods
// to choose from, and the packages reception would get from the current answer.
async function options(labId, { db = prisma } = {}) {
    const lab = await db.lab.findUnique({ where: { id: labId }, select: { id: true, settings: true } });
    if (!lab) throw fail(404, 'LAB_NOT_FOUND', 'Laboratory not found.');
    const [analyses, groups] = await Promise.all([
        db.analysis.findMany({ where: { ...visibleTo(lab.id), status: 'active' },
            include: { category: true, methodologies: { where: visibleTo(lab.id), orderBy: { name: 'asc' } } }, orderBy: { name: 'asc' } }),
        db.analysisGroup.findMany({ where: visibleTo(lab.id), orderBy: { name: 'asc' } })
    ]);
    const defaults = await resolveDefaultSelections(analyses.map(row => row.code), lab.id, db);
    const packages = groups.map(group => ({ id: group.id, name: group.name, own: group.labId === lab.id,
        analyses: (parseJson(group.analyses, []) || []).filter(code => typeof code === 'string') }));
    // "Common" is whatever the shared packages hold, so the short list follows the catalogue.
    const common = new Set(packages.filter(group => !group.own).flatMap(group => group.analyses));
    const rows = analyses.filter(row => catalogue.configurationIssues(row).length === 0).map(row => ({
        code: row.code, name: row.name, matrix: row.matrix, unit: row.unitCode || row.units || null,
        categoryId: row.categoryId || null, category: row.category?.name || null, common: common.has(row.code),
        methodId: defaults.get(row.code)?.method?.id || null,
        // More than one default and none chosen: the manager has to pick before it can be ordered.
        needsMethod: Boolean(defaults.get(row.code)?.error),
        methods: row.methodologies.map(method => ({ id: method.id, name: method.name, standard: method.standard || null }))
    }));
    return { chosen: codesOf(lab), analyses: rows, packages };
}

// Same rule as the existing lab method defaults route: only the lab's own
// people or a platform admin change what a lab runs and which methods it uses.
function canChange(user, labId) {
    return Boolean(user) && (user.role === 'SUPER_ADMIN' || (Boolean(user.labId) && user.labId === labId));
}

async function save(user, labId, input, { db = prisma, now = new Date() } = {}) {
    if (!canChange(user, labId)) throw fail(403, 'SETUP_ANALYSES_FORBIDDEN', 'Only this laboratory can change the analyses it runs.');
    const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const codes = body.codes;
    if (!Array.isArray(codes) || !codes.length || codes.length > MAX_CODES || codes.some(code => typeof code !== 'string' || !code.trim()) ||
        new Set(codes).size !== codes.length) {
        throw fail(400, 'SETUP_ANALYSES_INVALID', 'Choose at least one analysis from the list.');
    }
    const methods = body.methods == null ? {} : body.methods;
    if (typeof methods !== 'object' || Array.isArray(methods) ||
        Object.entries(methods).some(([code, id]) => !codes.includes(code) || typeof id !== 'string' || !id.trim())) {
        throw fail(400, 'SETUP_ANALYSES_INVALID', 'Each method must belong to an analysis you chose.');
    }
    const result = await db.$transaction(async tx => {
        const lab = await tx.lab.findUnique({ where: { id: labId }, select: { id: true, settings: true } });
        if (!lab) throw fail(404, 'LAB_NOT_FOUND', 'Laboratory not found.');
        const chosenMethods = [];
        for (const [analysisCode, methodologyId] of Object.entries(methods)) {
            const method = await tx.methodology.findUnique({ where: { id: methodologyId } });
            if (!isAvailable(method, analysisCode, lab.id)) throw fail(400, 'SETUP_METHOD_INVALID', 'A method does not belong to its analysis or to this laboratory.');
            chosenMethods.push(`${analysisCode}=${method.name} [${methodologyId}]`);
            await tx.labMethodDefault.upsert({ where: { labId_analysisCode: { labId: lab.id, analysisCode } },
                update: { methodologyId }, create: { labId: lab.id, analysisCode, methodologyId } });
        }
        // Checked after the methods are saved, so a method chosen here counts.
        const selection = await catalogue.validateSelection(codes, { labId: lab.id, db: tx });
        if (!selection.valid) throw fail(400, 'SETUP_ANALYSES_NOT_ORDERABLE', selection.error, { issues: selection.issues });
        const stored = parseJson(lab.settings, {});
        const settings = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
        settings.analysisScope = { codes, at: now.toISOString(), by: user.username };
        await tx.lab.update({ where: { id: lab.id }, data: { settings: JSON.stringify(settings) } });
        await tx.auditLog.create({ data: {
            id: randomUUID(), entity: 'LAB', entityId: lab.id, action: 'SETUP_ANALYSES',
            details: `Setup wizard: the lab runs ${codes.length} analyses (${codes.join(', ')}); method choices saved: ${chosenMethods.length ? chosenMethods.join('; ') : 'none'}`,
            performedBy: user.username, labId: lab.id, timestamp: now
        } });
        return { chosen: codes };
    });
    require('./analysisService').invalidateCache();
    return result;
}

module.exports = { codesOf, forLab, options, save, canChange };
