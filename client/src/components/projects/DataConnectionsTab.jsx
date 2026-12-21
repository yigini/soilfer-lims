import React, { useState } from 'react';
import axios from 'axios';
import { Upload, Smartphone, Database, CheckCircle2, AlertTriangle, ArrowRight, RefreshCw } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import KoboProfileMappingEditor from './KoboProfileMappingEditor';
import KoboConnectionSettings from './KoboConnectionSettings';
import useLabNames from '../../hooks/useLabNames';

export default function DataConnectionsTab({
    project,
    koboConfig,
    onKoboConfigChanged,
    onOpenImportPreview,
    capabilities = {},
    userRole = ''
}) {
    const labName = useLabNames();
    const { t } = useLanguage();
    // F12 FIX: Enforce exact server-provided capability without role-based override
    const canImport = Boolean(capabilities.canImport);
    const canManageConnections = Boolean(capabilities.canManageConnections);

    const [actionMsg, setActionMsg] = useState(null);
    const [syncing, setSyncing] = useState(false);
    const [toggling, setToggling] = useState(false);

    const handleSync = async (configId) => {
        if (!configId || !project?.id) return;
        setSyncing(true);
        setActionMsg(null);
        try {
            const res = await axios.post(`/api/projects/${project.id}/kobo-connections/${configId}/sync`);
            const d = res.data || {};
            const imported = d.newSamples || 0;
            const parts = [typeof d.fetched === 'number'
                ? t('projects.connections.syncDoneFrom', { count: imported, fetched: d.fetched },
                    'Sync complete: {count, plural, one {# new sample} other {# new samples}} imported from {fetched, plural, one {# new Kobo submission} other {# new Kobo submissions}}.')
                : t('projects.connections.syncDone', { count: imported },
                    'Sync complete: {count, plural, one {# new sample} other {# new samples}} imported.')];
            if (d.message && d.message !== 'No new submissions') parts.push(d.message);
            const held = d.excludedByValidation || {};
            if ((d.fetched === 0 || d.message === 'No new submissions') && !held.onHold && !held.notApproved && !held.notSampled) parts.push(t('projects.connections.syncNoNew', 'Kobo returned no new submissions for this form.'));
            if (held.onHold > 0) parts.push(t('projects.connections.syncOnHold', { count: held.onHold },
                '{count, plural, one {# submission is} other {# submissions are}} "On hold" in Kobo and not in the Expected list. {count, plural, one {It} other {They}} will be imported by a later sync once approved or with the validation cleared.'));
            if (held.notApproved > 0) parts.push(t('projects.connections.syncNotApproved', { count: held.notApproved },
                '{count, plural, one {# submission is} other {# submissions are}} "Not approved" in Kobo and not in the Expected list. {count, plural, one {It} other {They}} will be imported by a later sync if approved.'));
            if (held.notSampled > 0) parts.push(t('projects.connections.syncNotSampled', { count: held.notSampled },
                '{count, plural, one {# Kobo record is} other {# Kobo records are}} not imported because "Sampling succeeded" is not "yes" (for example the site was not accessible). {count, plural, one {It is} other {They are}} read again if edited in Kobo.'));
            if (held.recovered > 0) parts.push(t('projects.connections.syncRecovered', { count: held.recovered },
                '{count, plural, one {# submission} other {# submissions}} that {count, plural, one {was} other {were}} On hold or Not approved {count, plural, one {is} other {are}} now "-" or "Approved" and {count, plural, one {was} other {were}} imported.'));
            if (held.withheld > 0) parts.push(t('projects.connections.syncWithheld', { count: held.withheld },
                '{count, plural, one {# expected sample was} other {# expected samples were}} taken out of the Expected list because {count, plural, one {its Kobo record is} other {their Kobo records are}} now On hold or Not approved. They come back when approved.'));
            if (held.released > 0) parts.push(t('projects.connections.syncReleased', { count: held.released },
                '{count, plural, one {# expected sample is} other {# expected samples are}} back in the Expected list because {count, plural, one {its Kobo record was} other {their Kobo records were}} approved.'));
            if (held.edited > 0) parts.push(t('projects.connections.syncEdited', { count: held.edited },
                '{count, plural, one {# expected sample was} other {# expected samples were}} updated because {count, plural, one {its Kobo record was} other {their Kobo records were}} edited in Kobo (new bag ID, coordinates or date). The change is in the sample history.'));
            if (held.editedReview > 0) parts.push(t('projects.connections.syncEditedReview', { count: held.editedReview },
                '{count, plural, one {# sample has} other {# samples have}} a Kobo record that was edited after import, and the LIMS could not apply the change by itself. Review {count, plural, one {it} other {them}} in the field check ("Record edited in Kobo").'));
            if (d.notInKoboLinked > 0) parts.push(t('projects.connections.syncNotInKoboLinked', { count: d.notInKoboLinked },
                '{count, plural, one {# sample received as "Not in Kobo" now has its Kobo record} other {# samples received as "Not in Kobo" now have their Kobo records}}: field data added and the flag closed.'))
            if (d.unrecognized > 0) {
                parts.push(t('projects.connections.syncUnrecognized', { count: d.unrecognized },
                    '{count, plural, one {# submission has} other {# submissions have}} no site ID or barcode the LIMS recognises (expected fields such as site_id, barcode_d1, barcode_d2). They will be read again on the next sync once the form or the field mapping is fixed.'));
                if (Array.isArray(d.unrecognizedFieldNames) && d.unrecognizedFieldNames.length) {
                    parts.push(t('projects.connections.syncFieldsFound', { fields: d.unrecognizedFieldNames.join(', ') }, 'Fields found in the form: {fields}.'));
                }
            }
            if (d.skipped > 0) {
                const reasons = Array.isArray(d.skippedReasons) ? [...new Set(d.skippedReasons.map(r => String(r.reason || '').split(':')[0]).filter(Boolean))] : [];
                const otherReasons = reasons.filter(reason => reason !== 'FOREIGN_SCOPE_COLLISION');
                parts.push(otherReasons.length
                    ? t('projects.connections.syncSkippedWhy', { count: d.skipped, reasons: otherReasons.join(', ') },
                        '{count, plural, one {# sample was} other {# samples were}} skipped ({reasons}).')
                    : t('projects.connections.syncSkipped', { count: d.skipped },
                        '{count, plural, one {# sample was} other {# samples were}} skipped.'));
                const owners = Array.isArray(d.collisionOwners) ? d.collisionOwners : [];
                if (owners.length || reasons.includes('FOREIGN_SCOPE_COLLISION')) {
                    parts.push(t('projects.connections.syncForeignCollision',
                        'Some sample IDs already belong to another project or lab. Check whether this Kobo form was copied or barcodes were reused. Use new barcodes for new samples.'));
                    for (const owner of owners) {
                        if (!owner.projectCode || !owner.labId) continue;
                        const values = { count: owner.count, project: owner.projectCode, lab: labName(owner.labId) };
                        parts.push(owner.examples?.length
                            ? t('projects.connections.syncCollisionOwnerExamples', { ...values, examples: owner.examples.join(', ') },
                                '{count, plural, one {# sample ID is} other {# sample IDs are}} in project {project}, lab {lab} (for example {examples}).')
                            : t('projects.connections.syncCollisionOwner', values,
                                '{count, plural, one {# sample ID is} other {# sample IDs are}} in project {project}, lab {lab}.'));
                    }
                }
            }
            const warn = (d.newSamples || 0) === 0 && (d.unrecognized > 0 || d.skipped > 0 || (d.message && d.message !== 'No new submissions'));
            setActionMsg({ type: warn ? 'error' : 'success', text: parts.join(' ') });
            if (typeof onKoboConfigChanged === 'function') onKoboConfigChanged();
        } catch (err) {
            setActionMsg({ type: 'error', text: err.response?.data?.message || err.response?.data?.error || err.message || t('projects.connections.syncFailed', 'Sync failed') });
        } finally {
            setSyncing(false);
        }
    };

    const handleToggle = async (configId, currentlyActive) => {
        if (!configId || !project?.id) return;
        setToggling(true);
        setActionMsg(null);
        try {
            // Send the state we want, so a double click or a stale page cannot flip it back.
            const res = await axios.post(`/api/projects/${project.id}/kobo-connections/${configId}/toggle`, {
                isActive: !currentlyActive
            });
            setActionMsg({ type: 'success', text: res.data.isActive
                ? t('projects.connections.toggledOn', 'Connection status updated to Active.')
                : t('projects.connections.toggledOff', 'Connection status updated to Disabled.') });
            // Reload the connection so the badge and the button match the saved state.
            if (typeof onKoboConfigChanged === 'function') await onKoboConfigChanged();
        } catch (err) {
            setActionMsg({ type: 'error', text: err.response?.data?.message || err.response?.data?.error || err.message || t('projects.connections.toggleFailed', 'Toggle failed') });
        } finally {
            setToggling(false);
        }
    };

    const isConfigured = Boolean(koboConfig?.configured);
    const isAmbiguous = Boolean(koboConfig?.ambiguous);
    const effectiveFormId = koboConfig?.formId || koboConfig?.koboFormId;
    const destinationLab = koboConfig?.labId || project?.labId;

    const getKoboStatusBadge = () => {
        if (isAmbiguous) {
            return (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-300">
                    {t('projects.connections.koboAmbiguous', 'Multiple lab configs')}
                </span>
            );
        }
        if (isConfigured) {
            const isActive = koboConfig?.isActive !== false;
            return (
                <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold ${
                    isActive
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-300'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-300'
                }`}>
                    {isActive ? t('projects.connections.koboActive', 'Configured') : t('projects.connections.koboDisabled', 'Disabled')}
                </span>
            );
        }
        return (
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-sf-inset text-sf-muted border border-sf-divider">
                {t('projects.connections.koboNotConfigured', 'Not linked')}
            </span>
        );
    };

    return (
        <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Manifests Card */}
                <div className="card-base rounded-2xl p-6 shadow-sm border border-sf-divider bg-sf-surface space-y-4">
                    <div className="flex items-center justify-between">
                        <h2 className="text-lg font-bold text-sf-text">
                            {t('projects.connections.manifestsTitle', 'Expected sample manifests')}
                        </h2>
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-sf-primary/10 text-sf-primary border border-sf-primary/20">
                            {project?.projectType === 'TEMPLATE_PREDEFINED_IDS' ? t('projects.connections.manifestRequired', 'Predefined IDs') : t('projects.connections.manifestSupported', 'Manifest supported')}
                        </span>
                    </div>

                    <p className="text-xs text-sf-muted">
                        {t('projects.connections.manifestsDesc', 'Upload and preview planned field sample identifiers before arrival. Validates duplicate detection and destination laboratory isolation.')}
                    </p>

                    <div className="space-y-2 text-xs">
                        <div className="flex justify-between py-2 border-b border-sf-divider">
                            <span className="text-sf-muted">{t('projects.connections.admissionType', 'Admission mode')}</span>
                            <strong className="font-semibold text-sf-text">{project?.projectType || 'OPEN_INTAKE'}</strong>
                        </div>
                        <div className="flex justify-between py-2 border-b border-sf-divider">
                            <span className="text-sf-muted">{t('projects.connections.targetCount', 'Planned target volume')}</span>
                            <strong className="font-semibold text-sf-text">{project?.expectedSampleCount || '—'}</strong>
                        </div>
                    </div>

                    <button
                        onClick={onOpenImportPreview}
                        className="btn-primary text-xs w-full sm:w-auto mt-2"
                        disabled={!canImport}
                    >
                        {canImport ? t('projects.connections.previewManifest', 'Preview a manifest') : t('projects.connections.manifestReadOnly', 'View manifest specs')}
                    </button>

                    <p className="text-[11px] text-sf-muted">
                        {t('projects.connections.previewNotice', 'Previewing validates rows and conflicts without registering or creating samples in the database.')}
                    </p>
                </div>

                {/* KoboToolbox Integration Card */}
                <div className="card-base rounded-2xl p-6 shadow-sm border border-sf-divider bg-sf-surface space-y-4">
                    <div className="flex items-center justify-between">
                        <h2 className="text-lg font-bold text-sf-text">
                            {t('projects.connections.koboTitle', 'Kobo field collection')}
                        </h2>
                        {getKoboStatusBadge()}
                    </div>

                    <div className="space-y-2 text-xs">
                        <div className="flex justify-between py-2 border-b border-sf-divider">
                            <span className="text-sf-muted">{t('projects.connections.destinationProject', 'Destination project')}</span>
                            <strong className="font-semibold font-mono text-sf-text">{project?.code}</strong>
                        </div>
                        <div className="flex justify-between py-2 border-b border-sf-divider">
                            <span className="text-sf-muted">{t('projects.connections.destinationLab', 'Destination lab')}</span>
                            <strong className="font-semibold text-sf-text">{labName(destinationLab) || '—'}</strong>
                        </div>
                        <div className="flex justify-between py-2 border-b border-sf-divider">
                            <span className="text-sf-muted">{t('projects.connections.koboForm', 'Form / asset ID')}</span>
                            <strong className="font-semibold font-mono text-sf-text">
                                {effectiveFormId ? `${effectiveFormId.substring(0, 10)}…` : (isAmbiguous ? t('projects.connections.seeBelow', 'See connected labs') : '—')}
                            </strong>
                        </div>
                    </div>

                    {isAmbiguous && Array.isArray(koboConfig?.configs) && (
                        <div className="p-2.5 rounded-xl bg-sf-inset/50 border border-sf-divider space-y-1.5 text-[11px]">
                            <span className="font-semibold text-sf-text">{t('projects.connections.participatingConfigs', 'Configured Servicing Labs:')}</span>
                            <div className="space-y-1">
                                {koboConfig.configs.map(c => (
                                    <div key={c.configId || c.labId} className="flex justify-between text-sf-muted">
                                        <span className="text-sf-text">{labName(c.labId)}</span>
                                        <span className="font-mono">{c.formId ? `${c.formId.substring(0, 8)}…` : '—'}</span>
                                        <span className={c.isActive ? 'text-emerald-600' : 'text-amber-600'}>{c.status}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <p className="text-[11px] text-sf-muted">
                        {t('projects.connections.koboSecurityNotice', 'API authentication credentials and secrets are managed server-side with restricted access controls and never returned to the browser.')}
                    </p>

                    {/* Action buttons when user has connection management capability */}
                    {canManageConnections && !isConfigured && !isAmbiguous && !koboConfig?.configId && destinationLab && (
                        <KoboConnectionSettings
                            key="new-kobo-link"
                            projectId={project.id}
                            // A lab manager links for their own lab: let the server pick it.
                            destinationLabId={userRole === 'LAB_MANAGER' ? undefined : destinationLab}
                            onSaved={onKoboConfigChanged}
                        />
                    )}
                    {canManageConnections && koboConfig?.configId && (
                        <KoboConnectionSettings
                            key={koboConfig.configId}
                            projectId={project.id}
                            config={koboConfig}
                            onSaved={onKoboConfigChanged}
                        />
                    )}
                    {canManageConnections && koboConfig?.configId && koboConfig?.updatedAt && <KoboProfileMappingEditor key={`${koboConfig.configId}-${koboConfig.updatedAt}`} projectId={project.id} config={koboConfig}/>}
                    {canManageConnections && (koboConfig?.configId || (Array.isArray(koboConfig?.configs) && koboConfig.configs.length > 0)) && (
                        <div className="pt-2 border-t border-sf-divider space-y-2">
                            {actionMsg && (
                                <div className={`p-2 rounded-lg text-xs ${actionMsg.type === 'success' ? 'bg-emerald-50 text-emerald-800 border border-emerald-300' : 'bg-red-50 text-red-800 border border-red-300'}`}>
                                    {actionMsg.text}
                                </div>
                            )}
                            <div className="flex items-center gap-2">
                                <button
                                    onClick={() => handleSync(koboConfig?.configId || koboConfig?.configs?.[0]?.configId)}
                                    disabled={syncing}
                                    className="btn-secondary text-xs flex items-center gap-1.5"
                                >
                                    <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                                    <span>{syncing ? t('common.syncing', 'Syncing…') : t('projects.connections.syncNow', 'Sync Now')}</span>
                                </button>
                                <button
                                    onClick={() => handleToggle(
                                        koboConfig?.configId || koboConfig?.configs?.[0]?.configId,
                                        koboConfig?.configId ? koboConfig?.isActive !== false : koboConfig?.configs?.[0]?.isActive !== false
                                    )}
                                    disabled={toggling}
                                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-sf-border bg-sf-surface hover:bg-sf-hover text-sf-text"
                                >
                                    {koboConfig?.isActive !== false ? t('projects.connections.disable', 'Disable') : t('projects.connections.enable', 'Enable')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* SIS & Released Data Exchange Card */}
            <div className="card-base rounded-2xl p-6 shadow-sm border border-sf-divider bg-sf-surface space-y-3">
                <div className="flex items-center justify-between">
                    <div>
                        <h2 className="text-lg font-bold text-sf-text">
                            {t('projects.connections.sisTitle', 'SIS & released data exchange')}
                        </h2>
                        <p className="text-xs text-sf-muted mt-0.5">
                            {t('projects.connections.sisSubtitle', 'Project provenance and analytical release integrity remain permanent.')}
                        </p>
                    </div>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-sf-inset text-sf-text border border-sf-divider">
                        {t('projects.connections.sisGoverned', 'Governed API')}
                    </span>
                </div>

                <p className="text-xs text-sf-muted leading-relaxed">
                    {t('projects.connections.sisDesc', 'Only data approved and released through quality review is accessible by external SIS consumers and authorized API keys. Project archiving preserves released snapshots and report checksums without data loss.')}
                </p>
            </div>
        </div>
    );
}
