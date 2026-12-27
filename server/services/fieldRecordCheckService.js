'use strict';

// #580: one row per Kobo field record (submission x depth), with a flag for every
// ID mistake found. The Kobo sync keeps one Sample per sample ID; records that
// repeat an ID are kept inside that sample's metadata (intraSubDuplicates and
// conflictingSubmissions). This service reads them back out so every record is
// its own row again, without changing the sync or the stored samples.

const { createHash } = require('node:crypto');
const { fieldIdRulesFor } = require('./projectFieldIdService');
const { isBagPhotoQuestion } = require('./koboPhotoCategory');

const FLAGS = Object.freeze({
    DUPLICATE_SITE: 'DUPLICATE_SITE',           // the same site in more than one submission
    SAME_ID_TOP_SUB: 'SAME_ID_TOP_SUB',         // D1 and D2 of one submission have the same ID
    DUPLICATE_ID: 'DUPLICATE_ID',               // the same ID in more than one submission
    ID_SITE_MISMATCH: 'ID_SITE_MISMATCH',       // the ID does not start with its site code
    TOP_SUB_SWAPPED: 'TOP_SUB_SWAPPED',         // #585: the two bags of one submission carry each other's suffix
    SITES_SWAPPED: 'SITES_SWAPPED',             // two sites carry each other's sticker (same depth)
    SUFFIX_DEPTH_MISMATCH: 'SUFFIX_DEPTH_MISMATCH', // e.g. D1 ending in the D2 suffix
    DEPTH_NOT_COLLECTED: 'DEPTH_NOT_COLLECTED', // Kobo shows no sample at this depth (D1 topsoil / D2 subsoil)
    NO_BAG_ID: 'NO_BAG_ID',                     // the LIMS made the ID up (<site>_D1 / _D2)
    BAD_ID_FORMAT: 'BAD_ID_FORMAT',             // the ID does not follow the project pattern
    KOBO_EDITED: 'KOBO_EDITED',                 // the Kobo record was edited after import and the LIMS could not apply it
    NO_BAG_PHOTO: 'NO_BAG_PHOTO'                // the submission has no sample/bag photo
});
const FLAG_ORDER = Object.values(FLAGS);
// #585: a missing photo is a warning about the evidence; every other flag is an ID error.
const EVIDENCE_FLAGS = Object.freeze([FLAGS.NO_BAG_PHOTO]);
const ID_FLAGS = Object.freeze(FLAG_ORDER.filter(flag => !EVIDENCE_FLAGS.includes(flag)));
const PAGE = 300;

const norm = value => (value == null ? '' : String(value).trim().toUpperCase());
const text = value => (value == null || value === '' ? null : String(value));
const num = value => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

function parseMeta(raw) {
    if (!raw) return null;
    try {
        const meta = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : null;
    } catch { return null; }
}

function photosOf(attachments) {
    if (!Array.isArray(attachments)) return [];
    return attachments
        .filter(a => a && typeof a === 'object')
        .map(a => ({
            category: a.category || 'other',
            question: text(a.question),
            filename: text(a.filename),
            mimetype: text(a.mimetype),
            // Sources only; the browser gets images through the sealed /api/kobo/media proxy.
            download_url: text(a.download_url),
            download_small: text(a.download_small || a.download_small_url),
            download_medium: text(a.download_medium || a.download_medium_url),
            download_large: text(a.download_large || a.download_large_url)
        }));
}

// What the Kobo form says about collecting a sample at this depth (see koboService.depthEvidence).
// null when the record was imported before this was stored: nothing is assumed then.
function evidenceOf(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.collected !== 'boolean') return null;
    return {
        collected: raw.collected,
        barcode: Boolean(raw.barcode),
        depthLabel: Boolean(raw.depthLabel),
        collectedAnswer: raw.collectedAnswer === 'yes' || raw.collectedAnswer === 'no' ? raw.collectedAnswer : null
    };
}

/** The bag photo: the project's own question when set, otherwise a photo recognised as the bag photo. */
function hasBagPhoto(record, rules) {
    return record.photos.some(photo => (rules?.bagPhotoQuestion
        ? isBagPhotoQuestion(photo.question, rules.bagPhotoQuestion)
        : photo.category === 'sample' || isBagPhotoQuestion(photo.question)));
}

function occurrenceKey(server, form, koboId, depth) {
    return `${server || ''}:${form || ''}:${koboId}:${depth || 'D1'}`;
}

function rowId(key) {
    return 'fr_' + createHash('sha256').update(key).digest('hex').slice(0, 20);
}

/**
 * All Kobo field records kept on one stored sample: its own record first, then
 * the records hidden inside it. Returns [] for samples that did not come from Kobo.
 */
function recordsFromSample(sample) {
    const meta = parseMeta(sample?.metadata);
    if (!meta || meta.kobo_id === undefined || meta.kobo_id === null) return [];
    const server = meta.sourceServerUrl, form = meta.sourceFormId;
    const depth = text(meta.depth) || 'D1';
    const primaryKey = occurrenceKey(server, form, meta.kobo_id, depth);
    // #580 step 3: records kept inside this sample were entered with the ID the sample had
    // before any correction in the LIMS.
    const corrections = Array.isArray(meta.fieldIdCorrections) ? meta.fieldIdCorrections : [];
    const enteredId = corrections.find(c => c && !c.separatedFrom)?.from || sample.originalId;
    const confirmedOf = entry => (entry?.fieldCheckConfirmed && Array.isArray(entry.fieldCheckConfirmed.flags) ? entry.fieldCheckConfirmed.flags : []);
    const base = {
        sourceServerUrl: text(server),
        sourceFormId: text(form),
        hostSampleId: sample.id,
        hostOriginalId: sample.originalId,
        sampleStatus: sample.status || null
    };
    const records = [{
        ...base,
        id: rowId(primaryKey),
        key: primaryKey,
        hidden: false,
        sampleId: sample.id,
        fieldSampleId: sample.originalId,
        correctedFrom: corrections.length ? text(corrections[0].from) : null,
        confirmedFlags: confirmedOf(meta),
        siteId: text(meta.site_id),
        depth,
        koboId: String(meta.kobo_id),
        koboUuid: text(meta.kobo_uuid),
        submittedAt: text(meta.submission_time),
        surveyor: text(meta.surveyor),
        latitude: num(meta.lat),
        longitude: num(meta.lng),
        collectedAt: text(meta.collected_at),
        depthEvidence: evidenceOf(meta.depthEvidence),
        photos: photosOf(meta.attachments),
        koboEdit: koboEditOf(meta.koboEdited)
    }];
    const seen = new Set([primaryKey]);

    for (const dup of Array.isArray(meta.intraSubDuplicates) ? meta.intraSubDuplicates : []) {
        if (!dup || typeof dup !== 'object') continue;
        const koboId = dup.kobo_submission_id ?? meta.kobo_id;
        const key = occurrenceKey(dup.sourceServerUrl ?? server, dup.sourceFormId ?? form, koboId, text(dup.depth) || 'D2');
        if (seen.has(key)) continue;
        seen.add(key);
        records.push({
            ...base,
            id: rowId(key),
            key,
            hidden: true,
            hiddenReason: 'SAME_ID_IN_SUBMISSION',
            sampleId: null,
            fieldSampleId: enteredId,
            correctedFrom: null,
            confirmedFlags: confirmedOf(dup),
            siteId: text(dup.site_id) ?? text(meta.site_id),
            depth: text(dup.depth) || 'D2',
            koboId: String(koboId),
            koboUuid: text(dup.kobo_uuid) ?? text(meta.kobo_uuid),
            submittedAt: text(meta.submission_time),
            surveyor: text(meta.surveyor),
            latitude: num(dup.lat),
            longitude: num(dup.lng),
            collectedAt: text(dup.collected_at),
            depthEvidence: evidenceOf(dup.depthEvidence),
            photos: photosOf(dup.attachments)
        });
    }

    for (const conflict of Array.isArray(meta.conflictingSubmissions) ? meta.conflictingSubmissions : []) {
        if (!conflict || typeof conflict !== 'object') continue;
        // A revised copy of the sample's own submission is not another bag.
        if (conflict.reason === 'PRIMARY_OCCURRENCE_REVISED_EVIDENCE') continue;
        const key = conflict.occurrenceKey || occurrenceKey(conflict.sourceServerUrl, conflict.sourceFormId, conflict.kobo_id, text(conflict.depth) || 'D1');
        if (seen.has(key)) continue;
        if (String(conflict.kobo_id) === String(meta.kobo_id) && (text(conflict.depth) || 'D1') === depth) continue;
        seen.add(key);
        records.push({
            ...base,
            id: rowId(key),
            key,
            hidden: true,
            hiddenReason: 'ID_USED_BY_ANOTHER_SUBMISSION',
            sampleId: null,
            fieldSampleId: enteredId,
            correctedFrom: null,
            confirmedFlags: confirmedOf(conflict),
            siteId: text(conflict.site_id),
            depth: text(conflict.depth) || 'D1',
            koboId: String(conflict.kobo_id),
            koboUuid: text(conflict.kobo_uuid),
            submittedAt: text(conflict.submission_time),
            surveyor: text(conflict.surveyor),
            latitude: num(conflict.lat),
            longitude: num(conflict.lng),
            collectedAt: text(conflict.collected_at),
            depthEvidence: evidenceOf(conflict.depthEvidence),
            photos: photosOf(conflict.attachments)
        });
    }
    return records;
}

/** A Kobo edit the sync could not apply (see koboEditSync), in the shape the page shows. */
function koboEditOf(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.changes)) return null;
    return {
        at: text(raw.at), reason: text(raw.reason),
        takenBy: raw.takenBy && typeof raw.takenBy === 'object' ? { originalId: text(raw.takenBy.originalId), status: text(raw.takenBy.status) } : null,
        changes: raw.changes.filter(c => c && typeof c === 'object').map(c => ({ field: text(c.field), depth: text(c.depth), from: c.from ?? null, to: c.to ?? null }))
    };
}

/** The edit is still open unless the sample already carries what Kobo says now (for example after a correction). */
function koboEditOpen(record) {
    const edit = record.koboEdit;
    if (!edit || !edit.changes.length) return false;
    return edit.changes.some(change => {
        if (change.field === 'id') return norm(change.to) !== norm(record.fieldSampleId);
        if (change.field === 'site') return norm(change.to) !== norm(record.siteId);
        return true;
    });
}

function suffixInfo(id, depth, suffixes) {
    const entries = Object.entries(suffixes || {});
    if (!entries.length) return { configured: false };
    const upper = norm(id);
    const own = suffixes[norm(depth)];
    const matched = entries
        .filter(([, suffix]) => upper.endsWith(norm(suffix)))
        .sort((a, b) => b[1].length - a[1].length)[0];
    return {
        configured: true,
        expected: own || null,
        matchedLayer: matched ? matched[0] : null,
        stem: matched ? upper.slice(0, upper.length - norm(matched[1]).length) : null
    };
}

function isMadeUpId(record) {
    const id = norm(record.fieldSampleId);
    if (!/_D\d+$/.test(id)) return false;
    return !record.siteId || id === `${norm(record.siteId)}_${norm(record.depth)}` || id.startsWith(norm(record.siteId) + '_D');
}

/** Flag every record. Duplicates are found across all the records passed in. */
function checkRecords(records, rules) {
    // The bag photo is decided with the project's rules (its own question, or a known name), also for
    // photos stored before the rule changed; the page shows it as the bag photo ("sample").
    records = records.map(record => ({
        ...record,
        photos: record.photos.map(photo => (photo.category !== 'sample' && hasBagPhoto({ photos: [photo] }, rules) ? { ...photo, category: 'sample' } : photo))
    }));
    const bySite = new Map(), byId = new Map(), bySubmission = new Map();
    const add = (map, key, record) => { if (!key) return; if (!map.has(key)) map.set(key, []); map.get(key).push(record); };
    for (const record of records) {
        add(bySite, norm(record.siteId), record);
        add(byId, norm(record.fieldSampleId), record);
        add(bySubmission, record.key.slice(0, record.key.lastIndexOf(':')), record);
    }
    // Counted once per group: a big group would otherwise be counted again for each of its records.
    const submissionCounts = new Map();
    const submissions = list => {
        if (!submissionCounts.has(list)) submissionCounts.set(list, new Set(list.map(r => r.key.slice(0, r.key.lastIndexOf(':')))).size);
        return submissionCounts.get(list);
    };
    let pattern = null;
    if (rules?.pattern) { try { pattern = new RegExp(rules.pattern); } catch { pattern = null; } }

    const submissionOf = record => record.key.slice(0, record.key.lastIndexOf(':'));
    const checked = records.map(record => {
        const flags = new Set();
        const siteGroup = bySite.get(norm(record.siteId)) || [];
        const idGroup = byId.get(norm(record.fieldSampleId)) || [];
        const subGroup = bySubmission.get(submissionOf(record)) || [];
        if (record.siteId && submissions(siteGroup) > 1) flags.add(FLAGS.DUPLICATE_SITE);
        if (subGroup.some(other => other !== record && norm(other.fieldSampleId) === norm(record.fieldSampleId))) flags.add(FLAGS.SAME_ID_TOP_SUB);
        if (submissions(idGroup) > 1) flags.add(FLAGS.DUPLICATE_ID);

        const madeUp = isMadeUpId(record);
        let info = { configured: false }, idStem = null;
        // A record for a depth the form says was not collected (e.g. a subsoil record at a topsoil-only
        // site): the bag does not exist, so it is not a missing barcode.
        const notCollected = record.depthEvidence && record.depthEvidence.collected === false;
        if (notCollected) flags.add(FLAGS.DEPTH_NOT_COLLECTED);
        if (madeUp) { if (!notCollected) flags.add(FLAGS.NO_BAG_ID); }
        else {
            info = suffixInfo(record.fieldSampleId, record.depth, rules?.suffixes);
            if (info.configured && info.expected) {
                if (!info.matchedLayer) flags.add(FLAGS.BAD_ID_FORMAT);
                else if (info.matchedLayer !== norm(record.depth)) flags.add(FLAGS.SUFFIX_DEPTH_MISMATCH);
            }
            if (rules?.requireSitePrefix && record.siteId) {
                const stem = info.configured && info.stem !== null ? info.stem : null;
                const matches = stem !== null ? stem === norm(record.siteId) : norm(record.fieldSampleId).startsWith(norm(record.siteId));
                if (!matches) {
                    flags.add(FLAGS.ID_SITE_MISMATCH);
                    // The part of the ID that should equal the site ID, as entered, so the page can show what differs.
                    const entered = String(record.fieldSampleId || '').trim();
                    idStem = stem !== null ? entered.slice(0, stem.length) : entered;
                }
            }
            const idText = String(record.fieldSampleId || '');
            if (pattern && (idText.length > 120 || !pattern.test(idText))) flags.add(FLAGS.BAD_ID_FORMAT);
        }
        if (koboEditOpen(record)) flags.add(FLAGS.KOBO_EDITED);
        if (rules?.requireBagPhoto && !notCollected && !hasBagPhoto(record, rules)) flags.add(FLAGS.NO_BAG_PHOTO);
        return { record, flags, info, madeUp, idStem, idGroup, subGroup };
    });

    // #585: two bags of one submission that carry each other's depth suffix are one mistake, not two.
    // GHA0454-3-1F-S on D1 and GHA0454-3-1F-T on D2: one "swapped" flag on the pair, fixed in one step.
    const byRecord = new Map(checked.map(entry => [entry.record, entry]));
    const swappedLayer = entry => (!entry.madeUp && entry.info.configured && entry.info.matchedLayer
        && entry.info.matchedLayer !== norm(entry.record.depth) ? entry.info.matchedLayer : null);
    // A person can confirm one side as a false alarm. "Swapped" and "suffix does not match depth" are the
    // same finding there, and the pairing is decided once for both sides: when either side is confirmed,
    // there is no pair to swap and the other side keeps its plain suffix flag (audit 7577715725).
    const SWAP_KIN = [FLAGS.SUFFIX_DEPTH_MISMATCH, FLAGS.TOP_SUB_SWAPPED];
    const suffixConfirmed = entry => (entry.record.confirmedFlags || []).some(flag => SWAP_KIN.includes(flag));
    for (const entry of checked) {
        const layer = swappedLayer(entry);
        if (!layer) continue;
        const partners = entry.subGroup.map(other => byRecord.get(other)).filter(other => other && other !== entry
            && norm(other.record.depth) === layer && swappedLayer(other) === norm(entry.record.depth) && other.info.stem === entry.info.stem);
        if (partners.length !== 1 || suffixConfirmed(entry) || suffixConfirmed(partners[0])) continue;
        entry.swapWith = partners[0].record.id;
        entry.flags.delete(FLAGS.SUFFIX_DEPTH_MISMATCH);
        entry.flags.add(FLAGS.TOP_SUB_SWAPPED);
    }

    // Two sites whose bags of the same depth carry each other's sticker: GHA0022-3-1C-T entered at site
    // GHA0022-2-1C and GHA0022-2-1C-T at site GHA0022-3-1C. One mistake, fixed by swapping the two IDs.
    const SITE_KIN = [FLAGS.ID_SITE_MISMATCH, FLAGS.SITES_SWAPPED];
    const siteConfirmed = entry => (entry.record.confirmedFlags || []).some(flag => SITE_KIN.includes(flag));
    const stemOf = entry => (entry.info.configured && entry.info.stem !== null ? entry.info.stem : null);
    // Possible partners are looked up by depth, ID stem and site, not searched for in every record: with
    // tens of thousands of Kobo records that search took many seconds and held up the Samples page.
    const siteSwapKey = (depth, stem, site) => JSON.stringify([depth, stem, site]);
    const siteSwapCandidates = new Map();
    for (const other of checked) {
        if (!other.flags.has(FLAGS.ID_SITE_MISMATCH) || stemOf(other) === null) continue;
        const key = siteSwapKey(norm(other.record.depth), stemOf(other), norm(other.record.siteId));
        if (!siteSwapCandidates.has(key)) siteSwapCandidates.set(key, []);
        siteSwapCandidates.get(key).push(other);
    }
    for (const entry of checked) {
        if (entry.swapWith || !entry.flags.has(FLAGS.ID_SITE_MISMATCH) || stemOf(entry) === null) continue;
        const candidates = siteSwapCandidates.get(siteSwapKey(norm(entry.record.depth), norm(entry.record.siteId), stemOf(entry))) || [];
        const partners = candidates.filter(other => other !== entry && !other.swapWith && other.flags.has(FLAGS.ID_SITE_MISMATCH));
        if (partners.length !== 1 || siteConfirmed(entry) || siteConfirmed(partners[0])) continue;
        for (const [one, two] of [[entry, partners[0]], [partners[0], entry]]) {
            one.swapWith = two.record.id;
            one.flags.delete(FLAGS.ID_SITE_MISMATCH);
            one.flags.add(FLAGS.SITES_SWAPPED);
        }
    }

    return checked.map(({ record, flags, idStem, idGroup, swapWith }) => {
        const suffix = rules?.suffixes?.[norm(record.depth)];
        const proposal = record.siteId && suffix ? `${record.siteId}${suffix}` : null;
        // Flags a person confirmed as a false alarm stay recorded but no longer need checking.
        const confirmed = new Set(record.confirmedFlags || []);
        if (SWAP_KIN.some(flag => confirmed.has(flag))) SWAP_KIN.forEach(flag => confirmed.add(flag));
        const orderedFlags = FLAG_ORDER.filter(flag => flags.has(flag) && !confirmed.has(flag));
        const idFlags = orderedFlags.filter(flag => !EVIDENCE_FLAGS.includes(flag));
        const evidenceFlags = orderedFlags.filter(flag => EVIDENCE_FLAGS.includes(flag));
        // What makes a record "need checking": ID errors always, a missing photo only when the project says so.
        const blockingFlags = rules?.photoBlocksReception ? orderedFlags : idFlags;
        return {
            ...record,
            flags: orderedFlags,
            idFlags,
            evidenceFlags,
            blockingFlags,
            swapWith: orderedFlags.includes(FLAGS.TOP_SUB_SWAPPED) || orderedFlags.includes(FLAGS.SITES_SWAPPED) ? swapWith : null,
            idStem: orderedFlags.includes(FLAGS.ID_SITE_MISMATCH) ? idStem : null,
            // No ID to suggest for a bag that was never collected: it is closed as "not sampled".
            suggestedId: !orderedFlags.includes(FLAGS.DEPTH_NOT_COLLECTED) && proposal && norm(proposal) !== norm(record.fieldSampleId) ? proposal : null,
            sameIdCount: idGroup.length,
            // A hidden record is not a sample yet: it always needs a decision, even once its clash is gone.
            needsChecking: record.hidden || (blockingFlags.length > 0 && ['EXPECTED', 'RECEIVED'].includes(record.sampleStatus))
        };
    });
}

function summarize(rows) {
    const byFlag = Object.fromEntries(FLAG_ORDER.map(flag => [flag, 0]));
    let flaggedRecords = 0, needsChecking = 0, hiddenRecords = 0, idErrorRecords = 0, evidenceOnlyRecords = 0;
    for (const row of rows) {
        if (row.hidden) hiddenRecords++;
        if (row.flags.length) flaggedRecords++;
        if (row.idFlags.length) idErrorRecords++;
        else if (row.evidenceFlags.length) evidenceOnlyRecords++;
        if (row.needsChecking) needsChecking++;
        for (const flag of row.flags) byFlag[flag]++;
    }
    return { totalRecords: rows.length, flaggedRecords, needsChecking, hiddenRecords, idErrorRecords, evidenceOnlyRecords, byFlag };
}

/** Read the project's Kobo samples page by page and keep only the small record rows. */
async function loadRecords(prisma, { projectCode, labId, hiddenOnly = false }) {
    // Samples withheld because their Kobo record is On hold / Not approved are not checked
    // (the same test as koboValidationSync.notWithheldWhere).
    const { WITHHELD_KEY } = require('./koboValidationSync');
    // Pages follow the table's own order (rowid), so each page is read in one stretch; paging by
    // sample ID read every row through the ID index, one table lookup at a time (27 Dec 2026: about
    // 8 s of the 16 s Kobo check on the live server). The records are put back in sample ID order below.
    const sql = `SELECT rowid AS "rowid", "id", "originalId", "status", "metadata" FROM "Sample"
        WHERE rowid > ? AND "projectCode" = ? AND "status" <> 'CANCELLED'
        AND ("status" <> 'EXPECTED' OR "metadata" IS NULL OR "metadata" NOT LIKE '%"${WITHHELD_KEY}"%')
        ${labId ? 'AND "assignedLab" = ?' : ''}
        ${hiddenOnly ? `AND ("metadata" LIKE '%"intraSubDuplicates"%' OR "metadata" LIKE '%"conflictingSubmissions"%')` : ''}
        ORDER BY rowid LIMIT ${PAGE}`;
    const samples = [];
    let after = 0;
    for (;;) {
        const page = await prisma.$queryRawUnsafe(sql, after, projectCode, ...(labId ? [labId] : []));
        for (const row of page) samples.push({ id: row.id, records: recordsFromSample(row) });
        if (page.length < PAGE) break;
        after = page[page.length - 1].rowid;
        // Let other requests in between pages: the whole check takes seconds on a large lab.
        await new Promise(resolve => setImmediate(resolve));
    }
    samples.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const records = samples.flatMap(sample => sample.records);
    return hiddenOnly ? records.filter(record => record.hidden) : records;
}

/**
 * The field records held hidden inside a project's samples (same ID twice in a submission, or a
 * conflicting submission). Only samples whose metadata lists such records are read, and no flags
 * are worked out: each Kobo sync asks for these, and the whole check took seconds on a large lab.
 */
async function hiddenRecords(prisma, { projectCode }) {
    return loadRecords(prisma, { projectCode, hiddenOnly: true });
}

// Kobo records kept between checks (Samples page facts installed, see sampleListFacts.js): the
// checked fields of every Kobo record, and the facts version they were read at. Each check
// re-reads only the samples changed since then, instead of the metadata of every sample (27 Dec 2026:
// about 15 s of work on the live server every couple of minutes). Used by the background check of the
// samples list only; the Kobo check page and the fixes still read the database themselves.
const RECORD_REREAD_LIMIT = 5000;
let recordCache = null, recordCacheRun = null;
// Only the fields checkRecords and the list need are kept, and repeated words (depths, statuses,
// photo questions) are stored once: the full records of a large lab took about 250 MB of the
// server's ~384 MB heap on a copy of the live data (audit of #643, run 3).
const NONE = Object.freeze([]);
const words = new Map();
const word = value => {
    if (typeof value !== 'string') return value ?? null;
    let kept = words.get(value);
    if (kept === undefined) { kept = value; if (words.size < 50000) words.set(value, value); }
    return kept;
};
function checkFields(record) {
    return {
        id: record.id,
        key: record.key,
        hidden: record.hidden,
        sampleId: record.sampleId,
        hostSampleId: record.hostSampleId,
        sampleStatus: word(record.sampleStatus),
        fieldSampleId: record.fieldSampleId,
        siteId: record.siteId,
        depth: word(record.depth),
        depthEvidence: record.depthEvidence ? { collected: record.depthEvidence.collected } : null,
        confirmedFlags: record.confirmedFlags?.length ? record.confirmedFlags.map(word) : NONE,
        koboEdit: record.koboEdit?.changes?.length ? { changes: record.koboEdit.changes.map(change => ({ field: word(change.field), to: change.to })) } : null,
        photos: record.photos?.length ? photoList(record.photos) : NONE
    };
}
// Most records carry the same few photo questions: each distinct list is kept once.
const photoLists = new Map();
function photoList(photos) {
    const list = photos.map(photo => ({ category: word(photo.category), question: word(photo.question) }));
    const id = JSON.stringify(list.map(photo => [photo.category, photo.question]));
    let kept = photoLists.get(id);
    if (!kept) { kept = Object.freeze(list.map(photo => Object.freeze(photo))); if (photoLists.size < 20000) photoLists.set(id, kept); }
    return kept;
}
function cacheRow(samples, row) {
    const records = recordsFromSample(row);
    if (records.length) samples.set(row.id, { projectCode: word(row.projectCode), status: word(row.status), withheld: Number(row.withheld) === 1, records: records.map(checkFields) });
    else samples.delete(row.id);
}
async function readAllRecords(prisma, version) {
    const { WITHHELD_KEY } = require('./koboValidationSync');
    const samples = new Map(), sql = `SELECT rowid AS "rowid", "id", "originalId", "status", "metadata", "projectCode",
        CASE WHEN "status" = 'EXPECTED' AND "metadata" LIKE '%"${WITHHELD_KEY}"%' THEN 1 ELSE 0 END AS "withheld"
        FROM "Sample" WHERE rowid > ? AND "metadata" LIKE '%"kobo_id"%' ORDER BY rowid LIMIT ${PAGE}`;
    let after = 0;
    for (;;) {
        const page = await prisma.$queryRawUnsafe(sql, after);
        for (const row of page) cacheRow(samples, row);
        if (page.length < PAGE) break;
        after = page[page.length - 1].rowid;
        await new Promise(resolve => setImmediate(resolve));
    }
    return { version, samples };
}
async function refreshRecordCache(prisma) {
    const facts = require('./sampleListFacts');
    // The version is read first: a sample changed while the records are read gets a newer one and is read again next time.
    const version = await facts.currentVersion(prisma);
    if (recordCache && recordCache.version === version) return recordCache;
    const changed = recordCache ? await facts.changedSince(prisma, recordCache.version) : null;
    if (!changed || changed.length > RECORD_REREAD_LIMIT) return (recordCache = await readAllRecords(prisma, version));
    const samples = new Map(recordCache.samples);
    for (const { id, deleted } of changed) if (deleted) samples.delete(id);
    const ids = changed.filter(change => !change.deleted).map(change => change.id);
    const { WITHHELD_KEY } = require('./koboValidationSync');
    for (let i = 0; i < ids.length; i += PAGE) {
        const chunk = ids.slice(i, i + PAGE), found = new Set();
        const sql = `SELECT "id", "originalId", "status", "metadata", "projectCode",
            CASE WHEN "status" = 'EXPECTED' AND "metadata" LIKE '%"${WITHHELD_KEY}"%' THEN 1 ELSE 0 END AS "withheld"
            FROM "Sample" WHERE "id" IN (${chunk.map(() => '?').join(',')})`;
        for (const row of await prisma.$queryRawUnsafe(sql, ...chunk)) { found.add(row.id); cacheRow(samples, row); }
        for (const id of chunk) if (!found.has(id)) samples.delete(id);
        await new Promise(resolve => setImmediate(resolve));
    }
    return (recordCache = { version, samples });
}
/**
 * The cached records of a project, filtered and ordered as loadRecords does, holding only the fields
 * checkRecords reads: its flags and needsChecking are the same, the other page fields are left out.
 * null when the facts are not installed.
 */
async function cachedRecords(prisma) {
    if (!(await require('./sampleListFacts').factsReady(prisma))) return null;
    if (!recordCacheRun) recordCacheRun = refreshRecordCache(prisma).finally(() => { recordCacheRun = null; });
    const { samples } = await recordCacheRun;
    return projectCode => [...samples.entries()]
        .filter(([, entry]) => entry.projectCode === projectCode && entry.status !== 'CANCELLED' && !entry.withheld)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .flatMap(([, entry]) => entry.records);
}
function clearRecordCache() { recordCache = null; }

/** Every Kobo field record of a project (optionally one lab), flagged with the project's ID rules. */
async function checkProject(prisma, { projectCode, labId, project, records } = {}) {
    if (!projectCode) throw Object.assign(new Error('projectCode is required'), { statusCode: 400, code: 'PROJECT_REQUIRED' });
    const proj = project || await prisma.project.findFirst({ where: { code: projectCode } });
    const rules = fieldIdRulesFor(proj);
    const rows = checkRecords(records || await loadRecords(prisma, { projectCode, labId }), rules);
    // #585: records with an ID error (or no sample of their own yet) come first, then photo warnings, then clean ones.
    const rank = row => (row.hidden || row.idFlags.length ? 0 : row.flags.length ? 1 : 2);
    rows.sort((a, b) => rank(a) - rank(b) || norm(a.siteId).localeCompare(norm(b.siteId)) || norm(a.depth).localeCompare(norm(b.depth)) || a.key.localeCompare(b.key));
    return { projectCode, labId: labId || null, rules, summary: summarize(rows), rows };
}

// Samples (in any project with a Kobo connection) whose Kobo record still needs checking, for the
// samples list (Attention column, filter and count). The check reads every Kobo record, which takes
// seconds on a large lab, so the list does not wait for it: a result up to 2 min old is used as it is;
// an older one (up to 10 min) is used while a fresh check runs in the background. A Kobo sync that
// brings new or changed records marks it old (markNeedsCheckStale). Fixing a record clears it
// (clearNeedsCheckCache), so the next list waits for a fresh check.
let needsCheckCache = null;
const NEEDS_CHECK_TTL_MS = 2 * 60 * 1000;
const NEEDS_CHECK_STALE_MS = 10 * 60 * 1000;
let needsCheckRun = null, needsCheckGeneration = 0;
function clearNeedsCheckCache() { needsCheckCache = null; needsCheckRun = null; needsCheckGeneration++; }
let needsCheckMarks = 0;
function markNeedsCheckStale() {
    needsCheckMarks++;
    // Still shown while the fresh check runs (it is old, not gone).
    if (needsCheckCache) needsCheckCache.at = Math.min(needsCheckCache.at, Date.now() - NEEDS_CHECK_TTL_MS);
}
function startNeedsCheck(prisma) {
    // Several people opening the Samples page at once share one check instead of each running it.
    if (needsCheckRun) return needsCheckRun;
    const run = computeSampleIdsNeedingCheck(prisma).finally(() => { if (needsCheckRun === run) needsCheckRun = null; });
    needsCheckRun = run;
    return run;
}
async function sampleIdsNeedingCheck(prisma) {
    const age = needsCheckCache ? Date.now() - needsCheckCache.at : Infinity;
    if (age < NEEDS_CHECK_TTL_MS) return needsCheckCache.ids;
    if (age < NEEDS_CHECK_STALE_MS) {
        startNeedsCheck(prisma).catch(error => console.error('[SAMPLES] Kobo check refresh failed:', error.message));
        return needsCheckCache.ids;
    }
    return startNeedsCheck(prisma);
}
async function computeSampleIdsNeedingCheck(prisma) {
    const generation = needsCheckGeneration, marks = needsCheckMarks;
    const configs = await prisma.koboConfig.findMany({ where: { projectCode: { not: null } }, select: { projectCode: true } });
    const ids = new Set(), cached = await cachedRecords(prisma);
    for (const code of [...new Set(configs.map(c => c.projectCode).filter(Boolean))]) {
        const project = await prisma.project.findFirst({ where: { code } });
        if (!project) continue;
        const { rows } = await checkProject(prisma, { projectCode: code, project, records: cached ? cached(code) : undefined });
        for (const row of rows) if (row.needsChecking && (row.sampleId || row.hostSampleId)) ids.add(row.sampleId || row.hostSampleId);
    }
    // A record fixed while this check ran makes its result out of date: it is returned but not kept.
    // Records synced while it ran: kept, but already old, so the next list checks again.
    if (generation === needsCheckGeneration) needsCheckCache = { at: marks === needsCheckMarks ? Date.now() : Date.now() - NEEDS_CHECK_TTL_MS, ids: [...ids] };
    return [...ids];
}

module.exports = { sampleIdsNeedingCheck, clearNeedsCheckCache, cachedRecords, clearRecordCache, markNeedsCheckStale, hiddenRecords, FLAGS, FLAG_ORDER, ID_FLAGS, EVIDENCE_FLAGS, recordsFromSample, checkRecords, summarize, checkProject };
