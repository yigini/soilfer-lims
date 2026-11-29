import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { CheckCircle2, Circle, Clock, Plus, Search } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import InviteStaffModal from '../staff/InviteStaffModal';
import RegisterAssetModal from '../equipment/RegisterAssetModal';
import LogEventModal from '../equipment/LogEventModal';
import { checkText, fixHref } from './readinessText';
import { resultSentence } from './useLabReadiness';

// Audit reason for every change the wizard saves. Kept in English, like other audit reasons.
export const WIZARD_REASON = 'Initial lab setup (setup wizard)';

const STATUS_STYLE = {
    ok: { Icon: CheckCircle2, tone: 'text-emerald-600' },
    later: { Icon: Clock, tone: 'text-amber-600' },
    block: { Icon: Circle, tone: 'text-red-600' }
};

function apiError(t, err) {
    return err?.response?.data?.error || err?.response?.data?.message || t('setupWizard.saveFailed', 'That did not save. Please check and try again.');
}

const inputClass = 'w-full border border-sf-divider rounded-md px-3 py-2 text-sm bg-white dark:bg-transparent';
const primaryButton = 'inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold disabled:opacity-50';
const secondaryButton = 'inline-flex items-center gap-1.5 rounded-md border border-sf-divider px-3 py-2 text-sm font-semibold hover:bg-gray-50 dark:hover:bg-white/5';

function StepChecks({ readiness, stepKey, t, showFix = false }) {
    const rows = readiness.steps.find(step => step.key === stepKey)?.checks || [];
    if (!rows.length) return null;
    return (
        <ul className="space-y-2 border-t border-sf-divider pt-4" aria-label={t('setupWizard.whereYouAre', 'Where you are')}>
            {rows.map(row => {
                const { Icon, tone } = STATUS_STYLE[row.status] || STATUS_STYLE.block;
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
            <ul className="list-disc pl-5 space-y-1.5 text-sm">
                <li>{t('setupWizard.welcome.point1', 'We ask one simple question at a time about how your lab works.')}</li>
                <li>{t('setupWizard.welcome.point2', 'Most answers are already filled in. If they look right, just press Next.')}</li>
                <li>{t('setupWizard.welcome.point3', 'Everything saves as you go. You can stop and come back later.')}</li>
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

function LabStep({ labId, readiness, reload, t }) {
    const profile = readiness.profile || {};
    const guessZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
    const [form, setForm] = useState(() => ({
        name: profile.name === 'My Laboratory' ? '' : profile.name || '',
        city: profile.city || '', email: profile.email || '', timezone: profile.timezone || guessZone || ''
    }));
    const [saving, setSaving] = useState(false), [saved, setSaved] = useState(''), [failed, setFailed] = useState('');
    const zones = useMemo(timeZones, []);
    const save = async event => {
        event.preventDefault();
        setSaving(true); setSaved(''); setFailed('');
        try {
            await axios.patch(`/api/labs/${encodeURIComponent(labId)}/profile`, {
                name: form.name.trim(), city: form.city.trim() || null, email: form.email.trim() || null, timezone: form.timezone || null
            });
            setSaved(t('setupWizard.saved', 'Saved.'));
            await reload();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    const field = (key, label, props = {}) => (
        <label className="block text-sm space-y-1">
            <span className="font-semibold">{label}</span>
            <input className={inputClass} value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })} {...props} />
        </label>
    );
    return (
        <form className="space-y-4" onSubmit={save}>
            {field('name', t('setupWizard.lab.name', "Your lab's name, as it should appear on certificates"), { required: true, maxLength: 200 })}
            {field('city', t('setupWizard.lab.city', 'City'), { maxLength: 120 })}
            <label className="block text-sm space-y-1">
                <span className="font-semibold">{t('setupWizard.lab.timezone', 'Time zone')}</span>
                <select className={inputClass} value={form.timezone} onChange={e => setForm({ ...form, timezone: e.target.value })} required>
                    <option value="">{t('setupWizard.lab.chooseTimezone', 'Choose your time zone')}</option>
                    {zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
                </select>
            </label>
            {field('email', t('setupWizard.lab.email', 'Email your staff can write to for help'), { type: 'email', required: true, maxLength: 200 })}
            <p className="text-xs text-sf-muted">
                {t('setupWizard.lab.logoHint', 'Your logo can be added later from')}{' '}
                <Link className="text-blue-700 hover:underline" to="/admin?tab=branding">{t('setupWizard.lab.logoLink', 'Branding')}</Link>.
            </p>
            <div className="flex items-center gap-3">
                <button type="submit" className={primaryButton} disabled={saving}>{t('setupWizard.save', 'Save')}</button>
                <Saved message={saved} /><Failed message={failed} />
            </div>
            <StepChecks readiness={readiness} stepKey="lab" t={t} />
        </form>
    );
}

// ── 3. How careful ──────────────────────────────────────────────────────────
const PRESET_CARDS = [
    { code: 'BASIC', title: 'Relaxed', body: 'Warns you when a check looks wrong, but lets you carry on. Good while your team is learning.', tag: 'Good while learning' },
    { code: 'ISO17025_STRICT', title: 'Strict', body: 'Stops the batch when a check fails, and asks for a check soil and a certified soil, like an ISO 17025 audit expects.' },
    { code: 'ADVISORY', title: 'Just keep track', body: 'Records your checks and shows advice, but never stops your work.' }
];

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

// ── 4. Tests ────────────────────────────────────────────────────────────────
function TestsStep({ readiness, reload, t }) {
    const [groups, setGroups] = useState([]), [analyses, setAnalyses] = useState([]);
    const [making, setMaking] = useState(false), [name, setName] = useState(''), [picked, setPicked] = useState([]), [search, setSearch] = useState('');
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState('');
    const load = async () => {
        const [g, a] = await Promise.all([axios.get('/api/config/groups'), axios.get('/api/config/analyses', { params: { orderable: 'true' } })]);
        setGroups(Array.isArray(g.data) ? g.data : []);
        setAnalyses(Array.isArray(a.data) ? a.data : []);
    };
    useEffect(() => { load().catch(() => {}); }, []);
    const names = new Map(analyses.map(row => [row.code, row.name]));
    const visible = analyses.filter(row => !search || `${row.name} ${row.code}`.toLowerCase().includes(search.toLowerCase()));
    const toggle = code => setPicked(list => list.includes(code) ? list.filter(c => c !== code) : [...list, code]);
    const create = async event => {
        event.preventDefault();
        setSaving(true); setFailed('');
        try {
            const id = `grp-${(globalThis.crypto?.randomUUID?.() || Date.now().toString(36))}`;
            await axios.post('/api/config/groups', { id, name: name.trim(), analyses: picked });
            setMaking(false); setName(''); setPicked([]);
            await Promise.all([load(), reload()]);
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };
    return (
        <div className="space-y-4">
            {groups.length > 0 && (
                <ul className="space-y-2">
                    {groups.map(group => (
                        <li key={group.id} className="rounded-md border border-sf-divider p-3">
                            <p className="font-semibold text-sm flex items-center gap-2">
                                {group.orderable ? <CheckCircle2 size={16} className="text-emerald-600" aria-hidden="true" /> : <Circle size={16} className="text-amber-600" aria-hidden="true" />}
                                {group.name}
                            </p>
                            <p className="text-xs text-sf-muted mt-1">{group.analyses.map(code => names.get(code) || code).join(', ')}</p>
                        </li>
                    ))}
                </ul>
            )}
            {!making && <button type="button" className={secondaryButton} onClick={() => setMaking(true)}><Plus size={16} aria-hidden="true" />{t('setupWizard.tests.make', 'Make a new group of tests')}</button>}
            {making && (
                <form className="space-y-3 rounded-lg border border-sf-divider p-4" onSubmit={create}>
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{t('setupWizard.tests.groupName', 'Name of the group, for example "Basic fertility"')}</span>
                        <input className={inputClass} value={name} onChange={e => setName(e.target.value)} required maxLength={120} />
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                        <Search size={16} aria-hidden="true" />
                        <input className={inputClass} placeholder={t('setupWizard.tests.search', 'Find a test')} value={search} onChange={e => setSearch(e.target.value)} />
                    </label>
                    <div className="max-h-72 overflow-y-auto border border-sf-divider rounded-md divide-y divide-sf-divider">
                        {visible.map(row => (
                            <label key={row.code} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer">
                                <input type="checkbox" checked={picked.includes(row.code)} onChange={() => toggle(row.code)} />
                                <span>{row.name}</span>
                            </label>
                        ))}
                    </div>
                    <div className="flex items-center gap-3">
                        <button type="submit" className={primaryButton} disabled={saving || !picked.length || !name.trim()}>
                            {t('setupWizard.tests.save', { count: picked.length }, 'Save the group ({count, plural, one {1 test} other {# tests}})')}
                        </button>
                        <button type="button" className="text-sm hover:underline" onClick={() => setMaking(false)}>{t('setupWizard.cancel', 'Cancel')}</button>
                    </div>
                    <Failed message={failed} />
                </form>
            )}
            <StepChecks readiness={readiness} stepKey="tests" t={t} />
        </div>
    );
}

// ── 5. How you check results ────────────────────────────────────────────────
function QcStep({ labId, t, onNext }) {
    const [values, setValues] = useState(null), [failed, setFailed] = useState('');
    useEffect(() => {
        axios.get(`/api/labs/${encodeURIComponent(labId)}/policies`).then(res => setValues(res.data.values)).catch(err => setFailed(apiError(t, err)));
    }, [labId, t]);
    if (failed) return <Failed message={failed} />;
    if (!values) return <p role="status" className="text-sm text-sf-muted">{t('setupReadiness.loading', 'Checking your setup…')}</p>;
    const mode = values['qc.mode'];
    const lines = [
        values['qc.maxBatchSize'] ? t('setupWizard.qc.batch', { count: values['qc.maxBatchSize'] }, 'A batch holds up to {count} samples.') : null,
        values['qc.blankPerBatch'] > 0 ? t('setupWizard.qc.blank', { count: values['qc.blankPerBatch'] }, '{count, plural, one {1 blank} other {# blanks}} in every batch.') : null,
        values['qc.duplicateEvery'] > 0 ? t('setupWizard.qc.duplicate', { count: values['qc.duplicateEvery'] }, 'A duplicate every {count} samples.') : null,
        values['qc.lrmPerBatch'] > 0 ? t('setupWizard.qc.lrm', { count: values['qc.lrmPerBatch'] }, '{count, plural, one {1 check soil} other {# check soils}} in every batch.') : null,
        values['qc.crmEveryNBatches'] > 0 ? t('setupWizard.qc.crm', { count: values['qc.crmEveryNBatches'] }, 'A certified soil every {count} batches, starting with the first.') : null
    ].filter(Boolean);
    const modeText = mode === 'REQUIRED_BLOCKING' ? t('setupWizard.qc.modeBlock', 'If a check fails, the batch stops until someone decides what to do.')
        : mode === 'REQUIRED_WARN' ? t('setupWizard.qc.modeWarn', 'If a check fails, you see a warning and can carry on.')
            : t('setupWizard.qc.modeAdvice', 'Checks are recorded as advice and never stop your work.');
    return (
        <div className="space-y-4">
            <ul className="list-disc pl-5 space-y-1.5 text-sm">
                {lines.length ? lines.map(line => <li key={line}>{line}</li>) : <li>{t('setupWizard.qc.none', 'No checks are asked for in a batch.')}</li>}
                <li>{modeText}</li>
            </ul>
            <p className="text-xs text-sf-muted">{t('setupWizard.qc.perTest', 'Some tests have their own numbers. You can see and change them on the Policies page.')}</p>
            <div className="flex flex-wrap items-center gap-3">
                <button type="button" className={primaryButton} onClick={onNext}>{t('setupWizard.qc.yes', "Yes, that's how we work")}</button>
                <Link className={secondaryButton} to={`/lab-policies?labId=${encodeURIComponent(labId)}`}>{t('setupWizard.qc.change', 'Change it')}</Link>
            </div>
        </div>
    );
}

// ── 6. Instruments ──────────────────────────────────────────────────────────
function InstrumentsStep({ readiness, reload, t }) {
    const [assets, setAssets] = useState([]), [adding, setAdding] = useState(false), [calibrating, setCalibrating] = useState(null);
    const load = () => axios.get('/api/equipment').then(res => setAssets(Array.isArray(res.data) ? res.data : [])).catch(() => {});
    useEffect(() => { load(); }, []);
    const refresh = async () => { await load(); await reload(); };
    return (
        <div className="space-y-4">
            {assets.length > 0 && (
                <ul className="divide-y divide-sf-divider border border-sf-divider rounded-md">
                    {assets.map(asset => (
                        <li key={asset.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                            <span className="flex-1">
                                <span className="font-semibold">{asset.name}</span>
                                <span className="block text-xs text-sf-muted">
                                    {asset.qualification?.lastCalibrationDate
                                        ? t('setupWizard.instruments.lastCalibrated', { date: new Date(asset.qualification.lastCalibrationDate).toLocaleDateString() }, 'Last calibrated {date}')
                                        : t('setupWizard.instruments.noCalibration', 'No calibration recorded yet')}
                                </span>
                            </span>
                            <button type="button" className="text-blue-700 font-semibold hover:underline" onClick={() => setCalibrating(asset)}>
                                {t('setupWizard.instruments.recordCalibration', 'Record a calibration')}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <button type="button" className={secondaryButton} onClick={() => setAdding(true)}><Plus size={16} aria-hidden="true" />{t('setupWizard.instruments.add', 'Add an instrument')}</button>
            <StepChecks readiness={readiness} stepKey="instruments" t={t} />
            <RegisterAssetModal show={adding} onClose={() => setAdding(false)} onSuccess={() => { setAdding(false); refresh(); }} />
            {calibrating && (
                <LogEventModal show asset={calibrating} eventType="CALIBRATION" canManage
                    onClose={() => setCalibrating(null)} onSuccess={() => { setCalibrating(null); refresh(); }} />
            )}
        </div>
    );
}

// ── 7. Check soils ──────────────────────────────────────────────────────────
function SoilForm({ labId, kind, line, materials, reload, t }) {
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
                    <span className="font-semibold">{t('setupWizard.soils.which', 'Which soil are these values for?')}</span>
                    <select className={inputClass} value={target} onChange={e => setTarget(e.target.value)}>
                        {existing.map(material => <option key={material.id} value={material.id}>{material.name} ({material.lotNumber})</option>)}
                        <option value="new">{t('setupWizard.soils.newSoil', 'A new soil')}</option>
                    </select>
                </label>
            )}
            {target === 'new' && (
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{kind === 'CRM' ? t('setupWizard.soils.crmName', 'Name of the certified soil') : t('setupWizard.soils.lrmName', 'Name of your check soil')}</span>
                        <input className={inputClass} value={soil.name} onChange={e => setSoil({ ...soil, name: e.target.value })} required maxLength={120} />
                    </label>
                    <label className="block text-sm space-y-1">
                        <span className="font-semibold">{t('setupWizard.soils.lot', 'Bottle or lot number')}</span>
                        <input className={inputClass} value={soil.lotNumber} onChange={e => setSoil({ ...soil, lotNumber: e.target.value })} required maxLength={60} />
                    </label>
                </div>
            )}
            <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-sf-muted"><th className="py-1">{t('setupWizard.soils.test', 'Test')}</th><th className="py-1 w-40">{t('setupWizard.soils.value', 'Known value')}</th></tr></thead>
                <tbody className="divide-y divide-sf-divider">
                    {tests.map(test => (
                        <tr key={test.analysisCode}>
                            <td className="py-1.5 pr-2">{test.name}</td>
                            <td className="py-1.5">
                                <span className="flex items-center gap-1.5">
                                    <input className={inputClass} inputMode="decimal" value={values[test.analysisCode] ?? ''}
                                        aria-label={test.name} onChange={e => setValues({ ...values, [test.analysisCode]: e.target.value })} />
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

function ReferenceSoilsStep({ labId, readiness, reload, t }) {
    const [materials, setMaterials] = useState([]);
    useEffect(() => {
        axios.get('/api/reference-materials', { params: { labId } }).then(res => setMaterials(res.data.data || [])).catch(() => {});
    }, [labId, readiness.evaluatedAt]);
    const lines = readiness.steps.find(step => step.key === 'referenceSoils')?.checks || [];
    if (!lines.length) {
        return <p className="text-sm">{t('setupWizard.soils.notNeeded', "With the rules you chose, your batches don't need a check soil. Nothing to do here.")}</p>;
    }
    return (
        <div className="space-y-4">
            <p className="text-sm">{t('setupWizard.soils.explain', 'A check soil is a soil you already know the answer for. You run it with every batch to make sure your results are right.')}</p>
            {lines.map(line => line.status === 'ok'
                ? <p key={line.code} className="text-sm flex items-center gap-2"><CheckCircle2 size={18} className="text-emerald-600" aria-hidden="true" />{checkText(t, line)}</p>
                : <SoilForm key={line.code} labId={labId} kind={line.code === 'CERTIFIED_SOIL_VALUE' ? 'CRM' : 'LRM'} line={line} materials={materials} reload={reload} t={t} />)}
        </div>
    );
}

// ── 8. Team ─────────────────────────────────────────────────────────────────
const JOB_WORDS = {
    LAB_MANAGER: 'Checks and signs results',
    SAMPLE_RECEPTION: 'Receives samples',
    LAB_TECHNICIAN: 'Does the tests',
    AUDIT_USER: 'Quality checks'
};

function TeamStep({ labId, readiness, reload, t }) {
    const [staff, setStaff] = useState([]), [inviting, setInviting] = useState(false);
    const load = () => axios.get(`/api/labs/${encodeURIComponent(labId)}/staff`).then(res => setStaff(Array.isArray(res.data) ? res.data : [])).catch(() => {});
    useEffect(() => { load(); }, [labId]);
    return (
        <div className="space-y-4">
            {staff.length > 0 && (
                <ul className="divide-y divide-sf-divider border border-sf-divider rounded-md">
                    {staff.filter(person => person.isActive).map(person => (
                        <li key={person.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                            <span className="flex-1 font-semibold">{person.name || person.username}</span>
                            <span className="text-xs text-sf-muted">{t(`setupWizard.team.jobs.${person.role}`, JOB_WORDS[person.role] || person.role)}</span>
                        </li>
                    ))}
                </ul>
            )}
            <button type="button" className={secondaryButton} onClick={() => setInviting(true)}><Plus size={16} aria-hidden="true" />{t('setupWizard.team.add', 'Add a person')}</button>
            <p className="text-xs text-sf-muted">{t('setupWizard.team.linkHint', 'Each person gets a link that works once. Send it to them by email or message. They choose their own password.')}</p>
            <StepChecks readiness={readiness} stepKey="team" t={t} />
            <InviteStaffModal isOpen={inviting} onClose={() => setInviting(false)} defaultLabId={labId}
                onSuccess={() => { load(); reload(); }} />
        </div>
    );
}

// ── 9. Connections ──────────────────────────────────────────────────────────
function ConnectionsStep({ t }) {
    return (
        <div className="space-y-3 text-sm">
            <p>{t('setupWizard.connections.kobo', 'If you collect samples in the field with KoboToolbox, connect your form from the project page. Samples then arrive at reception by themselves.')}</p>
            <Link className={secondaryButton} to="/projects">{t('setupWizard.connections.open', 'Open projects')}</Link>
            <p className="text-sf-muted">{t('setupWizard.connections.skip', 'If not, just press Next.')}</p>
        </div>
    );
}

// ── 10. Try it ──────────────────────────────────────────────────────────────
function TryItStep({ readiness, t }) {
    return (
        <div className="space-y-3 text-sm">
            <ol className="list-decimal pl-5 space-y-1.5">
                <li>{t('setupWizard.tryIt.step1', 'Open Sample Reception and receive one practice bag.')}</li>
                <li>{t('setupWizard.tryIt.step2', 'Press "Print labels" and print its label on your label printer.')}</li>
                <li>{t('setupWizard.tryIt.step3', 'Scan the label with your scanner. If the sample opens, you are all set.')}</li>
            </ol>
            <Link className={secondaryButton} to="/reception" target="_blank" rel="noopener noreferrer">{t('setupWizard.tryIt.open', 'Open Sample Reception in a new tab')}</Link>
            <StepChecks readiness={readiness} stepKey="tryIt" t={t} />
        </div>
    );
}

// ── 11. Ready ───────────────────────────────────────────────────────────────
function ReadyStep({ readiness, t }) {
    const rows = readiness.steps.flatMap(step => step.checks.map(row => ({ ...row, step: step.key })));
    const blocks = rows.filter(row => row.status === 'block'), later = rows.filter(row => row.status === 'later');
    const tone = readiness.ready ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900';
    const stepIndex = key => WIZARD_STEPS.findIndex(step => step.readinessKey === key);
    const link = row => {
        const params = new URLSearchParams(window.location.search);
        params.set('step', WIZARD_STEPS[stepIndex(row.step)]?.key || 'welcome');
        return `?${params.toString()}`;
    };
    return (
        <div className="space-y-4">
            <p role="status" className={`border rounded-lg p-4 font-semibold ${tone}`}>{resultSentence(t, readiness)}</p>
            {blocks.length > 0 && (
                <div className="space-y-2">
                    <h2 className="font-semibold">{t('setupWizard.ready.mustDo', 'Still to do before the first real sample')}</h2>
                    <ul className="space-y-1.5">
                        {blocks.map(row => (
                            <li key={`${row.code}-${row.params?.analysisCode || ''}`} className="flex items-start gap-2 text-sm">
                                <Circle size={18} className="text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                                <span className="flex-1">{checkText(t, row)}</span>
                                <Link to={link(row)} className="text-blue-700 font-semibold hover:underline shrink-0">{t('setupWizard.ready.goThere', 'Go to this step')}</Link>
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
    { key: 'welcome', short: 'Welcome', question: "Let's get your lab ready", why: 'About 30 to 45 minutes. When you finish, a real sample can go from reception to a signed certificate.', Component: WelcomeStep },
    { key: 'lab', readinessKey: 'lab', short: 'Your lab', question: 'Tell us about your lab', why: 'This name appears on every certificate you send.', Component: LabStep },
    { key: 'rules', readinessKey: 'rules', short: 'How careful', question: 'How careful should the system be?', why: 'This decides what happens when a check in a batch looks wrong.', Component: RulesStep },
    { key: 'tests', readinessKey: 'tests', short: 'Tests', question: 'Which tests do you run?', why: 'Group the tests you usually do together, so reception can order them in one click.', Component: TestsStep },
    { key: 'qc', readinessKey: 'rules', short: 'Checks', question: 'How do you check your results?', why: 'These come from the choice you just made. If they match how you work, just say yes.', Component: QcStep },
    { key: 'instruments', readinessKey: 'instruments', short: 'Instruments', question: 'Which instruments do you use?', why: 'Add your balance, pH meter and so on, and when each one was last calibrated.', Component: InstrumentsStep },
    { key: 'referenceSoils', readinessKey: 'referenceSoils', short: 'Check soils', question: 'Do you use a check soil?', why: 'Your batches use it to show that the results are right.', Component: ReferenceSoilsStep },
    { key: 'team', readinessKey: 'team', short: 'Team', question: 'Who works in your lab?', why: 'Add each person and what they do. Everyone gets their own login.', Component: TeamStep },
    { key: 'connections', short: 'Connections', question: 'Do you collect samples with KoboToolbox?', why: 'Only some labs use this.', Component: ConnectionsStep },
    { key: 'tryIt', readinessKey: 'tryIt', short: 'Try it', question: "Let's try it", why: 'Print one label and scan it back. If that works, your printer and scanner are ready.', Component: TryItStep },
    { key: 'ready', short: 'Ready', question: 'Is your lab ready?', why: 'Here is what is done and what is left.', Component: ReadyStep, skippable: false }
];

// The readiness answer for one wizard step: ok, later, block, or null when the step has no check.
export function stepState(step, readiness) {
    if (step.key === 'ready') return readiness.ready ? 'ok' : 'block';
    if (!step.readinessKey) return null;
    const found = readiness.steps.find(row => row.key === step.readinessKey);
    if (!found || !found.checks.length) return 'ok';
    return found.status;
}
