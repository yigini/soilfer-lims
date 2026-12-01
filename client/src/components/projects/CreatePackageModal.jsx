import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { X, Layers } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { notifyCatalogueChanged, useAnalysisNames } from '../../context/AnalysisCatalogueContext';

// #493: make an analysis package without leaving the project. The new package
// is handed back so the project can use it straight away.
export default function CreatePackageModal({ isOpen, onClose, onCreated }) {
    const { t } = useLanguage();
    const getName = useAnalysisNames();
    const [analyses, setAnalyses] = useState(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [name, setName] = useState('');
    const [chosen, setChosen] = useState(new Set());
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState('');

    useEffect(() => {
        if (!isOpen) return undefined;
        let active = true;
        setName(''); setChosen(new Set()); setFailed(''); setLoadFailed(false);
        axios.get('/api/config/analyses')
            .then(res => { if (active) setAnalyses((Array.isArray(res.data) ? res.data : []).filter(row => row.code && row.isActive !== false)); })
            .catch(() => { if (active) setLoadFailed(true); });
        return () => { active = false; };
    }, [isOpen]);

    if (!isOpen) return null;

    const toggle = code => setChosen(current => {
        const next = new Set(current);
        if (next.has(code)) next.delete(code); else next.add(code);
        return next;
    });
    const save = async event => {
        event.preventDefault();
        setSaving(true); setFailed('');
        try {
            const id = `grp-${globalThis.crypto?.randomUUID?.() || Date.now().toString(36)}`;
            const codes = (analyses || []).filter(row => chosen.has(row.code)).map(row => row.code);
            const res = await axios.post('/api/config/groups', { id, name: name.trim(), analyses: codes });
            notifyCatalogueChanged();
            onCreated?.(res.data?.id ? res.data : { id, name: name.trim(), analyses: codes });
        } catch (err) {
            setFailed(err.response?.data?.error || t('projects.plan.createPackageFailed', 'The package was not saved. Please try again.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="create-package-title">
            <form onSubmit={save} className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-sf-divider bg-sf-surface p-6 shadow-xl space-y-4">
                <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <Layers className="w-5 h-5 text-sf-primary" aria-hidden="true" />
                        <h2 id="create-package-title" className="text-lg font-bold text-sf-text">{t('projects.plan.createPackage', 'Create analysis package')}</h2>
                    </div>
                    <button type="button" onClick={onClose} className="p-1 rounded hover:bg-sf-hover text-sf-muted" aria-label={t('common.close', 'Close')}><X size={18} /></button>
                </div>
                <p className="text-xs text-sf-muted">{t('projects.plan.createPackageHint', 'A package is a set of analyses that reception can order in one click. Give it a name and tick its analyses.')}</p>
                <label className="block text-sm space-y-1">
                    <span className="font-semibold">{t('projects.plan.packageName', 'Package name')}</span>
                    <input className="w-full rounded-lg border border-sf-divider bg-sf-surface px-3 py-2 text-sm" value={name} required maxLength={120}
                        onChange={e => setName(e.target.value)} />
                </label>
                <fieldset className="space-y-2">
                    <legend className="text-sm font-semibold">{t('projects.plan.packageAnalyses', 'Analyses in this package')}</legend>
                    {loadFailed ? (
                        <p role="alert" className="text-sm text-red-700">{t('setupWizard.analyses.loadFailed', 'The list of analyses did not load. Please reload the page.')}</p>
                    ) : !analyses ? (
                        <p role="status" className="text-sm text-sf-muted">{t('common.loading', 'Loading…')}</p>
                    ) : (
                        <ul className="max-h-64 overflow-y-auto divide-y divide-sf-divider rounded-lg border border-sf-divider">
                            {analyses.map(row => (
                                <li key={row.code}>
                                    <label className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-sf-hover">
                                        <input type="checkbox" checked={chosen.has(row.code)} onChange={() => toggle(row.code)} />
                                        <span className="flex-1">{getName(row.code, row.name)}</span>
                                        <span className="text-xs font-mono text-sf-muted">{row.code}</span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    )}
                </fieldset>
                {failed && <p role="alert" className="text-sm text-red-700">{failed}</p>}
                <div className="flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="px-3 py-2 rounded-lg border border-sf-divider text-sm">{t('common.cancel', 'Cancel')}</button>
                    <button type="submit" disabled={saving || !name.trim() || chosen.size === 0}
                        className="px-4 py-2 rounded-lg bg-sf-primary text-white text-sm font-semibold disabled:opacity-50">
                        {saving ? t('setupWizard.saving', 'Saving…') : t('projects.plan.savePackage', { count: chosen.size }, 'Save package ({count, plural, one {1 analysis} other {# analyses}})')}
                    </button>
                </div>
            </form>
        </div>
    );
}
