import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, CheckCircle, X } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

// A bag whose ID is not in the Kobo records of a Kobo project. Reception chooses: add it to the
// project as "Not in Kobo" (with a reason), register it without a project, or cancel and pick
// another project. The ID is checked as it is typed: it must not be used by any sample in the LIMS
// nor by any Kobo record of the project, and must follow the project's ID rules. The intake checks
// it again when the sample is saved.
export default function NotInKoboModal({ projectCode, initialSampleId = '', onCancel, onConfirm, onWithoutProject }) {
    const { t } = useLanguage();
    const [form, setForm] = useState({ sampleId: initialSampleId, siteId: '', depth: '', reason: '' });
    const [check, setCheck] = useState({ loading: false, available: false, problems: [], canRegister: true });
    const set = (key, value) => setForm(prev => ({ ...prev, [key]: value }));

    useEffect(() => {
        const sampleId = form.sampleId.trim();
        if (!sampleId) { setCheck(prev => ({ ...prev, loading: false, available: false, problems: [] })); return undefined; }
        let cancelled = false;
        setCheck(prev => ({ ...prev, loading: true }));
        const timer = setTimeout(async () => {
            try {
                const { data } = await axios.post('/api/kobo/not-in-kobo/check-ids', { projectCode, sampleIds: [sampleId] });
                const [result] = data.results || [];
                const problems = result?.expected ? [{ code: 'ID_EXPECTED', message: t('notInKobo.alreadyExpected', 'This ID is already in the Kobo records of the project: scan it to receive it normally.') }] : (result?.problems || []);
                if (!cancelled) setCheck({ loading: false, available: Boolean(result?.available), problems, canRegister: data.canRegister !== false });
            } catch (error) {
                if (!cancelled) setCheck(prev => ({ ...prev, loading: false, available: false,
                    problems: [{ code: 'CHECK_FAILED', message: error.response?.data?.message || t('notInKobo.checkFailed', 'The ID could not be checked.') }] }));
            }
        }, 400);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [form.sampleId, projectCode, t]);

    // Site and depth are checked on the screen against the project's ID rules too.
    const site = form.siteId.trim();
    const localProblems = [];
    if (site && form.sampleId.trim() && !form.sampleId.trim().toUpperCase().startsWith(site.toUpperCase())) {
        localProblems.push({ code: 'ID_SITE_MISMATCH', message: t('notInKobo.siteMismatch', { site }, `The sample ID should start with the site ID ${site}.`) });
    }
    const reasonOk = form.reason.trim().length >= 5;
    const canContinue = check.canRegister && check.available && !check.loading && !localProblems.length && reasonOk;
    const submit = event => {
        event.preventDefault();
        if (!canContinue) return;
        onConfirm({ sampleId: form.sampleId.trim(), siteId: site || null, depth: form.depth || null, reason: form.reason.trim() });
    };
    const problems = [...check.problems, ...localProblems];

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="not-in-kobo-title">
            <form onSubmit={submit} className="w-full max-w-lg rounded-2xl bg-sf-surface border border-sf-divider shadow-xl p-5 space-y-4" data-testid="not-in-kobo-modal">
                <div className="flex items-start justify-between gap-3">
                    <h2 id="not-in-kobo-title" className="text-lg font-bold text-sf-text">{t('notInKobo.title', 'This sample is not in Kobo')}</h2>
                    <button type="button" onClick={onCancel} className="p-1 text-sf-muted hover:text-sf-text" aria-label={t('common.close', 'Close')}><X size={18}/></button>
                </div>
                <div className="rounded-xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-sf-text" role="alert" data-testid="not-in-kobo-warning">
                    <div className="font-bold flex items-center gap-1.5"><AlertTriangle size={16} className="text-amber-600"/>
                        {t('notInKobo.warning', { project: projectCode }, `It will be added to project ${projectCode} as "Not in Kobo".`)}</div>
                    <p className="mt-1 text-sf-muted">{t('notInKobo.warningHelp', 'It keeps that mark until its field data is added in Kobo and synced. If the bag is not from this project, register it without a project, or cancel and choose another project.')}</p>
                    <p className="mt-1 text-xs text-sf-muted">{t('notInKobo.syncFirst', 'Sync Kobo first: the ID is checked against the records already synced.')}</p>
                </div>

                <label className="block text-sm font-semibold text-sf-text">
                    {t('notInKobo.sampleId', 'Sample ID on the bag')}
                    <input value={form.sampleId} onChange={e => set('sampleId', e.target.value)} autoFocus required maxLength={120}
                        className="mt-1 w-full rounded-lg border border-sf-divider bg-sf-raised px-3 py-2 font-mono" data-testid="not-in-kobo-sample-id"/>
                </label>
                <div className="grid grid-cols-2 gap-3">
                    <label className="block text-sm font-semibold text-sf-text">
                        {t('notInKobo.siteId', 'Site ID (optional)')}
                        <input value={form.siteId} onChange={e => set('siteId', e.target.value)} maxLength={120}
                            className="mt-1 w-full rounded-lg border border-sf-divider bg-sf-raised px-3 py-2 font-mono" data-testid="not-in-kobo-site-id"/>
                    </label>
                    <label className="block text-sm font-semibold text-sf-text">
                        {t('notInKobo.depth', 'Depth (optional)')}
                        <select value={form.depth} onChange={e => set('depth', e.target.value)}
                            className="mt-1 w-full rounded-lg border border-sf-divider bg-sf-raised px-3 py-2" data-testid="not-in-kobo-depth">
                            <option value="">—</option>
                            <option value="D1">{t('notInKobo.d1', 'D1 · topsoil')}</option>
                            <option value="D2">{t('notInKobo.d2', 'D2 · subsoil')}</option>
                        </select>
                    </label>
                </div>

                <div aria-live="polite" className="min-h-[1.5rem] text-sm" data-testid="not-in-kobo-check">
                    {!check.canRegister ? <span className="text-[var(--sf-danger)] font-semibold">{t('notInKobo.managerOnly', { project: projectCode }, `In project ${projectCode}, only a lab manager can add a sample not in Kobo.`)}</span>
                        : !form.sampleId.trim() ? null
                            : check.loading ? <span className="text-sf-muted">{t('notInKobo.checking', 'Checking the ID…')}</span>
                                : !problems.length ? <span className="flex items-center gap-1.5 text-[var(--sf-success)] font-semibold"><CheckCircle size={15}/>{t('notInKobo.free', 'This ID is free in the LIMS and in the Kobo records of the project.')}</span>
                                    : <ul className="space-y-1 text-[var(--sf-danger)]">{problems.map((p, i) =>
                                        <li key={`${p.code}-${i}`} className="flex items-start gap-1.5"><AlertTriangle size={15} className="mt-0.5 shrink-0"/>{p.message}</li>)}</ul>}
                </div>

                <label className="block text-sm font-semibold text-sf-text">
                    {t('notInKobo.reason', 'Why is this sample not in Kobo?')}
                    <textarea value={form.reason} onChange={e => set('reason', e.target.value)} rows={3} required
                        placeholder={t('notInKobo.reasonPlaceholder', 'e.g. Kobo form lost on the tablet; bag delivered by the field team on 10 Dec')}
                        className="mt-1 w-full rounded-lg border border-sf-divider bg-sf-raised px-3 py-2" data-testid="not-in-kobo-reason"/>
                    {!reasonOk && form.reason && <span className="text-xs text-sf-muted">{t('notInKobo.reasonShort', 'At least 5 characters.')}</span>}
                </label>

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                    <button type="button" onClick={onCancel} className="btn-secondary text-sm">{t('notInKobo.cancel', 'Cancel (choose another project)')}</button>
                    {onWithoutProject && <button type="button" onClick={() => onWithoutProject(form.sampleId.trim())} className="btn-secondary text-sm" data-testid="not-in-kobo-without-project">
                        {t('notInKobo.withoutProject', 'Register without a project')}</button>}
                    <button type="submit" disabled={!canContinue} className="btn-primary text-sm" data-testid="not-in-kobo-continue">
                        {t('notInKobo.continue', { project: projectCode }, `Add to ${projectCode} as not in Kobo`)}</button>
                </div>
            </form>
        </div>
    );
}
