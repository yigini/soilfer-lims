import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { CheckCircle2, Clock } from 'lucide-react';
import KoboConnectionSettings from '../projects/KoboConnectionSettings';

const inputClass = 'w-full border border-sf-divider rounded-md px-3 py-2 text-sm bg-white dark:bg-transparent';
const primaryButton = 'inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-sm font-semibold disabled:opacity-50';

const DEFAULT_SERVER = 'https://kf.kobotoolbox.org';
const CODE_PATTERN = /^[A-Z0-9-]{2,40}$/;
// The two kinds of project that take their samples from KoboToolbox. The lab chooses; nothing is assumed.
const KINDS = ['SOILFER_V1', 'KOBO_LINKED'];

function apiError(t, err) {
    return err?.response?.data?.message || err?.response?.data?.error || t('setupWizard.saveFailed', 'That did not save. Please check and try again.');
}

// Connecting KoboToolbox needs three things in order: this laboratory, a project
// for the field samples, and the form's details. A new lab has no project yet,
// so this page makes the project and the connection together instead of
// sending the manager away to find them.
export default function KoboSetup({ labId, active, reload, t, onDirty }) {
    const [projects, setProjects] = useState(null), [target, setTarget] = useState(''), [links, setLinks] = useState(null);
    const [form, setForm] = useState({ name: '', code: '', kind: '', server: DEFAULT_SERVER, formId: '', token: '' });
    const [saving, setSaving] = useState(false), [failed, setFailed] = useState(''), [loadFailed, setLoadFailed] = useState(false);

    const loadProjects = useCallback(async () => {
        try {
            const res = await axios.get('/api/projects');
            // Only this laboratory's own running projects: the ones it owns or serves.
            const mine = (Array.isArray(res.data) ? res.data : []).filter(project => !['DELETED', 'ARCHIVED', 'CLOSED'].includes(project.status) &&
                (project.labId === labId || (project.assignedLabs || []).includes(labId)));
            setProjects(mine);
            setLoadFailed(false);
            return mine;
        } catch { setLoadFailed(true); setProjects([]); return []; }
    }, [labId]);
    const loadLinks = useCallback(async code => {
        if (!code || code === 'new') { setLinks([]); return; }
        try {
            const res = await axios.get(`/api/projects/${encodeURIComponent(code)}/kobo-connections`);
            setLinks((res.data?.connections || []).filter(link => link.labId === labId));
        } catch { setLinks([]); }
    }, [labId]);
    useEffect(() => { loadProjects().then(mine => setTarget(current => current || mine[0]?.code || 'new')); }, [loadProjects]);
    useEffect(() => { setLinks(null); loadLinks(target); }, [target, loadLinks]);

    const change = (key, value) => { setForm({ ...form, [key]: value }); onDirty?.(true); };
    const isNew = target === 'new';
    const code = form.code.trim().toUpperCase().replace(/\s+/g, '-');
    const koboFilled = Boolean(form.server.trim() && form.formId.trim() && form.token.trim());
    const canSave = koboFilled && (!isNew || (form.name.trim() && code && form.kind));

    const connect = async event => {
        event.preventDefault();
        if (isNew && !CODE_PATTERN.test(code)) { setFailed(t('setupWizard.kobo.codeInvalid', 'The project code needs 2 to 40 capital letters, numbers or hyphens.')); return; }
        if (!/^https:\/\//i.test(form.server.trim())) { setFailed(t('setupWizard.kobo.serverInvalid', 'The server address must start with https://')); return; }
        setSaving(true); setFailed('');
        try {
            const kobo = { koboServerUrl: form.server.trim(), destinationLabId: labId };
            if (isNew) {
                // One request makes the project and its connection together, so neither is left half done.
                await axios.post('/api/projects', { ...kobo, name: form.name.trim(), code, projectType: form.kind, labId,
                    koboFormId: form.formId.trim(), koboApiToken: form.token.trim() });
            } else {
                await axios.post(`/api/projects/${encodeURIComponent(target)}/kobo-connections`, { ...kobo, formId: form.formId.trim(), apiToken: form.token.trim() });
            }
            onDirty?.(false);
            setForm({ name: '', code: '', kind: '', server: DEFAULT_SERVER, formId: '', token: '' });
            await loadProjects();
            if (isNew) setTarget(code); else await loadLinks(target);
            await reload();
        } catch (err) { setFailed(apiError(t, err)); }
        finally { setSaving(false); }
    };

    // KoboToolbox only sends samples to a laboratory that is switched on, so the server refuses the
    // connection before that. Say so here, instead of letting the form fail after it is filled in.
    if (!active) {
        return (
            <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 p-4" role="status" data-testid="kobo-needs-switch-on">
                <p className="font-semibold">{t('setupWizard.kobo.needsSwitchOnTitle', 'First switch on this laboratory')}</p>
                <p>{t('setupWizard.kobo.needsSwitchOn', 'KoboToolbox can only send samples to a laboratory that is switched on. Finish the other steps and open the lab at the last step, which switches it on. Then come back here to connect your form. This step stays on your list until then.')}</p>
                <p><Link className="font-semibold underline" to={`/setup/wizard?${new URLSearchParams({ labId, step: 'ready' })}`}>{t('setupWizard.kobo.goSwitchOn', 'Go to the last step')}</Link></p>
            </div>
        );
    }
    if (projects === null) return <p role="status" className="text-sm text-sf-muted">{t('setupReadiness.loading', 'Checking your setup…')}</p>;
    const link = links?.[0] || null;
    const field = (key, label, props = {}) => (
        <label className="block text-sm space-y-1">
            <span className="font-semibold">{label}</span>
            <input className={inputClass} value={form[key]} onChange={e => change(key, e.target.value)} {...props} />
        </label>
    );

    return (
        <div className="space-y-4 rounded-lg border border-sf-divider p-4" data-testid="kobo-setup">
            <p className="font-semibold">{t('setupWizard.kobo.title', 'Connect your KoboToolbox form')}</p>
            <p className="text-sf-muted">{t('setupWizard.kobo.needs', 'Field samples always belong to a project. So this page needs a project, and then the details of your KoboToolbox form. If you have no project yet, you make it right here.')}</p>
            {loadFailed && <p role="alert" className="text-red-700">{t('setupWizard.kobo.loadFailed', 'Your projects did not load. Please reload the page.')}</p>}

            <label className="block text-sm space-y-1">
                <span className="font-semibold">{t('setupWizard.kobo.project', 'Which project do the field samples belong to?')}</span>
                <select className={inputClass} value={target} onChange={e => { setTarget(e.target.value); setFailed(''); }}>
                    {projects.map(project => <option key={project.code} value={project.code}>{project.name} ({project.code})</option>)}
                    <option value="new">{projects.length ? t('setupWizard.kobo.newProject', 'A new project') : t('setupWizard.kobo.firstProject', 'A new project (you have none yet)')}</option>
                </select>
            </label>

            {!isNew && links === null && <p role="status" className="text-sm text-sf-muted">{t('setupReadiness.loading', 'Checking your setup…')}</p>}

            {!isNew && link && (
                <div className="space-y-2" data-testid="kobo-linked">
                    <p role="status" className="flex items-start gap-2 text-sm">
                        {link.isActive
                            ? <CheckCircle2 size={18} className="text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                            : <Clock size={18} className="text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />}
                        <span>{link.isActive
                            ? t('setupWizard.kobo.connected', { form: link.formId }, 'This project is connected to the KoboToolbox form {form}. New field samples arrive at reception by themselves.')
                            : t('setupWizard.kobo.notAccepted', { form: link.formId }, 'The details for form {form} are saved, but KoboToolbox did not accept them, so no samples arrive yet. Check the server address, the form ID and the token below. The token must come from the same server as the form.')}</span>
                    </p>
                    <KoboConnectionSettings key={link.configId} projectId={target} config={link} destinationLabId={labId}
                        onSaved={async () => { await loadLinks(target); await reload(); }} />
                </div>
            )}

            {(isNew || (links && !link)) && (
                <form className="space-y-3" onSubmit={connect}>
                    {isNew && (
                        <>
                            <div className="grid gap-3 sm:grid-cols-2">
                                {field('name', t('setupWizard.kobo.projectName', 'Name of the project'), { required: true, maxLength: 200 })}
                                <label className="block text-sm space-y-1">
                                    <span className="font-semibold">{t('setupWizard.kobo.projectCode', 'Short code of the project')}</span>
                                    <input className={`${inputClass} font-mono uppercase`} value={form.code} required maxLength={40} placeholder="SOILFER-2026"
                                        onChange={e => change('code', e.target.value.toUpperCase())} />
                                    <span className="block text-xs text-sf-muted">{t('setupWizard.kobo.projectCodeHelp', 'Capital letters, numbers and hyphens. It cannot be changed later.')}</span>
                                </label>
                            </div>
                            <fieldset className="text-sm space-y-2">
                                <legend className="font-semibold">{t('setupWizard.kobo.kind', 'What kind of project is it?')}</legend>
                                {KINDS.map(kind => (
                                    <label key={kind} className={`flex items-start gap-2 rounded-lg border-2 p-3 cursor-pointer ${form.kind === kind ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-900/20' : 'border-sf-divider'}`}>
                                        <input type="radio" name="kobo-project-kind" className="mt-1" checked={form.kind === kind} onChange={() => change('kind', kind)} />
                                        <span>
                                            <span className="block font-semibold">{kind === 'SOILFER_V1'
                                                ? t('setupWizard.kobo.kindSoilfer', 'A SoilFER country project')
                                                : t('setupWizard.kobo.kindOther', 'Another project that uses KoboToolbox')}</span>
                                            <span className="block text-xs text-sf-muted">{kind === 'SOILFER_V1'
                                                ? t('setupWizard.kobo.kindSoilferBody', 'Samples are registered in KoboToolbox in the field. Reception takes a sample that is not in KoboToolbox only as a recorded exception.')
                                                : t('setupWizard.kobo.kindOtherBody', 'Samples come from your KoboToolbox form, without the extra SoilFER rules.')}</span>
                                        </span>
                                    </label>
                                ))}
                            </fieldset>
                        </>
                    )}
                    <p className="text-sm">{t('setupWizard.kobo.where', 'From KoboToolbox you need three things. The server address is what you see in your browser when you open KoboToolbox. The form ID is the long code in the address of your form. The API token is under Account settings, then Security.')}</p>
                    {field('server', t('setupWizard.kobo.server', 'Address of your KoboToolbox server'), { type: 'url', required: true, placeholder: DEFAULT_SERVER })}
                    {field('formId', t('setupWizard.kobo.formId', 'Form ID'), { required: true, maxLength: 120, className: `${inputClass} font-mono` })}
                    {field('token', t('setupWizard.kobo.token', 'API token'), { type: 'password', autoComplete: 'off', required: true, maxLength: 200, className: `${inputClass} font-mono` })}
                    <div className="flex flex-wrap items-center gap-3">
                        <button type="submit" className={primaryButton} disabled={saving || !canSave}>
                            {saving ? t('setupWizard.saving', 'Saving…') : isNew
                                ? t('setupWizard.kobo.createAndConnect', 'Create the project and connect')
                                : t('setupWizard.kobo.connect', 'Connect and test')}
                        </button>
                        {failed && <p role="alert" className="text-sm text-red-700">{failed}</p>}
                    </div>
                    <p className="text-xs text-sf-muted">{t('setupWizard.kobo.later', 'No token at hand? Skip this step. It stays on your list, and this page is here when you come back.')}</p>
                </form>
            )}
        </div>
    );
}
