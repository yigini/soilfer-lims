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

/**
 * Samples whose ID or originalId equals one of the given IDs (case and spaces ignored), read in a few
 * queries instead of one per ID: Map(normalised ID -> up to 3 rows).
 */
const LOOKUP_CHUNK = 400;   // two lists per query stay under SQLite's 999 bound parameters
async function samplesByIds(prisma, sampleIds) {
    const keys = [...new Set(sampleIds.map(norm).filter(Boolean))];
    const found = new Map(keys.map(key => [key, []]));
    for (let i = 0; i < keys.length; i += LOOKUP_CHUNK) {
        const chunk = keys.slice(i, i + LOOKUP_CHUNK);
        const marks = chunk.map(() => '?').join(',');
        const rows = await prisma.$queryRawUnsafe(
            `SELECT "id", "originalId", "projectCode", "status" FROM "Sample" WHERE UPPER(TRIM("originalId")) IN (${marks}) OR UPPER(TRIM("id")) IN (${marks})`,
            ...chunk, ...chunk);
        for (const row of rows) {
            for (const key of new Set([norm(row.originalId), norm(row.id)])) {
                const list = found.get(key);
                if (list && list.length < 3 && !list.some(r => r.id === row.id)) list.push(row);
            }
        }
    }
    return found;
}

/** Every reason the ID can't be used. An empty list means the ID is free. */
async function checkSampleId(prisma, { project, sampleId, siteId = null, depth = null, allowSampleId = null, koboRows = null, lookup = null }) {
    const id = String(sampleId ?? '').trim();
    const problems = [];
    const add = (code, message, extra = {}) => problems.push({ code, message, ...extra });

    if (!id) { add('ID_REQUIRED', 'Enter the sample ID written on the bag.'); return { id, problems }; }
    if (id.length > 120 || !ID_SHAPE.test(id)) add('ID_FORMAT', 'Use letters, numbers and - _ . / only, starting with a letter or number.');
    if (RESERVED_PREFIXES.some(prefix => id.toUpperCase().startsWith(prefix))) add('ID_RESERVED', `IDs starting with ${RESERVED_PREFIXES.join(' or ')} are temporary IDs of the reception screen.`);
    if (depth && !DEPTHS.includes(depth)) add('DEPTH_INVALID', 'Depth must be D1 (topsoil) or D2 (subsoil).');

    // 1. Any sample in the LIMS, any project and status, ignoring case and spaces.
    const clash = (lookup || await samplesByIds(prisma, [id])).get(norm(id)) || [];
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
async function checkSampleIds(prisma, { project, sampleIds, lookup = null }) {
    const koboRows = project?.code ? (await require('./fieldRecordCheckService').checkProject(prisma, { projectCode: project.code, project })).rows : [];
    lookup = lookup || await samplesByIds(prisma, sampleIds.map(id => String(id ?? '').trim()));
    const results = [];
    for (const sampleId of sampleIds) {
        const result = await checkSampleId(prisma, { project, sampleId, koboRows, lookup });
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
async function alreadyReceived(prisma, { project = null, sampleIds, lookup = null }) {
    const found = [];
    const ids = sampleIds.map(sampleId => String(sampleId ?? '').trim());
    const byId = lookup || await samplesByIds(prisma, ids);
    for (const id of ids) {
        if (!id) continue;
        const rows = byId.get(norm(id)) || [];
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

const MANUAL_SOURCES = ['MANUAL', 'MANUAL_EDIT', 'CLERICAL_AMENDMENT', 'INTAKE', 'DRAFT'];

/**
 * A regular Kobo sync found the record of a sample received as "Not in Kobo" (same ID, same project):
 * store the record's field data on the sample and close the flag, with an audit entry. Values a person
 * entered by hand are kept. Returns false when the sample is no longer open (nothing changed).
 */
// Same rule as the per-sample "Sync from Kobo": released results keep the field data they were approved with.
const RELEASED_STATES = ['RELEASED', 'APPROVED', 'ARCHIVED', 'DISPOSED'];
const isReleased = sample => Boolean(sample.approvedAt) || RELEASED_STATES.includes(sample.status);

// The Kobo record is noted on the flag, which stays open, but nothing of it is applied.
// A manager can bring the field data in with an amendment.
async function keepReleased(tx, sample, meta, koboMeta, actor, now) {
    const koboSubmissionId = String(koboMeta.kobo_id);
    if (meta.notInKobo.koboSubmissionId === koboSubmissionId) return 'KEPT_RELEASED';   // already noted
    const merged = { ...meta, notInKobo: { ...meta.notInKobo, koboSubmissionId, koboFoundAt: now, koboNotApplied: 'SAMPLE_RELEASED' } };
    const changed = await tx.sample.updateMany({ where: { id: sample.id, updatedAt: sample.updatedAt }, data: { metadata: JSON.stringify(merged) } });
    if (changed.count !== 1) throw new Error('SAMPLE_CHANGED_DURING_SYNC');
    await tx.auditLog.create({ data: {
        id: require('node:crypto').randomUUID(), entity: 'SAMPLE', entityId: sample.id, sampleId: sample.id,
        action: 'SAMPLE_NOT_IN_KOBO_RECORD_NOT_APPLIED', performedBy: actor, timestamp: new Date(), labId: sample.assignedLab || null,
        details: `Kobo record ${koboSubmissionId} (form ${koboMeta.sourceFormId}) found by the regular sync but not applied: ${sample.originalId} is ${sample.status}${sample.approvedAt ? ' (approved)' : ''}. Use an amendment to bring in the field data.`
    } });
    return 'KEPT_RELEASED';
}

async function linkFromKoboSync(tx, { sampleId, projectCode, koboMeta, actor = 'system:kobo-sync' }) {
    const sample = await tx.sample.findUnique({ where: { id: sampleId } });
    if (!sample || sample.projectCode !== projectCode) return false;
    const meta = parse(sample.metadata);
    if (meta?.notInKobo?.status !== 'OPEN') return false;
    const now = new Date().toISOString();
    if (isReleased(sample)) return keepReleased(tx, sample, meta, koboMeta, actor, now);
    const fresh = Object.fromEntries(Object.entries(koboMeta).filter(([, value]) => value !== undefined));
    const merged = { ...meta, ...fresh };
    merged.notInKobo = { ...meta.notInKobo, status: 'RESOLVED', resolvedBy: actor, resolvedAt: now, resolvedVia: 'KOBO_SYNC', koboSubmissionId: String(koboMeta.kobo_id) };
    const fieldMeta = parse(sample.fieldMetadata);
    const set = (key, value) => {
        if (value === undefined || value === null) return;
        const previous = fieldMeta[key];
        if (previous && (MANUAL_SOURCES.includes(previous.source) || previous.isManualOverride || previous.manuallyOverridden)) return;
        fieldMeta[key] = { value, source: 'KOBO', lastUpdatedAt: now, lastUpdatedBy: 'SYNC' };
    };
    set('site_id', koboMeta.site_id); set('depth', koboMeta.depth); set('latitude', koboMeta.lat); set('longitude', koboMeta.lng);
    set('collectionDate', koboMeta.collected_at); set('kobo_submission_id', koboMeta.kobo_id); set('surveyor', koboMeta.surveyor);
    set('province', koboMeta.province); set('attachments', koboMeta.attachments);
    const data = { metadata: JSON.stringify(merged), fieldMetadata: JSON.stringify(fieldMeta) };
    if (sample.latitude == null && koboMeta.lat != null) data.latitude = Number(koboMeta.lat);
    if (sample.longitude == null && koboMeta.lng != null) data.longitude = Number(koboMeta.lng);
    const changed = await tx.sample.updateMany({ where: { id: sample.id, updatedAt: sample.updatedAt }, data });
    if (changed.count !== 1) throw new Error('SAMPLE_CHANGED_DURING_SYNC');
    await tx.auditLog.create({ data: {
        id: require('node:crypto').randomUUID(), entity: 'SAMPLE', entityId: sample.id, sampleId: sample.id,
        action: 'SAMPLE_NOT_IN_KOBO_RESOLVED', performedBy: actor, timestamp: new Date(), labId: sample.assignedLab || null,
        details: `Kobo record ${koboMeta.kobo_id} (form ${koboMeta.sourceFormId}) found by the regular sync; "Not in Kobo" closed for ${sample.originalId}`
    } });
    return 'LINKED';
}

module.exports = { NotInKoboError, isKoboProject, canRegister, needsManager, checkSampleId, checkSampleIds, alreadyReceived, prepareRegistration, resolvedAfterKoboSync, isOpen, linkFromKoboSync, samplesByIds };
