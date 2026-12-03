import React, { useCallback, useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { ArrowLeft, ArrowRight, Loader2, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import HelpButton from '../components/help/HelpButton';
import { useLabReadiness } from '../components/setup/useLabReadiness';
import { WIZARD_STEPS, stepState, waitsOnOthers } from '../components/setup/wizardSteps';
import { markSetupLater, NO_LAB } from '../components/setup/setupLater';
import FirstLab from '../components/setup/FirstLab';

// Minutes each step usually takes, for the "about N minutes left" line.
const MINUTES = { welcome: 1, version: 1, lab: 3, rules: 3, tests: 5, packages: 2, qc: 3, instruments: 5, referenceSoils: 5, team: 5, connections: 1, tryIt: 3, ready: 1 };

// The word shown next to each step in the list of all steps.
const STATE_WORDS = { ok: 'Done', block: 'To do', later: 'Can wait', open: 'Not answered yet' };
const STATE_TONE = { ok: 'text-emerald-700', block: 'text-red-700', later: 'text-amber-700', open: 'text-sf-muted' };

export default function SetupWizard() {
    const { user, logout } = useAuth();
    const { t } = useLanguage();
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    // Setup changes how a lab works, so it is for the lab's own manager and for a
    // platform administrator. Anyone else who can look gets the read-only check page.
    const ownLabId = user?.labId || null;
    const canRun = user?.role === 'SUPER_ADMIN' || (user?.role === 'LAB_MANAGER' && Boolean(ownLabId));
    const needsPicker = !ownLabId;
    const [labs, setLabs] = useState(null);
    const loadLabs = useCallback(() => axios.get('/api/labs')
        .then(res => setLabs(Array.isArray(res.data) ? res.data : [])).catch(() => setLabs([])), []);
    useEffect(() => { if (needsPicker && canRun) loadLabs(); }, [needsPicker, canRun, loadLabs]);
    // A person who belongs to a lab sets up that lab, whatever the address says.
    // A platform administrator names the lab. With several labs nothing is picked for them.
    const requestedLabId = params.get('labId');
    const chosenLab = needsPicker && labs && params.get('pick') !== '1'
        ? labs.find(lab => lab.id === requestedLabId) || (labs.length === 1 ? labs[0] : null) : null;
    const labId = ownLabId || chosenLab?.id || null;
    // Set for a platform administrator working on a lab they do not belong to, so every save names that lab.
    const actingLabId = ownLabId ? null : labId;
    const readiness = useLabReadiness(labId);

    const keys = WIZARD_STEPS.map(step => step.key);
    const requested = keys.indexOf(params.get('step'));
    const index = requested >= 0 ? requested : 0;
    const step = WIZARD_STEPS[index];

    // Something typed on this page that is not saved yet. Leaving asks first.
    const [dirty, setDirty] = useState(false);
    const [pending, setPending] = useState(null);
    const [opening, setOpening] = useState(false), [openFailed, setOpenFailed] = useState('');
    const onDirty = useCallback(value => setDirty(Boolean(value)), []);
    useEffect(() => { setDirty(false); setPending(null); }, [step.key]);
    useEffect(() => {
        if (!dirty) return undefined;
        const warn = event => { event.preventDefault(); event.returnValue = ''; };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    const move = next => {
        const nextParams = { step: keys[Math.max(0, Math.min(keys.length - 1, next))] };
        if (actingLabId) nextParams.labId = actingLabId;
        setParams(nextParams);
        if (typeof window !== 'undefined') window.scrollTo?.(0, 0);
    };
    const leave = () => { markSetupLater(user?.labId || labId || NO_LAB); navigate('/'); };
    const run = action => (action.to === 'leave' ? leave() : move(action.to));
    const guarded = (action, force = false) => {
        if (dirty && !force) { setPending(action); return; }
        run(action);
    };
    const go = (next, options) => guarded({ to: next }, options?.saved);
    const goToStep = key => { const at = keys.indexOf(key); if (at >= 0) go(at); };
    const later = () => guarded({ to: 'leave' });

    const stateOf = item => (readiness.data ? stepState(item, readiness.data) : null);
    const status = stateOf(step);
    const minutesLeft = WIZARD_STEPS.reduce((sum, item, i) => {
        const state = stateOf(item);
        const counts = i >= index ? state !== 'ok' : state === 'block';
        return counts ? sum + (MINUTES[item.key] || 1) : sum;
    }, 0);
    const StepBody = step.Component;
    const blockers = (readiness.data?.steps || []).flatMap(item => item.checks).filter(row => row.status === 'block');
    const onlySwitchOnLeft = blockers.length > 0 && blockers.every(row => row.code === 'LAB_SWITCHED_ON');
    const last = index === keys.length - 1;
    const stepName = item => t(`setupWizard.steps.${item.key}.short`, item.short);

    const openLab = async () => {
        setOpening(true); setOpenFailed('');
        try {
            // The first press opens the lab and shows the finish page; after that the button leaves setup.
            if (readiness.data?.opened) { navigate('/'); return; }
            await axios.post(`/api/labs/${encodeURIComponent(labId)}/setup/answers`, { opened: true });
            await readiness.reload();
            if (typeof window !== 'undefined') window.scrollTo?.(0, 0);
        } catch (err) {
            setOpenFailed(err?.response?.data?.error || t('setupWizard.saveFailed', 'That did not save. Please check and try again.'));
            readiness.reload();
        } finally { setOpening(false); }
    };

    const topBar = (
        <header className="border-b border-sf-divider bg-white dark:bg-transparent">
            <div className="max-w-3xl mx-auto flex items-center justify-between gap-3 px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                    <img src="/assets/img/logo-light.png" alt="SoilFER LIMS" className="h-8 w-auto dark:hidden" />
                    <img src="/assets/img/logo-dark.png" alt="SoilFER LIMS" className="h-8 w-auto hidden dark:block" />
                    <span className="text-sm text-sf-muted truncate">{actingLabId && chosenLab
                        ? t('setupWizard.settingUpLab', { name: chosenLab.name }, 'Setting up {name}')
                        : t('setupWizard.settingUp', 'Setting up your lab')}</span>
                    {actingLabId && labs?.length > 1 && (
                        <button type="button" onClick={() => setParams({ pick: '1' })} className="text-sm text-blue-700 font-semibold hover:underline shrink-0">
                            {t('setupWizard.changeLab', 'Change laboratory')}
                        </button>
                    )}
                </div>
                <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                    <HelpButton />
                    <button type="button" onClick={logout} className="inline-flex items-center gap-1.5 text-sm text-sf-muted hover:underline">
                        <LogOut size={15} aria-hidden="true" />{t('setupWizard.signOut', 'Sign out')}
                    </button>
                </div>
            </div>
        </header>
    );

    if (!canRun) return <Navigate to={requestedLabId ? `/setup?labId=${encodeURIComponent(requestedLabId)}` : '/setup'} replace />;

    // No laboratory to work on yet: a new network has none, and an administrator of several must choose.
    if (!labId) {
        return (
            <div className="min-h-screen bg-sf-canvas">
                {topBar}
                <div className="max-w-3xl mx-auto px-4 py-6 sm:py-8">
                    {labs === null
                        ? <p role="status" className="flex items-center gap-2 text-sf-muted"><Loader2 size={18} className="animate-spin" />{t('setupReadiness.loading', 'Checking your setup…')}</p>
                        : <FirstLab labs={labs} t={t} onLater={leave}
                            onChosen={id => setParams({ labId: id })}
                            onCreated={async (id, stepKey) => { await loadLabs(); setParams({ labId: id, step: stepKey }); }} />}
                </div>
            </div>
        );
    }

    // A step that is done offers Next. A step that is not done only offers to skip it,
    // and says what skipping means. Steps with their own main button show no Next here.
    // A step that only waits on other people (invited, not signed in yet) is done
    // as far as the manager is concerned, so it offers Next too.
    const waiting = Boolean(readiness.data) && waitsOnOthers(step, readiness.data);
    const notDone = status !== 'ok' && Boolean(step.readinessKey) && !(step.answerIsEnough && status) && !waiting;
    const showSkip = !last && notDone;
    const showNext = !last && !notDone && !step.ownsNext;

    return (
        <div className="min-h-screen bg-sf-canvas">
        {topBar}
        <div className="max-w-3xl mx-auto space-y-6 px-4 py-6 sm:py-8">
            <div className="space-y-2">
                <div className="flex items-center justify-between gap-3 text-sm text-sf-muted">
                    <span>
                        {t('setupWizard.progress', { current: index + 1, total: keys.length }, 'Step {current} of {total}')}
                        <span className="font-semibold text-sf-text"> · {stepName(step)}</span>
                    </span>
                    <span className="shrink-0">{last || minutesLeft < 1 ? '' : t('setupWizard.minutesLeft', { minutes: minutesLeft }, 'About {minutes} minutes left')}</span>
                </div>
                <div className="h-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden" role="progressbar"
                    aria-valuemin={1} aria-valuemax={keys.length} aria-valuenow={index + 1}>
                    <div className="h-full bg-emerald-600 transition-all" style={{ width: `${((index + 1) / keys.length) * 100}%` }} />
                </div>
                <details className="text-sm" data-testid="wizard-all-steps">
                    <summary className="cursor-pointer text-sf-muted hover:underline w-fit">{t('setupWizard.seeAllSteps', 'See all steps')}</summary>
                    <ol className="mt-2 border border-sf-divider rounded-lg bg-white dark:bg-transparent divide-y divide-sf-divider" aria-label={t('setupWizard.allSteps', 'All steps')}>
                        {WIZARD_STEPS.map((item, i) => {
                            const state = item.readinessKey ? (stateOf(item) || 'open') : null;
                            return (
                                <li key={item.key}>
                                    <button type="button" onClick={() => go(i)} aria-current={i === index ? 'step' : undefined}
                                        className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-left hover:bg-gray-50 dark:hover:bg-white/5 ${i === index ? 'font-semibold' : ''}`}>
                                        <span>{i + 1}. {stepName(item)}</span>
                                        {state && readiness.data && <span className={`text-xs shrink-0 ${STATE_TONE[state]}`}>{t(`setupWizard.state.${state}`, STATE_WORDS[state])}</span>}
                                    </button>
                                </li>
                            );
                        })}
                    </ol>
                </details>
            </div>

            <section className="border border-sf-divider rounded-xl p-5 sm:p-7 bg-white dark:bg-transparent space-y-5" aria-labelledby="wizard-question">
                <header className="space-y-1.5">
                    <h1 id="wizard-question" className="text-2xl font-bold text-sf-text">{t(`setupWizard.steps.${step.key}.question`, step.question)}</h1>
                    <p className="text-sm text-sf-muted">{t(`setupWizard.steps.${step.key}.why`, step.why)}</p>
                    {status === 'ok' && step.readinessKey && (
                        <p className="text-sm font-semibold text-emerald-700">{t('setupWizard.stepDone', 'This step is done. You can change it or go on.')}</p>
                    )}
                </header>

                {readiness.loading && !readiness.data && (
                    <p role="status" className="flex items-center gap-2 text-sf-muted">
                        <Loader2 size={18} className="animate-spin" />{t('setupReadiness.loading', 'Checking your setup…')}
                    </p>
                )}
                {readiness.error && <p role="alert" className="text-red-700">{t('setupReadiness.error', "We couldn't check your setup. Please try again.")}</p>}
                {readiness.data && (
                    <StepBody key={step.key} labId={labId} actingLabId={actingLabId} readiness={readiness.data} reload={readiness.reload} t={t}
                        onNext={options => go(index + 1, options)} onDirty={onDirty} goToStep={goToStep} />
                )}
            </section>

            {pending && (
                <div role="alertdialog" aria-labelledby="wizard-unsaved" className="border border-amber-300 bg-amber-50 text-amber-900 rounded-lg p-4 space-y-3">
                    <p id="wizard-unsaved" className="font-semibold">{t('setupWizard.unsaved.title', 'What you typed on this page is not saved yet.')}</p>
                    <div className="flex flex-wrap items-center gap-3">
                        <button type="button" autoFocus onClick={() => setPending(null)}
                            className="rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold">
                            {t('setupWizard.unsaved.stay', 'Stay and save it')}
                        </button>
                        <button type="button" onClick={() => { const action = pending; setPending(null); setDirty(false); run(action); }} className="text-sm hover:underline">
                            {t('setupWizard.unsaved.leave', 'Leave without saving')}
                        </button>
                    </div>
                </div>
            )}

            <nav className="flex items-center justify-between gap-3" aria-label={t('setupWizard.navigation', 'Wizard navigation')}>
                {index > 0 ? (
                    <button type="button" onClick={() => go(index - 1)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-sf-text hover:underline">
                        <ArrowLeft size={16} aria-hidden="true" />{t('setupWizard.back', 'Back')}
                    </button>
                ) : <button type="button" onClick={later} className="text-sm text-sf-muted hover:underline">{t('setupWizard.later', "I'll do this later")}</button>}
                {showSkip && (
                    <button type="button" onClick={() => go(index + 1)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-sf-divider bg-white dark:bg-transparent px-4 py-2 text-sm font-semibold hover:bg-gray-50 dark:hover:bg-white/5">
                        {t('setupWizard.skip', 'Skip for now')}<ArrowRight size={16} aria-hidden="true" />
                    </button>
                )}
                {showNext && (
                    <button type="button" onClick={() => go(index + 1)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold">
                        {t('setupWizard.next', 'Next')}<ArrowRight size={16} aria-hidden="true" />
                    </button>
                )}
                {last && (
                    <button type="button" onClick={openLab} disabled={!readiness.data?.ready || opening}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed">
                        {readiness.data?.opened ? t('setupWizard.toDashboard', 'Go to the dashboard') : t('setupWizard.openLab', 'Open the lab')}<ArrowRight size={16} aria-hidden="true" />
                    </button>
                )}
            </nav>
            {showSkip && status === 'block' && step.skipNote && (
                <p className="text-sm text-sf-muted text-right" data-testid="wizard-skip-note">
                    {t('setupWizard.skipMeans', 'If you skip:')} {t(`setupWizard.steps.${step.key}.skipNote`, step.skipNote)}
                </p>
            )}
            {openFailed && <p role="alert" className="text-sm text-red-700 text-right">{openFailed}</p>}
            {last && readiness.data && !readiness.data.ready && (
                <p className="text-sm text-sf-muted text-right">{onlySwitchOnLeft
                    ? t('setupWizard.openLabWhenOn', 'This button works once a network administrator switches the laboratory back on.')
                    : t('setupWizard.openLabWhen', 'This button works once nothing is left in the first list above.')}</p>
            )}
            {index > 0 && (
                <p className="text-center">
                    <button type="button" onClick={later} className="text-xs text-sf-muted hover:underline">{t('setupWizard.leave', 'Leave setup and go to the dashboard')}</button>
                </p>
            )}
        </div>
        </div>
    );
}
