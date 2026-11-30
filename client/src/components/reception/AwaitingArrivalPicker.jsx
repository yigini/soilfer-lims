import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { X, Search, ListChecks, Loader2, PauseCircle } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

const LIST_LIMIT = 500;
export const splitPastedIds = text => [...new Set(String(text || '').split(/[\s,;]+/).map(id => id.trim()).filter(Boolean))];

/**
 * Pick a project's samples that are still awaiting arrival and add them to a delivery box,
 * either by ticking them or by pasting the IDs from the courier sheet.
 */
const AwaitingArrivalPicker = ({ projectCode, existingIds = [], onAdd, onClose }) => {
    const { t } = useLanguage();
    const [query, setQuery] = useState('');
    const [pasted, setPasted] = useState('');
    const [results, setResults] = useState([]);
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState(false);
    const [selected, setSelected] = useState(() => new Set());
    const [notFound, setNotFound] = useState([]);
    const existing = useMemo(() => new Set(existingIds.map(id => String(id).toLowerCase())), [existingIds]);

    useEffect(() => {
        let current = true;
        const timer = setTimeout(async () => {
            setLoading(true); setFailed(false);
            try {
                const res = await axios.get('/api/samples/expected', { params: { projectId: projectCode, q: query.trim() || undefined, limit: LIST_LIMIT } });
                if (current) setResults(Array.isArray(res.data) ? res.data : []);
            } catch {
                if (current) { setResults([]); setFailed(true); }
            } finally {
                if (current) setLoading(false);
            }
        }, 250);
        return () => { current = false; clearTimeout(timer); };
    }, [projectCode, query]);

    const toggle = id => setSelected(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
    const selectable = results.filter(hit => !existing.has(String(hit.originalId).toLowerCase()));
    const allSelected = selectable.length > 0 && selectable.every(hit => selected.has(hit.originalId));
    const [byId, setById] = useState(() => new Map());
    useEffect(() => { setById(prev => { const next = new Map(prev); results.forEach(hit => next.set(hit.originalId, hit)); return next; }); }, [results]);

    const selectPasted = async () => {
        const ids = splitPastedIds(pasted);
        if (!ids.length) return;
        setLoading(true); setFailed(false);
        try {
            const res = await axios.get('/api/samples/expected', { params: { projectId: projectCode, ids: ids.join(','), limit: LIST_LIMIT } });
            const hits = Array.isArray(res.data) ? res.data : [];
            setById(prev => { const next = new Map(prev); hits.forEach(hit => next.set(hit.originalId, hit)); return next; });
            const found = new Set(hits.map(hit => hit.originalId.toLowerCase()));
            setSelected(prev => { const next = new Set(prev); hits.forEach(hit => { if (!existing.has(hit.originalId.toLowerCase())) next.add(hit.originalId); }); return next; });
            setNotFound(ids.filter(id => !found.has(id.toLowerCase())));
        } catch {
            setFailed(true);
        } finally {
            setLoading(false);
        }
    };

    const chosen = [...selected].map(id => byId.get(id)).filter(Boolean);
    const heldCount = chosen.filter(hit => hit.held).length;

    return (
        <div className="fixed inset-0 bg-black/60 z-[90] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="awaiting-picker-title">
            <div className="bg-sf-surface text-sf-text rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl border border-sf-divider">
                <div className="p-4 border-b border-sf-divider flex items-center justify-between">
                    <h3 id="awaiting-picker-title" className="font-bold flex items-center gap-2"><ListChecks size={18} /> {t('batchReception.picker.title', 'Add samples awaiting arrival')}</h3>
                    <button type="button" onClick={onClose} aria-label={t('common.close', 'Close')} className="p-2 rounded-full hover:bg-sf-canvas"><X size={18} /></button>
                </div>

                <div className="p-4 space-y-3 overflow-y-auto">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <label className="text-xs font-semibold">{t('batchReception.picker.search', 'Find a sample')}
                            <div className="relative mt-1">
                                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sf-muted" />
                                <input value={query} onChange={e => setQuery(e.target.value)} className="w-full pl-8 p-2 rounded-lg border border-sf-divider bg-sf-canvas font-mono"
                                    placeholder={t('batchReception.picker.searchPlaceholder', 'Part of a sample ID')} />
                            </div>
                        </label>
                        <label className="text-xs font-semibold">{t('batchReception.picker.paste', 'Or paste IDs from the courier sheet')}
                            <textarea value={pasted} onChange={e => setPasted(e.target.value)} rows={2} className="mt-1 w-full p-2 rounded-lg border border-sf-divider bg-sf-canvas font-mono"
                                placeholder={t('batchReception.picker.pastePlaceholder', 'One per line, or separated by commas')} data-testid="picker-paste" />
                            <button type="button" onClick={selectPasted} disabled={!pasted.trim() || loading} className="btn-secondary text-xs mt-1">{t('batchReception.picker.selectPasted', 'Tick these')}</button>
                        </label>
                    </div>

                    {notFound.length > 0 && <p role="status" className="text-xs text-amber-700">{t('batchReception.picker.notFound', { count: notFound.length, ids: notFound.join(', ') }, 'Not awaiting arrival in this project: {ids}')}</p>}
                    {failed && <p role="alert" className="text-xs text-red-600">{t('batchReception.picker.failed', 'The list could not be loaded. Check the connection and try again.')}</p>}

                    <div className="border border-sf-divider rounded-xl overflow-hidden">
                        <div className="flex items-center justify-between px-3 py-2 bg-sf-raised text-xs">
                            <label className="flex items-center gap-2 font-semibold">
                                <input type="checkbox" checked={allSelected} disabled={!selectable.length}
                                    onChange={() => setSelected(prev => { const next = new Set(prev); selectable.forEach(hit => allSelected ? next.delete(hit.originalId) : next.add(hit.originalId)); return next; })} />
                                {t('batchReception.picker.selectAllShown', { count: selectable.length }, 'Tick all {count} shown')}
                            </label>
                            {loading && <Loader2 size={14} className="animate-spin text-sf-muted" />}
                        </div>
                        <ul className="max-h-[40vh] overflow-y-auto divide-y divide-sf-divider text-xs" data-testid="picker-list">
                            {!loading && results.length === 0 && <li className="p-4 text-center text-sf-muted">{t('batchReception.picker.empty', 'No samples are awaiting arrival for this search.')}</li>}
                            {results.map(hit => {
                                const inBox = existing.has(String(hit.originalId).toLowerCase());
                                return (
                                    <li key={hit.id || hit.originalId} className="px-3 py-2 flex items-center gap-2">
                                        <input type="checkbox" disabled={inBox} checked={inBox || selected.has(hit.originalId)} onChange={() => toggle(hit.originalId)}
                                            aria-label={hit.originalId} />
                                        <span className="font-mono font-semibold">{hit.originalId}</span>
                                        {hit.depthLayer && <span className="text-sf-muted">{hit.depthLayer}</span>}
                                        {inBox && <span className="text-sf-muted italic">{t('batchReception.picker.inBox', 'already in the box')}</span>}
                                        {hit.held && <span className="ml-auto inline-flex items-center gap-1 text-amber-700"><PauseCircle size={12} /> {t('batchReception.onHold', 'On hold')}</span>}
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                    {results.length >= LIST_LIMIT && <p className="text-xs text-sf-muted">{t('batchReception.picker.limit', { count: LIST_LIMIT }, 'Showing the first {count}. Search or paste IDs to find others.')}</p>}
                    {heldCount > 0 && <p role="status" className="text-xs text-amber-700">{t('batchReception.picker.heldWarning', { count: heldCount }, '{count} ticked sample(s) are on hold and will block the box until the hold is cleared.')}</p>}
                </div>

                <div className="p-4 border-t border-sf-divider flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="btn-secondary text-xs">{t('common.cancel', 'Cancel')}</button>
                    <button type="button" disabled={!chosen.length} onClick={() => { onAdd(chosen); onClose(); }}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold disabled:opacity-50">
                        {t('batchReception.picker.add', { count: chosen.length }, 'Add {count} to the box')}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default AwaitingArrivalPicker;
