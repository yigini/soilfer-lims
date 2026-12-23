import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { Upload, CheckCircle2, AlertCircle, Database, Table, RefreshCw, Download } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';

const SAVE_ROWS = 50;       // rows per save request, so a long file never blocks the LIMS
const SHOWN_ROWS = 50;      // rows listed on the page; the download has them all
const FIELDS = ['latitude', 'longitude', 'depthTop', 'depthBottom', 'depthRange', 'collectionDate', 'siteName'];
const field = 'text-sm border border-sf-divider rounded-md p-1.5 bg-sf-surface text-sf-text';
const card = 'bg-sf-surface rounded-xl border border-sf-divider p-6 shadow-sm space-y-4';
const primary = 'inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg shadow-sm disabled:opacity-50';

// Excel often saves CSV files in the Windows alphabet; accents would be lost if read as UTF-8.
const readText = async file => {
    const bytes = await file.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
};
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
const csvCell = value => {
    const text = String(value ?? '');
    const safe = /^[=+@\t\r]/.test(text) || (/^-/.test(text) && Number.isNaN(Number(text))) ? `'${text}` : text;
    return /[",;\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const LegacyImport = () => {
    const { user } = useAuth();
    const { t } = useLanguage();
    const [labs, setLabs] = useState([]);
    const [projects, setProjects] = useState([]);
    const [labId, setLabId] = useState(user?.labId || '');
    const [projectCode, setProjectCode] = useState('');
    const [csvText, setCsvText] = useState('');
    const [fileName, setFileName] = useState('');
    const [preview, setPreview] = useState(null);
    const [sampleIdColumn, setSampleIdColumn] = useState('');
    const [decimal, setDecimal] = useState('.');
    const [columns, setColumns] = useState([]);      // { column, use: '' | 'field:x' | 'analysis:CODE', methodologyId, unitCode }
    const [check, setCheck] = useState(null);
    const [busy, setBusy] = useState('');            // '', 'reading', 'checking', 'saving'
    const [progress, setProgress] = useState(0);
    const [done, setDone] = useState(null);
    const [error, setError] = useState('');
    const importId = useRef('');

    useEffect(() => {
        axios.get('/api/labs').then(res => {
            const list = Array.isArray(res.data) ? res.data : res.data?.data || [];
            setLabs(list);
            // The user's laboratory may be stored as its code.
            setLabId(current => (list.find(lab => lab.id === current || lab.code === current) || list[0])?.id || current);
        }).catch(() => setLabs([]));
        axios.get('/api/projects').then(res => setProjects(Array.isArray(res.data) ? res.data : [])).catch(() => setProjects([]));
    }, []);

    const errorText = e => {
        const { code, column, columns: names, error: text, count, limit } = e.response?.data || {};
        const known = code ? t(`legacyImport.errors.${code}`, { column: column || (names || []).join(', '), count: count ?? '', limit: limit ?? '', defaultValue: '' }) : '';
        return known && known !== `legacyImport.errors.${code}` ? known : text || e.message;
    };
    const reasonText = item => {
        const text = t(`legacyImport.reasons.${item.code}`);
        const where = [item.column, item.value].filter(value => value !== undefined && value !== null && value !== '').join(': ');
        return where ? `${text} (${where})` : text;
    };
    // Any change after the check makes it out of date.
    const change = setter => value => { setter(value); setCheck(null); setError(''); };
    const newText = (text, name) => { setCsvText(text); setFileName(name); setPreview(null); setCheck(null); setDone(null); setError(''); };

    const handleFile = async event => {
        const file = event.target.files?.[0];
        if (file) newText(await readText(file), file.name);
    };

    const readFile = async () => {
        if (!csvText.trim()) { setError(t('legacyImport.noFile')); return; }
        setBusy('reading'); setError(''); setCheck(null); setDone(null);
        try {
            const { data } = await axios.post('/api/import/preview', { csvText, labId: labId || undefined });
            const { suggestions } = data;
            const fieldOf = Object.fromEntries(Object.entries(suggestions.fields).map(([name, column]) => [column, name]));
            const taken = new Set();
            setPreview(data);
            setDecimal(data.decimal);
            setSampleIdColumn(suggestions.sampleIdColumn);
            setColumns(suggestions.columns.map(({ column, analysisCode, methodologyId, unitCode }) => {
                const repeated = analysisCode && taken.has(analysisCode);
                if (analysisCode) taken.add(analysisCode);
                const use = fieldOf[column] ? `field:${fieldOf[column]}` : analysisCode && !repeated ? `analysis:${analysisCode}` : '';
                return { column, use, methodologyId: repeated ? '' : methodologyId, unitCode: repeated ? '' : unitCode };
            }));
        } catch (e) {
            setPreview(null);
            setError(errorText(e));
        } finally {
            setBusy('');
        }
    };

    const analysisOf = use => preview.analyses.find(analysis => `analysis:${analysis.code}` === use);
    const methodsOf = use => preview.methods.filter(method => `analysis:${method.analysisCode}` === use);
    const setColumn = change(patch => setColumns(current => current.map(row => (row.column === patch.column ? { ...row, ...patch } : row))));
    const chooseUse = (column, use) => {
        const analysis = analysisOf(use), methods = methodsOf(use);
        // Never guessed: only filled in when there is a single possibility.
        setColumn({ column, use, methodologyId: methods.length === 1 ? methods[0].id : '', unitCode: analysis?.fileUnits.length === 1 ? analysis.fileUnits[0].code : '' });
    };
    const active = columns.filter(row => row.column !== sampleIdColumn && row.use);
    const measured = active.filter(row => row.use.startsWith('analysis:'));
    const incomplete = measured.filter(row => !row.methodologyId || !row.unitCode);
    const ready = Boolean(preview && sampleIdColumn && measured.length && !incomplete.length);

    const request = extra => axios.post('/api/import/execute', {
        checked: true, labId, projectCode: projectCode || null, sampleIdColumn, decimal, sourceFile: fileName || null,
        fieldColumns: Object.fromEntries(active.filter(row => row.use.startsWith('field:')).map(row => [row.use.slice(6), row.column])),
        columnMappings: measured.map(row => ({ column: row.column, analysisCode: row.use.slice(9), methodologyId: row.methodologyId, unitCode: row.unitCode })),
        ...extra
    });
    const allRows = () => preview.rows.map((row, index) => ({ ...row, __row: index + 2 }));

    const checkFile = async () => {
        setBusy('checking'); setError(''); setDone(null);
        try {
            const { data } = await request({ dryRun: true, rows: allRows() });
            importId.current = newId();
            setCheck(data);
        } catch (e) {
            setError(errorText(e));
        } finally {
            setBusy('');
        }
    };

    // Sent in parts. If the connection fails, "Save" again goes on: what was saved is recognised, not repeated.
    const saveFile = async () => {
        setBusy('saving'); setError(''); setProgress(0);
        const wanted = new Set(check.readyRows), rows = allRows().filter(row => wanted.has(row.__row));
        const total = { samples: 0, results: 0, rejected: [...check.rejected] };
        try {
            for (let start = 0; start < rows.length; start += SAVE_ROWS) {
                const { data } = await request({ importId: importId.current, rows: rows.slice(start, start + SAVE_ROWS) });
                total.samples += data.importedSamples + data.alreadySaved;
                total.results += data.importedResults + data.alreadySavedResults;
                total.rejected.push(...data.rejected);
                setProgress(Math.min(start + SAVE_ROWS, rows.length));
            }
            setDone(total);
            setCheck(null);
        } catch (e) {
            setError(`${t('legacyImport.stopped', { count: total.samples, total: rows.length })} ${errorText(e)}`);
        } finally {
            setBusy('');
        }
    };

    const downloadRejected = list => {
        const lines = [[t('legacyImport.row'), t('legacyImport.sample'), t('legacyImport.reason')],
            ...list.map(item => [item.row, item.originalId, item.errors.map(reasonText).join('; ')])];
        const url = URL.createObjectURL(new Blob([`\uFEFF${lines.map(line => line.map(csvCell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8;' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'historical_import_rejected.csv';
        link.click();
        URL.revokeObjectURL(url);
    };

    const issueTable = (list, key, testId) => (
        <div className="max-h-64 overflow-y-auto border border-sf-divider rounded-lg" data-testid={testId}>
            <table className="min-w-full text-sm text-sf-text">
                <thead className="bg-sf-raised text-left"><tr>
                    <th className="px-3 py-2">{t('legacyImport.row')}</th><th className="px-3 py-2">{t('legacyImport.sample')}</th><th className="px-3 py-2">{t('legacyImport.reason')}</th>
                </tr></thead>
                <tbody>{list.slice(0, SHOWN_ROWS).map(item => (
                    <tr key={item.row} className="border-t border-sf-divider"><td className="px-3 py-1.5">{item.row}</td><td className="px-3 py-1.5 font-mono">{item.originalId || '-'}</td>
                        <td className="px-3 py-1.5">{item[key].map(reasonText).join('; ')}</td></tr>
                ))}</tbody>
            </table>
            {list.length > SHOWN_ROWS && <p className="px-3 py-2 text-xs text-sf-muted">{t('legacyImport.moreRows', { count: list.length - SHOWN_ROWS })}</p>}
        </div>
    );
    const rejectedBlock = list => list.length > 0 && (
        <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-sf-text">{t('legacyImport.rejectedTitle', { count: list.length })}</h3>
                <button type="button" onClick={() => downloadRejected(list)} data-testid="historical-rejected-csv" className="inline-flex items-center gap-1 text-sm text-emerald-600 hover:underline">
                    <Download size={14} /> {t('legacyImport.downloadRejected')}
                </button>
            </div>
            {issueTable(list, 'errors', 'historical-rejected')}
        </div>
    );

    return (
        <div className="p-6 max-w-7xl mx-auto space-y-6">
            <div>
                <h1 className="text-2xl font-bold text-sf-text flex items-center gap-2"><Database className="w-7 h-7 text-emerald-600" /> {t('legacyImport.title')}</h1>
                <p className="text-sm text-sf-muted mt-1">{t('legacyImport.subtitle')}</p>
            </div>

            {error && (
                <div role="alert" data-testid="historical-error" className="p-4 rounded-lg flex items-center gap-3 border bg-red-50 text-red-800 border-red-200">
                    <AlertCircle className="w-5 h-5 flex-shrink-0" /> <span className="text-sm font-medium">{error}</span>
                </div>
            )}

            <div className={card}>
                <h2 className="text-base font-semibold text-sf-text flex items-center gap-2"><Upload className="w-5 h-5 text-sf-muted" /> {t('legacyImport.stepFile')}</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <label className="block text-xs font-semibold text-sf-muted">
                        <span className="block mb-2">{t('legacyImport.chooseFile')}</span>
                        <input type="file" accept=".csv,.txt,text/csv" onChange={handleFile} disabled={Boolean(busy)} className="block w-full text-sm text-sf-text" />
                    </label>
                    <label className="block text-xs font-semibold text-sf-muted">
                        <span className="block mb-2">{t('legacyImport.pasteText')}</span>
                        <textarea rows={3} disabled={Boolean(busy)} className="w-full text-xs font-mono border border-sf-divider rounded-md p-2 bg-sf-surface text-sf-text"
                            placeholder={'Sample_ID;Latitude;Longitude;Depth;Date;pH_H2O\nHIST-01;5.61;-0.19;0-20;2015-03-12;6.5'}
                            value={csvText} onChange={event => newText(event.target.value, '')} />
                    </label>
                </div>
                {labs.length > 1 && (
                    <label className="flex items-center gap-2 text-sm text-sf-text">{t('legacyImport.lab')}
                        <select className={field} value={labId} disabled={Boolean(busy)} onChange={event => { setLabId(event.target.value); setPreview(null); setCheck(null); }}>
                            {labs.map(lab => <option key={lab.id} value={lab.id}>{`${lab.name} (${lab.code})`}</option>)}
                        </select>
                    </label>
                )}
                <button type="button" onClick={readFile} disabled={Boolean(busy)} data-testid="historical-read" className={primary}>
                    {busy === 'reading' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Table className="w-4 h-4" />} {t('legacyImport.read')}
                </button>
            </div>

            {preview && !done && (
                <fieldset className={card} disabled={Boolean(busy)}>
                    <h2 className="text-base font-semibold text-sf-text">{t('legacyImport.stepColumns')}</h2>
                    <p className="text-sm text-sf-muted" data-testid="historical-rows">{t('legacyImport.rowsFound', { count: preview.totalRows })}</p>
                    <div className="flex flex-wrap gap-4 text-sm text-sf-text">
                        <label className="flex items-center gap-2">{t('legacyImport.sampleColumn')}
                            <select data-testid="historical-sample-column" className={field} value={sampleIdColumn} onChange={event => change(setSampleIdColumn)(event.target.value)}>
                                <option value="">{t('legacyImport.choose')}</option>
                                {preview.headers.map(header => <option key={header} value={header}>{header}</option>)}
                            </select>
                        </label>
                        <label className="flex items-center gap-2">{t('legacyImport.decimal')}
                            <select data-testid="historical-decimal" className={field} value={decimal} onChange={event => change(setDecimal)(event.target.value)}>
                                <option value=".">{t('legacyImport.decimalPoint')}</option><option value=",">{t('legacyImport.decimalComma')}</option>
                            </select>
                        </label>
                        <label className="flex items-center gap-2">{t('legacyImport.project')}
                            <select data-testid="historical-project" className={field} value={projectCode} onChange={event => change(setProjectCode)(event.target.value)}>
                                <option value="">{t('legacyImport.noProject')}</option>
                                {projects.map(project => <option key={project.id || project.code} value={project.code}>{project.code}</option>)}
                            </select>
                        </label>
                    </div>
                    <p className="text-xs text-sf-muted">{t('legacyImport.columnsHelp')}</p>
                    <div className="overflow-x-auto">
                        <table className="min-w-full text-sm text-sf-text">
                            <thead className="bg-sf-raised text-left"><tr>
                                {['column', 'example', 'contains', 'method', 'unit'].map(key => <th key={key} className="px-3 py-2 font-semibold">{t(`legacyImport.${key}`)}</th>)}
                            </tr></thead>
                            <tbody>
                                {columns.filter(row => row.column !== sampleIdColumn).map(row => {
                                    const analysis = analysisOf(row.use);
                                    return (
                                        <tr key={row.column} className="border-t border-sf-divider">
                                            <td className="px-3 py-2 font-mono font-medium">{row.column}</td>
                                            <td className="px-3 py-2 font-mono text-sf-muted">{preview.previewRows.map(item => item[row.column]).find(Boolean) || '-'}</td>
                                            <td className="px-3 py-2">
                                                <select data-testid={`historical-use-${row.column}`} aria-label={`${row.column}: ${t('legacyImport.contains')}`} className={`${field} w-full`} value={row.use} onChange={event => chooseUse(row.column, event.target.value)}>
                                                    <option value="">{t('legacyImport.ignore')}</option>
                                                    <optgroup label={t('legacyImport.sampleData')}>
                                                        {FIELDS.map(name => <option key={name} value={`field:${name}`}>{t(`legacyImport.fields.${name}`)}</option>)}
                                                    </optgroup>
                                                    <optgroup label={t('legacyImport.analyses')}>
                                                        {preview.analyses.map(item => <option key={item.code} value={`analysis:${item.code}`}>{`${item.name} (${item.code})`}</option>)}
                                                    </optgroup>
                                                </select>
                                            </td>
                                            <td className="px-3 py-2">{analysis && (
                                                <select data-testid={`historical-method-${row.column}`} aria-label={`${row.column}: ${t('legacyImport.method')}`} className={`${field} w-full ${row.methodologyId ? '' : 'border-amber-500'}`} value={row.methodologyId} onChange={event => setColumn({ column: row.column, methodologyId: event.target.value })}>
                                                    <option value="">{t('legacyImport.choose')}</option>
                                                    {methodsOf(row.use).map(method => <option key={method.id} value={method.id}>{method.standard ? `${method.name} (${method.standard})` : method.name}</option>)}
                                                </select>)}
                                            </td>
                                            <td className="px-3 py-2">{analysis && (<>
                                                <select data-testid={`historical-unit-${row.column}`} aria-label={`${row.column}: ${t('legacyImport.unit')}`} className={`${field} w-full ${row.unitCode ? '' : 'border-amber-500'}`} value={row.unitCode} onChange={event => setColumn({ column: row.column, unitCode: event.target.value })}>
                                                    <option value="">{t('legacyImport.choose')}</option>
                                                    {analysis.fileUnits.map(unit => <option key={unit.code} value={unit.code}>{unit.display}</option>)}
                                                </select>
                                                {row.unitCode && row.unitCode !== analysis.unitCode && <span className="block mt-1 text-xs text-sf-muted">{t('legacyImport.converted', { unit: analysis.fileUnits.find(unit => unit.code === analysis.unitCode)?.display || analysis.unitCode })}</span>}
                                            </>)}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    {!ready && <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="historical-missing">
                        {!sampleIdColumn ? t('legacyImport.needSample') : incomplete.length ? t('legacyImport.needMethod', { columns: incomplete.map(row => row.column).join(', ') }) : t('legacyImport.needAnalysis')}
                    </p>}
                    <button type="button" onClick={checkFile} disabled={!ready} data-testid="historical-check" className={primary}>
                        {busy === 'checking' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Table className="w-4 h-4" />} {t('legacyImport.check')}
                    </button>
                </fieldset>
            )}

            {check && (
                <div className={card} data-testid="historical-summary">
                    <h2 className="text-base font-semibold text-sf-text">{t('legacyImport.stepSave')}</h2>
                    <p className="text-sm text-sf-text">{t('legacyImport.summary', { samples: check.readySamples, results: check.readyResults, rejected: check.rejected.length })}</p>
                    {rejectedBlock(check.rejected)}
                    {check.warnings.length > 0 && (
                        <div className="space-y-2">
                            <h3 className="text-sm font-semibold text-sf-text">{t('legacyImport.warningsTitle', { count: check.warnings.length })}</h3>
                            {issueTable(check.warnings, 'warnings', 'historical-warnings')}
                        </div>
                    )}
                    <button type="button" onClick={saveFile} disabled={Boolean(busy) || !check.readySamples} data-testid="historical-save" className={primary}>
                        {busy === 'saving' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                        {busy === 'saving' ? t('legacyImport.saving', { count: progress, total: check.readySamples }) : t('legacyImport.save', { count: check.readySamples })}
                    </button>
                    <p className="text-xs text-sf-muted">{t('legacyImport.noUndo')}</p>
                </div>
            )}

            {done && (
                <div className={card} data-testid="historical-done">
                    <p role="status" className="flex items-center gap-2 text-sm font-medium text-sf-text"><CheckCircle2 className="w-5 h-5 text-emerald-600" /> {t('legacyImport.done', { samples: done.samples, results: done.results })}</p>
                    {rejectedBlock(done.rejected)}
                    <Link to="/data-results" className="text-sm text-emerald-600 hover:underline">{t('legacyImport.seeResults')}</Link>
                </div>
            )}
        </div>
    );
};

export default LegacyImport;
