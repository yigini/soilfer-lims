'use strict';

// #580 step 3: resolve a flagged Kobo field record before reception.
//   CORRECT_ID      the ID becomes the one on the sticker in the bag photo
//   MARK_DUPLICATE  the same bag was submitted twice; this record is set aside
//   CANCEL          the bag was not sampled / will not arrive
//   CONFIRM         the flags are a false alarm (for example an agreed exception)
//   SWAP_IDS        #585: topsoil and subsoil stickers were swapped; both records are corrected together
// Nothing is deleted. Every action needs a reason and writes an audit entry that
// also tells later Kobo syncs to leave this record as it was resolved.

const { randomUUID } = require('node:crypto');
const { hasPermission } = require('../config/roles');
const check = require('./fieldRecordCheckService');

const ACTIONS = Object.freeze(['CORRECT_ID', 'MARK_DUPLICATE', 'CANCEL', 'CONFIRM', 'SWAP_IDS']);
const AUDIT_ACTION = 'KOBO_FIELD_RECORD_RESOLVED';
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\-/]{2,99}$/;
const EDITABLE_STATUSES = ['EXPECTED', 'RECEIVED'];

function fail(statusCode, code, message) {
    return Object.assign(new Error(message), { statusCode, code });
}
const norm = value => (value == null ? '' : String(value).trim().toUpperCase());
function parse(raw) {
    try {
        const value = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch { return null; }
}

/** Occurrence keys of records already resolved in the LIMS, so a later sync keeps the resolution. */
async function resolvedOccurrenceKeys(db) {
    const rows = await db.auditLog.findMany({ where: { action: AUDIT_ACTION }, select: { details: true } });
    const keys = new Set();
    for (const row of rows) {
        const details = parse(row.details);
        if (details?.occurrenceKey && details.action !== 'CONFIRM') keys.add(details.occurrenceKey);
    }
    return keys;
}

/** Occurrence keys of field records held hidden on a sample of the project (not the samples' own records). */
async function hiddenOccurrenceKeys(db, projectCode) {
    if (!projectCode) return new Set();
    const { rows } = await check.checkProject(db, { projectCode });
    return new Set(rows.filter(r => r.hidden).map(r => r.key));
}

/** Throws when a sample's own Kobo record still needs checking and the project blocks reception for it. */
async function assertReceivable(db, sample) {
    const meta = parse(sample?.metadata);
    if (!sample?.projectCode || !meta || meta.kobo_id == null) return;
    const project = await db.project.findFirst({ where: { code: sample.projectCode } });
    const rules = require('./projectFieldIdService').fieldIdRulesFor(project);
    if (!rules.blockReception) return;
    const result = await check.checkProject(db, { projectCode: sample.projectCode, labId: sample.assignedLab || null, project });
    // Audit 7517922774: look at the sample's own unconfirmed flags whatever its status, so
    // recording arrival first (EXPECTED -> RECEIVED) does not lift the block for acceptance.
    const row = result.rows.find(r => r.sampleId === sample.id && !r.hidden);
    // #585: a missing bag photo alone only blocks when the project says so (photoBlocksReception).
    if (row && row.blockingFlags.length > 0) {
        throw fail(409, 'FIELD_RECORD_NEEDS_CHECKING',
            `Sample '${sample.originalId}' has a Kobo record that needs checking (${row.blockingFlags.join(', ')}). ` +
            'Resolve it in Reception > Check Kobo records before receiving the bag.');
    }
}

function hiddenList(meta, row) {
    const listName = row.hiddenReason === 'SAME_ID_IN_SUBMISSION' ? 'intraSubDuplicates' : 'conflictingSubmissions';
    const list = Array.isArray(meta[listName]) ? meta[listName] : [];
    const index = list.findIndex(entry => {
        if (!entry || typeof entry !== 'object') return false;
        if (listName === 'conflictingSubmissions' && entry.occurrenceKey) return entry.occurrenceKey === row.key;
        const koboId = entry.kobo_submission_id ?? entry.kobo_id ?? meta.kobo_id;
        const depth = entry.depth || (listName === 'intraSubDuplicates' ? 'D2' : 'D1');
        return String(koboId) === String(row.koboId) && String(depth) === String(row.depth);
    });
    return { listName, list, index };
}

async function assertIdFree(tx, newId, rows, row) {
    if (!ID_PATTERN.test(newId)) throw fail(400, 'FIELD_ID_INVALID', 'Use 3 to 100 letters, digits, dots, dashes, slashes or underscores.');
    if (rows.some(other => other.id !== row.id && norm(other.fieldSampleId) === norm(newId))) {
        throw fail(409, 'FIELD_ID_TAKEN', `Another Kobo record already uses '${newId}'. Each sticker is unique: check that record first.`);
    }
    const clash = await tx.sample.findFirst({ where: { OR: [{ originalId: newId }, { labSampleCode: newId }, { labId: newId }, { id: newId }] }, select: { id: true } });
    const container = await tx.sampleContainer.findFirst({ where: { code: newId }, select: { id: true } }).catch(() => null);
    if ((clash && clash.id !== row.sampleId) || container) throw fail(409, 'FIELD_ID_TAKEN', `'${newId}' is already used by another sample in the LIMS.`);
}

async function audit(tx, { actor, sampleId, labId, details }) {
    await tx.auditLog.create({ data: {
        id: randomUUID(), entity: 'SAMPLE', entityId: sampleId, action: AUDIT_ACTION,
        performedBy: actor.username, timestamp: new Date(), sampleId, labId: labId || null,
        details: JSON.stringify(details)
    } });
}

/** Release the host's Kobo hold when no hidden record is left and the actor may resolve holds. */
async function releaseHostHoldIfClear(tx, host, meta, actor, reason) {
    const left = (meta.intraSubDuplicates || []).length + (meta.conflictingSubmissions || []).filter(c => c?.reason !== 'PRIMARY_OCCURRENCE_REVISED_EVIDENCE').length;
    if (left || !hasPermission(actor, 'APPROVE_RESULTS')) return false;
    const holds = await tx.sampleHold.findMany({ where: { sampleId: host.id, compatMarker: 'KOBO_PROVENANCE', resolvedAt: null } });
    for (const hold of holds) {
        await require('./sampleHoldService').resolveHold(tx, { sampleId: host.id, holdId: hold.id, reason: `Kobo records checked: ${reason}`, actor });
    }
    return holds.length > 0;
}

async function resolveRecord(prisma, actor, { projectCode, recordId, action, newId, reason, photo, duplicateOf } = {}) {
    if (!ACTIONS.includes(action)) throw fail(400, 'FIELD_RECORD_ACTION_INVALID', 'Choose what to do with this record.');
    const note = typeof reason === 'string' ? reason.trim() : '';
    if (note.length < 3 || note.length > 500) throw fail(400, 'REASON_REQUIRED', 'Give a short reason (3 to 500 characters).');
    if (!hasPermission(actor, 'RECEIVE_SAMPLE')) throw fail(403, 'FIELD_RECORD_FORBIDDEN', 'Only reception staff or an administrator can resolve field records.');
    const project = await prisma.project.findFirst({ where: { code: String(projectCode || '') }, include: { projectLabs: true } });
    if (!project || !require('./projectPolicyService').canReadProject(actor, project, { memberLabIds: project.projectLabs.map(l => l.labId) })) {
        throw fail(404, 'NOT_FOUND', 'Project not found');
    }
    const isGlobal = ['SUPER_ADMIN', 'ADMIN'].includes(actor.role);
    const labId = isGlobal ? null : actor.labId;
    if (!isGlobal && !labId) throw fail(403, 'TARGET_OUTSIDE_SCOPE', 'Choose a laboratory.');

    return prisma.$transaction(async tx => {
        const { rows } = await check.checkProject(tx, { projectCode: project.code, labId, project });
        const matches = rows.filter(r => r.id === recordId);
        // Audit 7517922774: never act on a record id that names more than one row.
        if (matches.length > 1) throw fail(409, 'FIELD_RECORD_AMBIGUOUS', 'This field record appears more than once. Ask an administrator to review it before changing it.');
        const row = matches[0];
        if (!row) throw fail(404, 'FIELD_RECORD_NOT_FOUND', 'This field record changed or was already resolved. Refresh the list.');
        const host = await tx.sample.findUnique({ where: { id: row.hostSampleId } });
        if (!host) throw fail(404, 'FIELD_RECORD_NOT_FOUND', 'Refresh the list.');
        require('../utils/scopeGuard').ensureScope(actor, host, { altLabField: 'assignedLab' });
        const meta = parse(host.metadata);
        if (!meta) throw fail(409, 'FIELD_RECORD_METADATA_INVALID', 'The stored field data of this sample needs review.');
        const stamp = { by: actor.username, at: new Date().toISOString(), reason: note, ...(photo && { photo: String(photo).slice(0, 200) }) };
        const base = { occurrenceKey: row.key, action, recordId: row.id, koboId: row.koboId, depth: row.depth, siteId: row.siteId,
            enteredId: row.fieldSampleId, flags: row.flags, reason: note, ...(photo && { photo: String(photo).slice(0, 200) }) };

        if (action === 'CONFIRM') {
            if (!row.flags.length) throw fail(409, 'FIELD_RECORD_NOT_FLAGGED', 'This record has nothing to confirm.');
            const confirmation = { ...stamp, flags: row.flags };
            if (row.hidden) {
                const { listName, list, index } = hiddenList(meta, row);
                if (index < 0) throw fail(409, 'FIELD_RECORD_NOT_FOUND', 'Refresh the list.');
                list[index] = { ...list[index], fieldCheckConfirmed: confirmation };
                meta[listName] = list;
            } else meta.fieldCheckConfirmed = confirmation;
            await tx.sample.update({ where: { id: host.id }, data: { metadata: JSON.stringify(meta) } });
            await audit(tx, { actor, sampleId: host.id, labId: host.assignedLab, details: base });
            return { action, recordId: row.id, sampleId: host.id };
        }

        if (action === 'SWAP_IDS') {
            // #585: the two bags of one submission carry each other's ID. Correcting one at a time
            // cannot work (each target ID is still held by the other record), so both change together.
            const partner = row.swapWith ? rows.find(r => r.id === row.swapWith) : null;
            if (!partner || partner.swapWith !== row.id) throw fail(409, 'FIELD_RECORD_NOT_SWAPPED', 'These two records are not a swapped topsoil and subsoil pair. Refresh the list.');
            if (row.hidden || partner.hidden || !row.sampleId || !partner.sampleId) {
                throw fail(409, 'FIELD_RECORD_SWAP_HIDDEN', 'One of the two records has no sample of its own yet. Fix that record first, then swap.');
            }
            const other = await tx.sample.findUnique({ where: { id: partner.hostSampleId } });
            if (!other) throw fail(404, 'FIELD_RECORD_NOT_FOUND', 'Refresh the list.');
            require('../utils/scopeGuard').ensureScope(actor, other, { altLabField: 'assignedLab' });
            if (!EDITABLE_STATUSES.includes(host.status) || !EDITABLE_STATUSES.includes(other.status)) {
                throw fail(409, 'FIELD_ID_LOCKED', 'One of these samples is already accepted. Its ID can only change through an authorised clerical amendment.');
            }
            const otherMeta = parse(other.metadata);
            if (!otherMeta) throw fail(409, 'FIELD_RECORD_METADATA_INVALID', 'The stored field data of this sample needs review.');
            const pair = [
                { sample: host, meta, record: row, from: host.originalId, to: other.originalId, partnerSampleId: other.id },
                { sample: other, meta: otherMeta, record: partner, from: other.originalId, to: host.originalId, partnerSampleId: host.id }
            ];
            // Sample IDs are unique: park the first one on a throwaway value while the second takes its ID.
            await tx.sample.update({ where: { id: host.id }, data: { originalId: `swap-${randomUUID()}` } });
            for (const side of [pair[1], pair[0]]) {
                side.meta.fieldIdCorrections = [...(Array.isArray(side.meta.fieldIdCorrections) ? side.meta.fieldIdCorrections : []),
                    { from: side.from, to: side.to, occurrenceKey: side.record.key, swappedWith: side.partnerSampleId, ...stamp }];
                delete side.meta.fieldCheckConfirmed;
                const history = (() => { try { const h = JSON.parse(side.sample.history || '[]'); return Array.isArray(h) ? h : []; } catch { return []; } })();
                history.push({ status: side.sample.status, changedBy: actor.username, timestamp: stamp.at,
                    note: `Field sample ID corrected from ${side.from} to ${side.to} (topsoil and subsoil stickers swapped): ${note}` });
                await tx.sample.update({ where: { id: side.sample.id }, data: { originalId: side.to, metadata: JSON.stringify(side.meta), history: JSON.stringify(history) } });
            }
            for (const side of pair) {
                await audit(tx, { actor, sampleId: side.sample.id, labId: side.sample.assignedLab, details: {
                    occurrenceKey: side.record.key, action, recordId: side.record.id, koboId: side.record.koboId, depth: side.record.depth,
                    siteId: side.record.siteId, enteredId: side.record.fieldSampleId, flags: side.record.flags, reason: note,
                    ...(photo && { photo: String(photo).slice(0, 200) }), from: side.from, to: side.to,
                    swappedWithRecordId: side === pair[0] ? partner.id : row.id, swappedWithSampleId: side.partnerSampleId } });
            }
            return { action, recordId: row.id, sampleId: host.id, newId: pair[0].to, swappedWith: { recordId: partner.id, sampleId: other.id, newId: pair[1].to } };
        }

        if (!row.hidden) {
            if (action === 'CORRECT_ID') {
                if (!EDITABLE_STATUSES.includes(host.status)) {
                    throw fail(409, 'FIELD_ID_LOCKED', 'This sample is already accepted. Its ID can only change through an authorised clerical amendment.');
                }
                const target = String(newId || '').trim();
                if (norm(target) === norm(host.originalId)) throw fail(400, 'FIELD_ID_UNCHANGED', 'Enter the ID on the sticker.');
                await assertIdFree(tx, target, rows, row);
                meta.fieldIdCorrections = [...(Array.isArray(meta.fieldIdCorrections) ? meta.fieldIdCorrections : []),
                    { from: host.originalId, to: target, occurrenceKey: row.key, ...stamp }];
                delete meta.fieldCheckConfirmed;
                const history = (() => { try { const h = JSON.parse(host.history || '[]'); return Array.isArray(h) ? h : []; } catch { return []; } })();
                history.push({ status: host.status, changedBy: actor.username, timestamp: stamp.at, note: `Field sample ID corrected from ${host.originalId} to ${target}: ${note}` });
                await tx.sample.update({ where: { id: host.id }, data: { originalId: target, metadata: JSON.stringify(meta), history: JSON.stringify(history) } });
                await audit(tx, { actor, sampleId: host.id, labId: host.assignedLab, details: { ...base, from: host.originalId, to: target } });
                return { action, recordId: row.id, sampleId: host.id, newId: target };
            }
            if (host.status !== 'EXPECTED') throw fail(409, 'FIELD_RECORD_NOT_EXPECTED', 'Only an expected sample can be set aside here.');
            const why = action === 'MARK_DUPLICATE'
                ? `Duplicate Kobo submission${duplicateOf ? ` of ${String(duplicateOf).slice(0, 120)}` : ''}: ${note}`
                : `Not sampled / not arriving: ${note}`;
            await require('./sampleStateService').transitionSample(host.id, 'CANCELLED', actor, why, {}, tx, { expectedStatus: 'EXPECTED' });
            await audit(tx, { actor, sampleId: host.id, labId: host.assignedLab, details: { ...base, ...(duplicateOf && { duplicateOf: String(duplicateOf).slice(0, 120) }) } });
            return { action, recordId: row.id, sampleId: host.id };
        }

        // A record kept inside another sample: move it out, never delete it.
        const { listName, list, index } = hiddenList(meta, row);
        if (index < 0) throw fail(409, 'FIELD_RECORD_NOT_FOUND', 'Refresh the list.');
        const [entry] = list.splice(index, 1);
        meta[listName] = list;
        let createdSampleId = null, target = null;
        if (action === 'CORRECT_ID') {
            target = String(newId || '').trim();
            await assertIdFree(tx, target, rows, row);
            createdSampleId = randomUUID();
            const recordMeta = {
                kobo_id: entry.kobo_id ?? entry.kobo_submission_id ?? meta.kobo_id,
                kobo_uuid: entry.kobo_uuid ?? meta.kobo_uuid,
                sourceServerUrl: entry.sourceServerUrl ?? meta.sourceServerUrl,
                sourceFormId: entry.sourceFormId ?? meta.sourceFormId,
                depth: row.depth, lat: entry.lat ?? null, lng: entry.lng ?? null, collected_at: entry.collected_at ?? null,
                surveyor: entry.surveyor ?? (listName === 'intraSubDuplicates' ? meta.surveyor : null),
                site_id: row.siteId, submission_time: entry.submission_time ?? (listName === 'intraSubDuplicates' ? meta.submission_time : null),
                attachments: entry.attachments || [], profileEvidence: entry.profileEvidence,
                fieldIdCorrections: [{ from: row.fieldSampleId, to: target, occurrenceKey: row.key, separatedFrom: host.id, ...stamp }]
            };
            const fm = v => ({ value: v, source: 'KOBO' });
            await require('./sampleStateService').createSample({
                id: createdSampleId, originalId: target, projectCode: host.projectCode, projectId: host.projectId,
                country: host.country, countryName: host.countryName, assignedLab: host.assignedLab, labId: null, status: 'EXPECTED',
                metadata: JSON.stringify(recordMeta),
                fieldMetadata: JSON.stringify({ site_id: fm(row.siteId), depth: fm(row.depth), latitude: fm(recordMeta.lat), longitude: fm(recordMeta.lng),
                    collectionDate: fm(recordMeta.collected_at), surveyor: fm(recordMeta.surveyor), attachments: fm(recordMeta.attachments) }),
                latitude: recordMeta.lat != null ? Number(recordMeta.lat) : null,
                longitude: recordMeta.lng != null ? Number(recordMeta.lng) : null
            }, actor, { tx, audit: { action: 'CREATE_FROM_KOBO_RECORD', details: JSON.stringify({ from: row.fieldSampleId, to: target, separatedFrom: host.id, occurrenceKey: row.key }) } });
        }
        meta.resolvedFieldRecords = [...(Array.isArray(meta.resolvedFieldRecords) ? meta.resolvedFieldRecords : []),
            { ...entry, resolution: action, ...(target && { correctedTo: target, newSampleId: createdSampleId }),
                ...(duplicateOf && { duplicateOf: String(duplicateOf).slice(0, 120) }), resolvedBy: stamp.by, resolvedAt: stamp.at, resolutionReason: note }];
        await tx.sample.update({ where: { id: host.id }, data: { metadata: JSON.stringify(meta) } });
        const holdReleased = await releaseHostHoldIfClear(tx, host, meta, actor, note);
        await audit(tx, { actor, sampleId: host.id, labId: host.assignedLab, details: { ...base,
            ...(target && { from: row.fieldSampleId, to: target, newSampleId: createdSampleId }), ...(duplicateOf && { duplicateOf: String(duplicateOf).slice(0, 120) }), holdReleased } });
        return { action, recordId: row.id, sampleId: createdSampleId || host.id, newId: target, holdReleased };
    });
}

/** CSV of the corrections made in the LIMS, to send back to the field team. */
async function correctionsCsv(prisma, { projectCode, labId }) {
    const logs = await prisma.auditLog.findMany({ where: { action: AUDIT_ACTION, ...(labId && { labId }) }, orderBy: { timestamp: 'asc' } });
    const samples = new Map((await prisma.sample.findMany({ where: { id: { in: [...new Set(logs.map(l => l.entityId))] } }, select: { id: true, projectCode: true } })).map(s => [s.id, s]));
    const esc = v => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s; };
    const lines = [['date', 'kobo_submission', 'depth', 'site', 'entered_id', 'action', 'new_id', 'reason', 'by'].join(',')];
    for (const log of logs) {
        if (samples.get(log.entityId)?.projectCode !== projectCode) continue;
        const d = parse(log.details) || {};
        lines.push([log.timestamp.toISOString(), d.koboId, d.depth, d.siteId, d.enteredId, d.action, d.to, d.reason, log.performedBy].map(esc).join(','));
    }
    return lines.join('\n') + '\n';
}

// Intake paths (arrival only, and arrival + acceptance) share this gate and its 409 shape.
async function assertIntakeAllowed(db, sample) {
    try {
        await assertReceivable(db, sample);
    } catch (error) {
        if (error.code !== 'FIELD_RECORD_NEEDS_CHECKING') throw error;
        const { IntakeError } = require('./intakeErrors');
        throw new IntakeError(409, { error: 'FIELD_RECORD_NEEDS_CHECKING', code: error.code, message: error.message, checkUrl: '/reception/field-check' });
    }
}

module.exports = { ACTIONS, AUDIT_ACTION, resolveRecord, resolvedOccurrenceKeys, hiddenOccurrenceKeys, assertReceivable, assertIntakeAllowed, correctionsCsv };
