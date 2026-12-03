import React, { useState } from 'react';
import axios from 'axios';
import { CheckCircle2 } from 'lucide-react';
import { announceLabModeChange } from '../../context/LabModeContext';

// Audit reasons stay in English, like the other reasons the setup screens save.
export const VERSION_REASON_SETUP = 'Laboratory version chosen during setup (setup wizard)';
export const VERSION_REASON_SWITCH = 'Laboratory version changed (Lab setup page)';

export const VERSION_CARDS = [
    { mode: 'SIMPLE', title: 'Simple version', tag: 'Good for a small lab',
        body: 'Three jobs: a manager, analysts and an auditor. A short menu with only what the basic work needs.' },
    { mode: 'ADVANCED', title: 'Full version',
        body: 'Every module and every job, for labs that need the complete system.' }
];

// The two versions as cards. Saved through the audited policy route, like every other lab rule.
export default function LabVersionChoice({ labId, mode, t, reason, onChanged, disabled = false }) {
    const [saving, setSaving] = useState(''), [failed, setFailed] = useState('');
    const choose = async next => {
        if (next === mode || disabled) return;
        setSaving(next); setFailed('');
        try {
            const lab = encodeURIComponent(labId);
            const policy = await axios.get(`/api/labs/${lab}/policies`);
            await axios.patch(`/api/labs/${lab}/policies`, {
                changes: [{ key: 'workflow.mode', value: next }], reason, expectedVersion: policy.data.version
            });
            announceLabModeChange();
            await onChanged?.(next);
        } catch (err) {
            setFailed(err?.response?.data?.error || t('labVersion.saveFailed', 'That did not save. Please try again.'));
        } finally { setSaving(''); }
    };
    return (
        <div className="space-y-3" data-testid="lab-version-choice">
            <div className="grid gap-3 sm:grid-cols-2">
                {VERSION_CARDS.map(card => {
                    const selected = mode === card.mode;
                    return (
                        <button key={card.mode} type="button" onClick={() => choose(card.mode)} disabled={disabled || Boolean(saving)} aria-pressed={selected}
                            className={`text-left flex flex-col items-stretch justify-start rounded-lg border-2 p-4 gap-2 transition disabled:cursor-not-allowed ${selected ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-900/20' : 'border-sf-divider hover:border-emerald-400'}`}>
                            <span className="flex items-center justify-between gap-2">
                                <span className="font-bold text-base">{t(`labVersion.${card.mode}.title`, card.title)}</span>
                                {selected && <CheckCircle2 size={18} className="text-emerald-600" aria-hidden="true" />}
                            </span>
                            {card.tag && <span className="inline-block w-fit text-xs rounded-full bg-amber-100 text-amber-900 px-2 py-0.5">{t(`labVersion.${card.mode}.tag`, card.tag)}</span>}
                            <span className="block text-sm text-sf-muted">{t(`labVersion.${card.mode}.body`, card.body)}</span>
                            {saving === card.mode && <span className="block text-xs">{t('labVersion.saving', 'Saving…')}</span>}
                        </button>
                    );
                })}
            </div>
            <p className="text-xs text-sf-muted">{t('labVersion.sameData', 'Both versions use the same samples, results and history. You can change this at any time and nothing is lost.')}</p>
            {failed && <p role="alert" className="text-sm text-red-700">{failed}</p>}
        </div>
    );
}
