import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { CheckCircle2, Circle, Clock, Loader2, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { checkText, fixHref, stepTitle } from '../components/setup/readinessText';
import { useLabReadiness, resultSentence } from '../components/setup/useLabReadiness';
import LabVersionChoice, { VERSION_REASON_SWITCH } from '../components/setup/LabVersion';

const STATUS_STYLE = {
    ok: { Icon: CheckCircle2, tone: 'text-emerald-600' },
    later: { Icon: Clock, tone: 'text-amber-600' },
    block: { Icon: Circle, tone: 'text-red-600' }
};

const RESULT_STYLE = {
    READY: 'border-emerald-300 bg-emerald-50 text-emerald-900',
    READY_WITH_LATER: 'border-emerald-300 bg-emerald-50 text-emerald-900',
    ALMOST: 'border-amber-300 bg-amber-50 text-amber-900'
};

function CheckRow({ row, t }) {
    const { Icon, tone } = STATUS_STYLE[row.status] || STATUS_STYLE.block;
    const href = row.status !== 'ok' ? fixHref(row.fix) : null;
    return (
        <li className="flex items-start gap-3 py-2.5">
            <Icon size={20} className={`${tone} shrink-0 mt-0.5`} aria-hidden="true" />
            <div className="flex-1 min-w-0">
                <p className="text-sm text-sf-text">{checkText(t, row)}</p>
                {row.status !== 'ok' && (
                    <p className={`text-xs mt-0.5 ${tone}`}>
                        {row.status === 'block' ? t('setupReadiness.status.block', 'To do before the first real sample')
                            : t('setupReadiness.status.later', 'Can wait until later')}
                    </p>
                )}
            </div>
            {href && (
                <Link to={href} className="shrink-0 text-sm font-semibold text-blue-700 hover:underline">
                    {t('setupReadiness.fix', 'Fix this')}
                </Link>
            )}
        </li>
    );
}

export default function SetupReadiness() {
    const { user } = useAuth();
    const { t } = useLanguage();
    const [params, setParams] = useSearchParams();
    const [labs, setLabs] = useState([]);
    const needsPicker = !user?.labId;
    useEffect(() => {
        if (!needsPicker) return undefined;
        let current = true;
        axios.get('/api/labs').then(res => { if (current) setLabs(Array.isArray(res.data) ? res.data : []); }).catch(() => {});
        return () => { current = false; };
    }, [needsPicker]);
    // A person who belongs to a lab always sees their own lab here.
    const labId = user?.labId || params.get('labId') || labs[0]?.id || null;
    // The step-by-step setup is for the lab's own manager and a platform administrator.
    const canRunWizard = user?.role === 'SUPER_ADMIN' || (user?.role === 'LAB_MANAGER' && Boolean(user?.labId));
    const { data, loading, error, reload } = useLabReadiness(labId);

    return (
        <div className="max-w-3xl mx-auto space-y-6">
            <header className="space-y-1">
                <h1 className="text-2xl font-bold text-sf-text">{t('setupReadiness.title', 'Is your lab ready?')}</h1>
                <p className="text-sm text-sf-muted">
                    {t('setupReadiness.subtitle', 'We check your setup against what a real sample needs, from reception to a signed certificate.')}
                </p>
                {canRunWizard && (
                    <Link to={labId && needsPicker ? `/setup/wizard?labId=${encodeURIComponent(labId)}` : '/setup/wizard'}
                        className="inline-flex mt-2 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold">
                        {t('setupReadiness.openWizard', 'Set up step by step')}
                    </Link>
                )}
            </header>

            {needsPicker && labs.length > 1 && (
                <label className="block text-sm">
                    {t('setupReadiness.laboratory', 'Laboratory')}
                    <select className="border rounded p-2 ml-3" value={labId || ''} onChange={e => setParams({ labId: e.target.value })}>
                        {labs.map(lab => <option key={lab.id} value={lab.id}>{lab.name}</option>)}
                    </select>
                </label>
            )}

            {!labId && <p>{t('setupReadiness.noLab', 'There is no laboratory to check yet.')}</p>}
            {loading && !data && (
                <p role="status" className="flex items-center gap-2 text-sf-muted">
                    <Loader2 size={18} className="animate-spin" />{t('setupReadiness.loading', 'Checking your setup…')}
                </p>
            )}
            {error && <p role="alert" className="text-red-700">{t('setupReadiness.error', "We couldn't check your setup. Please try again.")}</p>}

            {data && (
                <>
                    <div role="status" className={`border rounded-lg p-4 flex items-center justify-between gap-4 ${RESULT_STYLE[data.result]}`}>
                        <p className="font-semibold">{resultSentence(t, data)}</p>
                        <button type="button" onClick={reload} disabled={loading}
                            className="shrink-0 inline-flex items-center gap-1.5 text-sm font-semibold hover:underline disabled:opacity-60">
                            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
                            {t('setupReadiness.checkAgain', 'Check again')}
                        </button>
                    </div>
                    {canRunWizard && data.mode && (
                        <section className="border border-sf-divider rounded-lg p-4 bg-white dark:bg-transparent space-y-3" aria-labelledby="lab-version-title" data-testid="lab-version-card">
                            <header className="space-y-1">
                                <h2 id="lab-version-title" className="font-semibold text-sf-text">{t('labVersion.title', 'Which version does your lab use?')}</h2>
                                <p className="text-sm text-sf-muted">{data.mode === 'SIMPLE'
                                    ? t('labVersion.nowSimple', 'Your lab uses the simple version. Switch to the full version when you need more.')
                                    : t('labVersion.nowAdvanced', 'Your lab uses the full version. The simple version shows a shorter menu.')}</p>
                            </header>
                            <LabVersionChoice labId={labId} mode={data.mode} t={t} reason={VERSION_REASON_SWITCH} onChanged={reload} />
                        </section>
                    )}
                    <ol className="space-y-4">
                        {data.steps.filter(step => step.checks.length).map((step, index) => {
                            const { Icon, tone } = STATUS_STYLE[step.status] || STATUS_STYLE.block;
                            return (
                                <li key={step.key} className="border border-sf-divider rounded-lg p-4 bg-white dark:bg-transparent">
                                    <h2 className="flex items-center gap-2 font-semibold text-sf-text">
                                        <Icon size={20} className={tone} aria-hidden="true" />
                                        <span>{index + 1}. {stepTitle(t, step.key)}</span>
                                    </h2>
                                    <ul className="mt-1 divide-y divide-sf-divider">
                                        {step.checks.map(row => <CheckRow key={`${row.code}-${row.params?.analysisCode || row.params?.name || ''}`} row={row} t={t} />)}
                                    </ul>
                                </li>
                            );
                        })}
                    </ol>
                </>
            )}
        </div>
    );
}
