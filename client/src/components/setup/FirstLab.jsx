import React, { useState } from 'react';
import axios from 'axios';
import { ArrowRight, CheckCircle2, Plus } from 'lucide-react';

const inputClass = 'w-full border border-sf-divider rounded-md px-3 py-2 text-sm bg-white dark:bg-transparent';
const primaryButton = 'inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold disabled:opacity-50';
const secondaryButton = 'inline-flex items-center gap-1.5 rounded-md border border-sf-divider px-3 py-2 text-sm font-semibold hover:bg-gray-50 dark:hover:bg-white/5';

// The short code starts every sample code, so it is kept to plain capital letters and digits.
const CODE_PATTERN = /^[A-Z0-9]{2,10}$/;

// What a platform administrator sees in setup when no laboratory is chosen:
// on a new network there is none yet, so the first one is made here.
// Nothing is picked for them, and nothing is set up until they choose.
export default function FirstLab({ labs, t, onChosen, onCreated, onLater }) {
    const none = labs.length === 0;
    const [open, setOpen] = useState(none);
    const [form, setForm] = useState({ name: '', code: '', country: '' });
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState(''), [created, setCreated] = useState(null);
    const change = (key, value) => setForm({ ...form, [key]: value });
    const code = form.code.trim().toUpperCase();
    const create = async event => {
        event.preventDefault();
        if (!CODE_PATTERN.test(code)) { setFailed(t('setupWizard.firstLab.codeInvalid', 'The short code needs 2 to 10 capital letters or numbers, without spaces.')); return; }
        setSaving(true); setFailed('');
        try {
            const id = `lab-${code.toLowerCase()}-${Date.now().toString(36)}`;
            await axios.post('/api/labs', { id, code, name: form.name.trim(), country: form.country.trim() });
            setCreated({ id, name: form.name.trim() });
        } catch (err) {
            setFailed(err?.response?.data?.error || err?.response?.data?.message || t('setupWizard.saveFailed', 'That did not save. Please check and try again.'));
        } finally { setSaving(false); }
    };

    if (created) {
        return (
            <section className="border border-sf-divider rounded-xl p-5 sm:p-7 bg-white dark:bg-transparent space-y-4" data-testid="first-lab-created">
                <h1 className="text-2xl font-bold text-sf-text flex items-center gap-2">
                    <CheckCircle2 size={24} className="text-emerald-600 shrink-0" aria-hidden="true" />
                    {t('setupWizard.firstLab.createdTitle', { name: created.name }, '{name} is created.')}
                </h1>
                <p className="text-sm">{t('setupWizard.firstLab.createdBody', 'It still needs its setup: its analyses, quality control, instruments and team. Who does that?')}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                    <button type="button" className="text-left rounded-lg border-2 border-sf-divider hover:border-emerald-400 p-4 space-y-1" onClick={() => onCreated(created.id, 'welcome')}>
                        <span className="block font-bold">{t('setupWizard.firstLab.selfTitle', 'I set it up myself, now')}</span>
                        <span className="block text-sm text-sf-muted">{t('setupWizard.firstLab.selfBody', 'You answer the questions for this laboratory. You can still invite its manager on the way.')}</span>
                    </button>
                    <button type="button" className="text-left rounded-lg border-2 border-sf-divider hover:border-emerald-400 p-4 space-y-1" onClick={() => onCreated(created.id, 'team')}>
                        <span className="block font-bold">{t('setupWizard.firstLab.inviteTitle', 'Its manager sets it up')}</span>
                        <span className="block text-sm text-sf-muted">{t('setupWizard.firstLab.inviteBody', 'You invite the lab manager now. When they sign in for the first time, this setup opens for them.')}</span>
                    </button>
                </div>
                <p className="text-xs text-sf-muted">{t('setupWizard.firstLab.switchNote', 'A new laboratory starts switched off. It switches on by itself when its setup is finished and the lab is opened at the last step.')}</p>
            </section>
        );
    }

    return (
        <section className="border border-sf-divider rounded-xl p-5 sm:p-7 bg-white dark:bg-transparent space-y-5" data-testid="first-lab">
            <header className="space-y-1.5">
                <h1 className="text-2xl font-bold text-sf-text">{none
                    ? t('setupWizard.firstLab.noneTitle', 'Add your first laboratory')
                    : t('setupWizard.firstLab.pickTitle', 'Which laboratory do you want to set up?')}</h1>
                <p className="text-sm text-sf-muted">{none
                    ? t('setupWizard.firstLab.noneWhy', 'This installation serves a network of laboratories, and it has none yet. Nothing else can be set up until the first laboratory exists, so you make it here.')
                    : t('setupWizard.firstLab.pickWhy', 'You look after several laboratories. Setup always works on one of them, so choose which.')}</p>
            </header>

            {!none && (
                <ul className="divide-y divide-sf-divider border border-sf-divider rounded-md">
                    {labs.map(lab => (
                        <li key={lab.id}>
                            <button type="button" onClick={() => onChosen(lab.id)} className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-gray-50 dark:hover:bg-white/5">
                                <span className="min-w-0">
                                    <span className="font-semibold">{lab.name}</span>
                                    <span className="text-sf-muted"> · {lab.code}</span>
                                    {lab.isActive === false && <span className="ml-2 text-xs rounded-full bg-amber-100 text-amber-900 px-2 py-0.5">{t('setupWizard.firstLab.off', 'Not switched on yet')}</span>}
                                </span>
                                <ArrowRight size={16} className="shrink-0" aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            {!open ? (
                <button type="button" className={secondaryButton} onClick={() => setOpen(true)}><Plus size={16} aria-hidden="true" />{t('setupWizard.firstLab.another', 'Add another laboratory')}</button>
            ) : (
                <form className="space-y-4 rounded-lg border border-sf-divider p-4" onSubmit={create}>
                    {!none && <p className="font-semibold text-sm">{t('setupWizard.firstLab.another', 'Add another laboratory')}</p>}
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{t('setupWizard.firstLab.name', "The laboratory's name, as it should appear on certificates")}</span>
                        <input className={inputClass} value={form.name} required maxLength={200} onChange={e => change('name', e.target.value)} />
                    </label>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <label className="block text-sm space-y-1">
                            <span className="font-semibold">{t('setupWizard.firstLab.code', 'Short code')}</span>
                            <input className={`${inputClass} font-mono uppercase`} value={form.code} required maxLength={10} placeholder="TUN01" onChange={e => change('code', e.target.value.toUpperCase())} />
                            <span className="block text-xs text-sf-muted">{t('setupWizard.firstLab.codeHelp', '2 to 10 letters or numbers. It starts every sample code of this laboratory and cannot be changed later.')}</span>
                        </label>
                        <label className="block text-sm space-y-1">
                            <span className="font-semibold">{t('setupWizard.firstLab.country', 'Country')}</span>
                            <input className={inputClass} value={form.country} required maxLength={80} onChange={e => change('country', e.target.value)} />
                            <span className="block text-xs text-sf-muted">{t('setupWizard.firstLab.countryHelp', 'National users see the laboratories of their country. Write it the same way for every laboratory of one country.')}</span>
                        </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                        <button type="submit" className={primaryButton} disabled={saving || !form.name.trim() || !code || !form.country.trim()}>
                            {saving ? t('setupWizard.saving', 'Saving…') : t('setupWizard.firstLab.create', 'Create the laboratory')}
                        </button>
                        {failed && <p role="alert" className="text-sm text-red-700">{failed}</p>}
                    </div>
                </form>
            )}

            <p><button type="button" onClick={onLater} className="text-sm text-sf-muted hover:underline">{t('setupWizard.later', "I'll do this later")}</button></p>
        </section>
    );
}
