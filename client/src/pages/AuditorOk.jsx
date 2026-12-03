import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { useNotifications } from '../context/NotificationContext';
import SimpleAdvice from '../components/simple/SimpleAdvice';

// The auditor's OK of the simple version. The auditor says yes or no to each sample
// the manager approved; a report can only be made after a yes. The manager sees the
// same lists, read only, to follow up a no. Every rule is checked by the server.

const REFUSALS = {
    SIMPLE_MODE_REQUIRED: ['auditorOk.onlySimple', 'The auditor\'s OK belongs to the simple version. Your lab uses the full version.'],
    AUDITOR_VIEW_FORBIDDEN: ['auditorOk.notForYou', 'This page is for the auditor and the manager.'],
    SAMPLE_NOT_APPROVED: ['auditorOk.refused.notApproved', 'The manager has not approved this sample yet, or it was already reported.'],
    AUDITOR_REASON_REQUIRED: ['auditorOk.refused.reason', 'Say why, so the manager can follow up.']
};

function refusalText(err, t) {
    const data = err?.response?.data || {};
    const known = REFUSALS[data.code];
    return known ? t(known[0], known[1]) : data.error || t('auditorOk.failed', 'That did not work. Please try again.');
}

const buttonClass = 'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed';
const primary = `${buttonClass} bg-emerald-700 text-white hover:bg-emerald-800`;
const quiet = `${buttonClass} border border-sf-divider hover:border-emerald-500`;

const Section = ({ icon: Icon, title, hint, count, children, testId }) => (
    <section className="rounded-lg border border-sf-divider bg-sf-card p-4 space-y-3" data-testid={testId}>
        <header className="flex items-start gap-3">
            <Icon size={20} className="mt-0.5 text-emerald-700 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
                <h2 className="font-bold text-base">{title} <span className="text-sf-muted font-normal">({count})</span></h2>
                {hint && <p className="text-sm text-sf-muted">{hint}</p>}
            </div>
        </header>
        {children}
    </section>
);

export default function AuditorOk() {
    const { t, locale } = useLanguage();
    const { subscribeToEvent } = useNotifications() || {};
    const [board, setBoard] = useState(null);
    const [loading, setLoading] = useState(true);
    const [blocked, setBlocked] = useState('');
    const [notice, setNotice] = useState(null);
    const [busy, setBusy] = useState(false);
    const [chosen, setChosen] = useState([]);
    const [refusing, setRefusing] = useState(null);

    const load = useCallback(async () => {
        try {
            const res = await axios.get('/api/auditor/release');
            setBoard(res.data); setBlocked('');
            setChosen(now => now.filter(id => res.data.waiting.some(row => row.sampleId === id)));
        } catch (err) {
            setBoard(null); setBlocked(refusalText(err, t));
        } finally { setLoading(false); }
    }, [t]);

    useEffect(() => { load(); }, [load]);

    useEffect(() => {
        if (!subscribeToEvent) return undefined;
        let timer = null;
        const refresh = () => { if (timer) clearTimeout(timer); timer = setTimeout(load, 500); };
        const stops = ['SAMPLE_UPDATE', 'WORKITEM_UPDATE'].map(name => subscribeToEvent(name, refresh));
        return () => { if (timer) clearTimeout(timer); stops.forEach(stop => stop && stop()); };
    }, [subscribeToEvent, load]);

    const send = async (sampleIds, decision, reason) => {
        setBusy(true); setNotice(null);
        try {
            const res = await axios.post('/api/auditor/release', { sampleIds, decision, ...(reason && { reason }) });
            const refused = res.data.errors?.length || 0;
            setNotice(refused
                ? { bad: true, text: t('auditorOk.someRefused', '{done} saved. {refused} could not be saved: {why}', { done: res.data.decided.length, refused, why: res.data.errors[0].error }) }
                : { bad: false, text: decision === 'OK'
                    ? t('auditorOk.saidYes', 'Saved. The manager can now make the report.')
                    : t('auditorOk.saidNo', 'Saved. The manager sees your reason and follows it up.') });
        } catch (err) {
            setNotice({ bad: true, text: refusalText(err, t) });
        } finally { setBusy(false); await load(); }
    };

    const when = value => {
        if (!value) return '';
        try { return new Date(value).toLocaleDateString(locale); } catch { return ''; }
    };
    const sampleLine = row => (
        <div className="min-w-0">
            <p className="font-semibold truncate"><Link className="hover:underline" to={`/samples/${encodeURIComponent(row.sampleId)}`}>{row.sampleCode}</Link></p>
            <p className="text-xs text-sf-muted">
                {[row.projectCode, row.originalId, row.approvedBy && t('auditorOk.approvedBy', 'Approved by {name} on {date}', { name: row.approvedBy, date: when(row.approvedAt) })].filter(Boolean).join(' · ')}
            </p>
        </div>
    );
    const empty = text => <p className="text-sm text-sf-muted">{text}</p>;
    const toggle = id => setChosen(now => now.includes(id) ? now.filter(item => item !== id) : [...now, id]);

    if (loading) return <p className="p-6 text-sf-muted">{t('auditorOk.loading', 'Loading…')}</p>;
    if (!board) return (
        <div className="p-6 max-w-2xl" data-testid="auditor-ok-blocked">
            <h1 className="text-xl font-bold mb-2">{t('auditorOk.title', 'Auditor\'s OK')}</h1>
            <p className="rounded-md border border-amber-300 bg-amber-50 text-amber-900 p-3">{blocked}</p>
        </div>
    );

    // The laboratory switched this step off: there is nothing to answer here.
    if (board.stepOff) return (
        <div className="p-6 max-w-2xl space-y-2" data-testid="auditor-ok-off">
            <h1 className="text-xl font-bold">{t('auditorOk.title', 'Auditor\'s OK')}</h1>
            <p className="rounded-md border border-sf-divider bg-sf-card p-3">{t('auditorOk.stepOff', 'Your lab works without the auditor\'s OK. The manager\'s approval is final, and each certificate says it was not audited.')}</p>
            <p className="text-sm text-sf-muted"><Link className="underline" to="/lab-policies">{t('auditorOk.stepOffManager', 'You can switch the auditor\'s OK back on in Policies.')}</Link></p>
        </div>
    );

    const allIds = board.waiting.map(row => row.sampleId);
    return (
        <div className="p-4 sm:p-6 max-w-4xl space-y-4" data-testid="auditor-ok">
            <header className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-xl font-bold">{t('auditorOk.title', 'Auditor\'s OK')}</h1>
                    <p className="text-sm text-sf-muted">
                        {board.canDecide
                            ? t('auditorOk.leadAuditor', 'Look at each approved sample and say yes or no. A report can only be made after your yes.')
                            : t('auditorOk.leadManager', 'The auditor says yes or no to each sample you approved. You can make the report after a yes.')}
                    </p>
                </div>
                <button type="button" className={quiet} onClick={load}><RefreshCw size={14} aria-hidden="true" />{t('auditorOk.refresh', 'Refresh')}</button>
            </header>

            {notice && (
                <p role="status" className={`rounded-md border p-3 text-sm ${notice.bad ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-emerald-300 bg-emerald-50 text-emerald-900'}`}>{notice.text}</p>
            )}

            {(!board.canDecide || board.refused.length > 0) && (
                <Section icon={XCircle} testId="auditor-refused" count={board.refused.length}
                    title={t('auditorOk.refusedList.title', 'The auditor said no')}
                    hint={board.canDecide
                        ? t('auditorOk.refusedList.hintAuditor', 'Waiting for the manager to follow up. You can say yes later.')
                        : t('auditorOk.refusedList.hintManager', 'Read the reason, follow it up with the analyst, then ask the auditor again.')}>
                    {board.refused.length === 0 ? empty(t('auditorOk.refusedList.empty', 'No sample was refused.')) : (
                        <ul className="space-y-2">
                            {board.refused.map(row => (
                                <li key={row.sampleId} className="rounded-md border border-amber-300 px-3 py-2 space-y-1">
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        {sampleLine(row)}
                                        {board.canDecide && (
                                            <button type="button" className={quiet} disabled={busy} onClick={() => send([row.sampleId], 'OK')}>
                                                <CheckCircle2 size={14} aria-hidden="true" />{t('auditorOk.yesNow', 'Yes now')}
                                            </button>
                                        )}
                                    </div>
                                    <p className="text-sm"><span className="font-semibold">{t('auditorOk.reasonBy', 'Reason from {name}:', { name: row.decidedByName || row.decidedBy })}</span> {row.reason}</p>
                                </li>
                            ))}
                        </ul>
                    )}
                </Section>
            )}

            <Section icon={Clock} testId="auditor-waiting" count={board.waiting.length}
                title={t('auditorOk.waiting.title', 'Waiting for the auditor')}
                hint={board.canDecide ? t('auditorOk.waiting.hintAuditor', 'Open a sample to see its results before you answer.') : t('auditorOk.waiting.hintManager', 'Approved by you, not answered by the auditor yet.')}>
                {board.waiting.length === 0 ? empty(t('auditorOk.waiting.empty', 'Nothing is waiting.')) : (
                    <>
                        {board.canDecide && (
                            <div className="flex flex-wrap items-center gap-2">
                                <button type="button" className={quiet} onClick={() => setChosen(chosen.length === allIds.length ? [] : allIds)}>
                                    {chosen.length === allIds.length ? t('auditorOk.chooseNone', 'Choose none') : t('auditorOk.chooseAll', 'Choose all')}
                                </button>
                                <button type="button" className={primary} disabled={busy || chosen.length === 0} onClick={() => send(chosen, 'OK')}>
                                    <CheckCircle2 size={14} aria-hidden="true" />{t('auditorOk.yesChosen', 'Say yes to the {count} chosen', { count: chosen.length })}
                                </button>
                            </div>
                        )}
                        <ul className="space-y-2">
                            {board.waiting.map(row => (
                                <li key={row.sampleId} className="rounded-md border border-sf-divider px-3 py-2 space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        <div className="flex items-center gap-3 min-w-0">
                                            {board.canDecide && (
                                                <input type="checkbox" className="h-4 w-4" checked={chosen.includes(row.sampleId)} onChange={() => toggle(row.sampleId)}
                                                    aria-label={t('auditorOk.choose', 'Choose {sample}', { sample: row.sampleCode })} />
                                            )}
                                            {sampleLine(row)}
                                        </div>
                                        {board.canDecide && (
                                            <div className="flex items-center gap-2 shrink-0">
                                                <button type="button" className={primary} disabled={busy} onClick={() => send([row.sampleId], 'OK')}>{t('auditorOk.yes', 'Yes')}</button>
                                                <button type="button" className={quiet} disabled={busy} onClick={() => setRefusing({ sampleId: row.sampleId, reason: '' })}>{t('auditorOk.no', 'No')}</button>
                                            </div>
                                        )}
                                    </div>
                                    <SimpleAdvice sampleId={row.sampleId} compact />
                                    {refusing?.sampleId === row.sampleId && (
                                        <div className="space-y-2" data-testid="auditor-no-reason">
                                            <label className="block text-sm font-semibold" htmlFor={`no-${row.sampleId}`}>{t('auditorOk.whyNo', 'Why not? The manager reads this.')}</label>
                                            <textarea id={`no-${row.sampleId}`} rows={2} className="w-full rounded-md border border-sf-divider bg-transparent px-3 py-2" value={refusing.reason}
                                                onChange={event => setRefusing({ ...refusing, reason: event.target.value })} />
                                            <div className="flex gap-2">
                                                <button type="button" className={primary} disabled={busy || !refusing.reason.trim()}
                                                    onClick={async () => { const { sampleId, reason } = refusing; setRefusing(null); await send([sampleId], 'NO', reason.trim()); }}>
                                                    {t('auditorOk.sayNo', 'Say no')}
                                                </button>
                                                <button type="button" className={quiet} onClick={() => setRefusing(null)}>{t('auditorOk.cancel', 'Cancel')}</button>
                                            </div>
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </Section>

            <Section icon={CheckCircle2} testId="auditor-ready" count={board.ready.length}
                title={t('auditorOk.ready.title', 'Ready to report')}
                hint={board.canDecide ? t('auditorOk.ready.hintAuditor', 'You said yes. The manager makes the report.') : t('auditorOk.ready.hintManager', 'The auditor said yes. Open the sample to make its report.')}>
                {board.ready.length === 0 ? empty(t('auditorOk.ready.empty', 'No sample is waiting for its report.')) : (
                    <ul className="space-y-2">
                        {board.ready.map(row => (
                            <li key={row.sampleId} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-sf-divider px-3 py-2">
                                {sampleLine(row)}
                                <span className="text-xs text-sf-muted">{t('auditorOk.yesBy', 'Yes from {name} on {date}', { name: row.decidedByName || row.decidedBy, date: when(row.decidedAt) })}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </Section>
        </div>
    );
}
