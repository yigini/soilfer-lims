'use strict';
// Kobo "Validation" column and the Expected list.
// Only submissions whose Validation is "-" or "Approved" belong in the LIMS Expected list.
// - Submissions left out ("On hold" / "Not approved") are remembered in the audit log
//   (entity KOBO_SUBMISSION) so a later sync imports them as new samples once they become
//   "-" or "Approved", even though the sync cursor has already moved past them.
// - Samples already in Expected whose submission becomes "On hold" / "Not approved" get a
//   `koboWithheld` mark in their metadata, which hides them from the Expected lists; the mark
//   is removed when the submission is approved again. Received samples are never touched.
// - When the form asks "sampling succeeded", only records answered "yes" are imported. The others are
//   remembered with their Kobo version (_uuid) and read again only if they are edited in Kobo.
const { randomUUID } = require('node:crypto');
const { validationStatus, exclusionStatus, SAMPLING_QUESTIONS } = require('./koboValidationStatus');

const ENTITY = 'KOBO_SUBMISSION';
const WITHHELD_KEY = 'koboWithheld';

/** Prisma condition: sample is not withheld because of its Kobo validation. Only Expected samples are ever hidden. */
function notWithheldWhere() {
    return { OR: [{ status: { not: 'EXPECTED' } }, { metadata: null }, { NOT: { metadata: { contains: `"${WITHHELD_KEY}"` } } }] };
}

/** Why an Expected sample cannot be received while its Kobo record is held: { status, message }, or null. */
function withheldRefusal(sample) {
    const withheld = sample?.status === 'EXPECTED' ? parse(sample.metadata)?.[WITHHELD_KEY] : null;
    if (!withheld) return null;
    const label = withheld.status === 'on_hold' ? 'On hold' : 'Not approved';
    return { status: withheld.status,
        message: `This sample's Kobo record is "${label}". Approve it (or clear the validation) in Kobo and sync again before receiving it.` };
}

function parse(json) {
    try { return typeof json === 'string' ? JSON.parse(json || '{}') : (json || {}); } catch { return {}; }
}

/** Light index of the whole form: Map(submissionId -> { status, uuid }), or null if it cannot be read. */
async function fetchIndex(koboService, config) {
    if (typeof koboService.fetchValidationIndex !== 'function') return null;
    try {
        const rows = await koboService.fetchValidationIndex(config.koboServerUrl, config.formId, config.apiToken);
        return new Map(rows.map(row => [String(row._id), { status: validationStatus(row), uuid: row._uuid || null }]));
    } catch (error) {
        console.warn('[KOBO] Validation index not read:', error.message);
        return null;
    }
}

const entityId = (config, id) => `${config.id}:${id}`;

/** Does the form ask "sampling succeeded"? Read from the form definition; false if it cannot be read. */
async function formAsksSampling(koboService, config) {
    if (typeof koboService.getFormFields !== 'function') return false;
    try {
        const fields = await koboService.getFormFields(config.koboServerUrl, config.formId, config.apiToken);
        return (fields || []).some(f => SAMPLING_QUESTIONS.includes(String(f?.name || '').toLowerCase()));
    } catch (error) {
        console.warn('[KOBO] Form definition not read:', error.message);
        return false;
    }
}

/** Latest exclusion state per submission id for this connection: Map(id -> { status, uuid }) of those still left out. */
async function pendingExcluded(prisma, config) {
    const rows = await prisma.auditLog.findMany({
        where: { entity: ENTITY, entityId: { startsWith: `${config.id}:` } },
        orderBy: { timestamp: 'asc' },
        select: { entityId: true, action: true, details: true }
    });
    const pending = new Map();
    for (const row of rows) {
        const id = row.entityId.slice(config.id.length + 1);
        if (row.action === 'KOBO_VALIDATION_EXCLUDED') { const d = parse(row.details); pending.set(id, { status: d.status || 'excluded', uuid: d.uuid || null }); }
        else pending.delete(id);
    }
    return pending;
}

async function writeLog(prisma, config, id, action, details, actor) {
    await prisma.auditLog.create({ data: {
        id: randomUUID(), entity: ENTITY, entityId: entityId(config, id), action,
        details: JSON.stringify({ formId: config.formId, submissionId: String(id), ...details }),
        performedBy: actor || 'system:kobo-sync', labId: config.labId || null, timestamp: new Date()
    } });
}

// Metadata keys read for every sample of the project (see koboIdIndex). koboEditSync uses
// kobo_uuid, depth and koboEdited.uuid; the withheld step uses koboWithheld. Scalars come back as
// text so every row has the same type (the ids are only used as text: String(kobo_id) as before).
const INDEX_SQL = `
    SELECT "id", "originalId", "status",
           CAST(json_extract("metadata", '$.kobo_id') AS TEXT) AS "koboId",
           CAST(json_extract("metadata", '$.sourceFormId') AS TEXT) AS "sourceFormId",
           CAST(json_extract("metadata", '$.kobo_uuid') AS TEXT) AS "koboUuid",
           CAST(json_extract("metadata", '$.depth') AS TEXT) AS "depth",
           json_extract("metadata", '$.${WITHHELD_KEY}') AS "withheld",
           CAST(json_extract("metadata", '$.koboEdited.uuid') AS TEXT) AS "editedUuid"
      FROM "Sample"
     WHERE %SCOPE% = ?
       AND json_valid("metadata")
       AND json_type("metadata") = 'object'
       AND json_extract("metadata", '$.kobo_id') IS NOT NULL`;

const scalar = value => (typeof value === 'bigint' ? Number(value) : value);
// json_extract gives objects back as JSON text.
const jsonValue = value => { if (typeof value !== 'string') return scalar(value); try { return JSON.parse(value); } catch { return value; } };
const textOf = value => (value == null ? null : String(scalar(value)));

/**
 * Map(kobo submission id -> [{ id, originalId, status, meta }]) for this connection's project (or lab),
 * where `meta` holds only kobo_id, sourceFormId, kobo_uuid, depth, koboWithheld and koboEdited.uuid.
 * SQLite reads those keys itself, so the full metadata of the project never enters the Node heap.
 */
async function koboIdIndex(prisma, config) {
    const [column, value] = config.projectCode ? ['"projectCode"', config.projectCode] : ['"assignedLab"', config.labId];
    const rows = await prisma.$queryRawUnsafe(INDEX_SQL.replace('%SCOPE%', column), value);
    const byKoboId = new Map();
    for (const row of rows) {
        const sourceFormId = textOf(row.sourceFormId);
        if (sourceFormId && sourceFormId !== config.formId) continue;
        const meta = { kobo_id: textOf(row.koboId) };
        if (sourceFormId) meta.sourceFormId = sourceFormId;
        if (row.koboUuid != null) meta.kobo_uuid = textOf(row.koboUuid);
        if (row.depth != null) meta.depth = textOf(row.depth);
        if (row.withheld != null) meta[WITHHELD_KEY] = jsonValue(row.withheld);
        if (row.editedUuid != null) meta.koboEdited = { uuid: textOf(row.editedUuid) };
        const key = String(meta.kobo_id);
        if (!byKoboId.has(key)) byKoboId.set(key, []);
        byKoboId.get(key).push({ id: row.id, originalId: row.originalId, status: row.status, meta });
    }
    return byKoboId;
}

/**
 * Run before importing a batch. Returns the submissions to import (recovered ones first, then
 * the importable ones of the batch) and a summary for the sync result.
 */
async function prepareBatch(prisma, koboService, config, batch, { actor } = {}) {
    const summary = { onHold: 0, notApproved: 0, notSampled: 0, recovered: 0, withheld: 0, released: 0, edited: 0, editedReview: 0 };
    const batchList = Array.isArray(batch) ? batch : [];
    const rule = { requireSampled: await formAsksSampling(koboService, config) };
    const importable = batchList.filter(s => !exclusionStatus(s, rule));
    const batchNotSampled = batchList.filter(s => exclusionStatus(s, rule) === 'not_sampled');
    const batchHeld = batchList.filter(s => ['on_hold', 'not_approved'].includes(exclusionStatus(s, rule))).map(s => [String(s._id), validationStatus(s)]);

    const index = await fetchIndex(koboService, config);
    const pending = await pendingExcluded(prisma, config);
    const remember = async (id, status, uuid) => {
        const before = pending.get(id);
        if (before && before.status === status && (before.uuid || null) === (uuid || null)) return;
        await writeLog(prisma, config, id, 'KOBO_VALIDATION_EXCLUDED', { status, ...(uuid && { uuid }) }, actor);
        pending.set(id, { status, uuid: uuid || null });
    };

    // Kobo ids already in the LIMS for this project (any status), with only the few metadata keys this
    // sync needs. A project can hold tens of thousands of samples: loading and parsing every full
    // metadata blob here exhausted the server heap on each scheduled sync (1.27.0).
    const byKoboId = await koboIdIndex(prisma, config);

    // Remember every held submission that is not in the LIMS.
    const held = new Map(batchHeld);
    if (index) for (const [id, { status }] of index) if (status === 'on_hold' || status === 'not_approved') held.set(id, status);
    for (const [id, status] of held) {
        if (byKoboId.has(id)) continue;
        if (pending.get(id)?.status !== status) await remember(id, status, index?.get(id)?.uuid);
    }
    for (const status of held.values()) summary[status === 'on_hold' ? 'onHold' : 'notApproved'] += 1;
    // Records whose "sampling succeeded" is not "yes": remembered with their Kobo version.
    for (const s of batchNotSampled) if (!byKoboId.has(String(s._id))) await remember(String(s._id), 'not_sampled', s._uuid || index?.get(String(s._id))?.uuid);

    // Recover remembered submissions that are now "-" or "Approved".
    const batchIds = new Set(batchList.map(s => String(s._id)));
    const recoverIds = [];
    const releaseIds = [];
    if (index) {
        for (const [id, before] of pending) {
            if (!index.has(id)) { releaseIds.push(id); continue; }        // deleted in Kobo
            if (!['none', 'approved'].includes(index.get(id).status)) continue;
            if (byKoboId.has(id)) { releaseIds.push(id); continue; }      // already here
            if (batchIds.has(id)) { if (!batchNotSampled.some(s => String(s._id) === id)) releaseIds.push(id); continue; }
            // Not sampled: read again only once the record was edited in Kobo.
            if (before.status === 'not_sampled' && before.uuid && before.uuid === index.get(id).uuid) continue;
            recoverIds.push(id);
        }
    }
    let recovered = [];
    if (recoverIds.length && typeof koboService.fetchSubmissionsByIds === 'function') {
        try {
            const fetched = await koboService.fetchSubmissionsByIds(config.koboServerUrl, config.formId, config.apiToken, recoverIds);
            for (const s of fetched) {
                const status = exclusionStatus(s, rule);
                if (status) await remember(String(s._id), status, s._uuid);   // still left out (new version remembered)
                else recovered.push(s);
            }
        } catch (error) {
            console.warn('[KOBO] Could not read approved submissions:', error.message);
        }
    }
    summary.recovered = recovered.length;
    for (const id of releaseIds) await writeLog(prisma, config, id, 'KOBO_VALIDATION_RELEASED', { reason: 'cleared' }, actor);
    for (const id of releaseIds) pending.delete(id);
    for (const s of recovered) pending.delete(String(s._id));
    for (const { status } of pending.values()) if (status === 'not_sampled') summary.notSampled += 1;

    // Withhold / release samples already in Expected.
    if (index) {
        for (const [id, list] of byKoboId) {
            const status = index.get(id)?.status;
            if (!status) continue;
            for (const sample of list) {
                if (sample.status !== 'EXPECTED') continue;
                const isHeld = status === 'on_hold' || status === 'not_approved';
                const current = sample.meta[WITHHELD_KEY];
                if (isHeld && current?.status !== status) {
                    const mark = { status, since: new Date().toISOString(), submissionId: id };
                    if (await updateWithheld(prisma, sample, meta => ({ ...meta, [WITHHELD_KEY]: mark }), 'KOBO_VALIDATION_WITHHELD', status, actor, config) && !current) summary.withheld += 1;
                } else if (!isHeld && current) {
                    const drop = meta => { const next = { ...meta }; delete next[WITHHELD_KEY]; return next; };
                    if (await updateWithheld(prisma, sample, drop, 'KOBO_VALIDATION_RELEASED', status, actor, config)) summary.released += 1;
                }
            }
        }
    }

    // Records edited in Kobo after import (new _uuid): update Expected samples or flag them for review.
    const edits = await require('./koboEditSync').syncEdits(prisma, koboService, config, index, byKoboId, { actor, requireSampled: rule.requireSampled });
    summary.edited = edits.updated;
    summary.editedReview = edits.review;

    return {
        submissions: [...recovered, ...importable.filter(s => !recovered.some(r => String(r._id) === String(s._id)))],
        recoveredIds: recovered.map(s => String(s._id)),
        // Highest id of this batch that was left out (and remembered): the cursor may move past it.
        maxExcludedId: batchList.filter(s => exclusionStatus(s, rule)).reduce((max, s) => (Number(s._id) > max ? Number(s._id) : max), 0),
        summary
    };
}

/**
 * Change the withheld mark of one Expected sample. Its full metadata is read here, for this sample only,
 * and written back only if it did not change in the meantime. Returns true when the sample was updated.
 */
async function updateWithheld(prisma, sample, change, action, status, actor, config) {
    const stored = await prisma.sample.findUnique({ where: { id: sample.id }, select: { status: true, metadata: true } });
    if (!stored || stored.status !== 'EXPECTED') return false;
    const meta = change(parse(stored.metadata));
    const where = { id: sample.id, status: 'EXPECTED', metadata: stored.metadata === null ? null : stored.metadata };
    const changed = await prisma.sample.updateMany({ where, data: { metadata: JSON.stringify(meta) } });
    if (changed.count !== 1) return false;
    sample.meta = { ...sample.meta, [WITHHELD_KEY]: meta[WITHHELD_KEY] };
    if (!meta[WITHHELD_KEY]) delete sample.meta[WITHHELD_KEY];
    await prisma.auditLog.create({ data: {
        id: randomUUID(), entity: 'SAMPLE', entityId: sample.id, sampleId: sample.id, action,
        details: JSON.stringify({ koboValidation: status, formId: config.formId }),
        performedBy: actor || 'system:kobo-sync', labId: config.labId || null, timestamp: new Date()
    } });
    return true;
}

/** After the import: recovered submissions are no longer pending. */
async function markRecovered(prisma, config, ids, actor) {
    for (const id of ids) await writeLog(prisma, config, id, 'KOBO_VALIDATION_RELEASED', { reason: 'imported' }, actor);
}

module.exports = { prepareBatch, markRecovered, koboIdIndex, notWithheldWhere, withheldRefusal, WITHHELD_KEY };
