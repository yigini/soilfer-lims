import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { CheckCircle2, FlaskConical, AlertTriangle } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

// The reference sample of the simple version. The analyst measures the laboratory's
// reference soil together with the day's samples and writes the reading here, once per
// analysis and day. The server decides whether it is close enough to the known value.

const REFUSALS = {
    REFERENCE_NUMBER_REQUIRED: ['referenceSample.refused.number', 'Write a number in each box you fill in.'],
    REFERENCE_EXPECTED_ZERO: ['referenceSample.refused.zero', 'The known value cannot be zero.'],
    REFERENCE_ANALYSIS_UNKNOWN: ['referenceSample.refused.analysis', 'Choose the analysis first.'],
    REFERENCE_DAY_INVALID: ['referenceSample.refused.day', 'Choose today or a day in the last month.'],
    REFERENCE_NOTE_TOO_LONG: ['referenceSample.refused.note', 'Please keep the note shorter.']
};

const SETTING_TEXT = {
    REQUIRED: ['referenceSample.setting.REQUIRED', 'Your lab asks for one reading per analysis each day. Without it, the manager must write a reason to accept the results.'],
    OPTIONAL: ['referenceSample.setting.OPTIONAL', 'Your lab does not ask for it, but a reading helps the manager and the auditor trust the results.'],
    OFF: ['referenceSample.setting.OFF', 'Your lab switched the reference sample check off. You can still write readings down.']
};

const input = 'w-full rounded-md border border-sf-divider bg-transparent px-3 py-2';
const button = 'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed';

export function ReadingChip({ reading, t }) {
    if (!reading) return <span className="rounded-full border border-sf-divider px-2 py-0.5 text-xs text-sf-muted">{t('referenceSample.none', 'No reading today')}</span>;
    const ok = reading.verdict === 'PASS';
    return (
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${ok ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}>
            {ok ? <CheckCircle2 size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
            {reading.rule === 'DIFFERENCE'
                ? ok ? t('referenceSample.passDiff', 'In range ({difference} away)', { difference: reading.difference }) : t('referenceSample.failDiff', 'Out of range ({difference} away)', { difference: reading.difference })
                : ok ? t('referenceSample.pass', 'In range ({percent}%)', { percent: reading.recoveryPct }) : t('referenceSample.fail', 'Out of range ({percent}%)', { percent: reading.recoveryPct })}
        </span>
    );
}

export default function ReferenceSampleCard({ refreshKey = 0, onSaved }) {
    const { t } = useLanguage();
    const [board, setBoard] = useState(null);
    const [form, setForm] = useState({ analysis: '', expected: '', measured: '', blank: '', note: '' });
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState(null);

    const load = useCallback(async () => {
        try { setBoard((await axios.get('/api/simple-qc/reference')).data); }
        catch { setBoard(null); }
    }, []);
    useEffect(() => { load(); }, [load, refreshKey]);

    if (!board) return null;
    const rows = [...board.analyses].sort((a, b) => Number(b.mine) - Number(a.mine) || a.analysisName.localeCompare(b.analysisName));

    const choose = code => {
        const row = board.analyses.find(item => item.analysis === code);
        setForm(now => ({ ...now, analysis: code, expected: row?.lastExpected != null ? String(row.lastExpected) : '' }));
        setNotice(null);
    };
    const chosen = board.analyses.find(item => item.analysis === form.analysis) || null;

    const save = async event => {
        event.preventDefault();
        setBusy(true); setNotice(null);
        try {
            const res = await axios.post('/api/simple-qc/reference', { analysis: form.analysis, expected: form.expected, measured: form.measured,
                ...(form.blank.trim() && { blank: form.blank }), ...(form.note.trim() && { note: form.note.trim() }) });
            setNotice(res.data.verdict === 'PASS'
                ? { bad: false, text: t('referenceSample.savedPass', 'Saved. The reading is in range, so today\'s results for this analysis can be accepted.') }
                : { bad: true, text: res.data.rule === 'DIFFERENCE'
                    ? t('referenceSample.savedFailDiff', 'Saved. The reading is out of range ({difference} away from the known value; your lab allows {allowed}). Check the instrument and measure it again, or tell the manager.', { difference: res.data.difference, allowed: res.data.maxDifference })
                    : t('referenceSample.savedFail', 'Saved. The reading is out of range ({percent}% of the known value). Check the instrument and measure it again, or tell the manager.', { percent: res.data.recoveryPct }) });
            setForm({ analysis: '', expected: '', measured: '', blank: '', note: '' });
            await load();
            if (onSaved) onSaved(res.data);
        } catch (err) {
            const known = REFUSALS[err?.response?.data?.code];
            setNotice({ bad: true, text: known ? t(known[0], known[1]) : err?.response?.data?.error || t('referenceSample.failed', 'That did not work. Please try again.') });
        } finally { setBusy(false); }
    };

    return (
        <section className="rounded-lg border border-sf-divider bg-sf-card p-4 space-y-3" data-testid="reference-sample">
            <header className="flex items-start gap-3">
                <FlaskConical size={20} className="mt-0.5 text-emerald-700 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                    <h2 className="font-bold text-base">{t('referenceSample.title', 'Reference sample')}</h2>
                    <p className="text-sm text-sf-muted">{t('referenceSample.lead', 'Measure your reference soil with today\'s samples and write down what it read.')}</p>
                    <p className="text-sm text-sf-muted">{t(SETTING_TEXT[board.setting][0], SETTING_TEXT[board.setting][1])}</p>
                </div>
            </header>

            {rows.length === 0 ? <p className="text-sm text-sf-muted">{t('referenceSample.empty', 'No analysis is on the bench right now.')}</p> : (
                <ul className="space-y-2">
                    {rows.map(row => (
                        <li key={row.analysis} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-sf-divider px-3 py-2">
                            <div className="min-w-0">
                                <p className="font-semibold truncate">{row.analysisName}{row.mine && <span className="font-normal text-sf-muted"> · {t('referenceSample.yours', 'you have work here')}</span>}</p>
                                {row.today && (
                                    <p className="text-xs text-sf-muted">{t('referenceSample.todayLine', 'Known value {expected}, read {measured}. Written by {name}.',
                                        { expected: row.today.expected, measured: row.today.measured, name: row.today.recordedByName })}</p>
                                )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <ReadingChip reading={row.today} t={t} />
                                {board.canRecord && (
                                    <button type="button" className={`${button} border border-sf-divider hover:border-emerald-500`} onClick={() => choose(row.analysis)}>
                                        {row.today ? t('referenceSample.again', 'Measure again') : t('referenceSample.write', 'Write reading')}
                                    </button>
                                )}
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            {notice && <p role="status" className={`rounded-md border p-3 text-sm ${notice.bad ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-emerald-300 bg-emerald-50 text-emerald-900'}`}>{notice.text}</p>}

            {board.canRecord && chosen && (
                <form className="rounded-md border-2 border-emerald-500 p-3 space-y-3" onSubmit={save} data-testid="reference-sample-form">
                    <h3 className="font-bold">{t('referenceSample.formTitle', 'Reference sample for {analysis}, today', { analysis: chosen.analysisName })}</h3>
                    <div className="grid gap-3 sm:grid-cols-3">
                        <label className="block text-sm font-semibold">{t('referenceSample.expected', 'Known value')}{chosen.unit ? ` (${chosen.unit})` : ''}
                            <input className={input} inputMode="decimal" required value={form.expected} onChange={event => setForm({ ...form, expected: event.target.value })} />
                        </label>
                        <label className="block text-sm font-semibold">{t('referenceSample.measured', 'What it read today')}
                            <input className={input} inputMode="decimal" required value={form.measured} onChange={event => setForm({ ...form, measured: event.target.value })} />
                        </label>
                        <label className="block text-sm font-semibold">{t('referenceSample.blank', 'Blank (if you ran one)')}
                            <input className={input} inputMode="decimal" value={form.blank} onChange={event => setForm({ ...form, blank: event.target.value })} />
                        </label>
                    </div>
                    <label className="block text-sm font-semibold">{t('referenceSample.note', 'Note (optional)')}
                        <input className={input} maxLength={500} value={form.note} onChange={event => setForm({ ...form, note: event.target.value })} />
                    </label>
                    <div className="flex gap-2">
                        <button type="submit" className={`${button} bg-emerald-700 text-white hover:bg-emerald-800`} disabled={busy || !form.expected.trim() || !form.measured.trim()}>{t('referenceSample.save', 'Save reading')}</button>
                        <button type="button" className={`${button} border border-sf-divider`} onClick={() => setForm({ analysis: '', expected: '', measured: '', blank: '', note: '' })}>{t('referenceSample.cancel', 'Cancel')}</button>
                    </div>
                </form>
            )}
        </section>
    );
}
