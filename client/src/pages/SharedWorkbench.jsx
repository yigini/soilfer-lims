import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { Hand, Lock, RefreshCw, Send, Undo2, Users } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { useNotifications } from '../context/NotificationContext';
import ReferenceSampleCard from '../components/simple/ReferenceSampleCard';

// The shared workbench of the simple version. The manager passes work here, any
// analyst takes it, and work that somebody took is locked to that person.
// Every rule is checked by the server; this page only shows what the server says.

const STATUS_TEXT = {
    ASSIGNED: ['sharedWorkbench.status.ASSIGNED', 'Taken, not started'],
    IN_PROGRESS: ['sharedWorkbench.status.IN_PROGRESS', 'Being analysed'],
    COMPLETED: ['sharedWorkbench.status.COMPLETED', 'Results entered'],
    REPEAT_REQUIRED: ['sharedWorkbench.status.REPEAT_REQUIRED', 'Sent back: analyse again']
};

// Plain words for the answers the server can give. Anything else shows the server's own sentence.
const REFUSALS = {
    WORK_ALREADY_TAKEN: ['sharedWorkbench.refused.taken', '{name} already took this one. The list is now up to date.'],
    WORK_NOT_PASSED: ['sharedWorkbench.refused.notPassed', 'The manager has not passed this work to the shared workbench yet.'],
    WORK_NOT_OPEN: ['sharedWorkbench.refused.notOpen', 'This work is no longer open. The list is now up to date.'],
    WORK_ALREADY_STARTED: ['sharedWorkbench.refused.started', 'This work has already started, so it stays with the person who took it.'],
    WORK_HELD_BY_COLLEAGUE: ['sharedWorkbench.refused.colleague', 'A colleague holds this work. Only that person or the manager can put it back.'],
    SIMPLE_MODE_REQUIRED: ['sharedWorkbench.onlySimple', 'The shared workbench belongs to the simple version. Your lab uses the full version, where the manager gives work to each person.']
};

function refusalText(err, t) {
    const data = err?.response?.data || {};
    const known = REFUSALS[data.code];
    if (known) return t(known[0], known[1], { name: data.takenBy || t('sharedWorkbench.aColleague', 'A colleague') });
    return data.error || t('sharedWorkbench.failed', 'That did not work. Please try again.');
}

const Section = ({ icon: Icon, title, hint, count, children, testId }) => (
    <section className="rounded-lg border border-sf-divider bg-sf-card p-4 space-y-3" data-testid={testId}>
        <header className="flex items-start gap-3">
            {Icon && <Icon size={20} className="mt-0.5 text-emerald-700 shrink-0" aria-hidden="true" />}
            <div className="min-w-0">
                <h2 className="font-bold text-base">{title} <span className="text-sf-muted font-normal">({count})</span></h2>
                {hint && <p className="text-sm text-sf-muted">{hint}</p>}
            </div>
        </header>
        {children}
    </section>
);

const Row = ({ item, t, children }) => (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-sf-divider px-3 py-2">
        <div className="min-w-0">
            <p className="font-semibold truncate">{item.sampleCode} <span className="font-normal">· {item.analysisName}</span></p>
            <p className="text-xs text-sf-muted">
                {[item.projectCode, item.originalId, item.priority === 'URGENT' ? t('sharedWorkbench.urgent', 'Urgent') : null].filter(Boolean).join(' · ')}
            </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">{children}</div>
    </li>
);

const buttonClass = 'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed';
const primary = `${buttonClass} bg-emerald-700 text-white hover:bg-emerald-800`;
const quiet = `${buttonClass} border border-sf-divider hover:border-emerald-500`;

export default function SharedWorkbench() {
    const { t } = useLanguage();
    const { subscribeToEvent } = useNotifications() || {};
    const [board, setBoard] = useState(null);
    const [loading, setLoading] = useState(true);
    const [blocked, setBlocked] = useState('');
    const [notice, setNotice] = useState(null);
    const [busy, setBusy] = useState('');
    const [release, setRelease] = useState(null);

    const load = useCallback(async () => {
        try {
            const res = await axios.get('/api/work/shared');
            setBoard(res.data); setBlocked('');
        } catch (err) {
            setBoard(null); setBlocked(refusalText(err, t));
        } finally { setLoading(false); }
    }, [t]);

    useEffect(() => { load(); }, [load]);

    // Colleagues see a take or a pass at once, without reloading the page.
    useEffect(() => {
        if (!subscribeToEvent) return undefined;
        let timer = null;
        const refresh = () => { if (timer) clearTimeout(timer); timer = setTimeout(load, 500); };
        const stops = [subscribeToEvent('WORKITEM_CHANGED', refresh), subscribeToEvent('WORKITEM_UPDATE', refresh)];
        return () => { if (timer) clearTimeout(timer); stops.forEach(stop => stop && stop()); };
    }, [subscribeToEvent, load]);

    const act = async (key, call, done) => {
        setBusy(key); setNotice(null);
        try {
            const res = await call();
            const refusedSome = res?.data?.errors?.length;
            setNotice(refusedSome
                ? { bad: true, text: t('sharedWorkbench.passedSome', '{passed} passed. {refused} could not be passed: {why}', { passed: res.data.passed.length, refused: refusedSome, why: res.data.errors[0].error }) }
                : { bad: false, text: done });
        } catch (err) {
            setNotice({ bad: true, text: refusalText(err, t) });
        } finally {
            setBusy(''); await load();
        }
    };

    const pass = ids => act(ids.length > 1 ? 'pass-all' : `pass-${ids[0]}`,
        () => axios.post('/api/work/shared/pass', { workItemIds: ids }),
        t('sharedWorkbench.passed', 'Passed to the shared workbench. Any analyst can take it now.'));
    const take = item => act(`take-${item.id}`, () => axios.post(`/api/work/${encodeURIComponent(item.id)}/take`),
        t('sharedWorkbench.took', 'It is yours now. Nobody else can report on it.'));
    const putBack = (item, reason) => act(`back-${item.id}`, () => axios.post(`/api/work/${encodeURIComponent(item.id)}/put-back`, { reason }),
        t('sharedWorkbench.putBackDone', 'Back on the shared workbench. Any analyst can take it.'));

    const waitingIds = useMemo(() => (board?.waiting || []).map(item => item.id), [board]);

    if (loading) return <p className="p-6 text-sf-muted">{t('sharedWorkbench.loading', 'Loading the shared workbench…')}</p>;
    if (!board) return (
        <div className="p-6 max-w-2xl" data-testid="shared-workbench-blocked">
            <h1 className="text-xl font-bold mb-2">{t('sharedWorkbench.title', 'Shared workbench')}</h1>
            <p className="rounded-md border border-amber-300 bg-amber-50 text-amber-900 p-3">{blocked}</p>
        </div>
    );

    const empty = text => <p className="text-sm text-sf-muted">{text}</p>;

    return (
        <div className="p-4 sm:p-6 max-w-4xl space-y-4" data-testid="shared-workbench">
            <header className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-xl font-bold">{t('sharedWorkbench.title', 'Shared workbench')}</h1>
                    <p className="text-sm text-sf-muted">
                        {board.canPass
                            ? t('sharedWorkbench.leadManager', 'Pass work here and any analyst can take it. You see who took what.')
                            : t('sharedWorkbench.leadAnalyst', 'Take the work you will analyse. Once you take it, it is locked to you.')}
                    </p>
                </div>
                <button type="button" className={quiet} onClick={load}><RefreshCw size={14} aria-hidden="true" />{t('sharedWorkbench.refresh', 'Refresh')}</button>
            </header>

            {notice && (
                <p role="status" className={`rounded-md border p-3 text-sm ${notice.bad ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-emerald-300 bg-emerald-50 text-emerald-900'}`}>{notice.text}</p>
            )}

            {board.canPass && (
                <Section icon={Send} testId="shared-waiting" count={board.waiting.length}
                    title={t('sharedWorkbench.waiting.title', 'Waiting for you to pass')}
                    hint={t('sharedWorkbench.waiting.hint', 'Accepted samples whose work no analyst can see yet.')}>
                    {board.waiting.length === 0 ? empty(t('sharedWorkbench.waiting.empty', 'Nothing is waiting. New work shows here when a sample is accepted.')) : (
                        <>
                            <button type="button" className={primary} disabled={Boolean(busy)} onClick={() => pass(waitingIds)}>
                                <Send size={14} aria-hidden="true" />{t('sharedWorkbench.passAll', 'Pass all {count} to the analysts', { count: waitingIds.length })}
                            </button>
                            <ul className="space-y-2">
                                {board.waiting.map(item => (
                                    <Row key={item.id} item={item} t={t}>
                                        <button type="button" className={quiet} disabled={Boolean(busy)} onClick={() => pass([item.id])}>{t('sharedWorkbench.pass', 'Pass')}</button>
                                    </Row>
                                ))}
                            </ul>
                        </>
                    )}
                </Section>
            )}

            <Section icon={Hand} testId="shared-open" count={board.open.length}
                title={t('sharedWorkbench.open.title', 'Open for any analyst')}
                hint={board.canTake ? t('sharedWorkbench.open.hintAnalyst', 'The first person to take a piece of work keeps it.') : t('sharedWorkbench.open.hintManager', 'Passed, and not taken by anybody yet.')}>
                {board.open.length === 0 ? empty(t('sharedWorkbench.open.empty', 'Nothing is open right now.')) : (
                    <ul className="space-y-2">
                        {board.open.map(item => (
                            <Row key={item.id} item={item} t={t}>
                                {board.canTake && (
                                    <button type="button" className={primary} disabled={Boolean(busy)} onClick={() => take(item)}>
                                        <Hand size={14} aria-hidden="true" />{t('sharedWorkbench.take', 'Take')}
                                    </button>
                                )}
                            </Row>
                        ))}
                    </ul>
                )}
            </Section>

            {board.canTake && (
                <Section icon={Lock} testId="shared-mine" count={board.mine.length}
                    title={t('sharedWorkbench.mine.title', 'Yours')}
                    hint={t('sharedWorkbench.mine.hint', 'Locked to you. If the manager sends a result back, it comes back here.')}>
                    {board.mine.length === 0 ? empty(t('sharedWorkbench.mine.empty', 'You have not taken any work yet.')) : (
                        <ul className="space-y-2">
                            {board.mine.map(item => (
                                <Row key={item.id} item={item} t={t}>
                                    <span className="text-xs text-sf-muted">{t(...(STATUS_TEXT[item.status] || [item.status, item.status]))}</span>
                                    {item.status === 'ASSIGNED' && (
                                        <button type="button" className={quiet} disabled={Boolean(busy)} onClick={() => putBack(item, '')}>
                                            <Undo2 size={14} aria-hidden="true" />{t('sharedWorkbench.putBack', 'Put back')}
                                        </button>
                                    )}
                                    <Link className={primary} to={`/workbench?workItemId=${encodeURIComponent(item.id)}&sampleId=${encodeURIComponent(item.sampleId)}&analysis=${encodeURIComponent(item.analysis)}`}>
                                        {t('sharedWorkbench.openWork', 'Enter results')}
                                    </Link>
                                </Row>
                            ))}
                        </ul>
                    )}
                </Section>
            )}

            <Section icon={Users} testId="shared-taken" count={board.taken.length}
                title={board.canTake ? t('sharedWorkbench.taken.titleAnalyst', 'Taken by colleagues') : t('sharedWorkbench.taken.titleManager', 'Who took what')}
                hint={t('sharedWorkbench.taken.hint', 'Locked to the person named. Nobody else can report on it.')}>
                {board.taken.length === 0 ? empty(t('sharedWorkbench.taken.empty', 'Nobody holds any work right now.')) : (
                    <ul className="space-y-2">
                        {board.taken.map(item => (
                            <Row key={item.id} item={item} t={t}>
                                <span className="inline-flex items-center gap-1 text-sm"><Lock size={13} aria-hidden="true" />{item.takenByName}</span>
                                <span className="text-xs text-sf-muted">{t(...(STATUS_TEXT[item.status] || [item.status, item.status]))}</span>
                                {board.canPass && item.status === 'ASSIGNED' && (
                                    <button type="button" className={quiet} disabled={Boolean(busy)} onClick={() => setRelease({ item, reason: '' })}>
                                        <Undo2 size={14} aria-hidden="true" />{t('sharedWorkbench.release', 'Release')}
                                    </button>
                                )}
                            </Row>
                        ))}
                    </ul>
                )}
            </Section>

            <ReferenceSampleCard refreshKey={board.mine.length + board.taken.length} />

            {release && (
                <div className="rounded-lg border-2 border-amber-400 bg-sf-card p-4 space-y-3" role="dialog" aria-labelledby="release-title" data-testid="shared-release">
                    <h2 id="release-title" className="font-bold">{t('sharedWorkbench.releaseTitle', 'Release {sample} from {name}?', { sample: `${release.item.sampleCode} · ${release.item.analysisName}`, name: release.item.takenByName })}</h2>
                    <p className="text-sm text-sf-muted">{t('sharedWorkbench.releaseHint', 'It goes back to the shared workbench for any analyst. Say why, so the history shows it.')}</p>
                    <label className="block text-sm font-semibold" htmlFor="release-reason">{t('sharedWorkbench.releaseReason', 'Reason')}</label>
                    <input id="release-reason" className="w-full rounded-md border border-sf-divider bg-transparent px-3 py-2" value={release.reason}
                        onChange={event => setRelease({ ...release, reason: event.target.value })} />
                    <div className="flex gap-2">
                        <button type="button" className={primary} disabled={Boolean(busy) || !release.reason.trim()}
                            onClick={async () => { const { item, reason } = release; setRelease(null); await putBack(item, reason.trim()); }}>
                            {t('sharedWorkbench.release', 'Release')}
                        </button>
                        <button type="button" className={quiet} onClick={() => setRelease(null)}>{t('sharedWorkbench.cancel', 'Cancel')}</button>
                    </div>
                </div>
            )}
        </div>
    );
}
