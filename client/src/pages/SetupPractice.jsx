import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import numberParse from '@lims/number-parse';
import { ArrowLeft, ArrowRight, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';

// The guided practice sample. One pretend sample walks from reception to a certificate,
// using this lab's own analyses, sample code, quality control numbers and duplicate limit.
// Nothing on this page is saved: it reads the lab's setup and asks the server to check
// two typed readings with the lab's real duplicate rule, and that is all.
const STAGES = ['receive', 'label', 'batch', 'results', 'review', 'certificate'];
const STAGE_NAMES = { receive: 'Receive', label: 'Label', batch: 'Batch', results: 'Results', review: 'Check and sign', certificate: 'Certificate' };

const primaryButton = 'inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold disabled:opacity-50';
const secondaryButton = 'inline-flex items-center gap-1.5 rounded-md border border-sf-divider px-3 py-2 text-sm font-semibold hover:bg-gray-50 dark:hover:bg-white/5';
const inputClass = 'w-full border border-sf-divider rounded-md px-3 py-2 text-sm bg-white dark:bg-transparent';

function RealWork({ children, t }) {
    return (
        <p className="rounded-lg border border-sf-divider bg-gray-50 dark:bg-white/5 p-3 text-sm">
            <span className="font-semibold">{t('setupPractice.realWork', 'In real work:')}</span> {children}
        </p>
    );
}

function Receive({ kit, t }) {
    return (
        <div className="space-y-4 text-sm">
            <p>{t('setupPractice.receive.body', 'A farmer brings one bag of soil to your lab and asks for these analyses:')}</p>
            <ul className="list-disc pl-5 space-y-1">
                {kit.analyses.map(row => <li key={row.code}>{row.name}{row.unit ? ` (${row.unit})` : ''}</li>)}
            </ul>
            <p>{t('setupPractice.receive.code', 'When the sample is received, the system gives it its own code. For this practice sample it would be:')}</p>
            {kit.sampleCode && <p><code className="rounded-md border border-sf-divider bg-gray-50 dark:bg-white/5 px-3 py-1.5 font-mono text-base">{kit.sampleCode}</code></p>}
            <RealWork t={t}>{t('setupPractice.receive.real', 'the person at reception opens Sample Reception, fills in who brought the sample and ticks the analyses.')}</RealWork>
        </div>
    );
}

function Label({ kit, t }) {
    return (
        <div className="space-y-4 text-sm">
            <p>{kit.labelPrinter === 'NONE'
                ? t('setupPractice.label.byHand', 'Your lab does not print labels, so someone writes the sample code on the bag by hand. From now on, the code is how everyone finds this sample.')
                : t('setupPractice.label.print', 'The system prints a label with the sample code. Stick it on the bag. From now on, scanning the label is how everyone finds this sample.')}</p>
            <div className="inline-block rounded-lg border-2 border-dashed border-sf-divider p-4 text-center" data-testid="practice-label">
                <p className="text-xs uppercase tracking-wide text-sf-muted">{kit.lab.name}</p>
                <p className="font-mono text-lg font-bold">{kit.sampleCode}</p>
                <p className="text-xs text-sf-muted">{t('setupPractice.practiceOnly', 'Practice only')}</p>
            </div>
            <RealWork t={t}>{t('setupPractice.label.real', 'the code is given at reception, and it stays with the sample on every screen and on the certificate.')}</RealWork>
        </div>
    );
}

// The rows of the practice batch, built from the lab's own quality control numbers.
function batchRows(kit, t) {
    const { batch } = kit, rows = [];
    for (let i = 0; i < (batch.blanks || 0); i += 1) rows.push(['blank', t('setupPractice.batch.blank', 'Blank')]);
    rows.push(['sample', t('setupPractice.batch.sample', { code: kit.sampleCode || '' }, 'Your practice sample {code}')]);
    if (batch.duplicateEvery > 0) rows.push(['duplicate', t('setupPractice.batch.duplicate', 'Duplicate of the practice sample')]);
    for (let i = 0; i < (batch.controlSamples || 0); i += 1) rows.push(['control', t('setupPractice.batch.control', 'Control sample')]);
    if (batch.crmEvery > 0) rows.push(['crm', t('setupPractice.batch.crm', 'Certified reference material (CRM)')]);
    return rows;
}

function Batch({ kit, t }) {
    const rows = batchRows(kit, t);
    return (
        <div className="space-y-4 text-sm">
            <p>{t('setupPractice.batch.body', 'Samples are measured together in a batch. With the quality control numbers you chose, a batch with this one sample would hold:')}</p>
            <ol className="rounded-lg border border-sf-divider divide-y divide-sf-divider" data-testid="practice-batch">
                {rows.map(([kind, label], i) => (
                    <li key={`${kind}-${i}`} className="flex items-center gap-3 px-3 py-2">
                        <span className="w-6 text-sf-muted">{i + 1}</span><span className={kind === 'sample' ? 'font-semibold' : ''}>{label}</span>
                    </li>
                ))}
            </ol>
            {rows.length === 1 && <p className="text-sf-muted">{t('setupPractice.batch.noQc', 'Your lab asks for no quality control samples in a batch.')}</p>}
            {kit.batch.maxBatchSize ? <p className="text-sf-muted">{t('setupPractice.batch.max', { count: kit.batch.maxBatchSize }, 'A real batch can hold up to {count} samples.')}</p> : null}
            <RealWork t={t}>{t('setupPractice.batch.real', 'the system lays out the batch from these numbers, so nobody has to remember them.')}</RealWork>
        </div>
    );
}

const number = (value, kit) => (value === null || value === undefined ? '' : String(value).replace('.', kit.decimalSeparator || '.'));

function outcomeText(result, kit, t) {
    const max = number(result.criterion === 'RPD' ? result.maxRpd : result.absMax, kit);
    if (result.criterion === 'RPD') return t('setupPractice.results.rpd', { value: number(result.rpd, kit), max }, 'The two readings differ by {value}%. Your lab allows up to {max}%.');
    if (['ABS_DIFF', 'ABSOLUTE_DIFFERENCE'].includes(result.criterion)) {
        return t('setupPractice.results.abs', { value: number(Number(Number(result.absoluteDifference).toFixed(4)), kit), max }, 'The two readings differ by {value}. Your lab allows up to {max}.');
    }
    if (result.criterion === 'CENSORED_PAIR') return t('setupPractice.results.censoredPair', 'Both readings are below what the method can measure, so there is no difference to check.');
    if (result.criterion === 'NOT_A_NUMBER') return t('setupPractice.results.notNumber', 'One of the readings is not a number. Type two numbers.');
    return t('setupPractice.results.cannotCompare', 'These two readings cannot be compared. Try two numbers above zero.');
}

function consequenceText(result, t) {
    if (result.status === 'PASS') return t('setupPractice.results.pass', 'The duplicate passes. The batch can go on to be checked and signed.');
    if (result.status !== 'FAIL' || result.criterion === 'NOT_A_NUMBER') return '';
    if (result.qcMode === 'REQUIRED_BLOCKING') return t('setupPractice.results.failBlock', 'The duplicate fails. In real work the batch would stop here until someone decides what to do.');
    if (result.qcMode === 'REQUIRED_WARN') return t('setupPractice.results.failWarn', 'The duplicate fails. In real work you would see a warning and could carry on.');
    if (result.qcMode === 'OFF') return t('setupPractice.results.failOff', 'The duplicate fails, but quality control checking is switched off in your lab, so nothing would happen.');
    return t('setupPractice.results.failAdvice', 'The duplicate fails. In real work this would be recorded as advice and would not stop you.');
}

// The check endpoint owns the verdict and the active QC mode. A previous
// verdict never applies to edited readings, a different analysis or a failed request.
function canContinue(result) {
    if (!result) return false;
    if (result.status === 'PASS' || result.status === 'NONE') return true;
    return result.status === 'FAIL' && result.criterion !== 'NOT_A_NUMBER'
        && ['REQUIRED_WARN', 'ADVISORY', 'OFF'].includes(result.qcMode);
}

function Results({ kit, labId, state, setState, t }) {
    const analysis = kit.analyses.find(row => row.code === state.analysisCode) || kit.analyses[0];
    const withDuplicate = kit.batch.duplicateEvery > 0;
    const [busy, setBusy] = useState(false), [failed, setFailed] = useState('');
    const change = patch => {
        setFailed('');
        setState({ ...state, ...patch, result: null });
    };
    const check = async event => {
        event.preventDefault();
        if (!withDuplicate) {
            if (!numberParse.parseNumber(state.first, kit.numberFormat).valid) {
                setFailed(t('setupPractice.results.invalidSingle', 'Enter a number for the sample.'));
                return;
            }
            setState({ ...state, result: { status: 'NONE' } });
            return;
        }
        const pending = { ...state, result: null };
        setState(pending);
        setFailed('');
        setBusy(true);
        try {
            const res = await axios.post(`/api/labs/${encodeURIComponent(labId)}/setup/practice/check`, { analysisCode: analysis.code, first: state.first, second: state.second });
            // The learner may have gone back and entered another pair while waiting.
            setState(current => current === pending ? { ...current, analysisCode: analysis.code, result: res.data } : current);
        } catch {
            setFailed(t('setupPractice.results.error', "We couldn't check these readings. Please try again."));
        } finally { setBusy(false); }
    };
    const result = state.result;
    const tone = result?.status === 'PASS' ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900';
    return (
        <form className="space-y-4 text-sm" onSubmit={check}>
            <p>{withDuplicate
                ? t('setupPractice.results.body', 'A technician measures the sample and its duplicate and types both readings. Type any two readings here. The system checks them with the limit your lab uses.')
                : t('setupPractice.results.bodySingle', 'A technician measures the sample and types the reading. Your lab asks for no duplicates, so there is nothing to compare.')}</p>
            {kit.analyses.length > 1 && (
                <label className="block space-y-1">
                    <span className="block font-semibold">{t('setupPractice.results.analysis', 'Analysis')}</span>
                    <select className={inputClass} disabled={busy} value={analysis.code} onChange={e => change({ analysisCode: e.target.value })}>
                        {kit.analyses.map(row => <option key={row.code} value={row.code}>{row.name}</option>)}
                    </select>
                </label>
            )}
            {analysis.method && <p className="text-xs text-sf-muted">{t('setupPractice.results.method', { method: analysis.method.name }, 'Method your lab chose: {method}')}</p>}
            <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1">
                    <span className="block font-semibold">{t('setupPractice.results.first', 'Reading of the sample')}{analysis.unit ? ` (${analysis.unit})` : ''}</span>
                    <input className={inputClass} disabled={busy} inputMode="decimal" required maxLength={40} value={state.first} onChange={e => change({ first: e.target.value })} />
                </label>
                {withDuplicate && (
                    <label className="block space-y-1">
                        <span className="block font-semibold">{t('setupPractice.results.second', 'Reading of the duplicate')}{analysis.unit ? ` (${analysis.unit})` : ''}</span>
                        <input className={inputClass} disabled={busy} inputMode="decimal" required maxLength={40} value={state.second} onChange={e => change({ second: e.target.value })} />
                    </label>
                )}
            </div>
            <button type="submit" className={secondaryButton} disabled={busy}>
                {busy ? t('setupPractice.results.checking', 'Checking…') : withDuplicate ? t('setupPractice.results.check', 'Check these readings') : t('setupPractice.results.record', 'Use this reading')}
            </button>
            {failed && <p role="alert" className="text-red-700">{failed}</p>}
            {withDuplicate && !result && !busy && !failed && (
                <p className="text-xs text-sf-muted">{t('setupPractice.results.checkFirst', 'Check both readings to continue.')}</p>
            )}
            {result && result.status !== 'NONE' && (
                <div role="status" data-testid="practice-outcome" className={`rounded-lg border p-3 space-y-1 ${tone}`}>
                    <p className="font-semibold">{outcomeText(result, kit, t)}</p>
                    <p>{consequenceText(result, t)}</p>
                    <p className="text-xs">{!canContinue(result) && result.qcMode === 'REQUIRED_BLOCKING'
                        ? t('setupPractice.results.retry', 'Try another pair of practice readings and check again. The pair must pass before you can continue.')
                        : t('setupPractice.results.tryAgain', 'Change a reading and check again to see what happens. None of this is saved.')}</p>
                </div>
            )}
            <RealWork t={t}>{t('setupPractice.results.real', 'readings are typed at the bench or loaded from an instrument file, and the system checks every quality control sample the same way.')}</RealWork>
        </form>
    );
}

function Review({ kit, t }) {
    const { people } = kit;
    return (
        <div className="space-y-4 text-sm">
            <p>{t('setupPractice.review.body', 'Before a certificate goes out, someone who is allowed to sign looks at the results together with their quality control, and signs.')}</p>
            <ul className="list-disc pl-5 space-y-1">
                <li>{t('setupPractice.review.managers', { count: people.managers }, '{count, plural, one {1 person} other {# people}} in your lab can sign.')}</li>
                <li>{t('setupPractice.review.technicians', { count: people.technicians }, '{count, plural, one {1 technician} other {# technicians}} can enter results.')}</li>
                <li>{t('setupPractice.review.reception', { count: people.reception }, '{count, plural, one {1 person} other {# people}} at reception can receive samples.')}</li>
            </ul>
            <p className="text-sf-muted">{t('setupPractice.review.managerToo', 'A lab manager can also receive samples and enter results.')}</p>
            {kit.mode === 'SIMPLE' && <p className="font-semibold">{kit.auditorRequired
                ? t('setupWizard.team.auditorRequired', 'After the manager approves the sample, a separate auditor must give the OK before a report can be issued.')
                : t('auditorOk.stepOff', "Your lab works without the auditor's OK. The manager's approval is final, and each certificate says it was not audited.")}</p>}
            <RealWork t={t}>{t('setupPractice.review.real', 'the signer sees every result next to its quality control before signing.')}</RealWork>
        </div>
    );
}

function Certificate({ kit, state, t }) {
    const analysis = kit.analyses.find(row => row.code === state.analysisCode) || kit.analyses[0];
    const reading = state.result && state.result.value1 !== null && state.result.value1 !== undefined ? number(state.result.value1, kit) : state.first;
    return (
        <div className="space-y-4 text-sm">
            <p>{kit.auditorRequired
                ? t('setupPractice.certificate.audited', 'For this example, assume the manager approved the sample and the auditor gave the OK.')
                : t('setupPractice.certificate.body', 'Once the results are signed, the system makes the certificate. With your lab details it would look like this:')}</p>
            {kit.batch.duplicateEvery > 0 && <p className="text-sf-muted">{t('setupPractice.certificate.example', 'This example shows the first reading. In real work the reviewer selects the reported value under your lab’s rules.')}</p>}
            <div className="relative rounded-lg border border-sf-divider p-5 space-y-3 overflow-hidden" data-testid="practice-certificate">
                <p aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center text-4xl font-black uppercase tracking-widest text-gray-200 dark:text-white/10 -rotate-12">
                    {t('setupPractice.practiceOnly', 'Practice only')}
                </p>
                <div className="relative flex items-start justify-between gap-4">
                    <div>
                        <p className="text-lg font-bold">{kit.lab.name}</p>
                        <p className="text-xs text-sf-muted">{[kit.lab.address, kit.lab.city, kit.lab.phone, kit.lab.email].filter(Boolean).join(' · ')}</p>
                    </div>
                    {kit.lab.logoUrl && <img src={kit.lab.logoUrl} alt="" className="h-12 max-w-[10rem] object-contain" />}
                </div>
                <p className="relative font-semibold">{t('setupPractice.certificate.title', 'Certificate of analysis')}</p>
                <p className="relative">{t('setupPractice.certificate.sample', 'Sample')}: <span className="font-mono">{kit.sampleCode}</span></p>
                <table className="relative w-full text-left">
                    <thead><tr className="border-b border-sf-divider text-xs text-sf-muted">
                        <th className="py-1 font-normal">{t('setupPractice.results.analysis', 'Analysis')}</th>
                        <th className="py-1 font-normal">{t('setupPractice.certificate.result', 'Result')}</th>
                        <th className="py-1 font-normal">{t('setupPractice.certificate.method', 'Method')}</th>
                    </tr></thead>
                    <tbody><tr>
                        <td className="py-1">{analysis.name}</td>
                        <td className="py-1">{reading || '…'}{analysis.unit ? ` ${analysis.unit}` : ''}</td>
                        <td className="py-1">{analysis.method?.name || '…'}</td>
                    </tr></tbody>
                </table>
            </div>
            {!kit.lab.logoUrl && <p className="text-sf-muted">{t('setupPractice.certificate.noLogo', 'Your lab has no logo yet. You can add one on the first setup step.')}</p>}
            <RealWork t={t}>{t('setupPractice.certificate.real', 'the certificate is a PDF with its own number, all the results of the sample and the name of the person who signed.')}</RealWork>
        </div>
    );
}

const BODIES = { receive: Receive, label: Label, batch: Batch, results: Results, review: Review, certificate: Certificate };
const QUESTIONS = {
    receive: 'A sample arrives', label: 'The sample gets its label', batch: 'The sample joins a batch',
    results: 'The readings are typed and checked', review: 'Someone checks and signs', certificate: 'The certificate is made'
};

export default function SetupPractice() {
    const { user } = useAuth();
    const { t } = useLanguage();
    const [params] = useSearchParams();
    const labId = params.get('labId') || user?.labId || '';
    const [kit, setKit] = useState(null), [failed, setFailed] = useState(false), [index, setIndex] = useState(0), [finished, setFinished] = useState(false);
    const [state, setState] = useState({ analysisCode: '', first: '', second: '', result: null });
    useEffect(() => {
        if (!labId) return undefined;
        let current = true;
        axios.get(`/api/labs/${encodeURIComponent(labId)}/setup/practice`).then(res => { if (current) setKit(res.data); }).catch(() => { if (current) setFailed(true); });
        return () => { current = false; };
    }, [labId]);
    const setupLink = `/setup/wizard?labId=${encodeURIComponent(labId)}`;
    const again = () => { setState({ analysisCode: '', first: '', second: '', result: null }); setIndex(0); setFinished(false); };
    const stage = STAGES[index], Body = BODIES[stage];

    let content;
    if (!labId) content = <p>{t('setupPractice.noLab', 'Open the practice sample from the setup of a lab.')}</p>;
    else if (failed) content = <p role="alert" className="text-red-700">{t('setupPractice.error', "We couldn't load the practice sample. Please try again.")}</p>;
    else if (!kit) content = <p role="status" className="flex items-center gap-2 text-sf-muted"><Loader2 size={18} className="animate-spin" />{t('setupPractice.loading', 'Getting the practice sample ready…')}</p>;
    else if (!kit.analyses.length) {
        content = (
            <div className="space-y-3 text-sm">
                <p>{t('setupPractice.noAnalyses', 'First tell us which analyses your lab runs. The practice sample uses your own list.')}</p>
                <Link to={`${setupLink}&step=tests`} className={primaryButton}>{t('setupPractice.goAnalyses', 'Choose your analyses')}</Link>
            </div>
        );
    } else if (finished) {
        content = (
            <div role="status" data-testid="practice-finished" className="rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 p-5 space-y-3">
                <h1 className="text-xl font-bold">{t('setupPractice.done.title', 'That is the whole journey of a sample')}</h1>
                <p className="text-sm">{t('setupPractice.done.body', 'Received, labelled, measured in a batch, checked, signed and sent out as a certificate. Nothing from this practice was saved, and no sample code was used up.')}</p>
                <div className="flex flex-wrap gap-3">
                    <Link to={`${setupLink}&step=ready`} className={primaryButton}>{t('setupPractice.done.back', 'Back to setup')}</Link>
                    <button type="button" className={secondaryButton} onClick={again}>{t('setupPractice.done.again', 'Do it again')}</button>
                </div>
            </div>
        );
    } else {
        content = (
            <>
                <header className="space-y-1.5">
                    <h1 className="text-2xl font-bold text-sf-text">{t(`setupPractice.stages.${stage}.question`, QUESTIONS[stage])}</h1>
                </header>
                <Body kit={kit} labId={labId} state={state} setState={setState} t={t} />
            </>
        );
    }
    const walking = kit && kit.analyses.length > 0 && !finished && !failed;

    return (
        <div className="min-h-screen bg-sf-canvas">
            <div className="border-b border-amber-300 bg-amber-50 text-amber-900 text-sm" role="note" data-testid="practice-banner">
                <div className="max-w-3xl mx-auto px-4 py-2 flex flex-wrap items-center justify-between gap-2">
                    <span><span className="font-semibold">{t('setupPractice.banner.title', 'Practice.')}</span> {t('setupPractice.banner.body', 'This sample is pretend. Nothing here is saved or mixed with your real records.')}</span>
                    <Link to={`${setupLink}&step=ready`} className="font-semibold hover:underline">{t('setupPractice.leave', 'Leave practice')}</Link>
                </div>
            </div>
            <div className="max-w-3xl mx-auto space-y-6 px-4 py-6 sm:py-8">
                {walking && (
                    <div className="space-y-2">
                        <p className="text-sm text-sf-muted">
                            {t('setupPractice.progress', { current: index + 1, total: STAGES.length }, 'Step {current} of {total}')}
                            <span className="font-semibold text-sf-text"> · {t(`setupPractice.stages.${stage}.short`, STAGE_NAMES[stage])}</span>
                        </p>
                        <div className="h-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden" role="progressbar" aria-valuemin={1} aria-valuemax={STAGES.length} aria-valuenow={index + 1}>
                            <div className="h-full bg-emerald-600 transition-all" style={{ width: `${((index + 1) / STAGES.length) * 100}%` }} />
                        </div>
                    </div>
                )}
                <section className="border border-sf-divider rounded-xl p-5 sm:p-7 bg-white dark:bg-transparent space-y-5">{content}</section>
                {walking && (
                    <nav className="flex items-center justify-between gap-3" aria-label={t('setupPractice.navigation', 'Practice navigation')}>
                        {index > 0 ? (
                            <button type="button" onClick={() => setIndex(index - 1)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-sf-text hover:underline">
                                <ArrowLeft size={16} aria-hidden="true" />{t('setupPractice.back', 'Back')}
                            </button>
                        ) : <span />}
                        <button type="button" className={primaryButton} disabled={stage === 'results' && !canContinue(state.result)} onClick={() => (index === STAGES.length - 1 ? setFinished(true) : setIndex(index + 1))}>
                            {index === STAGES.length - 1 ? t('setupPractice.finish', 'Finish practice') : t('setupPractice.next', 'Next')}
                            <ArrowRight size={16} aria-hidden="true" />
                        </button>
                    </nav>
                )}
            </div>
        </div>
    );
}
