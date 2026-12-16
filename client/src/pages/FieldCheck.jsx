import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeftRight, Camera, CheckCircle, Download, ExternalLink, MapPin, RefreshCw, X } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import useKoboMediaUrls from '../hooks/useKoboMediaUrls';

// #580: check the expected samples that came from Kobo before reception.
// Every field record (submission x depth) is its own row, hidden duplicates included.

// #585: a missing photo is a warning about the evidence; every other flag is an ID error.
const ID_ERROR_FLAGS = ['DUPLICATE_SITE', 'SAME_ID_TOP_SUB', 'DUPLICATE_ID', 'ID_SITE_MISMATCH',
    'TOP_SUB_SWAPPED', 'SITES_SWAPPED', 'SUFFIX_DEPTH_MISMATCH', 'DEPTH_NOT_COLLECTED', 'NO_BAG_ID', 'BAD_ID_FORMAT', 'KOBO_EDITED'];
const WARNING_FLAGS = ['NO_BAG_PHOTO'];

const FLAG_TEXT = {
    DUPLICATE_SITE: 'Site recorded twice',
    SAME_ID_TOP_SUB: 'Same ID for topsoil and subsoil',
    DUPLICATE_ID: 'ID used in another submission',
    ID_SITE_MISMATCH: 'ID does not match site',
    TOP_SUB_SWAPPED: 'Topsoil and subsoil swapped',
    SITES_SWAPPED: 'Stickers swapped between two sites',
    SUFFIX_DEPTH_MISMATCH: 'Suffix does not match depth',
    DEPTH_NOT_COLLECTED: 'No sample at this depth in Kobo',
    NO_BAG_ID: 'No bag ID (made up by the LIMS)',
    BAD_ID_FORMAT: 'Wrong ID format',
    KOBO_EDITED: 'Record edited in Kobo',
    NO_BAG_PHOTO: 'No bag photo'
};

const EDIT_REASON_TEXT = {
    NOT_EXPECTED: 'The sample is no longer expected (already received), so the LIMS did not change it.',
    ID_TAKEN: 'The new ID is already used by another sample in the LIMS, so the ID was not changed.',
    ID_CORRECTED_IN_LIMS: 'This ID was corrected in the LIMS before, so the LIMS did not change it again.',
    NEEDS_REVIEW: 'The site or the depths changed, which the LIMS does not change by itself.'
};
const EDIT_FIELD_TEXT = { id: 'Bag ID', site: 'Site', location: 'Coordinates', collectedAt: 'Collection date', removed: 'This depth is no longer in the record', added: 'New depth in the record', samplingSucceeded: 'Sampling succeeded' };
const editValue = value => (Array.isArray(value) ? value.map(v => (v == null ? '—' : v)).join(', ') : value == null || value === '' ? '—' : String(value));

/** What changed in Kobo after import, and why the LIMS did not apply it. */
function KoboEditHelp({ edit, t }) {
    return (
        <div className="text-sm space-y-1" data-testid="field-check-kobo-edit-help">
            <p>{t('fieldCheck.koboEdit.intro', 'This Kobo record was edited after the LIMS imported it. Kobo now says:')}</p>
            <ul className="list-disc pl-5">
                {edit.changes.map((change, i) => (
                    <li key={i}>
                        <strong>{t(`fieldCheck.koboEdit.field.${change.field}`, EDIT_FIELD_TEXT[change.field] || change.field)}</strong>
                        {change.field === 'added' ? `: ${change.depth || '—'} ${editValue(change.to)}`
                            : change.field === 'removed' ? null : `: ${editValue(change.from)} → ${editValue(change.to)}`}
                    </li>
                ))}
            </ul>
            {edit.reason && <p className="text-[var(--sf-warning)]">{t(`fieldCheck.koboEdit.reason.${edit.reason}`, EDIT_REASON_TEXT[edit.reason] || edit.reason)}</p>}
            {edit.takenBy?.originalId && <p className="text-sf-muted">{t('fieldCheck.koboEdit.takenBy', { id: edit.takenBy.originalId, status: edit.takenBy.status || '—' },
                `Used by sample ${edit.takenBy.originalId} (status ${edit.takenBy.status || '—'}).`)}</p>}
            <p className="text-sf-muted">{t('fieldCheck.koboEdit.next', 'Correct the ID or the site here, or confirm the record if the LIMS is right.')}</p>
        </div>
    );
}

// D1 is always the topsoil sample and D2 always the subsoil sample.
const DEPTH_TEXT = { D1: 'topsoil', D2: 'subsoil' };
const depthLabel = (depth, t) => (DEPTH_TEXT[depth] ? `${depth} · ${t(`fieldCheck.depth.${depth}`, DEPTH_TEXT[depth])}` : depth || '—');

// CSV cells safe for spreadsheets: quoted when needed, and never read as a formula.
const csvCell = value => {
    const text = value == null ? '' : String(value);
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\n\r;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
function downloadText(text, fileName, type = 'text/csv;charset=utf-8') {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement('a');
    link.href = url; link.download = fileName; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The reported errors shown on the page (current filters), one row per Kobo record, for work outside the LIMS. */
function reportedErrorsCsv(rows, projectCode, t) {
    const header = ['project', 'site_id', 'depth', 'layer', 'sample_id_entered', 'id_errors', 'warnings', 'flag_codes',
        'suggested_id', 'needs_checking', 'status', 'kobo_submission', 'kobo_uuid', 'surveyor', 'date', 'latitude', 'longitude', 'corrected_from'];
    const text = flags => flags.map(flag => t(`fieldCheck.flags.${flag}`, FLAG_TEXT[flag] || flag)).join(' | ');
    const lines = [header.join(',')];
    for (const row of rows) {
        lines.push([projectCode, row.siteId, row.depth, DEPTH_TEXT[row.depth] || '', row.fieldSampleId,
            text(row.idFlags || row.flags.filter(f => !WARNING_FLAGS.includes(f))), text(row.evidenceFlags || row.flags.filter(f => WARNING_FLAGS.includes(f))),
            row.flags.join(' '), row.suggestedId, row.needsChecking ? 'yes' : 'no', row.hidden ? 'NO_SAMPLE_YET' : row.sampleStatus,
            row.koboId, row.koboUuid, row.surveyor, day(row.collectedAt || row.submittedAt), row.latitude, row.longitude, row.correctedFrom
        ].map(csvCell).join(','));
    }
    // The byte-order mark lets Excel open the accents correctly.
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const PHOTO_ORDER = ['sample', 'soil', 'north', 'east', 'south', 'west', 'site_photo', 'other'];
const HIDDEN_PHOTO = ['participant_signature', 'surveyor_signature', 'signature'];

function sortedPhotos(photos) {
    return (photos || [])
        .filter(p => !HIDDEN_PHOTO.includes(p.category) && (!p.mimetype || p.mimetype.startsWith('image')))
        .sort((a, b) => PHOTO_ORDER.indexOf(a.category || 'other') - PHOTO_ORDER.indexOf(b.category || 'other'));
}

// An ID error and a warning never look alike: colour, icon and a spoken label tell them apart.
const FlagBadge = ({ flag, t }) => {
    const warning = WARNING_FLAGS.includes(flag);
    return (
        <span data-kind={warning ? 'warning' : 'id-error'}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border mr-1 mb-1 ${warning
                ? 'bg-sf-inset text-sf-muted border-sf-divider'
                : 'bg-[var(--sf-danger-bg)] text-[var(--sf-danger)] border-[var(--sf-danger)]/30'}`}>
            {!warning && <AlertTriangle size={11} aria-hidden="true"/>}
            <span className="sr-only">{warning ? t('fieldCheck.kindWarning', 'Warning') : t('fieldCheck.kindId', 'ID error')}: </span>
            {t(`fieldCheck.flags.${flag}`, FLAG_TEXT[flag] || flag)}
        </span>
    );
};

// The characters that differ between two IDs: what they share at the start and at the end is left plain.
function differingPart(a, b) {
    const one = String(a || ''), two = String(b || '');
    const upperOne = one.toUpperCase(), upperTwo = two.toUpperCase();
    let start = 0;
    while (start < one.length && start < two.length && upperOne[start] === upperTwo[start]) start++;
    let end = 0;
    while (end < one.length - start && end < two.length - start && upperOne[one.length - 1 - end] === upperTwo[two.length - 1 - end]) end++;
    const cut = text => [text.slice(0, start), text.slice(start, text.length - end), text.slice(text.length - end)];
    return [cut(one), cut(two)];
}

// #585: the site ID above the sample ID, with the differing characters marked. Either can be the wrong one.
const IdDiff = ({ row, t }) => {
    if (!row.idStem || !row.siteId) return null;
    const [site, stem] = differingPart(row.siteId, row.idStem);
    const rest = String(row.fieldSampleId || '').slice(row.idStem.length);
    const mark = text => (text ? <mark className="rounded px-0.5 bg-[var(--sf-danger-bg)] text-[var(--sf-danger)] font-bold underline">{text}</mark> : null);
    const line = (label, parts, tail) => (
        <div className="flex gap-2"><dt className="w-24 shrink-0 text-sf-muted">{label}</dt>
            <dd className="font-mono break-all">{parts[0]}{mark(parts[1])}{parts[2]}{tail}</dd></div>
    );
    return (
        <div className="mt-1 text-xs" data-testid="field-check-id-diff">
            <dl>
                {line(t('fieldCheck.diffSite', 'Site ID'), site, '')}
                {line(t('fieldCheck.diffSample', 'Sample ID'), stem, rest)}
            </dl>
            <p className="text-sf-muted">{t('fieldCheck.diffTitle', 'The site ID and the sample ID do not agree. Either one can be wrong.')}</p>
        </div>
    );
};

// Dates from Kobo are often full timestamps; the day is enough to compare records.
const day = value => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? value.slice(0, 10) : value || null);

function koboFormLink(row) {
    if (!row?.sourceServerUrl || !row?.sourceFormId) return null;
    try {
        const base = new URL(row.sourceServerUrl);
        if (base.protocol !== 'https:') return null;
        return `${base.origin}/#/forms/${encodeURIComponent(row.sourceFormId)}/data/table`;
    } catch { return null; }
}

// Only the side panel asks for media access, one sample at a time: a list of many rows
// must never send one media request per row (#580 audit: per-user API rate limit).
const BagPhotoMark = ({ row, t }) => (row.photos || []).some(p => p.category === 'sample')
    ? <span className="inline-flex items-center gap-1 text-xs text-sf-text"><Camera size={13}/>{t('fieldCheck.bagPhotoYes', 'Yes, open the row')}</span>
    : <span className="text-xs text-[var(--sf-warning)]">{t('fieldCheck.noBagPhoto', 'No bag photo')}</span>;

// #580 step 3: resolve the record, always with a reason. Nothing is deleted.
const ResolveForm = ({ row, rows, projectCode, onResolved, t, managerOnly = false }) => {
    const related = rows.filter(other => other.id !== row.id && String(other.fieldSampleId).toUpperCase() === String(row.fieldSampleId).toUpperCase());
    // #585: swapped topsoil and subsoil stickers are fixed together, both records in one step.
    const partner = row.swapWith ? rows.find(other => other.id === row.swapWith) : null;
    const canSwap = Boolean(partner && !row.hidden && !partner.hidden);
    const notCollected = row.flags.includes('DEPTH_NOT_COLLECTED');
    const [action, setAction] = useState(!row.flags.length && !row.hidden ? 'CORRECT_SITE' : notCollected ? 'CANCEL' : canSwap ? 'SWAP_IDS' : row.suggestedId ? 'CORRECT_ID' : '');
    const [newId, setNewId] = useState(row.suggestedId || '');
    // The site ID as the sample ID says it (the part before the depth suffix), for when the site was typed wrong.
    const [newSiteId, setNewSiteId] = useState(row.idStem || String(row.fieldSampleId || '').replace(/[-_](T|S|D1|D2)$/i, ''));
    // The ID typed may be on another bag already: then the two bags carry each other's sticker and are swapped together.
    const holder = rows.find(other => other.id !== row.id && !other.hidden && String(other.fieldSampleId).trim().toUpperCase() === newId.trim().toUpperCase()) || null;
    const swapWithHolder = action === 'CORRECT_ID' && holder && !row.hidden;
    const submissionKey = r => r.key.slice(0, r.key.lastIndexOf(':'));
    const sameSubmission = rows.filter(other => submissionKey(other) === submissionKey(row));
    const [reason, setReason] = useState('');
    const [checkedPhoto, setCheckedPhoto] = useState(false);
    const [duplicateOf, setDuplicateOf] = useState(related[0]?.fieldSampleId || '');
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState('');
    const bag = (row.photos || []).find(p => p.category === 'sample');
    const cancelChoice = ['CANCEL', t('fieldCheck.resolve.cancel', 'Not sampled / not arriving')];
    const choices = [
        ...(notCollected ? [cancelChoice] : []),
        ...(canSwap ? [['SWAP_IDS', t('fieldCheck.resolve.swap', 'Swap the IDs of the two bags')]] : []),
        ['CORRECT_ID', t('fieldCheck.resolve.correct', 'Correct the ID to the one on the sticker')],
        ['CORRECT_SITE', t('fieldCheck.resolve.correctSite', 'Correct the site ID (the sample ID is right)')],
        ['MARK_DUPLICATE', t('fieldCheck.resolve.duplicate', 'Same bag submitted twice')],
        ...(notCollected ? [] : [cancelChoice]),
        ...(row.flags.length ? [['CONFIRM', t('fieldCheck.resolve.confirm', 'The ID is right (false alarm)')]] : [])
    ];
    // A record already confirmed as a false alarm can still get its site ID corrected (nothing else).
    const offered = !row.flags.length && !row.hidden ? choices.filter(([value]) => value === 'CORRECT_SITE') : choices;
    const submit = async event => {
        event.preventDefault();
        setSaving(true); setMessage('');
        try {
            await axios.post('/api/kobo/field-check/resolve', { projectCode, recordId: row.id, action: swapWithHolder ? 'SWAP_IDS' : action, reason,
                ...(swapWithHolder && { partnerRecordId: holder.id, newId: holder.fieldSampleId }),
                ...(action === 'SWAP_IDS' && partner && { partnerRecordId: partner.id }),
                ...(action === 'CORRECT_ID' && !swapWithHolder && { newId: newId.trim() }),
                ...(action === 'CORRECT_SITE' && { newSiteId: newSiteId.trim() }),
                ...(action === 'MARK_DUPLICATE' && duplicateOf && { duplicateOf }),
                ...(checkedPhoto && bag && { photo: bag.filename || 'bag photo' }) });
            onResolved();
        } catch (error) {
            setMessage(error.response?.data?.message || t('fieldCheck.resolve.failed', 'The record could not be saved. Refresh and try again.'));
        } finally { setSaving(false); }
    };
    return (
        <form onSubmit={submit} className="space-y-3 rounded-2xl border border-sf-divider p-4" data-testid="field-check-resolve">
            <h3 className="text-xs font-bold uppercase tracking-wider text-sf-muted">{t('fieldCheck.resolve.title', 'Fix this record')}</h3>
            {managerOnly && <p className="text-sm rounded-xl bg-[var(--sf-warning-bg)] text-[var(--sf-warning)] px-3 py-2" role="note" data-testid="field-check-manager-only">
                {t('fieldCheck.resolve.managerOnly', 'In this project, Kobo corrections are applied by a lab manager. Ask a manager to fix this record.')}</p>}
            <fieldset className="space-y-1.5">
                <legend className="sr-only">{t('fieldCheck.resolve.title', 'Fix this record')}</legend>
                {offered.map(([value, label]) => (
                    <label key={value} className="flex items-center gap-2 text-sm">
                        <input type="radio" name="field-check-action" value={value} checked={action === value} onChange={() => setAction(value)}/>{label}
                    </label>
                ))}
            </fieldset>
            {action === 'SWAP_IDS' && canSwap && (
                <ul className="text-sm rounded-xl bg-sf-inset px-3 py-2 space-y-0.5" data-testid="field-check-swap-preview">
                    {[[row, partner], [partner, row]].map(([from, to]) => (
                        <li key={from.id} className="flex items-center gap-2">
                            <ArrowLeftRight size={12} aria-hidden="true"/>
                            {from.siteId !== to.siteId
                                ? `${from.siteId} · ${from.depth}: ${from.fieldSampleId} → ${to.fieldSampleId}`
                                : t('fieldCheck.resolve.swapResult', { depth: from.depth, id: to.fieldSampleId }, `${from.depth} becomes ${to.fieldSampleId}`)}
                        </li>
                    ))}
                </ul>
            )}
            {action === 'CORRECT_ID' && (
                <label className="block text-sm">{t('fieldCheck.resolve.newId', 'ID on the sticker')}
                    <input value={newId} onChange={e => setNewId(e.target.value)} maxLength={100} required
                        className="w-full rounded-xl border border-sf-border bg-sf-inset px-3 py-2 font-mono"/>
                </label>
            )}
            {swapWithHolder && (
                <div className="text-sm rounded-xl bg-sf-inset px-3 py-2 space-y-1" data-testid="field-check-swap-holder">
                    <p>{t('fieldCheck.resolve.holderHelp', { id: holder.fieldSampleId, site: holder.siteId || '—', depth: holder.depth },
                        `${holder.fieldSampleId} is already on another bag (site ${holder.siteId || '—'}, ${holder.depth}). Each sticker is unique, so the two bags carry each other's sticker: saving swaps the two IDs in one step.`)}</p>
                    <p className="flex items-center gap-2"><ArrowLeftRight size={12} aria-hidden="true"/>{row.fieldSampleId} → {holder.fieldSampleId}</p>
                    <p className="flex items-center gap-2"><ArrowLeftRight size={12} aria-hidden="true"/>{holder.fieldSampleId} → {row.fieldSampleId}</p>
                    {holder.depth !== row.depth && <p className="text-[var(--sf-danger)]">{t('fieldCheck.resolve.holderDepth', 'That bag is of another depth: only bags of the same depth can swap IDs. Check that record first.')}</p>}
                </div>
            )}
            {action === 'CORRECT_SITE' && (
                <div className="space-y-1.5" data-testid="field-check-site-fix">
                    <label className="block text-sm">{t('fieldCheck.resolve.newSiteId', 'Correct site ID')}
                        <input value={newSiteId} onChange={e => setNewSiteId(e.target.value)} maxLength={100} required
                            className="w-full rounded-xl border border-sf-border bg-sf-inset px-3 py-2 font-mono"/>
                    </label>
                    <p className="text-xs text-sf-muted">{t('fieldCheck.resolve.siteFixScope', { count: sameSubmission.length, ids: sameSubmission.map(r => r.fieldSampleId).join(', ') },
                        `The site belongs to the whole Kobo submission: ${sameSubmission.length} record(s) change (${sameSubmission.map(r => r.fieldSampleId).join(', ')}). Check the coordinates and site photos before saving.`)}</p>
                </div>
            )}
            {action === 'MARK_DUPLICATE' && related.length > 0 && (
                <label className="block text-sm">{t('fieldCheck.resolve.duplicateOf', 'It is the same bag as')}
                    <select value={duplicateOf} onChange={e => setDuplicateOf(e.target.value)} className="w-full rounded-xl border border-sf-border bg-sf-inset px-3 py-2">
                        {related.map(other => <option key={other.id} value={other.fieldSampleId}>{other.fieldSampleId} · {other.siteId} · {other.depth}</option>)}
                    </select>
                </label>
            )}
            <label className="block text-sm">{t('fieldCheck.resolve.reason', 'Reason')}
                <textarea value={reason} onChange={e => setReason(e.target.value)} required minLength={3} maxLength={500} rows={2}
                    className="w-full rounded-xl border border-sf-border bg-sf-inset px-3 py-2"/>
            </label>
            {bag && (
                <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={checkedPhoto} onChange={e => setCheckedPhoto(e.target.checked)}/>
                    {t('fieldCheck.resolve.photoChecked', 'I checked the sticker in the bag photo')}
                </label>
            )}
            {message && <p className="text-sm text-[var(--sf-danger)]" role="alert">{message}</p>}
            <button type="submit" className="btn-primary text-sm" disabled={managerOnly || !action || saving || reason.trim().length < 3}>
                {saving ? t('fieldCheck.resolve.saving', 'Saving…') : swapWithHolder ? t('fieldCheck.resolve.saveSwap', 'Swap the two IDs') : t('fieldCheck.resolve.save', 'Save')}
            </button>
        </form>
    );
};

const SidePanel = ({ row, rows, onClose, onResolved, projectCode, t, managerOnly = false }) => {
    const proxyUrl = useKoboMediaUrls({ id: row.hostSampleId, metadata: row.hostSampleId });
    const photos = sortedPhotos(row.photos);
    const norm = value => String(value || '').trim().toUpperCase();
    const related = rows.filter(other => other.id !== row.id &&
        ((row.siteId && norm(other.siteId) === norm(row.siteId)) || norm(other.fieldSampleId) === norm(row.fieldSampleId)));
    const formLink = koboFormLink(row);
    const swapPartner = row.swapWith ? rows.find(other => other.id === row.swapWith) || null : null;
    const field = (label, value) => (
        <div><dt className="text-[11px] uppercase tracking-wider text-sf-muted">{label}</dt><dd className="text-sm text-sf-text break-words">{value ?? '—'}</dd></div>
    );
    return (
        <aside className="fixed inset-y-0 right-0 w-full max-w-xl bg-sf-surface border-l border-sf-divider shadow-2xl z-40 overflow-y-auto" role="dialog" aria-modal="false"
            aria-label={t('fieldCheck.panelTitle', 'Field record')} data-testid="field-check-panel">
            <div className="sticky top-0 bg-sf-surface border-b border-sf-divider p-4 flex items-start justify-between gap-3">
                <div>
                    <div className="font-mono font-bold text-lg text-sf-text">{row.fieldSampleId}</div>
                    <div className="text-sm text-sf-muted flex items-center gap-1"><MapPin size={12}/>{t('fieldCheck.site', { site: row.siteId || '—' }, `Site: ${row.siteId || '—'}`)} · {depthLabel(row.depth, t)}</div>
                </div>
                <button onClick={onClose} className="p-2 rounded-lg hover:bg-sf-raised" aria-label={t('common.close', 'Close')}><X size={18}/></button>
            </div>
            <div className="p-4 space-y-5">
                <div>{row.flags.map(flag => <FlagBadge key={flag} flag={flag} t={t}/>)}</div>
                {row.hidden && <p className="text-sm text-[var(--sf-warning)]">{t('fieldCheck.hiddenHelp', 'This record has no sample of its own yet: its ID was already used by another record. Check the sticker in the bag photo.')}</p>}
                <IdDiff row={row} t={t}/>
                {row.flags.includes('DEPTH_NOT_COLLECTED') && <p className="text-sm" data-testid="field-check-not-collected-help">{t('fieldCheck.notCollectedHelp',
                    { depth: depthLabel(row.depth, t) },
                    `Kobo shows no ${depthLabel(row.depth, t)} sample at this site (no barcode, and the team answered that it was not collected). This bag does not exist: close the record as "Not sampled".`)}</p>}
                {swapPartner && row.flags.includes('SITES_SWAPPED') && <p className="text-sm" data-testid="field-check-site-swap-help">{t('fieldCheck.siteSwapHelp',
                    { id: row.fieldSampleId, site: row.siteId, other: swapPartner.fieldSampleId, otherSite: swapPartner.siteId },
                    `This bag (site ${row.siteId}) has the sticker ${row.fieldSampleId}, and the bag of site ${swapPartner.siteId} has ${swapPartner.fieldSampleId}: the two sites carry each other's sticker. Check both bag photos, then swap the IDs.`)}</p>}
                {swapPartner && !row.flags.includes('SITES_SWAPPED') && <p className="text-sm" data-testid="field-check-swap-help">{t('fieldCheck.swapHelp',
                    { top: row.fieldSampleId, topDepth: row.depth, bottom: swapPartner.fieldSampleId, bottomDepth: swapPartner.depth },
                    `The two bags of this site carry each other's ID: ${row.fieldSampleId} is on ${row.depth} and ${swapPartner.fieldSampleId} is on ${swapPartner.depth}.`)}</p>}
                {row.flags.includes('KOBO_EDITED') && row.koboEdit && <KoboEditHelp edit={row.koboEdit} t={t}/>}
                {row.suggestedId && !swapPartner && <p className="text-sm">{t('fieldCheck.suggested', 'Suggested ID from site and depth:')} <strong className="font-mono">{row.suggestedId}</strong></p>}
                {row.correctedFrom && <p className="text-sm text-sf-muted">{t('fieldCheck.correctedFrom', { id: row.correctedFrom }, `Corrected from ${row.correctedFrom}`)}</p>}

                <section>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-sf-muted mb-2">{t('fieldCheck.photos', 'Photos')}</h3>
                    {photos.length === 0 && <p className="text-sm text-sf-muted">{t('fieldCheck.noPhotos', 'No photos in this submission.')}</p>}
                    <div className="grid grid-cols-2 gap-2">
                        {photos.map((photo, index) => {
                            const large = index === 0 && photo.category === 'sample';
                            const src = large
                                ? proxyUrl(photo.download_large, photo.download_medium, photo.download_url)
                                : proxyUrl(photo.download_small, photo.download_medium, photo.download_url);
                            return (
                                <figure key={`${photo.filename}-${index}`} className={large ? 'col-span-2' : ''}>
                                    {src
                                        ? <a href={proxyUrl(photo.download_large, photo.download_url) || src} target="_blank" rel="noreferrer"><img src={src} alt={photo.category} className="w-full rounded-lg border border-sf-divider object-contain bg-sf-inset"/></a>
                                        : <div className="aspect-video rounded-lg bg-sf-inset flex items-center justify-center text-sf-muted"><Camera size={20}/></div>}
                                    <figcaption className="text-[11px] text-sf-muted mt-0.5">{t(`fieldCheck.photo.${photo.category}`, photo.category)}</figcaption>
                                </figure>
                            );
                        })}
                    </div>
                </section>

                <dl className="grid grid-cols-2 gap-3">
                    {field(t('fieldCheck.col.depth', 'Depth'), depthLabel(row.depth, t))}
                    {field(t('fieldCheck.col.coordinates', 'Coordinates'), row.latitude != null && row.longitude != null ? `${row.latitude.toFixed(5)}, ${row.longitude.toFixed(5)}` : null)}
                    {field(t('fieldCheck.col.surveyor', 'Surveyor'), row.surveyor)}
                    {field(t('fieldCheck.col.date', 'Date'), day(row.collectedAt || row.submittedAt))}
                    {field(t('fieldCheck.kobo', 'Kobo submission'), row.koboId)}
                    {field(t('fieldCheck.col.status', 'Status'), row.hidden ? t('fieldCheck.hidden', 'No sample yet') : row.sampleStatus)}
                </dl>
                <div className="flex flex-wrap gap-3 text-sm">
                    {formLink && <a href={formLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--sf-blue)] hover:underline"><ExternalLink size={13}/>{t('fieldCheck.openKobo', 'Open the form data in Kobo')}</a>}
                    <Link to={`/samples/${encodeURIComponent(row.sampleId || row.hostSampleId)}`} className="inline-flex items-center gap-1 text-[var(--sf-blue)] hover:underline">
                        {row.sampleId ? t('fieldCheck.openSample', 'Open the sample') : t('fieldCheck.openHost', { id: row.hostOriginalId }, `Open sample ${row.hostOriginalId} (holds this record)`)}
                    </Link>
                </div>

                {(row.flags.length > 0 || row.hidden || row.confirmedFlags?.length > 0) && <ResolveForm key={row.id} row={row} rows={rows} projectCode={projectCode} onResolved={onResolved} t={t} managerOnly={managerOnly}/>}
                {related.length > 0 && (
                    <section>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-sf-muted mb-2">{t('fieldCheck.related', 'Other records with the same site or ID')}</h3>
                        <ul className="space-y-1">
                            {related.map(other => (
                                <li key={other.id} className="text-sm flex flex-wrap items-center gap-2">
                                    <span className="font-mono font-semibold">{other.fieldSampleId}</span>
                                    <span className="text-sf-muted">{other.siteId} · {other.depth} · {t('fieldCheck.kobo', 'Kobo submission')} {other.koboId}</span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
            </div>
        </aside>
    );
};

export default function FieldCheck() {
    const { t } = useLanguage();
    const { user, hasPermission } = useAuth() || {};
    const [params, setParams] = useSearchParams();
    const [projects, setProjects] = useState([]);
    const projectCode = params.get('project') || '';
    const [onlyNeedsChecking, setOnlyNeedsChecking] = useState(params.get('all') !== '1');
    const [flagFilter, setFlagFilter] = useState('');
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [selectedId, setSelectedId] = useState(null);
    const [reloadKey, setReloadKey] = useState(0);
    const [notice, setNotice] = useState('');
    const [rereading, setRereading] = useState(false);
    // Opened from a sample (Samples → Expected arrivals): open that sample's record, and once it no longer
    // needs checking offer the way on to the sample workspace.
    const focusSample = params.get('sample') || '';
    const [focus, setFocus] = useState(null);
    const isGlobal = ['SUPER_ADMIN', 'ADMIN'].includes(user?.role);
    // National users without a home lab choose the lab to check.
    const needsLabPicker = !isGlobal && !user?.labId;
    const [labs, setLabs] = useState([]);
    const labId = needsLabPicker ? (params.get('lab') || '') : (isGlobal ? '' : user?.labId);

    useEffect(() => {
        axios.get('/api/projects').then(res => {
            const list = Array.isArray(res.data) ? res.data : res.data?.data || [];
            setProjects(list);
            if (!projectCode && list.length === 1) setParams(prev => { const next = new URLSearchParams(prev); next.set('project', list[0].code); return next; }, { replace: true });
        }).catch(() => setProjects([]));
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!needsLabPicker) return;
        axios.get('/api/labs').then(res => setLabs(Array.isArray(res.data) ? res.data : res.data?.data || [])).catch(() => setLabs([]));
    }, [needsLabPicker]);

    useEffect(() => {
        if (!projectCode || (needsLabPicker && !labId)) { setData(null); return undefined; }
        let cancelled = false;
        setLoading(true); setError('');
        const query = { projectCode, ...(labId ? { labId } : {}) };
        axios.get('/api/kobo/field-check', { params: query })
            .then(res => { if (!cancelled) setData(res.data); })
            .catch(err => { if (!cancelled) { setData(null); setError(err.response?.data?.message || t('fieldCheck.loadFailed', 'The field records could not be loaded.')); } })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [projectCode, labId, needsLabPicker, reloadKey, t]);

    // The server lists records with an ID error first. Picking a warning (no bag photo) shows every open
    // record that has it, also the ones that do not need checking.
    const rows = useMemo(() => (data?.rows || []).filter(row => {
        if (flagFilter && !row.flags.includes(flagFilter)) return false;
        if (!onlyNeedsChecking || row.needsChecking) return true;
        return WARNING_FLAGS.includes(flagFilter) && ['EXPECTED', 'RECEIVED'].includes(row.sampleStatus);
    }), [data, onlyNeedsChecking, flagFilter]);
    const groups = useMemo(() => {
        const map = new Map();
        for (const row of rows) {
            const key = row.siteId || t('fieldCheck.noSite', 'No site');
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(row);
        }
        return [...map.entries()];
    }, [rows, t]);
    useEffect(() => {
        if (!focusSample || focus || !data?.rows) return;
        const row = data.rows.find(r => r.sampleId === focusSample) || data.rows.find(r => r.hostSampleId === focusSample);
        setFocus({ label: row?.fieldSampleId || row?.hostOriginalId || focusSample });
        if (row) setSelectedId(row.id);
    }, [focusSample, focus, data]);
    const focusResolved = Boolean(focus && data?.rows && !loading
        && !data.rows.some(r => (r.sampleId === focusSample || r.hostSampleId === focusSample) && r.needsChecking));
    const selected = (data?.rows || []).find(row => row.id === selectedId) || null;
    const summary = data?.summary;

    return (
        <div className="max-w-7xl mx-auto p-4 md:p-8" data-testid="field-check-page">
            <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
                <div>
                    <Link to="/reception" className="text-sm text-[var(--sf-blue)] hover:underline">← {t('fieldCheck.backToReception', 'Reception')}</Link>
                    <h1 className="text-2xl md:text-3xl font-bold text-sf-text">{t('fieldCheck.title', 'Check Kobo records before reception')}</h1>
                    <p className="text-sm text-sf-muted max-w-3xl">{t('fieldCheck.intro', 'Each row is one bag recorded in Kobo. Rows with an ID error come first: compare the ID with the sticker in the bag photo before the bags arrive. A missing bag photo is only a warning.')}</p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <label className="text-sm">
                        <span className="sr-only">{t('fieldCheck.project', 'Project')}</span>
                        <select value={projectCode} onChange={e => setParams(prev => { const next = new URLSearchParams(prev); if (e.target.value) next.set('project', e.target.value); else next.delete('project'); return next; })}
                            className="rounded-xl border border-sf-border bg-sf-inset px-3 py-2" aria-label={t('fieldCheck.project', 'Project')}>
                            <option value="">{t('fieldCheck.chooseProject', 'Choose a project')}</option>
                            {projects.map(project => <option key={project.id} value={project.code}>{project.code}{project.name && project.name !== project.code ? ` · ${project.name}` : ''}</option>)}
                        </select>
                    </label>
                    {needsLabPicker && (
                        <select value={labId} aria-label={t('fieldCheck.lab', 'Laboratory')} data-testid="field-check-lab"
                            onChange={e => setParams(prev => { const next = new URLSearchParams(prev); if (e.target.value) next.set('lab', e.target.value); else next.delete('lab'); return next; })}
                            className="rounded-xl border border-sf-border bg-sf-inset px-3 py-2 text-sm">
                            <option value="">{t('fieldCheck.chooseLab', 'Choose a laboratory')}</option>
                            {labs.map(lab => <option key={lab.id} value={lab.id}>{lab.name || lab.code || lab.id}</option>)}
                        </select>
                    )}
                    <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={onlyNeedsChecking} onChange={e => setOnlyNeedsChecking(e.target.checked)}/>
                        {t('fieldCheck.onlyNeedsChecking', 'Needs checking only')}
                    </label>
                    {data && (
                        <button type="button" className="btn-primary text-sm inline-flex items-center gap-1" data-testid="field-check-export-errors"
                            title={t('fieldCheck.exportErrorsHelp', 'Download the records shown below, with their errors, to check them outside the LIMS (Excel opens it).')}
                            onClick={() => {
                                if (!rows.length) { setNotice(t('fieldCheck.exportErrorsEmpty', 'No reported errors to export with the current filters.')); return; }
                                downloadText(reportedErrorsCsv(rows, projectCode, t), `kobo-reported-errors-${projectCode}${flagFilter ? '-' + flagFilter : ''}.csv`);
                                setNotice('');
                            }}>
                            <Download size={14}/>{t('fieldCheck.exportErrors', 'Export reported errors (CSV)')}
                        </button>
                    )}
                    {projectCode && (!needsLabPicker || labId) && (
                        <a href={`/api/kobo/field-check/corrections.csv?${new URLSearchParams({ projectCode, ...(labId ? { labId } : {}) })}`}
                            title={t('fieldCheck.exportCorrectionsHelp', 'The fixes already made on this page (new ID, duplicate, not sampled, confirmed), to send back to the field team.')}
                            onClick={async e => {
                                e.preventDefault();
                                try {
                                    const res = await axios.get(e.currentTarget.getAttribute('href'), { responseType: 'text' });
                                    const text = String(res.data || '');
                                    if (text.trim().split(/\r?\n/).length < 2) { setNotice(t('fieldCheck.noCorrectionsYet', 'No corrections made yet. Fix a record first; to download the errors, use "Export reported errors".')); return; }
                                    downloadText('\uFEFF' + text, `kobo-corrections-made-${projectCode}.csv`);
                                    setNotice('');
                                } catch { setNotice(t('fieldCheck.exportFailed', 'The file could not be downloaded.')); }
                            }}
                            className="btn-secondary text-sm" data-testid="field-check-csv">{t('fieldCheck.exportCorrections', 'Download corrections made (CSV)')}</a>
                    )}
                    {projectCode && (!needsLabPicker || labId) && (
                        <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1" disabled={rereading} data-testid="field-check-reread"
                            title={t('fieldCheck.rereadHelp', 'Read again from Kobo which depths each site collected (D1 topsoil, D2 subsoil), for the samples not accepted yet.')}
                            onClick={async () => {
                                setRereading(true); setNotice('');
                                try {
                                    const res = await axios.post('/api/kobo/field-check/reread-kobo', { projectCode });
                                    const r = res.data || {};
                                    setNotice(t('fieldCheck.rereadDone', { submissions: r.submissionsRead, updated: r.samplesUpdated, notCollected: r.notCollected },
                                        `Read ${r.submissionsRead} Kobo submissions: ${r.samplesUpdated} samples updated, ${r.notCollected} for a depth that was not collected.`));
                                    setReloadKey(k => k + 1);
                                } catch (err) {
                                    setNotice(err.response?.data?.message || t('fieldCheck.rereadFailed', 'Kobo could not be read. Check the Kobo connection and try again.'));
                                } finally { setRereading(false); }
                            }}>
                            <RefreshCw size={14} className={rereading ? 'animate-pulse' : ''}/>{rereading ? t('fieldCheck.rereading', 'Reading Kobo…') : t('fieldCheck.reread', 'Re-read field data from Kobo')}
                        </button>
                    )}
                    <button onClick={() => setReloadKey(k => k + 1)} className="btn-secondary text-sm inline-flex items-center gap-1" disabled={!projectCode || loading}>
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''}/>{t('fieldCheck.refresh', 'Refresh')}
                    </button>
                </div>
            </div>

            {focus && (focusResolved ? (
                <div className="mb-4 p-3 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200 text-sm flex flex-wrap items-center gap-3" role="status" data-testid="field-check-focus-resolved">
                    <span>{t('fieldCheck.focus.resolved', { id: focus.label }, `The Kobo record of sample ${focus.label} no longer needs checking. The sample can now be received.`)}</span>
                    <Link to={`/samples/${encodeURIComponent(focusSample)}`} className="font-bold underline" data-testid="field-check-focus-open">{t('fieldCheck.focus.openSample', 'Go to the sample workspace')}</Link>
                </div>
            ) : (
                <div className="mb-4 p-3 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200 text-sm" role="status" data-testid="field-check-focus-pending">
                    {t('fieldCheck.focus.pending', { id: focus.label }, `Fix or confirm the Kobo record of sample ${focus.label}. Once it is resolved you can go on to the sample workspace.`)}
                </div>
            ))}
            {notice && <div className="mb-4 p-3 rounded-xl bg-sf-inset text-sf-text text-sm" role="status" data-testid="field-check-notice">{notice}</div>}
            {error && <div className="mb-4 p-3 rounded-xl bg-[var(--sf-danger-bg)] text-[var(--sf-danger)] text-sm">{error}</div>}
            {!projectCode && <p className="text-sf-muted">{t('fieldCheck.pickProject', 'Choose a project to see its Kobo records.')}</p>}
            {projectCode && needsLabPicker && !labId && <p className="text-sf-muted">{t('fieldCheck.pickLab', 'Choose the laboratory whose Kobo records you want to check.')}</p>}

            {summary && (
                <div className="mb-5 space-y-2" data-testid="field-check-summary">
                    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('fieldCheck.filterByKind', 'Filter by kind of problem')}>
                        <button onClick={() => setFlagFilter('')} aria-pressed={!flagFilter}
                            className={`px-3 py-1.5 rounded-full text-sm border ${!flagFilter ? 'bg-sf-text text-sf-surface border-sf-text' : 'border-sf-divider'}`}>
                            {t('fieldCheck.needsCheckingCount', { count: summary.needsChecking, total: summary.totalRecords }, `${summary.needsChecking} to check of ${summary.totalRecords}`)}
                        </button>
                        <span className="text-sm font-semibold text-[var(--sf-danger)]" data-testid="field-check-id-error-count">
                            {t('fieldCheck.idErrorCount', { count: summary.idErrorRecords ?? 0, total: summary.totalRecords }, `${summary.idErrorRecords ?? 0} with an ID error, of ${summary.totalRecords}`)}
                        </span>
                    </div>
                    {[[ID_ERROR_FLAGS, t('fieldCheck.idErrors', 'ID errors'), 'bg-[var(--sf-danger)] text-white border-[var(--sf-danger)]'],
                        [WARNING_FLAGS, t('fieldCheck.photoWarnings', 'Warnings'), 'bg-sf-muted text-sf-surface border-sf-muted']].map(([flags, label, pressed]) => (
                        flags.some(flag => summary.byFlag?.[flag]) && (
                            <div key={label} className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-sf-muted w-24">{label}</span>
                                {flags.filter(flag => summary.byFlag?.[flag]).map(flag => (
                                    <button key={flag} onClick={() => setFlagFilter(flagFilter === flag ? '' : flag)} aria-pressed={flagFilter === flag}
                                        className={`px-3 py-1.5 rounded-full text-sm border ${flagFilter === flag ? pressed : 'border-sf-divider'}`}>
                                        {t(`fieldCheck.flags.${flag}`, FLAG_TEXT[flag])} ({summary.byFlag[flag]})
                                    </button>
                                ))}
                            </div>
                        )
                    ))}
                </div>
            )}

            {data && rows.length === 0 && (
                <div className="p-6 rounded-2xl bg-[var(--sf-success-bg)] text-[var(--sf-success)] flex items-center gap-2"><CheckCircle size={18}/>{t('fieldCheck.allClear', 'Nothing to check. No Kobo record has an ID error.')}</div>
            )}

            {groups.length > 0 && (
                <div className="overflow-x-auto rounded-2xl border border-sf-divider bg-sf-surface">
                    <table className="w-full text-sm">
                        <thead className="bg-sf-inset text-left text-[11px] uppercase tracking-wider text-sf-muted">
                            <tr>
                                <th className="px-4 py-3">{t('fieldCheck.col.sampleId', 'Sample ID / site')}</th>
                                <th className="px-4 py-3">{t('fieldCheck.col.depth', 'Depth')}</th>
                                <th className="px-4 py-3">{t('fieldCheck.col.problems', 'Problems')}</th>
                                <th className="px-4 py-3">{t('fieldCheck.col.surveyor', 'Surveyor')}</th>
                                <th className="px-4 py-3">{t('fieldCheck.col.date', 'Date')}</th>
                                <th className="px-4 py-3">{t('fieldCheck.col.coordinates', 'Coordinates')}</th>
                                <th className="px-4 py-3">{t('fieldCheck.bagPhoto', 'Bag photo')}</th>
                            </tr>
                        </thead>
                        {groups.map(([site, siteRows]) => (
                            <tbody key={site} className="border-t border-sf-divider">
                                <tr className="bg-sf-canvas"><th colSpan={7} className="px-4 py-2 text-left font-semibold text-sf-text"><MapPin size={12} className="inline mr-1"/>{site}</th></tr>
                                {siteRows.map(row => (
                                    <tr key={row.id} onClick={() => setSelectedId(row.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedId(row.id); } }}
                                        tabIndex={0} className={`cursor-pointer hover:bg-sf-raised ${selectedId === row.id ? 'bg-sf-raised' : ''}`} data-testid="field-check-row">
                                        <td className="px-4 py-3 align-top">
                                            <div className="font-mono font-bold text-sf-text">{row.fieldSampleId}</div>
                                            {row.idStem
                                                ? <IdDiff row={row} t={t}/>
                                                : <div className="text-xs text-sf-muted">{t('fieldCheck.site', { site: row.siteId || '—' }, `Site: ${row.siteId || '—'}`)}</div>}
                                            {row.sameIdCount > 1 && <div className="text-xs font-semibold text-[var(--sf-warning)] flex items-center gap-1"><AlertTriangle size={11}/>{t('fieldCheck.enteredTwice', { count: row.sameIdCount }, `ID entered twice in Kobo (${row.sameIdCount})`)}</div>}
                                            {row.hidden && <div className="text-xs text-sf-muted">{t('fieldCheck.hidden', 'No sample yet')}</div>}
                                            {row.suggestedId && !row.swapWith && <div className="text-xs">{t('fieldCheck.suggestedShort', 'Suggested:')} <span className="font-mono">{row.suggestedId}</span></div>}
                                            {row.correctedFrom && <div className="text-xs text-sf-muted">{t('fieldCheck.correctedFrom', { id: row.correctedFrom }, `Corrected from ${row.correctedFrom}`)}</div>}
                                        </td>
                                        <td className="px-4 py-3 align-top whitespace-nowrap">{depthLabel(row.depth, t)}</td>
                                        <td className="px-4 py-3 align-top">{row.flags.map(flag => <FlagBadge key={flag} flag={flag} t={t}/>)}</td>
                                        <td className="px-4 py-3 align-top">{row.surveyor || '—'}</td>
                                        <td className="px-4 py-3 align-top whitespace-nowrap">{day(row.collectedAt || row.submittedAt) || '—'}</td>
                                        <td className="px-4 py-3 align-top font-mono text-xs whitespace-nowrap">{row.latitude != null && row.longitude != null ? `${row.latitude.toFixed(4)}, ${row.longitude.toFixed(4)}` : '—'}</td>
                                        <td className="px-4 py-3 align-top"><BagPhotoMark row={row} t={t}/></td>
                                    </tr>
                                ))}
                            </tbody>
                        ))}
                    </table>
                </div>
            )}

            {selected && <SidePanel row={selected} rows={data?.rows || []} projectCode={projectCode} t={t}
                managerOnly={Boolean(data?.rules?.correctionsNeedApproval) && !(hasPermission && hasPermission('APPROVE_RESULTS'))}
                onClose={() => setSelectedId(null)} onResolved={() => { setSelectedId(null); setReloadKey(k => k + 1); }}/>}
        </div>
    );
}
