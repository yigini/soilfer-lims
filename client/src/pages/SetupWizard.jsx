import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { ArrowLeft, ArrowRight, Loader2, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import HelpButton from '../components/help/HelpButton';
import { useLabReadiness } from '../components/setup/useLabReadiness';
import { WIZARD_STEPS, stepState } from '../components/setup/wizardSteps';
import { markSetupLater } from '../components/setup/setupLater';

// Minutes each step usually takes, for the "about N minutes left" line.
const MINUTES = { welcome: 1, lab: 3, rules: 3, tests: 5, qc: 3, instruments: 5, referenceSoils: 5, team: 5, connections: 1, tryIt: 3, ready: 1 };

export default function SetupWizard() {
    const { user, logout } = useAuth();
    const { t } = useLanguage();
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const [labs, setLabs] = useState([]);
    const needsPicker = !user?.labId;
    useEffect(() => {
        if (!needsPicker) return undefined;
        let current = true;
        axios.get('/api/labs').then(res => { if (current) setLabs(Array.isArray(res.data) ? res.data : []); }).catch(() => {});
        return () => { current = false; };
    }, [needsPicker]);
    const labId = params.get('labId') || user?.labId || labs[0]?.id || null;
    const readiness = useLabReadiness(labId);

    const keys = WIZARD_STEPS.map(step => step.key);
    const requested = keys.indexOf(params.get('step'));
    const index = requested >= 0 ? requested : 0;
    const step = WIZARD_STEPS[index];
    const go = next => {
        const nextParams = { step: keys[Math.max(0, Math.min(keys.length - 1, next))] };
        if (params.get('labId')) nextParams.labId = params.get('labId');
        setParams(nextParams);
        if (typeof window !== 'undefined') window.scrollTo?.(0, 0);
    };
    const minutesLeft = useMemo(() => keys.slice(index).reduce((sum, key) => sum + (MINUTES[key] || 1), 0), [index, keys]);
    const status = readiness.data ? stepState(step, readiness.data) : null;
    const StepBody = step.Component;
    const last = index === keys.length - 1;

    const later = () => { markSetupLater(user?.labId || labId); navigate('/'); };
    const topBar = (
        <header className="border-b border-sf-divider bg-white dark:bg-transparent">
            <div className="max-w-3xl mx-auto flex items-center justify-between gap-3 px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                    <img src="/assets/img/logo-light.png" alt="SoilFER LIMS" className="h-8 w-auto dark:hidden" />
                    <img src="/assets/img/logo-dark.png" alt="SoilFER LIMS" className="h-8 w-auto hidden dark:block" />
                    <span className="text-sm text-sf-muted truncate">{t('setupWizard.settingUp', 'Setting up your lab')}</span>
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

    if (!labId) {
        return <div className="min-h-screen bg-sf-canvas">{topBar}<p className="max-w-3xl mx-auto px-4 py-8">{t('setupReadiness.noLab', 'There is no laboratory to check yet.')}</p></div>;
    }

    return (
        <div className="min-h-screen bg-sf-canvas">
        {topBar}
        <div className="max-w-3xl mx-auto space-y-6 px-4 py-6 sm:py-8">
            <div className="space-y-2">
                <div className="flex items-center justify-between text-sm text-sf-muted">
                    <span>{t('setupWizard.progress', { current: index + 1, total: keys.length }, 'Step {current} of {total}')}</span>
                    <span>{last ? '' : t('setupWizard.minutesLeft', { minutes: minutesLeft }, 'About {minutes} minutes left')}</span>
                </div>
                <div className="h-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden" role="progressbar"
                    aria-valuemin={1} aria-valuemax={keys.length} aria-valuenow={index + 1}>
                    <div className="h-full bg-emerald-600 transition-all" style={{ width: `${((index + 1) / keys.length) * 100}%` }} />
                </div>
                <ol className="hidden md:flex flex-wrap gap-1.5 pt-1" aria-label={t('setupWizard.allSteps', 'All steps')}>
                    {WIZARD_STEPS.map((item, i) => {
                        const state = readiness.data ? stepState(item, readiness.data) : null;
                        const tone = i === index ? 'bg-emerald-700 text-white'
                            : state === 'block' ? 'bg-amber-100 text-amber-900' : state === 'ok' ? 'bg-emerald-100 text-emerald-900' : 'bg-gray-100 text-gray-700';
                        return (
                            <li key={item.key}>
                                <button type="button" onClick={() => go(i)} aria-current={i === index ? 'step' : undefined}
                                    className={`text-xs rounded-full px-2.5 py-1 ${tone}`}>
                                    {i + 1}. {t(`setupWizard.steps.${item.key}.short`, item.short)}
                                </button>
                            </li>
                        );
                    })}
                </ol>
            </div>

            <section className="border border-sf-divider rounded-xl p-5 sm:p-7 bg-white dark:bg-transparent space-y-5" aria-labelledby="wizard-question">
                <header className="space-y-1.5">
                    <h1 id="wizard-question" className="text-2xl font-bold text-sf-text">{t(`setupWizard.steps.${step.key}.question`, step.question)}</h1>
                    <p className="text-sm text-sf-muted">{t(`setupWizard.steps.${step.key}.why`, step.why)}</p>
                    {status === 'ok' && step.key !== 'welcome' && step.key !== 'ready' && (
                        <p className="text-sm font-semibold text-emerald-700">{t('setupWizard.stepDone', 'This step is done. You can change it or go on.')}</p>
                    )}
                </header>

                {readiness.loading && !readiness.data && (
                    <p role="status" className="flex items-center gap-2 text-sf-muted">
                        <Loader2 size={18} className="animate-spin" />{t('setupReadiness.loading', 'Checking your setup…')}
                    </p>
                )}
                {readiness.error && <p role="alert" className="text-red-700">{t('setupReadiness.error', "We couldn't check your setup. Please try again.")}</p>}
                {readiness.data && <StepBody labId={labId} readiness={readiness.data} reload={readiness.reload} t={t} onNext={() => go(index + 1)} />}
            </section>

            <nav className="flex items-center justify-between gap-3" aria-label={t('setupWizard.navigation', 'Wizard navigation')}>
                {index > 0 ? (
                    <button type="button" onClick={() => go(index - 1)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-sf-text hover:underline">
                        <ArrowLeft size={16} aria-hidden="true" />{t('setupWizard.back', 'Back')}
                    </button>
                ) : <button type="button" onClick={later} className="text-sm text-sf-muted hover:underline">{t('setupWizard.later', "I'll do this later")}</button>}
                {!last && (
                    <div className="flex items-center gap-3">
                        {status === 'block' && step.skippable !== false && (
                            <button type="button" onClick={() => go(index + 1)} className="text-sm text-sf-muted hover:underline">
                                {t('setupWizard.skip', 'Skip for now')}
                            </button>
                        )}
                        <button type="button" onClick={() => go(index + 1)}
                            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold">
                            {t('setupWizard.next', 'Next')}<ArrowRight size={16} aria-hidden="true" />
                        </button>
                    </div>
                )}
                {last && (
                    <button type="button" onClick={() => navigate('/')} disabled={!readiness.data?.ready}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed">
                        {t('setupWizard.openLab', 'Open the lab')}<ArrowRight size={16} aria-hidden="true" />
                    </button>
                )}
            </nav>
            {index > 0 && (
                <p className="text-center">
                    <button type="button" onClick={later} className="text-xs text-sf-muted hover:underline">{t('setupWizard.leave', 'Leave setup and go to the dashboard')}</button>
                </p>
            )}
        </div>
        </div>
    );
}
