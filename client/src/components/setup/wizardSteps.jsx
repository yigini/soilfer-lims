import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { CheckCircle2, Circle, Clock, Plus, RefreshCw, Search } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { useAnalysisNames, notifyCatalogueChanged } from '../../context/AnalysisCatalogueContext';
import { checkText, fixHref, isWaitingOnInvite, isWaitingOnSomeoneElse } from './readinessText';
import { resultSentence } from './useLabReadiness';
import LabelTest from './LabelTest';
import KoboSetup from './KoboSetup';
import LabVersionChoice, { VERSION_REASON_SETUP } from './LabVersion';

// Audit reason for every change the wizard saves. Kept in English, like other audit reasons.
export const WIZARD_REASON = 'Initial lab setup (setup wizard)';

const STATUS_STYLE = {
    ok: { Icon: CheckCircle2, tone: 'text-emerald-600' },
    later: { Icon: Clock, tone: 'text-amber-600' },
    block: { Icon: Circle, tone: 'text-red-600' },
    waiting: { Icon: Clock, tone: 'text-sf-muted' }
};

function apiError(t, err) {
    return err?.response?.data?.error || err?.response?.data?.message || t('setupWizard.saveFailed', 'That did not save. Please check and try again.');
}

const inputClass = 'w-full border border-sf-divider rounded-md px-3 py-2 text-sm bg-white dark:bg-transparent';
const primaryButton = 'inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold disabled:opacity-50';
const secondaryButton = 'inline-flex items-center gap-1.5 rounded-md border border-sf-divider px-3 py-2 text-sm font-semibold hover:bg-gray-50 dark:hover:bg-white/5';

function StepChecks({ readiness, stepKey, t, showFix = false, codes = null }) {
    const rows = (readiness.steps.find(step => step.key === stepKey)?.checks || []).filter(row => !codes || codes.includes(row.code));
    if (!rows.length) return null;
    return (
        <ul className="space-y-2 border-t border-sf-divider pt-4" aria-label={t('setupWizard.whereYouAre', 'Where you are')}>
            {rows.map(row => {
                const { Icon, tone } = isWaitingOnInvite(row) ? STATUS_STYLE.waiting : (STATUS_STYLE[row.status] || STATUS_STYLE.block);
                const href = showFix && row.status !== 'ok' ? fixHref(row.fix) : null;
                return (
                    <li key={`${row.code}-${row.params?.analysisCode || row.params?.name || ''}`} className="flex items-start gap-2.5 text-sm">
                        <Icon size={18} className={`${tone} shrink-0 mt-0.5`} aria-hidden="true" />
                        <span className="flex-1">{checkText(t, row)}</span>
                        {href && <Link to={href} className="text-blue-700 font-semibold hover:underline shrink-0">{t('setupReadiness.fix', 'Fix this')}</Link>}
                    </li>
                );
            })}
        </ul>
    );
}

function Saved({ message }) {
    return message ? <p role="status" className="text-sm font-semibold text-emerald-700">{message}</p> : null;
}

function Failed({ message }) {
    return message ? <p role="alert" className="text-sm text-red-700">{message}</p> : null;
}

// ── 1. Welcome ──────────────────────────────────────────────────────────────
function WelcomeStep({ t, onNext }) {
    const { locale, changeLanguage, availableLanguages } = useLanguage();
    const languages = availableLanguages?.length ? availableLanguages : [{ code: 'en', name: 'English' }];
    return (
        <div className="space-y-5">
            <div>
                <p className="text-sm font-semibold mb-2">{t('setupWizard.welcome.language', 'Which language do you want to use?')}</p>
                <div className="flex flex-wrap gap-2">
                    {languages.map(lang => (
                        <button key={lang.code} type="button" onClick={() => changeLanguage(lang.code)} aria-pressed={locale === lang.code}
                            className={`rounded-full border px-3 py-1.5 text-sm ${locale === lang.code ? 'bg-emerald-700 text-white border-emerald-700' : 'border-sf-divider'}`}>
                            {lang.name}
                        </button>
                    ))}
                </div>
            </div>
            <div className="rounded-lg border border-sf-divider p-4 space-y-2">
                <p className="text-sm font-semibold">{t('setupWizard.welcome.haveReady', 'It goes faster if you have these next to you:')}</p>
                <ul className="list-disc pl-5 space-y-1 text-sm">
                    <li>{t('setupWizard.welcome.ready1', 'The list of analyses your lab runs, and the method for each.')}</li>
                    <li>{t('setupWizard.welcome.ready2', 'Your instruments and the date each one was last calibrated.')}</li>
                    <li>{t('setupWizard.welcome.ready3', 'The known values of your control sample, and the certificate of your certified reference material (CRM), if you have them.')}</li>
                    <li>{t('setupWizard.welcome.ready4', 'The names and email addresses of the people in your team.')}</li>
                    <li>{t('setupWizard.welcome.ready5', 'Your label printer and scanner, switched on.')}</li>
                </ul>
                <p className="text-xs text-sf-muted">{t('setupWizard.welcome.readyNote', 'Missing something? Start anyway. You can skip a step and come back to it.')}</p>
            </div>
            <ul className="list-disc pl-5 space-y-1.5 text-sm">
                <li>{t('setupWizard.welcome.point1', 'We ask one simple question at a time about how your lab works.')}</li>
                <li>{t('setupWizard.welcome.point2', 'Some steps can wait. When you skip one, we tell you what that means.')}</li>
                <li>{t('setupWizard.welcome.point3', 'Each step saves when you finish it. You can stop and come back later.')}</li>
                <li>{t('setupWizard.welcome.point4', 'You can change every answer later.')}</li>
            </ul>
            <button type="button" className={primaryButton} onClick={onNext}>{t('setupWizard.welcome.start', "Let's start")}</button>
        </div>
    );
}

// ── 2. Your lab ─────────────────────────────────────────────────────────────
function timeZones() {
    try { return Intl.supportedValuesOf('timeZone'); } catch { return []; }
}

// The logo is kept with the lab's other branding, so it is read, changed and saved as one record.
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
function LogoField({ actingLabId, reload, t }) {
    const [branding, setBranding] = useState(null), [saving, setSaving] = useState(false), [saved, setSaved] = useState(''), [failed, setFailed] = useState('');
    // A platform administrator names the lab, so its logo never lands in the branding all labs share.
    const scope = actingLabId ? { params: { labId: actingLabId } } : undefined;
    useEffect(() => {
        axios.get('/api/admin/settings', scope).then(res => setBranding((res.data?.data || res.data)?.branding || {})).catch(() => setBranding({}));
    }, [actingLabId]);
    const store = async logoUrl => {
        setSaving(true); setSaved(''); setFailed('');
        try {
            const next = { ...branding, logoUrl };
            await axios.put('/api/admin/settings/branding', actingLabId ? { ...next, labId: actingLabId } : next);
            setBranding(next);
            setSaved(logoUrl ? t('setupWizard.lab.logoSaved', 'Logo saved.') : t('setupWizard.lab.logoRemoved', 'Logo removed.'));
            await reload();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    const pick = event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setSaved('');
        if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > LOGO_MAX_BYTES) {
            setFailed(t('setupWizard.lab.logoTooBig', 'Choose a PNG or JPG picture smaller than 2 MB.'));
            return;
        }
        const reader = new FileReader();
        reader.onloadend = () => store(reader.result);
        reader.readAsDataURL(file);
    };
    if (!branding) return null;
    return (
        <div className="space-y-2 text-sm">
            <p className="font-semibold">{t('setupWizard.lab.logo', 'Your logo (optional, printed on certificates)')}</p>
            <div className="flex flex-wrap items-center gap-3">
                {branding.logoUrl && <img src={branding.logoUrl} alt={t('setupWizard.lab.logoAlt', 'Your logo')} className="h-12 w-auto max-w-[10rem] object-contain border border-sf-divider rounded bg-white p-1" />}
                <label className={`${secondaryButton} cursor-pointer`}>
                    {saving ? t('setupWizard.saving', 'Saving…') : branding.logoUrl ? t('setupWizard.lab.logoChange', 'Choose another picture') : t('setupWizard.lab.logoChoose', 'Choose a picture')}
                    <input type="file" accept="image/png,image/jpeg" className="sr-only" onChange={pick} disabled={saving} />
                </label>
                {branding.logoUrl && <button type="button" className="text-sm hover:underline" onClick={() => store('')} disabled={saving}>{t('setupWizard.lab.logoRemove', 'Remove')}</button>}
                <Saved message={saved} /><Failed message={failed} />
            </div>
            <p className="text-xs text-sf-muted">{t('setupWizard.lab.logoHelp', 'PNG or JPG, up to 2 MB. No logo yet? Leave this for later; it stays on your list.')}</p>
        </div>
    );
}

// How the lab writes decimals. Saved through the audited policy route, like every other rule.
function DecimalField({ labId, t }) {
    const [policy, setPolicy] = useState(null), [saving, setSaving] = useState(''), [failed, setFailed] = useState('');
    const load = () => axios.get(`/api/labs/${encodeURIComponent(labId)}/policies`).then(res => setPolicy(res.data)).catch(() => {});
    useEffect(() => { load(); }, [labId]);
    if (!policy?.values) return null;
    const current = policy.values['numbers.decimalSeparator'];
    const choose = async decimal => {
        if (decimal === current) return;
        setSaving(decimal); setFailed('');
        try {
            const thousands = policy.values['numbers.thousandsSeparator'];
            // The two separators can never be the same sign, so a clash swaps them.
            const changes = [{ key: 'numbers.decimalSeparator', value: decimal }];
            if (thousands === decimal) changes.push({ key: 'numbers.thousandsSeparator', value: decimal === ',' ? '.' : ',' });
            await axios.patch(`/api/labs/${encodeURIComponent(labId)}/policies`, { changes, reason: WIZARD_REASON, expectedVersion: policy.version });
            await load();
        } catch (err) { setFailed(apiError(t, err)); await load(); }
        finally { setSaving(''); }
    };
    const option = (decimal, label) => (
        <button type="button" onClick={() => choose(decimal)} disabled={Boolean(saving)} aria-pressed={current === decimal}
            className={`rounded-lg border-2 px-4 py-2 text-sm font-semibold ${current === decimal ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-900/20' : 'border-sf-divider hover:border-emerald-400'}`}>
            {saving === decimal ? t('setupWizard.saving', 'Saving…') : label}
        </button>
    );
    return (
        <div className="space-y-2 text-sm">
            <p className="font-semibold">{t('setupWizard.lab.decimals', 'How does your lab write decimal numbers?')}</p>
            <div className="flex flex-wrap gap-3">
                {option('.', t('setupWizard.lab.decimalPoint', '6.5 (with a point)'))}
                {option(',', t('setupWizard.lab.decimalComma', '6,5 (with a comma)'))}
            </div>
            <p className="text-xs text-sf-muted">{t('setupWizard.lab.decimalsHelp', 'Results are typed and printed this way for everyone in the lab.')}</p>
            <Failed message={failed} />
        </div>
    );
}

// Shows what the lab's sample codes will look like. Read from the lab's own numbering
// policy by the server; no number is used up by looking.
function SampleCodePreview({ readiness, t }) {
    const code = readiness.sampleCode;
    if (!code?.examples?.length) return null;
    const parts = [
        t('setupWizard.lab.codeLab', { code: code.labCode }, '{code} is the short code of your lab.'),
        code.needsProject ? t('setupWizard.lab.codeProject', 'PROJECT is replaced by the code of the project the sample belongs to.') : null,
        code.hasYear ? t('setupWizard.lab.codeYear', 'Then comes the year.') : null,
        t('setupWizard.lab.codeNumber', 'The number goes up by one with every sample.'),
        code.hasCheck ? t('setupWizard.lab.codeCheck', 'The last character is a check character. It catches typing mistakes.') : null
    ].filter(Boolean);
    return (
        <div className="space-y-2 text-sm" data-testid="sample-code-preview">
            <p className="font-semibold">{t('setupWizard.lab.codeTitle', 'This is how your sample codes will look')}</p>
            <p className="flex flex-wrap gap-2">
                {code.examples.map(example => <code key={example} className="rounded-md border border-sf-divider bg-gray-50 dark:bg-white/5 px-3 py-1.5 font-mono text-base">{example}</code>)}
            </p>
            <ul className="list-disc pl-5 space-y-0.5 text-xs text-sf-muted">{parts.map(part => <li key={part}>{part}</li>)}</ul>
            <p className="text-xs text-sf-muted">{t('setupWizard.lab.codeChange', 'Every sample gets its own code, printed on its label. If you want a different pattern, change "Sample code pattern" on the Policies page before you receive your first real sample.')}</p>
        </div>
    );
}

function LabStep({ labId, actingLabId, readiness, reload, t, onNext, onDirty }) {
    const profile = readiness.profile || {};
    const guessZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
    const [form, setForm] = useState(() => ({
        name: profile.name === 'My Laboratory' ? '' : profile.name || '',
        city: profile.city || '', email: profile.email || '', address: profile.address || '', phone: profile.phone || '',
        // A new lab starts on UTC. Offer this computer's own time zone instead, for the manager to confirm.
        timezone: (profile.timezone && profile.timezone !== 'UTC' ? profile.timezone : guessZone) || profile.timezone || ''
    }));
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState('');
    // The browser's list leaves out UTC and old names, so the saved value is always added.
    const zones = useMemo(() => [...new Set([...timeZones(), 'UTC', profile.timezone, guessZone].filter(Boolean))].sort(), [profile.timezone, guessZone]);
    const change = (key, value) => { setForm({ ...form, [key]: value }); onDirty?.(true); };
    // One button: it saves, and only then moves on. Nothing typed here is lost by pressing it.
    const save = async event => {
        event.preventDefault();
        setSaving(true); setFailed('');
        try {
            await axios.patch(`/api/labs/${encodeURIComponent(labId)}/profile`, {
                name: form.name.trim(), address: form.address.trim() || null, city: form.city.trim() || null, phone: form.phone.trim() || null,
                email: form.email.trim() || null, timezone: form.timezone || null
            });
            onDirty?.(false);
            await reload();
            onNext?.({ saved: true });
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    const field = (key, label, props = {}) => (
        <label className="block text-sm space-y-1">
            <span className="font-semibold">{label}</span>
            <input className={inputClass} value={form[key]} onChange={e => change(key, e.target.value)} {...props} />
        </label>
    );
    return (
        <form className="space-y-4" onSubmit={save}>
            {field('name', t('setupWizard.lab.name', "Your lab's name, as it should appear on certificates"), { required: true, maxLength: 200 })}
            {field('address', t('setupWizard.lab.address', 'Street address (optional, printed on certificates)'), { maxLength: 240 })}
            <div className="grid gap-4 sm:grid-cols-2">
                {field('city', t('setupWizard.lab.city', 'City'), { maxLength: 120 })}
                {field('phone', t('setupWizard.lab.phone', 'Phone (optional, printed on certificates)'), { type: 'tel', maxLength: 60 })}
            </div>
            <label className="block text-sm space-y-1">
                <span className="font-semibold">{t('setupWizard.lab.timezone', 'Time zone')}</span>
                <select className={inputClass} value={form.timezone} onChange={e => change('timezone', e.target.value)} required>
                    <option value="">{t('setupWizard.lab.chooseTimezone', 'Choose your time zone')}</option>
                    {zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
                </select>
            </label>
            {field('email', t('setupWizard.lab.email', 'Email your staff can write to for help'), { type: 'email', required: true, maxLength: 200 })}
            <DecimalField labId={labId} t={t} />
            <SampleCodePreview readiness={readiness} t={t} />
            <LogoField actingLabId={actingLabId} reload={reload} t={t} />
            <div className="flex items-center gap-3">
                <button type="submit" className={primaryButton} disabled={saving}>
                    {saving ? t('setupWizard.saving', 'Saving…') : t('setupWizard.saveContinue', 'Save and continue')}
                </button>
                <Failed message={failed} />
            </div>
            <StepChecks readiness={readiness} stepKey="lab" t={t} />
        </form>
    );
}

// ── 3. How careful ──────────────────────────────────────────────────────────
const PRESET_CARDS = [
    { code: 'BASIC', title: 'Relaxed', body: 'Warns you when a quality control result looks wrong, but lets you carry on. Good while your team is learning.', tag: 'Good while learning' },
    { code: 'ISO17025_STRICT', title: 'Strict', body: 'Stops the batch when a quality control result fails, and asks for a control sample and a certified reference material (CRM), like an ISO 17025 audit expects.' },
    { code: 'ADVISORY', title: 'Just keep track', body: 'Records your quality control results and shows advice, but never stops your work.' }
];

// ── 2. Simple or full version ───────────────────────────────────────────────
// The lab's own `workflow.mode` setting. Both versions keep the same data, so
// this is a choice of how much the lab sees, never a one-way door.
function VersionStep({ labId, readiness, reload, t }) {
    return <LabVersionChoice labId={labId} mode={readiness.mode || 'ADVANCED'} t={t} reason={VERSION_REASON_SETUP} onChanged={reload} />;
}

// The jobs the simple version offers: a manager, analysts and an auditor.
const SIMPLE_JOBS = ['LAB_MANAGER', 'LAB_TECHNICIAN', 'AUDIT_USER'];

function RulesStep({ labId, readiness, reload, t }) {
    const current = readiness.steps.find(step => step.key === 'rules')?.checks[0]?.params?.presetCode || null;
    const [saving, setSaving] = useState(''), [failed, setFailed] = useState('');
    const choose = async code => {
        setSaving(code); setFailed('');
        try {
            const policy = await axios.get(`/api/labs/${encodeURIComponent(labId)}/policies`);
            await axios.patch(`/api/labs/${encodeURIComponent(labId)}/policies`, { presetCode: code, reason: WIZARD_REASON, expectedVersion: policy.data.version });
            await reload();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(''); }
    };
    return (
        <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
                {PRESET_CARDS.map(card => {
                    const selected = current === card.code;
                    return (
                        <button key={card.code} type="button" onClick={() => choose(card.code)} disabled={Boolean(saving)} aria-pressed={selected}
                            className={`text-left flex flex-col items-stretch justify-start rounded-lg border-2 p-4 gap-2 transition ${selected ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-900/20' : 'border-sf-divider hover:border-emerald-400'}`}>
                            <span className="flex items-center justify-between gap-2">
                                <span className="font-bold text-base">{t(`setupWizard.rules.${card.code}.title`, card.title)}</span>
                                {selected && <CheckCircle2 size={18} className="text-emerald-600" aria-hidden="true" />}
                            </span>
                            {card.tag && <span className="inline-block text-xs rounded-full bg-amber-100 text-amber-900 px-2 py-0.5">{t(`setupWizard.rules.${card.code}.tag`, card.tag)}</span>}
                            <span className="block text-sm text-sf-muted">{t(`setupWizard.rules.${card.code}.body`, card.body)}</span>
                            {saving === card.code && <span className="block text-xs">{t('setupWizard.saving', 'Saving…')}</span>}
                        </button>
                    );
                })}
            </div>
            <p className="text-xs text-sf-muted">{t('setupWizard.rules.changeLater', 'You can change this any time. Each change is recorded with a reason.')}</p>
            <Failed message={failed} />
        </div>
    );
}

// ── 4. Analyses ─────────────────────────────────────────────────────────────
function useAnalysisOptions(labId, stamp) {
    const [data, setData] = useState(null), [failed, setFailed] = useState(false);
    useEffect(() => {
        let current = true;
        axios.get(`/api/labs/${encodeURIComponent(labId)}/setup/analyses`)
            .then(res => { if (current) { setData(res.data); setFailed(false); } })
            .catch(() => { if (current) setFailed(true); });
        return () => { current = false; };
    }, [labId, stamp]);
    return { data, failed };
}

const unitText = unit => String(unit || '').replace(/_/g, ' ');

function AnalysesStep({ labId, readiness, reload, t, onNext, onDirty }) {
    const getName = useAnalysisNames();
    const { data, failed: loadFailed } = useAnalysisOptions(labId, 0);
    const [picked, setPicked] = useState(() => new Set()), [methods, setMethods] = useState({});
    const [search, setSearch] = useState(''), [showAll, setShowAll] = useState(false);
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState('');
    // Everything ticked while on this step stays in the "your analyses" box, greyed out once unticked,
    // so a slip is undone with one click. Leaving or saving the step starts the box afresh.
    const [inBox, setInBox] = useState(() => new Set());
    useEffect(() => { if (data) { setPicked(new Set(data.chosen || [])); setInBox(new Set(data.chosen || [])); } }, [data]);
    if (loadFailed) return <Failed message={t('setupWizard.analyses.loadFailed', 'The list of analyses did not load. Please reload the page.')} />;
    if (!data) return <p role="status" className="text-sm text-sf-muted">{t('setupReadiness.loading', 'Checking your setup…')}</p>;
    // Without the standard catalogue there is nothing to tick, and no later step can work. Say so plainly.
    if (!data.analyses.length) {
        return <p role="alert" data-testid="analysis-catalogue-empty" className="rounded-lg border border-amber-300 bg-amber-50 text-amber-900 p-4 text-sm">
            {t('setupWizard.analyses.noCatalogue', 'This installation has no list of analyses yet, so there is nothing to choose from. The standard catalogue was not loaded when SoilFER LIMS was installed. Ask the person who installed it to load the catalogue, then come back to this step.')}
        </p>;
    }

    const change = next => { setPicked(next); setInBox(box => new Set([...box, ...next])); onDirty?.(true); };
    const toggle = code => { const next = new Set(picked); if (next.has(code)) next.delete(code); else next.add(code); change(next); };
    const addSet = codes => change(new Set([...picked, ...codes.filter(code => data.analyses.some(row => row.code === code))]));
    const methodOf = row => methods[row.code] ?? row.methodId ?? '';
    const methodName = row => row.methods.length === 1 ? row.methods[0].name : row.methods.find(method => method.id === methodOf(row))?.name || '';
    const words = search.trim().toLowerCase();
    const saved = new Set(data.chosen || []);
    // The short list: the common analyses, plus anything this lab already ticked. Searching looks at everything.
    const visible = data.analyses.filter(row => words
        ? `${getName(row.code, row.name)} ${row.code}`.toLowerCase().includes(words)
        : showAll || row.common || picked.has(row.code) || saved.has(row.code));
    const sections = [];
    for (const row of visible) {
        const title = row.category || t('setupWizard.analyses.other', 'Other');
        const section = sections.find(item => item.title === title) || sections[sections.push({ title, rows: [] }) - 1];
        section.rows.push(row);
    }
    const chosenRows = data.analyses.filter(row => picked.has(row.code));
    const boxSections = [];
    for (const row of data.analyses.filter(item => inBox.has(item.code) || picked.has(item.code))) {
        const title = row.category || t('setupWizard.analyses.other', 'Other');
        const section = boxSections.find(item => item.title === title) || boxSections[boxSections.push({ title, rows: [] }) - 1];
        section.rows.push(row);
    }
    // "Choose a method" in the box takes the user to that analysis in the main list, with its method list focused.
    const goToMethod = code => {
        if (words) setSearch('');
        setTimeout(() => {
            document.getElementById(`analysis-row-${code}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            document.getElementById(`analysis-method-${code}`)?.focus({ preventScroll: true });
        }, 0);
    };
    const needMethod = chosenRows.filter(row => row.methods.length > 1 && !methodOf(row));
    const sets = data.packages.filter(group => !group.own && group.analyses.length);
    const hidden = data.analyses.length - visible.length;

    const save = async () => {
        setSaving(true); setFailed('');
        try {
            const chosenMethods = {};
            for (const row of chosenRows) if (methods[row.code] && methods[row.code] !== row.methodId) chosenMethods[row.code] = methods[row.code];
            await axios.put(`/api/labs/${encodeURIComponent(labId)}/setup/analyses`, { codes: chosenRows.map(row => row.code), methods: chosenMethods });
            onDirty?.(false);
            notifyCatalogueChanged();
            await reload();
            onNext?.({ saved: true });
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };

    return (
        <div className="space-y-4">
            {sets.length > 0 && (
                <div className="space-y-2">
                    <p className="text-sm font-semibold">{t('setupWizard.analyses.startFrom', 'Quick start: tick a ready-made set, then adjust it.')}</p>
                    <div className="flex flex-wrap gap-2">
                        {sets.map(group => (
                            <button key={group.id} type="button" className={secondaryButton} onClick={() => addSet(group.analyses)}>
                                <Plus size={14} aria-hidden="true" />{group.name} ({group.analyses.length})
                            </button>
                        ))}
                    </div>
                </div>
            )}
            <label className="flex items-center gap-2 text-sm">
                <Search size={16} aria-hidden="true" />
                <input className={inputClass} placeholder={t('setupWizard.analyses.search', 'Search all analyses, for example "pH" or "phosphorus"')}
                    aria-label={t('setupWizard.analyses.searchLabel', 'Search all analyses')} value={search} onChange={e => setSearch(e.target.value)} />
            </label>
            <div className="border border-sf-divider rounded-md max-h-[28rem] overflow-y-auto" data-testid="analysis-tick-list">
                {sections.length === 0 && <p className="p-3 text-sm text-sf-muted">{t('setupWizard.analyses.noMatch', 'No analysis matches that search.')}</p>}
                {sections.map(section => (
                    <fieldset key={section.title}>
                        <legend className="w-full bg-gray-50 dark:bg-white/5 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-sf-muted sticky top-0">{section.title}</legend>
                        <ul className="divide-y divide-sf-divider">
                            {section.rows.map(row => {
                                const on = picked.has(row.code);
                                return (
                                    <li key={row.code} id={`analysis-row-${row.code}`} className="px-3 py-2 text-sm">
                                        <label className="flex items-start gap-2 cursor-pointer">
                                            <input type="checkbox" className="mt-1" checked={on} onChange={() => toggle(row.code)} />
                                            <span className="flex-1">
                                                {getName(row.code, row.name)}
                                                {row.unit && <span className="text-xs text-sf-muted"> · {unitText(row.unit)}</span>}
                                            </span>
                                        </label>
                                        {on && row.methods.length > 1 && (
                                            <label className="mt-1.5 ml-6 flex flex-wrap items-center gap-2 text-xs">
                                                <span className="text-sf-muted">{t('setupWizard.analyses.method', 'Method your lab uses')}</span>
                                                <select id={`analysis-method-${row.code}`} className="border border-sf-divider rounded-md px-2 py-1 bg-white dark:bg-transparent max-w-full" value={methodOf(row)}
                                                    onChange={e => { setMethods({ ...methods, [row.code]: e.target.value }); onDirty?.(true); }}>
                                                    {!methodOf(row) && <option value="">{t('setupWizard.analyses.chooseMethod', 'Choose a method')}</option>}
                                                    {row.methods.map(method => <option key={method.id} value={method.id}>{method.name}</option>)}
                                                </select>
                                            </label>
                                        )}
                                        {on && row.methods.length === 1 && <p className="mt-1 ml-6 text-xs text-sf-muted">{t('setupWizard.analyses.methodIs', { method: row.methods[0].name }, 'Method: {method}')}</p>}
                                    </li>
                                );
                            })}
                        </ul>
                    </fieldset>
                ))}
            </div>
            {!words && hidden > 0 && (
                <button type="button" className="text-sm text-blue-700 font-semibold hover:underline" onClick={() => setShowAll(true)}>
                    {t('setupWizard.analyses.showAll', { count: data.analyses.length }, 'Show all {count} analyses')}
                </button>
            )}
            <section aria-labelledby="analysis-chosen-title" data-testid="analysis-chosen-box" className="border border-sf-divider rounded-md">
                <h3 id="analysis-chosen-title" className="px-3 py-2 text-sm font-semibold border-b border-sf-divider" aria-live="polite">
                    {t('setupWizard.analyses.boxTitle', { count: chosenRows.length }, 'Analyses your lab runs ({count})')}
                </h3>
                {boxSections.length === 0 ? (
                    <p className="p-3 text-sm text-sf-muted" data-testid="analysis-chosen-empty">
                        {t('setupWizard.analyses.boxEmpty', 'No analyses selected yet. Tick them in the list above or start from a ready-made set.')}
                    </p>
                ) : (
                    <div className="max-h-[18rem] overflow-y-auto">
                        {boxSections.map(section => (
                            <fieldset key={section.title}>
                                <legend className="w-full bg-gray-50 dark:bg-white/5 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-sf-muted sticky top-0">{section.title}</legend>
                                <ul className="divide-y divide-sf-divider">
                                    {section.rows.map(row => {
                                        const on = picked.has(row.code), method = methodName(row), missing = on && row.methods.length > 1 && !methodOf(row);
                                        return (
                                            <li key={row.code} className={`px-3 py-2 text-sm ${on ? '' : 'opacity-60'}`} data-testid={`analysis-chosen-${row.code}`}>
                                                <label className="flex items-start gap-2 cursor-pointer">
                                                    <input type="checkbox" className="mt-1" checked={on} onChange={() => toggle(row.code)} aria-describedby={on ? undefined : `analysis-removed-${row.code}`} />
                                                    <span className={`flex-1 ${on ? '' : 'line-through'}`}>
                                                        {getName(row.code, row.name)}
                                                        {method && !missing && <span className="text-sf-muted"> — {method}</span>}
                                                    </span>
                                                </label>
                                                {missing && (
                                                    <button type="button" className="ml-6 mt-1 text-xs font-semibold text-amber-700 hover:underline" onClick={() => goToMethod(row.code)}>
                                                        {t('setupWizard.analyses.chooseMethod', 'Choose a method')}
                                                    </button>
                                                )}
                                                {!on && <p id={`analysis-removed-${row.code}`} className="ml-6 mt-1 text-xs text-sf-muted">{t('setupWizard.analyses.boxRemoved', 'Removed. Tick it again to keep it.')}</p>}
                                            </li>
                                        );
                                    })}
                                </ul>
                            </fieldset>
                        ))}
                    </div>
                )}
            </section>
            <p className="text-xs text-sf-muted">{t('setupWizard.analyses.hint', 'Tick only what your lab really runs today. The next steps ask about instruments and control samples for these analyses only. You can add more at any time.')}</p>
            <div className="flex flex-wrap items-center gap-3">
                <button type="button" className={primaryButton} onClick={save} disabled={saving || !chosenRows.length || needMethod.length > 0}>
                    {saving ? t('setupWizard.saving', 'Saving…') : t('setupWizard.analyses.save', { count: chosenRows.length }, 'Save {count, plural, one {1 analysis} other {# analyses}} and continue')}
                </button>
                {needMethod.length > 0 && <p className="text-sm text-amber-700">{t('setupWizard.analyses.needMethod', { name: getName(needMethod[0].code, needMethod[0].name) }, 'Choose a method for {name} first.')}</p>}
                <Failed message={failed} />
            </div>
            <StepChecks readiness={readiness} stepKey="tests" codes={['ANALYSES_CHOSEN']} t={t} />
        </div>
    );
}

// ── 5. Packages ─────────────────────────────────────────────────────────────
function PackagesStep({ labId, actingLabId, readiness, reload, t, goToStep, onDirty }) {
    const getName = useAnalysisNames();
    const { data, failed: loadFailed } = useAnalysisOptions(labId, readiness.evaluatedAt);
    const [name, setName] = useState(''), [picked, setPicked] = useState(null);
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState('');
    if (loadFailed) return <Failed message={t('setupWizard.analyses.loadFailed', 'The list of analyses did not load. Please reload the page.')} />;
    if (!data) return <p role="status" className="text-sm text-sf-muted">{t('setupReadiness.loading', 'Checking your setup…')}</p>;
    if (!data.chosen) {
        return (
            <div className="space-y-3 text-sm">
                <p>{t('setupWizard.packages.chooseFirst', 'First tick the analyses your lab runs. Packages are made from that list.')}</p>
                <button type="button" className={primaryButton} onClick={() => goToStep?.('tests')}>{t('setupWizard.qc.goChoose', 'Go to that step')}</button>
            </div>
        );
    }
    const scope = new Set(data.chosen);
    const mine = data.analyses.filter(row => scope.has(row.code));
    const names = new Map(data.analyses.map(row => [row.code, getName(row.code, row.name)]));
    const fits = data.packages.filter(group => group.analyses.length && group.analyses.every(code => scope.has(code)));
    const outside = data.packages.filter(group => group.own && !fits.includes(group));
    // Nothing ticked by hand yet means "everything we run", the most common first package.
    const chosen = picked || new Set(mine.map(row => row.code));
    const toggle = code => { const next = new Set(chosen); if (next.has(code)) next.delete(code); else next.add(code); setPicked(next); onDirty?.(true); };
    const create = async event => {
        event.preventDefault();
        setSaving(true); setFailed('');
        try {
            const id = `grp-${(globalThis.crypto?.randomUUID?.() || Date.now().toString(36))}`;
            // Made by a platform administrator, the package still belongs to this lab only, never to every lab.
            await axios.post('/api/config/groups', { id, name: name.trim(), analyses: mine.filter(row => chosen.has(row.code)).map(row => row.code),
                ...(actingLabId && { labId: actingLabId }) });
            setName(''); setPicked(null);
            onDirty?.(false);
            await reload();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    return (
        <div className="space-y-4">
            {fits.length > 0 ? (
                <div className="space-y-2">
                    <p className="text-sm font-semibold">{t('setupWizard.packages.ready', 'Reception can order these packages:')}</p>
                    <ul className="space-y-2">
                        {fits.map(group => (
                            <li key={group.id} className="rounded-md border border-sf-divider p-3">
                                <p className="font-semibold text-sm flex items-center gap-2">
                                    <CheckCircle2 size={16} className="text-emerald-600" aria-hidden="true" />{group.name}
                                    {!group.own && <span className="text-xs font-normal rounded-full bg-gray-100 text-gray-700 px-2 py-0.5">{t('setupWizard.packages.readyMade', 'Ready-made')}</span>}
                                </p>
                                <p className="text-xs text-sf-muted mt-1">{group.analyses.map(code => names.get(code) || code).join(', ')}</p>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : <p className="text-sm">{t('setupWizard.packages.none', 'There is no package yet. Make the first one below. The quickest is one package with everything you run.')}</p>}
            {outside.map(group => (
                <p key={group.id} className="text-sm flex items-start gap-2">
                    <Circle size={16} className="text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                    {t('setupWizard.packages.outside', { name: group.name }, 'Your package "{name}" holds analyses that are not on your list, so reception does not see it. Add them to your list in the step before, or change the package after setup.')}
                </p>
            ))}
            <form className="space-y-3 rounded-lg border border-sf-divider p-4" onSubmit={create}>
                <p className="font-semibold text-sm">{fits.length ? t('setupWizard.packages.another', 'Make another package') : t('setupWizard.packages.first', 'Make your first package')}</p>
                <label className="block text-sm space-y-1">
                    <span className="font-semibold">{t('setupWizard.packages.name', 'Name of the package, for example "Basic fertility"')}</span>
                    <input className={inputClass} value={name} onChange={e => { setName(e.target.value); onDirty?.(Boolean(e.target.value.trim())); }} required maxLength={120} />
                </label>
                <div className="max-h-64 overflow-y-auto border border-sf-divider rounded-md divide-y divide-sf-divider">
                    {mine.map(row => (
                        <label key={row.code} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer">
                            <input type="checkbox" checked={chosen.has(row.code)} onChange={() => toggle(row.code)} />
                            <span>{names.get(row.code)}</span>
                        </label>
                    ))}
                </div>
                <div className="flex items-center gap-3">
                    <button type="submit" className={fits.length ? secondaryButton : primaryButton} disabled={saving || !chosen.size || !name.trim()}>
                        {t('setupWizard.packages.save', { count: mine.filter(row => chosen.has(row.code)).length }, 'Save the package ({count, plural, one {1 analysis} other {# analyses}})')}
                    </button>
                    <Failed message={failed} />
                </div>
            </form>
            <StepChecks readiness={readiness} stepKey="tests" codes={['TEST_GROUP', 'TEST_GROUP_NOT_ORDERABLE']} t={t} />
        </div>
    );
}

// ── 6. How you check results ────────────────────────────────────────────────
// The everyday quality control numbers a lab may want to set for itself. Limits come from the policy registry.
const QC_NUMBERS = [
    ['qc.maxBatchSize', 'Most samples in one batch', 'Leave empty for no limit.'],
    ['qc.blankPerBatch', 'Blanks in every batch', '0 means none.'],
    ['qc.duplicateEvery', 'A duplicate every how many samples', '0 means no duplicates.'],
    ['qc.lrmPerBatch', 'Control samples in every batch', '0 means none.'],
    ['qc.crmEveryNBatches', 'A certified reference material (CRM) every how many batches', '0 means never.']
];
const QC_MODES = [
    ['REQUIRED_BLOCKING', 'Stop the batch until someone decides what to do'],
    ['REQUIRED_WARN', 'Show a warning and let us carry on'],
    ['ADVISORY', 'Only record it as advice']
];
const qcKeyName = key => key.replace('.', '_');

function QcNumbersForm({ labId, policy, reload, onSaved, onCancel, onDirty, t }) {
    const [form, setForm] = useState(() => Object.fromEntries([...QC_NUMBERS.map(([key]) => [key, policy.values[key] ?? '']), ['qc.mode', policy.values['qc.mode']]]));
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState('');
    const change = (key, value) => { setForm({ ...form, [key]: value }); onDirty?.(true); };
    const save = async event => {
        event.preventDefault();
        const changes = Object.entries(form).map(([key, raw]) => ({ key, value: key === 'qc.mode' ? raw : raw === '' ? null : Number(raw) }))
            .filter(row => row.value !== (policy.values[row.key] ?? null));
        if (!changes.length) { onDirty?.(false); onSaved(); return; }
        setSaving(true); setFailed('');
        try {
            await axios.patch(`/api/labs/${encodeURIComponent(labId)}/policies`, { changes, reason: WIZARD_REASON, expectedVersion: policy.version });
            onDirty?.(false);
            await reload?.();
            onSaved();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    return (
        <form className="space-y-3 rounded-lg border border-sf-divider p-4" onSubmit={save} data-testid="qc-numbers-form">
            {QC_NUMBERS.map(([key, label, help]) => {
                const rule = policy.registry?.[key] || {};
                return (
                    <label key={key} className="block text-sm space-y-1">
                        <span className="block font-semibold">{t(`setupWizard.qc.edit.${qcKeyName(key)}`, label)}</span>
                        <input type="number" inputMode="numeric" step="1" min={rule.min ?? 0} max={rule.max ?? undefined} required={key !== 'qc.maxBatchSize'}
                            className={`${inputClass} max-w-[10rem]`} value={form[key]} onChange={e => change(key, e.target.value)} />
                        <span className="block text-xs text-sf-muted">{t(`setupWizard.qc.edit.${qcKeyName(key)}_help`, help)}</span>
                    </label>
                );
            })}
            <label className="block text-sm space-y-1">
                <span className="font-semibold">{t('setupWizard.qc.edit.mode', 'When a quality control result fails')}</span>
                <select className={inputClass} value={form['qc.mode']} onChange={e => change('qc.mode', e.target.value)}>
                    {/* A value set elsewhere stays selectable, so saving here never changes it by accident. */}
                    {!QC_MODES.some(([value]) => value === form['qc.mode']) && <option value={form['qc.mode']}>{form['qc.mode']}</option>}
                    {QC_MODES.map(([value, label]) => <option key={value} value={value}>{t(`setupWizard.qc.edit.mode_${value}`, label)}</option>)}
                </select>
            </label>
            <p className="text-xs text-sf-muted">{t('setupWizard.qc.edit.note', 'These numbers are for your whole lab. If you ask for control samples or a CRM, a later step asks for their values.')}</p>
            <div className="flex flex-wrap items-center gap-3">
                <button type="submit" className={primaryButton} disabled={saving}>{saving ? t('setupWizard.saving', 'Saving…') : t('setupWizard.qc.edit.save', 'Save these numbers')}</button>
                <button type="button" className={secondaryButton} onClick={() => { onDirty?.(false); onCancel(); }} disabled={saving}>{t('setupWizard.qc.edit.cancel', 'Cancel')}</button>
                <Failed message={failed} />
            </div>
        </form>
    );
}

function QcStep({ labId, readiness, reload, t, onNext, goToStep, onDirty }) {
    const chosen = readiness.steps.find(step => step.key === 'rules')?.checks[0]?.params?.presetCode || null;
    const [policy, setPolicy] = useState(null), [failed, setFailed] = useState(''), [editing, setEditing] = useState(false), [saved, setSaved] = useState(false);
    const load = useCallback(() => axios.get(`/api/labs/${encodeURIComponent(labId)}/policies`).then(res => setPolicy(res.data)).catch(err => setFailed(apiError(t, err))), [labId, t]);
    useEffect(() => { if (chosen) load(); }, [chosen, load]);
    // Nothing to confirm until the lab has made its own choice on the Quality control step.
    if (!chosen) {
        return (
            <div className="space-y-3 text-sm">
                <p>{t('setupWizard.qc.chooseFirst', 'First choose how strict quality control should be. This page then shows what that choice asks for in every batch.')}</p>
                <button type="button" className={primaryButton} onClick={() => goToStep?.('rules')}>{t('setupWizard.qc.goChoose', 'Go to that step')}</button>
            </div>
        );
    }
    if (failed) return <Failed message={failed} />;
    const values = policy?.values;
    if (!values) return <p role="status" className="text-sm text-sf-muted">{t('setupReadiness.loading', 'Checking your setup…')}</p>;
    const mode = values['qc.mode'];
    const lines = [
        values['qc.maxBatchSize'] ? t('setupWizard.qc.batch', { count: values['qc.maxBatchSize'] }, 'A batch holds up to {count} samples.') : null,
        values['qc.blankPerBatch'] > 0 ? t('setupWizard.qc.blank', { count: values['qc.blankPerBatch'] }, '{count, plural, one {1 blank} other {# blanks}} in every batch.') : null,
        values['qc.duplicateEvery'] > 0 ? t('setupWizard.qc.duplicate', { count: values['qc.duplicateEvery'] }, 'A duplicate every {count} samples.') : null,
        values['qc.lrmPerBatch'] > 0 ? t('setupWizard.qc.lrm', { count: values['qc.lrmPerBatch'] }, '{count, plural, one {1 control sample} other {# control samples}} in every batch.') : null,
        values['qc.crmEveryNBatches'] > 0 ? t('setupWizard.qc.crm', { count: values['qc.crmEveryNBatches'] }, 'A certified reference material (CRM) every {count} batches, starting with the first.') : null
    ].filter(Boolean);
    const modeText = mode === 'REQUIRED_BLOCKING' ? t('setupWizard.qc.modeBlock', 'If a quality control result fails, the batch stops until someone decides what to do.')
        : mode === 'REQUIRED_WARN' ? t('setupWizard.qc.modeWarn', 'If a quality control result fails, you see a warning and can carry on.')
            : mode === 'OFF' ? t('setupWizard.qc.modeOff', 'Quality control checking is switched off.')
                : t('setupWizard.qc.modeAdvice', 'Quality control results are recorded as advice and never stop your work.');
    return (
        <div className="space-y-4">
            <ul className="list-disc pl-5 space-y-1.5 text-sm">
                {lines.length ? lines.map(line => <li key={line}>{line}</li>) : <li>{t('setupWizard.qc.none', 'No quality control samples are asked for in a batch.')}</li>}
                <li>{modeText}</li>
            </ul>
            {saved && !editing && <Saved message={t('setupWizard.qc.edit.saved', 'Saved. The list above shows your numbers.')} />}
            {editing ? (
                <QcNumbersForm labId={labId} policy={policy} reload={reload} onDirty={onDirty} t={t}
                    onCancel={() => setEditing(false)} onSaved={async () => { await load(); setEditing(false); setSaved(true); }} />
            ) : (
                <>
                    <p className="text-xs text-sf-muted">{policy.canEdit
                        ? t('setupWizard.qc.fineTune', 'You can change individual numbers here or return to Quality control to choose a different preset.')
                        : t('setupWizard.qc.fineTuneAsk', 'If your lab works with different numbers, ask your lab manager to change them.')}</p>
                    <div className="flex flex-wrap gap-3">
                        <button type="button" className={primaryButton} onClick={() => onNext?.()}>{t('setupWizard.qc.yes', "Yes, that's how we work")}</button>
                        {policy.canEdit && <button type="button" className={secondaryButton} onClick={() => { setSaved(false); setEditing(true); }}>{t('setupWizard.qc.edit.open', 'We use different numbers')}</button>}
                        {policy.canEdit && <button type="button" className={secondaryButton} onClick={() => goToStep('rules')}>{t('setupWizard.qc.changePreset', 'Return to Quality control')}</button>}
                    </div>
                </>
            )}
        </div>
    );
}

// ── 7. Instruments ──────────────────────────────────────────────────────────
// Everyday words for the instrument kinds the equipment register knows.
const INSTRUMENT_KINDS = [
    ['BALANCE', 'Balance'], ['PH_METER', 'pH meter'], ['EC_METER', 'Conductivity meter'], ['SPECTROMETER', 'Spectrophotometer'],
    ['OVEN', 'Drying oven'], ['SHAKER', 'Shaker'], ['AUTO_ANALYZER', 'Auto-analyser'], ['OTHER', 'Something else']
];
const today = () => new Date().toISOString().slice(0, 10);

// What the lab attests about a calibration. "Not sure" records nothing.
const CALIBRATION_OUTCOMES = [['', 'Not sure'], ['PASS', 'It passed'], ['FAIL', 'It failed']];
const attested = dates => Boolean(dates.calibrated) && ['PASS', 'FAIL'].includes(dates.outcome);

function CalibrationFields({ value, onChange, t }) {
    return (
        <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm space-y-1">
                <span className="font-semibold">{t('setupWizard.instruments.calibratedOn', 'Last calibrated on (if you know)')}</span>
                <input type="date" className={inputClass} max={today()} value={value.calibrated} onChange={e => onChange({ ...value, calibrated: e.target.value })} />
            </label>
            <label className="block text-sm space-y-1">
                <span className="font-semibold">{t('setupWizard.instruments.nextDue', 'Next calibration due (optional)')}</span>
                <input type="date" className={inputClass} min={value.calibrated || undefined} value={value.nextDue} onChange={e => onChange({ ...value, nextDue: e.target.value })} />
            </label>
        </div>
        {value.calibrated && (
            <fieldset className="text-sm space-y-1.5">
                <legend className="font-semibold">{t('setupWizard.instruments.outcome', 'What was the result of that calibration?')}</legend>
                <div className="flex flex-wrap gap-4">
                    {CALIBRATION_OUTCOMES.map(([code, word]) => (
                        <label key={code || 'unsure'} className="flex items-center gap-1.5 cursor-pointer">
                            <input type="radio" checked={(value.outcome || '') === code} onChange={() => onChange({ ...value, outcome: code })} />
                            {t(`setupWizard.instruments.outcomes.${code || 'UNSURE'}`, word)}
                        </label>
                    ))}
                </div>
                {!attested(value) && <p className="text-xs text-amber-700">{t('setupWizard.instruments.outcomeNeeded', 'No calibration is recorded until you say whether it passed or failed. You can record it later.')}</p>}
            </fieldset>
        )}
        </div>
    );
}

// Only what the manager attested is recorded: a date with "passed" or "failed".
function saveCalibration(equipmentId, dates, t) {
    return axios.post('/api/equipment/events', { equipmentId, eventType: 'CALIBRATION',
        summary: t('setupWizard.instruments.calibrationSummary', 'Calibration recorded during lab setup'),
        performedDate: dates.calibrated, details: '', outcome: dates.outcome, nextDueDate: dates.nextDue || '' });
}

function InstrumentsStep({ actingLabId, readiness, reload, t, onDirty }) {
    const blank = { assetType: 'BALANCE', name: '', serialNumber: '', calibrated: '', nextDue: '', outcome: '' };
    const [assets, setAssets] = useState([]), [form, setForm] = useState(blank), [calibrating, setCalibrating] = useState(null);
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState('');
    // A platform administrator sees and adds instruments for the lab being set up, not for every lab.
    const load = () => axios.get('/api/equipment', actingLabId ? { params: { labId: actingLabId } } : undefined)
        .then(res => setAssets(Array.isArray(res.data) ? res.data : [])).catch(() => {});
    useEffect(() => { load(); }, [actingLabId]);
    const kindWord = type => t(`setupWizard.instruments.kinds.${type}`, (INSTRUMENT_KINDS.find(([code]) => code === type) || [type, type])[1]);
    const change = next => { setForm(next); onDirty?.(Boolean(next.name.trim() || next.serialNumber.trim() || next.calibrated)); };
    const done = async () => { onDirty?.(false); await load(); await reload(); };
    const add = async event => {
        event.preventDefault();
        setSaving(true); setFailed('');
        try {
            const created = await axios.post('/api/equipment', { name: form.name.trim() || kindWord(form.assetType), assetType: form.assetType,
                manufacturer: '', model: '', serialNumber: form.serialNumber.trim(), internalAssetTag: '', locationId: '',
                ...(actingLabId && { labId: actingLabId }) });
            const id = created.data?.id || created.data?.asset?.id || created.data?.data?.id;
            if (attested(form) && id) await saveCalibration(id, form, t);
            setForm(blank);
            await done();
        } catch (err) { setFailed(apiError(t, err)); await load(); }
        finally { setSaving(false); }
    };
    const calibrate = async event => {
        event.preventDefault();
        setSaving(true); setFailed('');
        try { await saveCalibration(calibrating.id, calibrating, t); setCalibrating(null); await done(); }
        catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    return (
        <div className="space-y-4">
            {assets.length > 0 && (
                <ul className="divide-y divide-sf-divider border border-sf-divider rounded-md">
                    {assets.map(asset => (
                        <li key={asset.id} className="px-3 py-2 text-sm space-y-2">
                            <div className="flex items-center gap-3">
                                <span className="flex-1">
                                    <span className="font-semibold">{asset.name}</span>
                                    <span className="block text-xs text-sf-muted">
                                        {asset.qualification?.lastCalibrationDate
                                            ? t('setupWizard.instruments.lastCalibrated', { date: new Date(asset.qualification.lastCalibrationDate).toLocaleDateString() }, 'Last calibrated {date}')
                                            : t('setupWizard.instruments.noCalibration', 'No calibration recorded yet')}
                                    </span>
                                </span>
                                {calibrating?.id !== asset.id && (
                                    <button type="button" className="text-blue-700 font-semibold hover:underline" onClick={() => { setCalibrating({ id: asset.id, calibrated: today(), nextDue: '', outcome: '' }); onDirty?.(true); }}>
                                        {t('setupWizard.instruments.recordCalibration', 'Record a calibration')}
                                    </button>
                                )}
                            </div>
                            {calibrating?.id === asset.id && (
                                <form className="space-y-3 rounded-md bg-gray-50 dark:bg-white/5 p-3" onSubmit={calibrate}>
                                    <CalibrationFields value={calibrating} onChange={setCalibrating} t={t} />
                                    <div className="flex items-center gap-3">
                                        <button type="submit" className={primaryButton} disabled={saving || !attested(calibrating)}>{t('setupWizard.save', 'Save')}</button>
                                        <button type="button" className="text-sm hover:underline" onClick={() => { setCalibrating(null); onDirty?.(false); }}>{t('setupWizard.close', 'Close')}</button>
                                    </div>
                                </form>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            <form className="space-y-3 rounded-lg border border-sf-divider p-4" onSubmit={add}>
                <p className="font-semibold text-sm">{assets.length ? t('setupWizard.instruments.another', 'Add another instrument') : t('setupWizard.instruments.first', 'Add your first instrument')}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{t('setupWizard.instruments.kind', 'What is it?')}</span>
                        <select className={inputClass} value={form.assetType} onChange={e => change({ ...form, assetType: e.target.value })}>
                            {INSTRUMENT_KINDS.map(([code]) => <option key={code} value={code}>{kindWord(code)}</option>)}
                        </select>
                    </label>
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{t('setupWizard.instruments.name', 'The name your team calls it (optional)')}</span>
                        <input className={inputClass} value={form.name} placeholder={kindWord(form.assetType)} maxLength={120} onChange={e => change({ ...form, name: e.target.value })} />
                    </label>
                </div>
                <label className="block text-sm space-y-1">
                    <span className="font-semibold">{t('setupWizard.instruments.serial', 'Serial number (optional)')}</span>
                    <input className={inputClass} value={form.serialNumber} maxLength={120} onChange={e => change({ ...form, serialNumber: e.target.value })} />
                </label>
                <CalibrationFields value={form} onChange={change} t={t} />
                <div className="flex items-center gap-3">
                    <button type="submit" className={assets.length ? secondaryButton : primaryButton} disabled={saving}>
                        <Plus size={16} aria-hidden="true" />{saving ? t('setupWizard.saving', 'Saving…') : t('setupWizard.instruments.add', 'Add this instrument')}
                    </button>
                    <Failed message={failed} />
                </div>
            </form>
            <StepChecks readiness={readiness} stepKey="instruments" t={t} />
        </div>
    );
}

// ── 8. Control samples ──────────────────────────────────────────────────────────
function SoilForm({ labId, kind, line, materials, reload, t, onDirty }) {
    const existing = materials.filter(material => material.kind === kind && material.status === 'ACTIVE');
    const [target, setTarget] = useState(existing[0]?.id || 'new');
    const [soil, setSoil] = useState({ name: '', lotNumber: '' });
    const [values, setValues] = useState({});
    const [saving, setSaving] = useState(false), [saved, setSaved] = useState(''), [failed, setFailed] = useState('');
    const tests = line.params.tests || [];
    const filled = tests.filter(test => String(values[test.analysisCode] ?? '').trim());
    const save = async event => {
        event.preventDefault();
        setSaving(true); setSaved(''); setFailed('');
        try {
            let materialId = target;
            if (target === 'new') {
                const code = `${kind}-${soil.lotNumber.trim() || Date.now().toString(36)}`.slice(0, 60);
                const created = await axios.post('/api/reference-materials', { labId, kind, matrix: 'SOIL', code, name: soil.name.trim(), lotNumber: soil.lotNumber.trim() });
                materialId = created.data.data.id;
            }
            for (const test of filled) {
                await axios.post(`/api/reference-materials/${encodeURIComponent(materialId)}/values`, {
                    analysisCode: test.analysisCode, assignedValue: String(values[test.analysisCode]).trim(), unit: test.unit,
                    valueType: kind === 'CRM' ? 'CERTIFIED' : 'LAB_ASSIGNED'
                });
            }
            setValues({});
            onDirty?.(false);
            setSaved(t('setupWizard.saved', 'Saved.'));
            await reload();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    return (
        <form className="space-y-3 rounded-lg border border-sf-divider p-4" onSubmit={save}>
            <p className="text-sm">{checkText(t, line)}</p>
            {existing.length > 0 && (
                <label className="block text-sm space-y-1">
                    <span className="font-semibold">{t('setupWizard.soils.which', 'Which material are these values for?')}</span>
                    <select className={inputClass} value={target} onChange={e => setTarget(e.target.value)}>
                        {existing.map(material => <option key={material.id} value={material.id}>{material.name} ({material.lotNumber})</option>)}
                        <option value="new">{t('setupWizard.soils.newSoil', 'A new one')}</option>
                    </select>
                </label>
            )}
            {target === 'new' && (
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{kind === 'CRM' ? t('setupWizard.soils.crmName', 'Name of the certified reference material') : t('setupWizard.soils.lrmName', 'Name of your control sample')}</span>
                        <input className={inputClass} value={soil.name} onChange={e => setSoil({ ...soil, name: e.target.value })} required maxLength={120} />
                    </label>
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{t('setupWizard.soils.lot', 'Bottle or lot number')}</span>
                        <input className={inputClass} value={soil.lotNumber} onChange={e => setSoil({ ...soil, lotNumber: e.target.value })} required maxLength={60} />
                    </label>
                </div>
            )}
            <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-sf-muted"><th className="py-1">{t('setupWizard.soils.test', 'Analysis')}</th><th className="py-1 w-40">{t('setupWizard.soils.value', 'Known value')}</th></tr></thead>
                <tbody className="divide-y divide-sf-divider">
                    {tests.map(test => (
                        <tr key={test.analysisCode}>
                            <td className="py-1.5 pr-2">{test.name}</td>
                            <td className="py-1.5">
                                <span className="flex items-center gap-1.5">
                                    <input className={inputClass} inputMode="decimal" value={values[test.analysisCode] ?? ''}
                                        aria-label={test.name} onChange={e => { setValues({ ...values, [test.analysisCode]: e.target.value }); onDirty?.(true); }} />
                                    <span className="text-xs text-sf-muted whitespace-nowrap">{String(test.unit || '').replace(/_/g, ' ')}</span>
                                </span>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p className="text-xs text-sf-muted">{t('setupWizard.soils.partial', 'Fill in the values you have. You can add the rest later.')}</p>
            <div className="flex items-center gap-3">
                <button type="submit" className={primaryButton} disabled={saving || !filled.length}>{t('setupWizard.save', 'Save')}</button>
                <Saved message={saved} /><Failed message={failed} />
            </div>
        </form>
    );
}

function ReferenceSoilsStep({ labId, readiness, reload, t, onDirty }) {
    const [materials, setMaterials] = useState([]);
    useEffect(() => {
        axios.get('/api/reference-materials', { params: { labId } }).then(res => setMaterials(res.data.data || [])).catch(() => {});
    }, [labId, readiness.evaluatedAt]);
    const lines = readiness.steps.find(step => step.key === 'referenceSoils')?.checks || [];
    if (!lines.length) {
        return <p className="text-sm">{t('setupWizard.soils.notNeeded', "With the choice you made, your batches don't need a control sample. Nothing to do here.")}</p>;
    }
    return (
        <div className="space-y-4">
            <p className="text-sm">{t('setupWizard.soils.explain', 'A control sample is a soil your lab keeps and already knows the result for (an in-house reference material). You analyse it with every batch to confirm the results are right. A certified reference material (CRM) is a bought soil that comes with a certificate of its values.')}</p>
            {lines.map(line => line.status === 'ok'
                ? <p key={line.code} className="text-sm flex items-center gap-2"><CheckCircle2 size={18} className="text-emerald-600" aria-hidden="true" />{checkText(t, line)}</p>
                : <SoilForm key={line.code} labId={labId} kind={line.code === 'CERTIFIED_SOIL_VALUE' ? 'CRM' : 'LRM'} line={line} materials={materials} reload={reload} t={t} onDirty={onDirty} />)}
        </div>
    );
}

// ── 9. Team ─────────────────────────────────────────────────────────────────
const JOB_WORDS = {
    LAB_MANAGER: 'Checks and signs results',
    SAMPLE_RECEPTION: 'Receives samples',
    LAB_TECHNICIAN: 'Does the analyses',
    AUDIT_USER: 'Quality checks'
};

// #508: how often the team step looks again while someone still has to open their link.
const TEAM_REFRESH_MS = 20000;

// The readiness service includes PERSON_AUDITS only when the step is
// required, even if an auditor has already joined.
function SimpleReportStep({ readiness, t }) {
    if (readiness.mode !== 'SIMPLE') return null;
    const required = readiness.steps.some(step => step.checks.some(row => row.code === 'PERSON_AUDITS'));
    return <p className="text-sm font-semibold">{required
        ? t('setupWizard.team.auditorRequired', 'After the manager approves the sample, a separate auditor must give the OK before a report can be issued.')
        : t('auditorOk.stepOff', "Your lab works without the auditor's OK. The manager's approval is final, and each certificate says it was not audited.")}</p>;
}

function TeamStep({ labId, readiness, reload, t, onDirty }) {
    const [staff, setStaff] = useState([]), [roles, setRoles] = useState([]), [invited, setInvited] = useState([]);
    const [pending, setPending] = useState([]), [refreshing, setRefreshing] = useState(false), [busyInvite, setBusyInvite] = useState('');
    const [form, setForm] = useState({ name: '', email: '', role: '' }), [copied, setCopied] = useState('');
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState('');
    const needsManager = readiness.steps.find(step => step.key === 'team')?.checks.some(row => row.code === 'PERSON_SIGNS' && row.status !== 'ok');
    const simple = readiness.mode === 'SIMPLE';
    const lab = encodeURIComponent(labId);
    const load = () => Promise.all([
        axios.get(`/api/labs/${lab}/staff`).then(res => setStaff(Array.isArray(res.data) ? res.data : [])).catch(() => {}),
        axios.get(`/api/staff/invitations?labId=${lab}`)
            .then(res => setPending((Array.isArray(res.data) ? res.data : []).filter(row => !row.isExpired)))
            .catch(() => {})
    ]);
    // The invited person opens their link in another window or device, so the
    // wizard is never told. Look again when the user comes back, and every few
    // seconds while an invitation is still waiting.
    const refresh = async () => {
        setRefreshing(true);
        try { await Promise.all([load(), reload()]); } finally { setRefreshing(false); }
    };
    const refreshRef = React.useRef(refresh);
    refreshRef.current = refresh;
    useEffect(() => {
        const onBack = () => { if (document.visibilityState !== 'hidden') refreshRef.current(); };
        window.addEventListener('focus', onBack);
        document.addEventListener('visibilitychange', onBack);
        return () => { window.removeEventListener('focus', onBack); document.removeEventListener('visibilitychange', onBack); };
    }, []);
    useEffect(() => {
        if (!pending.length) return undefined;
        const timer = setInterval(() => { if (document.visibilityState !== 'hidden') refreshRef.current(); }, TEAM_REFRESH_MS);
        return () => clearInterval(timer);
    }, [pending.length]);
    // A link is shown only while its invitation is still waiting.
    const pendingEmails = new Set(pending.map(row => String(row.email || '').toLowerCase()));
    const shownLinks = invited.filter(person => !person.email || pendingEmails.has(person.email));
    const linkFromResult = result => {
        const path = result.activationUrl || (result.token ? `/activate?token=${result.token}` : '');
        return path.startsWith('/') ? `${window.location.origin}${path}` : path;
    };
    const newLink = async row => {
        setBusyInvite(row.id); setFailed('');
        try {
            const res = await axios.post(`/api/staff/invitations/${encodeURIComponent(row.id)}/reissue`, {});
            const result = res.data?.invitation || res.data || {};
            const email = String(row.email || '').toLowerCase();
            setInvited(list => [...list.filter(person => person.email !== email), { name: row.name || row.email, email, role: row.role, link: linkFromResult(result) }]);
            await load();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setBusyInvite(''); }
    };
    const cancelInvite = async row => {
        setBusyInvite(row.id); setFailed('');
        try {
            await axios.post(`/api/staff/invitations/${encodeURIComponent(row.id)}/revoke`, {});
            const email = String(row.email || '').toLowerCase();
            setInvited(list => list.filter(person => person.email !== email));
            await refresh();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setBusyInvite(''); }
    };
    useEffect(() => {
        load();
        axios.get(`/api/access/assignable-roles?labId=${encodeURIComponent(labId)}`).then(res => {
            // Setup offers the jobs inside the lab. Other kinds of access are given from the Admin Panel.
            const list = (res.data?.assignableRoles || []).map(row => row.key || row.role).filter(role => JOB_WORDS[role])
                .filter(role => !simple || SIMPLE_JOBS.includes(role));
            setRoles(list);
            // A lab with nobody to sign results needs its manager first; after that, technicians are the usual next people.
            const first = needsManager && list.includes('LAB_MANAGER') ? 'LAB_MANAGER' : list.includes('LAB_TECHNICIAN') ? 'LAB_TECHNICIAN' : list[0] || '';
            setForm(current => ({ ...current, role: current.role || first }));
        }).catch(() => {});
    }, [labId, simple]);
    const jobWord = role => simple && role === 'AUDIT_USER'
        ? t('setupWizard.team.auditorJob', 'Auditor')
        : t(`setupWizard.team.jobs.${role}`, JOB_WORDS[role] || role);
    const change = next => { setForm(next); onDirty?.(Boolean(next.name.trim() || next.email.trim())); };
    const invite = async event => {
        event.preventDefault();
        setSaving(true); setFailed('');
        try {
            const res = await axios.post('/api/staff/invitations', { name: form.name.trim(), email: form.email.trim().toLowerCase(), role: form.role, labId });
            const result = res.data?.invitation || res.data || {};
            const link = linkFromResult(result);
            setInvited(list => [...list, { name: form.name.trim(), email: form.email.trim().toLowerCase(), role: form.role, link }]);
            setForm({ name: '', email: '', role: form.role });
            onDirty?.(false);
            await Promise.all([load(), reload()]);
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    const copy = async link => {
        try { await navigator.clipboard.writeText(link); setCopied(link); setTimeout(() => setCopied(''), 2500); } catch { /* the link stays visible to copy by hand */ }
    };
    return (
        <div className="space-y-4">
            <SimpleReportStep readiness={readiness} t={t} />
            {(staff.length > 0 || pending.length > 0) && (
                <ul className="divide-y divide-sf-divider border border-sf-divider rounded-md" data-testid="team-list">
                    {staff.filter(person => person.isActive).map(person => (
                        <li key={person.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                            <span className="flex-1 font-semibold">{person.name || person.username}</span>
                            <span className="text-xs text-sf-muted">{jobWord(person.role)}</span>
                        </li>
                    ))}
                    {pending.map(row => (
                        <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm" data-testid="team-pending">
                            <span className="flex-1 min-w-0">
                                <span className="font-semibold">{row.name || row.email}</span>
                                <span className="block text-xs text-sf-muted">{t('setupWizard.team.pending', 'Invited. Waiting for them to open their link.')}</span>
                            </span>
                            <span className="text-xs text-sf-muted">{jobWord(row.role)}</span>
                            <button type="button" className="text-xs font-semibold text-blue-700 hover:underline disabled:opacity-50" disabled={Boolean(busyInvite)} onClick={() => newLink(row)}>
                                {t('setupWizard.team.newLink', 'Make a new link')}
                            </button>
                            <button type="button" className="text-xs font-semibold text-red-700 hover:underline disabled:opacity-50" disabled={Boolean(busyInvite)} onClick={() => cancelInvite(row)}>
                                {t('setupWizard.team.cancelInvite', 'Cancel invitation')}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {shownLinks.map(person => (
                <div key={person.link || person.name} role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 p-3 text-sm space-y-2">
                    <p className="font-semibold">{t('setupWizard.team.invited', { name: person.name }, 'Send this link to {name}. It works once and lets them choose their own password.')}</p>
                    <div className="flex flex-wrap items-center gap-2">
                        <input readOnly className={`${inputClass} flex-1 min-w-0 font-mono text-xs`} value={person.link} aria-label={t('setupWizard.team.linkFor', { name: person.name }, 'Link for {name}')} onFocus={e => e.target.select()} />
                        <button type="button" className={secondaryButton} onClick={() => copy(person.link)}>{copied === person.link ? t('setupWizard.team.copied', 'Copied') : t('setupWizard.team.copy', 'Copy the link')}</button>
                    </div>
                    <p className="text-xs">{t('setupWizard.team.linkOnce', 'Copy it now. For safety the link is shown only here.')}</p>
                    {person.role === 'LAB_MANAGER' && <p className="text-xs">{t('setupWizard.team.managerInvited', 'When a lab manager signs in for the first time, this setup opens for them, with everything already answered kept.')}</p>}
                </div>
            ))}
            <form className="space-y-3 rounded-lg border border-sf-divider p-4" onSubmit={invite}>
                <p className="font-semibold text-sm">{t('setupWizard.team.add', 'Add a person')}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{t('setupWizard.team.name', 'Full name')}</span>
                        <input className={inputClass} value={form.name} required maxLength={120} onChange={e => change({ ...form, name: e.target.value })} />
                    </label>
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{t('setupWizard.team.email', 'Email')}</span>
                        <input type="email" className={inputClass} value={form.email} required maxLength={200} onChange={e => change({ ...form, email: e.target.value })} />
                    </label>
                </div>
                <label className="block text-sm space-y-1">
                    <span className="font-semibold">{t('setupWizard.team.job', 'What do they do?')}</span>
                    <select className={inputClass} value={form.role} required onChange={e => change({ ...form, role: e.target.value })}>
                        {roles.map(role => <option key={role} value={role}>{jobWord(role)}</option>)}
                    </select>
                </label>
                <div className="flex items-center gap-3">
                    <button type="submit" className={secondaryButton} disabled={saving || !form.role}><Plus size={16} aria-hidden="true" />{saving ? t('setupWizard.saving', 'Saving…') : t('setupWizard.team.addButton', 'Add and get their link')}</button>
                    <Failed message={failed} />
                </div>
                <p className="text-xs text-sf-muted">{t('setupWizard.team.linkHint', 'Each person gets a link that works once. Send it to them by email or message. They choose their own password.')}</p>
            </form>
            {pending.length > 0 && <p className="text-xs text-sf-muted">{t('setupWizard.team.newLinkHint', 'A new link replaces the old one, which stops working.')}</p>}
            <StepChecks readiness={readiness} stepKey="team" t={t} />
            <div className="flex justify-end">
                <button type="button" className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline disabled:opacity-50" onClick={refresh} disabled={refreshing}>
                    <RefreshCw size={14} aria-hidden="true" className={refreshing ? 'animate-spin' : ''} />
                    {t('setupWizard.team.refresh', 'Check again')}
                </button>
            </div>
        </div>
    );
}

// ── 10. Connections ──────────────────────────────────────────────────────────
function saveAnswer(labId, answer) {
    return axios.post(`/api/labs/${encodeURIComponent(labId)}/setup/answers`, answer);
}

function ConnectionsStep({ labId, readiness, reload, t, onNext, onDirty }) {
    const answer = readiness.answers?.kobo || null;
    const [saving, setSaving] = useState(''), [failed, setFailed] = useState('');
    const choose = async value => {
        setSaving(value); setFailed('');
        try {
            await saveAnswer(labId, { kobo: value });
            await reload();
            if (value === 'NO') onNext?.({ saved: true });
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(''); }
    };
    const choice = (value, label) => (
        <button type="button" onClick={() => choose(value)} disabled={Boolean(saving)} aria-pressed={answer === value}
            className={`rounded-lg border-2 px-5 py-3 text-sm font-semibold ${answer === value ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-900/20' : 'border-sf-divider hover:border-emerald-400'}`}>
            {saving === value ? t('setupWizard.saving', 'Saving…') : label}
        </button>
    );
    return (
        <div className="space-y-4 text-sm">
            <p>{t('setupWizard.connections.explain', 'KoboToolbox is a phone app some projects use to record samples in the field. If you use it, the samples can arrive at reception by themselves.')}</p>
            <div className="flex flex-wrap gap-3">
                {choice('YES', t('setupWizard.connections.yes', 'Yes, we use it'))}
                {choice('NO', t('setupWizard.connections.no', "No, we don't"))}
            </div>
            {answer === 'YES' && <KoboSetup labId={labId} active={readiness.active} reload={reload} t={t} onDirty={onDirty} />}
            <Failed message={failed} />
            <StepChecks readiness={readiness} stepKey="connections" t={t} />
        </div>
    );
}

// ── 11. Try it ──────────────────────────────────────────────────────────────
function TryItStep({ labId, readiness, reload, t }) {
    const noPrinter = readiness.answers?.labelPrinter === 'NONE';
    const done = !noPrinter && readiness.steps.find(step => step.key === 'tryIt')?.checks.every(row => row.status === 'ok');
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState('');
    const answer = async value => {
        setSaving(true); setFailed('');
        try { await saveAnswer(labId, { labelPrinter: value }); await reload(); }
        catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    if (noPrinter) {
        return (
            <div className="space-y-3 text-sm">
                <p role="status" className="rounded-lg border border-sf-divider p-3">
                    {t('setupWizard.tryIt.noPrinterChosen', "You told us your lab doesn't print labels. You can still write the sample code on each bag by hand. Nothing to do here.")}
                </p>
                <button type="button" className={secondaryButton} onClick={() => answer('HAS')} disabled={saving}>{t('setupWizard.tryIt.hasPrinter', 'We do have a label printer')}</button>
                <Failed message={failed} />
            </div>
        );
    }
    return (
        <div className="space-y-4">
            <LabelTest labId={labId} labName={readiness.labName} done={done} reload={reload} t={t} />
            {!done && (
                <div className="border-t border-sf-divider pt-4 space-y-2 text-sm">
                    <button type="button" className={secondaryButton} onClick={() => answer('NONE')} disabled={saving}>{t('setupWizard.tryIt.noPrinter', "We don't print labels")}</button>
                    <Failed message={failed} />
                </div>
            )}
        </div>
    );
}

// ── 12. Ready ───────────────────────────────────────────────────────────────
// In a network of labs every new laboratory starts switched off, and reception
// cannot give a sample its code. Opening the lab at the end of setup switches it
// on (the server does it), so until then the wizard says so.
function SwitchOn({ readiness, t }) {
    // A paused or closed laboratory is a real stop, and only a platform administrator lifts it.
    const paused = readiness.steps.find(step => step.key === 'switchOn')?.checks.some(check => check.code === 'LAB_SWITCHED_ON');
    if (!paused && !readiness.switchesOnWhenOpened) return null;
    return (
        <div role="status" data-testid="wizard-switch-on" className="rounded-lg border border-amber-300 bg-amber-50 text-amber-900 p-4 space-y-2 text-sm print:hidden">
            <p className="font-semibold">{t('setupWizard.switchOn.title', { name: readiness.labName }, '{name} is not switched on yet.')}</p>
            <p>{paused ? t('setupWizard.switchOn.paused', 'This laboratory was paused or closed. A network administrator switches it back on from Lab Management.')
                : t('setupWizard.switchOn.auto', 'A new laboratory starts switched off, so no real sample is received by accident. It switches on by itself when you open the lab with the button at the bottom of this page. Until then reception cannot give a sample its code.')}</p>
        </div>
    );
}

function ReadyStep({ labId, readiness, reload, t }) {
    const rows = readiness.steps.flatMap(step => step.checks.map(row => ({ ...row, step: step.key })));
    // Switching the lab on has its own card below; the list keeps the jobs the manager does in a step.
    const blocks = rows.filter(row => row.status === 'block' && row.code !== 'LAB_SWITCHED_ON'), later = rows.filter(row => row.status === 'later');
    const tone = readiness.ready ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900';
    const stepIndex = row => WIZARD_STEPS.findIndex(step => step.readinessKey === row.step && (!step.codes || step.codes.includes(row.code)));
    const link = row => {
        const params = new URLSearchParams(window.location.search);
        params.set('step', WIZARD_STEPS[stepIndex(row)]?.key || 'welcome');
        return `?${params.toString()}`;
    };
    const practiceLink = `/setup/practice?labId=${encodeURIComponent(labId)}`;
    return (
        <div className="space-y-4">
            {readiness.opened && readiness.ready && (
                <div role="status" data-testid="wizard-finished" className="rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 p-5 space-y-3">
                    <p className="text-lg font-bold flex items-center gap-2"><CheckCircle2 size={22} aria-hidden="true" />{t('setupWizard.ready.openTitle', { name: readiness.labName }, '{name} is open.')}</p>
                    <p className="text-sm">{t('setupWizard.ready.openBody', 'Setup is finished. The system is ready for your first real sample. To change an answer later, open "Lab setup" in the menu.')}</p>
                    <div className="flex flex-wrap gap-3 print:hidden">
                        <Link to="/reception" className={primaryButton}>{t('setupWizard.ready.firstSample', 'Receive your first sample')}</Link>
                        <button type="button" className={secondaryButton} onClick={() => window.print()}>{t('setupWizard.ready.print', 'Print this summary')}</button>
                    </div>
                </div>
            )}
            <p role="status" className={`border rounded-lg p-4 font-semibold ${tone}`}>{resultSentence(t, readiness)}</p>
            <SwitchOn readiness={readiness} t={t} />
            <SimpleReportStep readiness={readiness} t={t} />
            <div className="rounded-lg border border-sf-divider p-4 space-y-2 text-sm print:hidden" data-testid="wizard-practice">
                <p className="font-semibold">{t('setupWizard.ready.practiceTitle', 'Want to see it work first?')}</p>
                <p>{t('setupWizard.ready.practiceBody', 'Walk one pretend sample from reception to a certificate, with your own analyses and quality control numbers. It takes about five minutes and nothing is saved.')}</p>
                <Link to={practiceLink} className={secondaryButton}>{t('setupWizard.ready.practice', 'Try a practice sample')}</Link>
            </div>
            {blocks.length > 0 && (
                <div className="space-y-2">
                    <h2 className="font-semibold">{t('setupWizard.ready.mustDo', 'Still to do before the first real sample')}</h2>
                    <ul className="space-y-1.5">
                        {blocks.map(row => (
                            <li key={`${row.code}-${row.params?.analysisCode || ''}`} className="flex items-start gap-2 text-sm">
                                <Circle size={18} className="text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                                <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-start">
                                    <span className="flex-1">{checkText(t, row)}</span>
                                    <div className="flex flex-wrap gap-x-4 gap-y-2 font-semibold text-blue-700">
                                        <Link to={link(row)} className="hover:underline">{t('setupWizard.ready.goThere', 'Go to this step')}</Link>
                                        {row.code === 'PERSON_AUDITS' && (
                                            <Link to={`/lab-policies?labId=${encodeURIComponent(labId)}`} className="hover:underline">{t('policies.title', 'Policies')}</Link>
                                        )}
                                    </div>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {later.length > 0 && (
                <div className="space-y-2">
                    <h2 className="font-semibold">{t('setupWizard.ready.later', 'You can finish these later')}</h2>
                    <ul className="space-y-1.5">
                        {later.map(row => (
                            <li key={`${row.code}-${row.params?.analysisCode || ''}`} className="flex items-start gap-2 text-sm">
                                <Clock size={18} className="text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                                <span>{checkText(t, row)}</span>
                            </li>
                        ))}
                    </ul>
                    <p className="text-xs text-sf-muted">{t('setupWizard.ready.reminder', 'They stay on your dashboard until they are done.')}</p>
                </div>
            )}
        </div>
    );
}

export const WIZARD_STEPS = [
    { key: 'welcome', short: 'Welcome', question: "Let's get your lab ready", why: 'When you finish, a real sample can go from reception to a signed certificate. The time left is shown at the top.', Component: WelcomeStep, ownsNext: true },
    { key: 'version', short: 'Version', question: 'Which version suits your lab?', why: 'The simple version shows only what the basic work of a soil lab needs. The full version shows everything.', Component: VersionStep },
    { key: 'lab', readinessKey: 'lab', short: 'Your lab', question: 'Tell us about your lab', why: 'This name appears on every certificate you send.', Component: LabStep, ownsNext: true,
        skipNote: 'Until this is done, certificates show "My Laboratory" and staff have nobody to write to for help.' },
    { key: 'rules', readinessKey: 'rules', short: 'Quality control', question: 'How strict should quality control be?', why: 'This decides what happens when a quality control result in a batch looks wrong.', Component: RulesStep,
        skipNote: 'Until you choose, the system works as Strict.' },
    { key: 'tests', readinessKey: 'tests', codes: ['ANALYSES_CHOSEN'], short: 'Analyses', question: 'Which analyses does your lab run?', why: 'Tick them once. Everything after this, from reception to control samples, follows your list.', Component: AnalysesStep, ownsNext: true,
        skipNote: 'Until you tick your analyses, the next steps ask about every analysis in the catalogue packages, including ones you may not run.' },
    { key: 'packages', readinessKey: 'tests', codes: ['TEST_GROUP', 'TEST_GROUP_NOT_ORDERABLE'], short: 'Packages', question: 'How does reception order your analyses?', why: 'An analysis package holds the analyses you usually order together, so reception can order them in one click.', Component: PackagesStep,
        skipNote: 'Reception cannot order analyses until there is at least one analysis package.' },
    { key: 'qc', readinessKey: 'rules', short: 'In every batch', question: 'Is this how you check a batch?', why: 'Quality control (QC) means the blanks, duplicates and control samples in a batch. These numbers come from the choice you made.', Component: QcStep, ownsNext: true,
        skipNote: 'Until you choose, the system works as Strict.' },
    { key: 'instruments', readinessKey: 'instruments', short: 'Instruments', question: 'Which instruments do you use?', why: 'Add your balance, pH meter and so on, and when each one was last calibrated.', Component: InstrumentsStep,
        skipNote: 'Results for analyses that need an instrument cannot be recorded until one is added and calibrated.' },
    { key: 'referenceSoils', readinessKey: 'referenceSoils', short: 'Control samples', question: 'Do you have a control sample?', why: 'Your batches use it to show that the results are right.', Component: ReferenceSoilsStep,
        skipNote: 'Batches for these analyses will stop at quality control until the values are entered. If you have no control sample yet, go back and choose Relaxed.' },
    { key: 'team', readinessKey: 'team', short: 'Team', question: 'Who works in your lab?', why: 'Add each person and what they do. Everyone gets their own login.', Component: TeamStep,
        skipNote: 'Add the required team members before opening the lab.' },
    { key: 'connections', readinessKey: 'connections', short: 'Field samples', question: 'Do you collect samples with KoboToolbox?', why: 'Only some labs use this.', Component: ConnectionsStep, answerIsEnough: true },
    { key: 'tryIt', readinessKey: 'tryIt', short: 'Labels', question: 'Does your label printer work?', why: 'Print one test label and scan it back. If that works, your printer and scanner are ready.', Component: TryItStep },
    { key: 'ready', short: 'Ready', question: 'Is your lab ready?', why: 'Here is what is done and what is left.', Component: ReadyStep, skippable: false }
];

const RANK = { ok: 0, later: 1, block: 2 };

// The readiness answer for one wizard step: ok, later, block, or null when the step has no check.
// True when every line of this page that is not done waits on someone else,
// such as invited people who have not opened their link yet. The manager has
// finished the page, so the wizard offers Next instead of "Skip for now".
export function waitsOnOthers(step, readiness) {
    if (!step.readinessKey || !readiness) return false;
    const found = readiness.steps.find(row => row.key === step.readinessKey);
    const open = (found?.checks || []).filter(row => (!step.codes || step.codes.includes(row.code)) && row.status !== 'ok');
    return open.length > 0 && open.every(isWaitingOnSomeoneElse);
}

export function stepState(step, readiness) {
    if (step.key === 'ready') return readiness.ready ? 'ok' : 'block';
    if (!step.readinessKey) return null;
    // Not answered yet is not the same as done.
    if (step.key === 'connections' && !readiness.answers?.kobo) return null;
    const found = readiness.steps.find(row => row.key === step.readinessKey);
    // Two wizard pages can share one readiness step; each answers for its own lines.
    const rows = (found?.checks || []).filter(row => !step.codes || step.codes.includes(row.code));
    if (!rows.length) return step.codes?.includes('ANALYSES_CHOSEN') ? null : 'ok';
    return rows.reduce((worst, row) => (RANK[row.status] > RANK[worst] ? row.status : worst), 'ok');
}
