/**
 * Register a sample not in Kobo.
 *
 * A Kobo project only admits samples that came through Kobo. When a bag arrives that the field team
 * never recorded in Kobo, reception can add it to the project from the project session or a delivery
 * box, after a warning and with a reason (or only a lab manager, when the project says so). The
 * sample is marked "Not in Kobo" until its field data is added in Kobo and synced to it.
 *
 * The sample ID must not conflict with any sample in the LIMS (any project, any status, case and
 * spaces ignored) nor with any Kobo record of the project, including the records hidden as
 * duplicates. When the project has Kobo ID rules, the ID must follow them.
 */
const { hasPermission } = require('../config/roles');
const fieldIdRules = require('./projectFieldIdService');

const KOBO_PROJECT_TYPES = new Set(['SOILFER_V1', 'KOBO_LINKED', 'GENERIC_KOBO']);
const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const RESERVED_PREFIXES = ['EXT-', 'S-'];      // temporary IDs the reception screen replaces
const DEPTHS = ['D1', 'D2'];

class NotInKoboError extends Error {
    constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; Object.assign(this, extra); }
}

const norm = value => String(value ?? '').trim().toUpperCase();
const parse = raw => { try { return typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {}); } catch { return {}; } };

async function isKoboProject(prisma, project) {
    if (!project) return false;
    if (KOBO_PROJECT_TYPES.has(project.projectType)) return true;
    return Boolean(await prisma.koboConfig.findFirst({ where: { projectCode: project.code }, select: { id: true } }));
}

/** Reception can, unless the project's rule "Samples not in Kobo need a lab manager" is on. */
function needsManager(project) {
    return Boolean(project && fieldIdRules.fieldIdRulesFor(project).notInKoboNeedsManager);
}
function canRegister(actor, project) {
    if (!actor || actor.isActive === false || !hasPermission(actor, 'RECEIVE_SAMPLE')) return false;
    return !needsManager(project) || hasPermission(actor, 'APPROVE_RESULTS');
}

/** Every reason the ID can't be used. An empty list means the ID is free. */
async function checkSampleId(prisma, { project, sampleId, siteId = null, depth = null, allowSampleId = null, koboRows = null }) {
    const id = String(sampleId ?? '').trim();
    const problems = [];
    const add = (code, message, extra = {}) => problems.push({ code, message, ...extra });

    if (!id) { add('ID_REQUIRED', 'Enter the sample ID written on the bag.'); return { id, problems }; }
    if (id.length > 120 || !ID_SHAPE.test(id)) add('ID_FORMAT', 'Use letters, numbers and - _ . / only, starting with a letter or number.');
    if (RESERVED_PREFIXES.some(prefix => id.toUpperCase().startsWith(prefix))) add('ID_RESERVED', `IDs starting with ${RESERVED_PREFIXES.join(' or ')} are temporary IDs of the reception screen.`);
    if (depth && !DEPTHS.includes(depth)) add('DEPTH_INVALID', 'Depth must be D1 (topsoil) or D2 (subsoil).');

    // 1. Any sample in the LIMS, any project and status, ignoring case and spaces.
    const clash = await prisma.$queryRawUnsafe(
        'SELECT "id", "originalId", "projectCode", "status" FROM "Sample" WHERE UPPER(TRIM("originalId")) = ? OR UPPER(TRIM("id")) = ? LIMIT 3', norm(id), norm(id));
    for (const row of clash) {
        if (allowSampleId && row.id === allowSampleId) continue;
        // Details only for a sample of the same project: other projects may belong to other labs.
        const here = project?.code && row.projectCode === project.code;
        add('ID_IN_USE', here ? `${row.originalId} is already a sample of ${project.code} (${row.status}).` : `${row.originalId} is already used by another sample in the LIMS.`,
            here ? { sampleId: row.id, ...(row.status === 'EXPECTED' ? { expected: true } : {}) } : {});
    }

    // 2. Kobo records of the project, including those hidden as duplicates or conflicting submissions.
    if (project?.code) {
        const rows = koboRows || (await require('./fieldRecordCheckService').checkProject(prisma, { projectCode: project.code, project })).rows;
        const kobo = rows.find(row => norm(row.fieldSampleId) === norm(id) && !(allowSampleId && row.sampleId === allowSampleId));
        if (kobo && !clash.some(row => row.id === kobo.sampleId)) {
            add('ID_IN_KOBO', `A Kobo record of ${project.code} already uses ${kobo.fieldSampleId}${kobo.siteId ? ` (site ${kobo.siteId})` : ''}. Receive that record instead, or fix it in Check Kobo records.`);
        }
    }

    // 3. The project's Kobo ID rules, when it has any.
    const rules = project ? fieldIdRules.fieldIdRulesFor(project) : null;
    if (rules) {
        const site = String(siteId ?? '').trim();
        if (rules.requireSitePrefix && site && !id.toUpperCase().startsWith(site.toUpperCase())) {
            add('ID_SITE_MISMATCH', `The sample ID should start with the site ID ${site}.`);
        }
        // The depth suffix (-T topsoil, -S subsoil) is checked only when the bag is said to be D1 or D2:
        // other bags, such as the horizons of a soil profile, have their own depths in cm and no suffix.
        const suffix = depth ? rules.suffixes?.[depth] : null;
        if (suffix && !id.toUpperCase().endsWith(String(suffix).toUpperCase())) {
            add('ID_DEPTH_MISMATCH', `${depth === 'D1' ? 'A topsoil (D1)' : 'A subsoil (D2)'} sample ID should end with ${suffix}.`);
        }
        if (rules.pattern) {
            let pattern = null;
            try { pattern = new RegExp(rules.pattern); } catch { pattern = null; }
            if (pattern && !pattern.test(id)) add('ID_PATTERN', 'The sample ID does not follow the ID pattern of this project.');
        }
    }
    return { id, problems };
}

/** Check many IDs at once (a delivery box): the project's Kobo records are read once. */
async function checkSampleIds(prisma, { project, sampleIds }) {
    const koboRows = project?.code ? (await require('./fieldRecordCheckService').checkProject(prisma, { projectCode: project.code, project })).rows : [];
    const results = [];
    for (const sampleId of sampleIds) {
        const result = await checkSampleId(prisma, { project, sampleId, koboRows });
        // A bag the project already expects (from Kobo) is not a conflict: it is received normally.
        const expected = result.problems.length && result.problems.every(p => p.expected) ? result.problems[0].sampleId : null;
        results.push(expected ? { ...result, problems: [], expectedSampleId: expected } : result);
    }
    return results;
}

/**
 * Sample IDs of a box that already belong to a received sample in the LIMS (any project,
 * any status except EXPECTED, which is a bag the project is still waiting for).
 * Details only for samples of the box's own project: other projects may belong to other labs.
 */
async function alreadyReceived(prisma, { project = null, sampleIds }) {
    const found = [];
    for (const sampleId of sampleIds) {
        const id = String(sampleId ?? '').trim();
        if (!id) continue;
        const rows = await prisma.$queryRawUnsafe(
            'SELECT "id", "originalId", "projectCode", "status" FROM "Sample" WHERE UPPER(TRIM("originalId")) = ? OR UPPER(TRIM("id")) = ? LIMIT 3', norm(id), norm(id));
        const row = rows.find(r => r.status !== 'EXPECTED');
        if (!row) continue;
        const here = project?.code && row.projectCode === project.code;
        found.push(here
            ? { sampleId: id, existingSampleId: row.id, projectCode: row.projectCode, status: row.status,
                message: `${row.originalId} was already received in ${row.projectCode} (${row.status}).` }
            : { sampleId: id, message: `${row.originalId} is already used by another sample in the LIMS.` });
    }
    return found;
}

/**
 * Check a "Register a sample not in Kobo" intake and return the metadata to store on the sample.
 * Throws a NotInKoboError the reception screen shows as it is.
 */
async function prepareRegistration(prisma, { body, user, project, existingSample = null }) {
    if (!project) throw new NotInKoboError(422, 'NOT_IN_KOBO_PROJECT_REQUIRED', 'Open the project reception session to register a sample not in Kobo.');
    // Same rule as the ID check (POST /api/kobo/not-in-kobo/check-ids): only a lab that works on the project may add to it.
    const memberLabIds = (await prisma.projectLab.findMany({ where: { projectCode: project.code }, select: { labId: true } })).map(row => row.labId);
    if (!require('./projectPolicyService').canReadProject(user, project, { memberLabIds })) throw new NotInKoboError(403, 'NOT_IN_KOBO_PROJECT_FORBIDDEN', `Your laboratory does not work on project ${project.code}.`);
    if (!await isKoboProject(prisma, project)) throw new NotInKoboError(422, 'NOT_IN_KOBO_NOT_KOBO_PROJECT', `Project ${project.code} doesn't use Kobo: register the sample normally.`);
    if (!canRegister(user, project)) throw new NotInKoboError(403, 'NOT_IN_KOBO_MANAGER_ONLY', `In project ${project.code}, only a lab manager can add a sample not in Kobo.`);
    const reason = String(body.notInKoboReason ?? '').trim();
    if (reason.length < 5) throw new NotInKoboError(422, 'NOT_IN_KOBO_REASON_REQUIRED', 'Give the reason the sample is not in Kobo (at least 5 characters).');
    const siteId = String(body.notInKoboSiteId ?? '').trim() || null;
    const depth = body.notInKoboDepth ? String(body.notInKoboDepth).trim().toUpperCase() : null;

    // A draft saved earlier for this registration may be completed; any other existing sample is a conflict.
    const earlier = existingSample && parse(existingSample.metadata).notInKobo;
    const { id, problems } = await checkSampleId(prisma, { project, sampleId: body.originalId, siteId, depth, allowSampleId: earlier ? existingSample.id : null });
    if (problems.length) throw new NotInKoboError(409, 'NOT_IN_KOBO_ID_CONFLICT', problems.map(p => p.message).join(' '), { problems });

    return {
        id,
        reason,
        metadata: {
            notInKobo: { status: 'OPEN', reason, registeredBy: user.username, registeredAt: new Date().toISOString(), siteId, depth },
            ...(siteId ? { site_id: siteId } : {}),
            ...(depth ? { depth } : {})
        }
    };
}

/** Close the flag once the sample's field data came from Kobo. Returns the metadata to store. */
function resolvedAfterKoboSync(meta, actor) {
    if (meta?.notInKobo?.status !== 'OPEN') return null;
    return { ...meta, notInKobo: { ...meta.notInKobo, status: 'RESOLVED', resolvedBy: actor?.username || 'SYSTEM', resolvedAt: new Date().toISOString() } };
}

const isOpen = meta => parse(meta)?.notInKobo?.status === 'OPEN';

module.exports = { NotInKoboError, isKoboProject, canRegister, needsManager, checkSampleId, checkSampleIds, alreadyReceived, prepareRegistration, resolvedAfterKoboSync, isOpen };
