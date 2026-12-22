'use strict';
// Kobo records edited after the LIMS imported them.
// Editing a submission in Kobo gives it a new `_uuid` (the old one is kept as meta/deprecatedID).
// Each sync reads the `_uuid` of every submission of the form (with the Validation column) and
// compares it with the `kobo_uuid` stored on the samples:
// - Expected samples: a new bag ID (sticker), coordinates or collection date are applied, with a
//   history note and an audit entry. The old ID is kept in `koboEdits`.
// - Everything else is left as it is and marked `koboEdited` so the field check shows
//   "Record edited in Kobo" for someone to review: samples already received, a changed site,
//   a depth added or removed, an ID already used by another sample, or an ID a person corrected.
const { randomUUID } = require('node:crypto');
const { isSampled, samplingAnswer } = require('./koboValidationStatus');

const EDIT_KEY = 'koboEdited';
const norm = value => (value == null ? '' : String(value).trim().toUpperCase());
const text = value => (value == null || value === '' ? null : String(value));
const num = value => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const MANUAL_SOURCES = ['MANUAL', 'MANUAL_EDIT', 'CLERICAL_AMENDMENT', 'INTAKE', 'DRAFT'];

function parse(json) {
    try { return typeof json === 'string' ? JSON.parse(json || '{}') : (json || {}); } catch { return {}; }
}

/** What differs between the stored sample and the same depth of the edited Kobo record. */
function diff(sample, fresh) {
    if (!fresh) return [{ field: 'removed' }];
    const meta = sample.meta;
    const changes = [];
    if (norm(fresh.original_id) && norm(fresh.original_id) !== norm(sample.originalId)) {
        changes.push({ field: 'id', from: sample.originalId, to: String(fresh.original_id).trim() });
    }
    if (norm(fresh.site_id) !== norm(meta.site_id)) changes.push({ field: 'site', from: text(meta.site_id), to: text(fresh.site_id) });
    if (num(fresh.lat) !== num(meta.lat) || num(fresh.lng) !== num(meta.lng)) {
        changes.push({ field: 'location', from: [num(meta.lat), num(meta.lng)], to: [num(fresh.lat), num(fresh.lng)] });
    }
    if (text(fresh.collected_at) !== text(meta.collected_at)) changes.push({ field: 'collectedAt', from: text(meta.collected_at), to: text(fresh.collected_at) });
    return changes;
}

const AUTO_FIELDS = ['id', 'location', 'collectedAt'];

async function idTaken(tx, id, ownIds) {
    const clash = await tx.sample.findFirst({
        where: { OR: [{ originalId: id }, { labSampleCode: id }, { labId: id }, { id }] },
        select: { id: true, originalId: true, status: true }
    });
    if (clash && !ownIds.has(clash.id)) return clash;
    const container = await tx.sampleContainer?.findFirst?.({ where: { code: id }, select: { id: true } }).catch(() => null);
    return container ? { id: container.id, originalId: id, status: 'CONTAINER' } : null;
}

function history(raw) {
    try { const h = JSON.parse(raw || '[]'); return Array.isArray(h) ? h : []; } catch { return []; }
}

async function writeAudit(tx, config, sample, action, details, actor) {
    await tx.auditLog.create({ data: {
        id: randomUUID(), entity: 'SAMPLE', entityId: sample.id, sampleId: sample.id, action,
        details: JSON.stringify({ formId: config.formId, submissionId: String(sample.meta.kobo_id), ...details }),
        performedBy: actor || 'system:kobo-sync', labId: config.labId || null, timestamp: new Date()
    } });
}

/** Mark a sample for review (once per Kobo version). */
async function flag(tx, config, sample, { uuid, changes, reason, takenBy }, actor) {
    if (sample.meta[EDIT_KEY]?.uuid === uuid) return false;
    const meta = { ...sample.meta, [EDIT_KEY]: { uuid, at: new Date().toISOString(), changes, reason, ...(takenBy && { takenBy }) } };
    // An earlier "false alarm" confirmation was about an older version of the record.
    if (Array.isArray(meta.fieldCheckConfirmed?.flags) && meta.fieldCheckConfirmed.flags.includes('KOBO_EDITED')) {
        const flags = meta.fieldCheckConfirmed.flags.filter(f => f !== 'KOBO_EDITED');
        if (flags.length) meta.fieldCheckConfirmed = { ...meta.fieldCheckConfirmed, flags };
        else delete meta.fieldCheckConfirmed;
    }
    await tx.sample.update({ where: { id: sample.id }, data: { metadata: JSON.stringify(meta) } });
    await writeAudit(tx, config, sample, 'KOBO_RECORD_EDIT_FLAGGED', { uuid, changes, reason, ...(takenBy && { takenBy }) }, actor);
    return true;
}

/** Apply an edited record to one Expected sample (inside the record's transaction). */
async function apply(tx, config, sample, fresh, { uuid, changes }, actor) {
    const stored = await tx.sample.findUnique({ where: { id: sample.id }, select: { status: true, fieldMetadata: true, history: true } });
    if (!stored || stored.status !== 'EXPECTED') throw new Error('SAMPLE_CHANGED_DURING_SYNC');
    const now = new Date().toISOString();
    const meta = { ...sample.meta, kobo_uuid: uuid };
    delete meta[EDIT_KEY];
    const data = {};
    const fieldMeta = parse(stored.fieldMetadata);
    const setField = (key, value) => {
        const previous = fieldMeta[key];
        if (previous && (MANUAL_SOURCES.includes(previous.source) || previous.isManualOverride || previous.manuallyOverridden)) return;
        fieldMeta[key] = { value, source: 'KOBO', lastUpdatedAt: now, lastUpdatedBy: 'SYNC' };
    };
    const notes = [];
    for (const change of changes) {
        if (change.field === 'id') {
            data.originalId = change.to;
            notes.push(`ID ${change.from} → ${change.to}`);
        } else if (change.field === 'location') {
            meta.lat = change.to[0]; meta.lng = change.to[1];
            data.latitude = change.to[0]; data.longitude = change.to[1];
            setField('latitude', change.to[0]); setField('longitude', change.to[1]);
            notes.push('coordinates');
        } else if (change.field === 'collectedAt') {
            meta.collected_at = change.to;
            setField('collectionDate', change.to);
            notes.push(`collection date ${change.from || '—'} → ${change.to || '—'}`);
        }
    }
    if (fresh?.profileEvidence && changes.some(c => c.field === 'collectedAt')) meta.profileEvidence = { ...(meta.profileEvidence || {}), collectedAt: fresh.profileEvidence.collectedAt ?? null };
    if (changes.length) meta.koboEdits = [...(Array.isArray(meta.koboEdits) ? meta.koboEdits : []), { uuid, previousUuid: sample.meta.kobo_uuid || null, at: now, changes }];
    const h = history(stored.history);
    if (changes.length) h.push({ status: 'EXPECTED', changedBy: actor || 'system:kobo-sync', timestamp: now, note: `Kobo record ${sample.meta.kobo_id} was edited in Kobo: ${notes.join(', ')}` });
    await tx.sample.update({ where: { id: sample.id }, data: { ...data, metadata: JSON.stringify(meta), fieldMetadata: JSON.stringify(fieldMeta), history: JSON.stringify(h) } });
    if (changes.length) await writeAudit(tx, config, sample, 'KOBO_RECORD_EDIT_APPLIED', { uuid, previousUuid: sample.meta.kobo_uuid || null, changes }, actor);
    return changes.length > 0;
}

/**
 * Find samples whose Kobo record was edited after import and bring them up to date.
 * `index`: Map(submissionId -> { uuid }); `byKoboId`: Map(submissionId -> [{ id, originalId, status, meta }]).
 * Returns { updated, review } (numbers of samples).
 */
async function syncEdits(prisma, koboService, config, index, byKoboId, { actor, requireSampled = false } = {}) {
    const summary = { updated: 0, review: 0 };
    if (!index || typeof koboService.fetchSubmissionsByIds !== 'function' || typeof koboService.transformSubmission !== 'function') return summary;
    const edited = [];
    for (const [id, list] of byKoboId) {
        const uuid = index.get(id)?.uuid;
        if (!uuid) continue;
        if (list.some(s => s.meta.kobo_uuid && s.meta.kobo_uuid !== uuid && s.meta[EDIT_KEY]?.uuid !== uuid)) edited.push(id);
    }
    if (!edited.length) return summary;

    let submissions = [];
    try {
        submissions = await koboService.fetchSubmissionsByIds(config.koboServerUrl, config.formId, config.apiToken, edited);
    } catch (error) {
        console.warn('[KOBO] Edited submissions not read:', error.message);
        return summary;
    }
    let fieldMapping = null;
    try { fieldMapping = config.fieldMapping ? JSON.parse(config.fieldMapping) : null; } catch { fieldMapping = null; }

    for (const submission of submissions) {
        const id = String(submission._id);
        const uuid = submission._uuid;
        const list = (byKoboId.get(id) || []).filter(s => s.meta.kobo_uuid !== uuid && s.meta[EDIT_KEY]?.uuid !== uuid);
        if (!uuid || !list.length) continue;
        let fresh;
        try {
            fresh = koboService.transformSubmission(submission, fieldMapping, config.labId);
            fresh = Array.isArray(fresh) ? fresh : (fresh ? [fresh] : []);
        } catch (error) {
            console.warn(`[KOBO] Edited submission ${id} not read:`, error.message);
            continue;
        }
        // The record now says sampling did not succeed: nothing is applied, every sample is flagged.
        const notSampled = requireSampled && !isSampled(submission)
            ? { field: 'samplingSucceeded', from: 'yes', to: samplingAnswer(submission) } : null;
        const byDepth = new Map(fresh.map(d => [text(d.depth) || 'D1', d]));
        const ownDepths = new Set((byKoboId.get(id) || []).map(s => text(s.meta.depth) || 'D1'));
        const added = fresh.filter(d => !ownDepths.has(text(d.depth) || 'D1')).map(d => ({ field: 'added', depth: text(d.depth) || 'D1', to: text(d.original_id) }));

        try {
            await prisma.$transaction(async tx => {
                // Read the samples again inside the transaction (the validation step may have just changed them).
                const current = await tx.sample.findMany({ where: { id: { in: list.map(s => s.id) } }, select: { id: true, originalId: true, status: true, metadata: true } });
                const fresher = new Map(current.map(s => [s.id, { ...s, meta: parse(s.metadata) }]));
                const plans = list.filter(s => fresher.has(s.id)).map(s => fresher.get(s.id)).map((sample, i) => {
                    const depth = text(sample.meta.depth) || 'D1';
                    const changes = notSampled ? [notSampled] : [...diff(sample, byDepth.get(depth)), ...(i === 0 ? added : [])];
                    return { sample, fresh: byDepth.get(depth), changes };
                });
                const renaming = new Set(plans.filter(p => p.changes.some(c => c.field === 'id')).map(p => p.sample.id));
                for (const plan of plans) {
                    const { sample, changes } = plan;
                    const corrected = Array.isArray(sample.meta.fieldIdCorrections) && sample.meta.fieldIdCorrections.length > 0;
                    if (sample.status !== 'EXPECTED') { plan.review = { reason: 'NOT_EXPECTED' }; continue; }
                    if (changes.some(c => !AUTO_FIELDS.includes(c.field))) { plan.review = { reason: 'NEEDS_REVIEW' }; continue; }
                    const idChange = changes.find(c => c.field === 'id');
                    if (idChange && corrected) { plan.review = { reason: 'ID_CORRECTED_IN_LIMS' }; continue; }
                    if (idChange) {
                        const clash = await idTaken(tx, idChange.to, renaming);
                        const twice = plans.some(o => o !== plan && o.changes.some(c => c.field === 'id' && norm(c.to) === norm(idChange.to)));
                        if (clash || twice) { plan.review = { reason: 'ID_TAKEN', takenBy: clash ? { originalId: clash.originalId, status: clash.status } : undefined }; continue; }
                    }
                }
                // A rename the record cannot finish (one side blocked) is not applied on the other side either.
                if (plans.some(p => p.review && renaming.has(p.sample.id))) {
                    for (const p of plans) if (!p.review && renaming.has(p.sample.id)) p.review = { reason: 'ID_TAKEN' };
                }
                // Two-step rename so two bags of one record can swap IDs.
                const toRename = plans.filter(p => !p.review && renaming.has(p.sample.id));
                for (const p of toRename) await tx.sample.update({ where: { id: p.sample.id }, data: { originalId: `kobo-edit-${randomUUID()}` } });
                for (const p of plans) {
                    if (p.review) {
                        if (await flag(tx, config, p.sample, { uuid, changes: p.changes, ...p.review }, actor)) summary.review += 1;
                    } else if (await apply(tx, config, p.sample, p.fresh, { uuid, changes: p.changes }, actor)) summary.updated += 1;
                }
            });
        } catch (error) {
            console.warn(`[KOBO] Edited submission ${id} not applied:`, error.message);
        }
    }
    return summary;
}

module.exports = { syncEdits, diff, EDIT_KEY };
