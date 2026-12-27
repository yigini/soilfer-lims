import React, { useEffect, useState, useCallback, useMemo } from 'react';
import axios from 'axios';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useDialog } from '../context/DialogContext';
import {
    Package, AlertTriangle, Search, Plus, Download, Bell, Filter,
    ChevronRight, X, Beaker, FlaskConical, Box, TestTube2,
    MapPin, Clock, ShieldAlert, Trash2, ArrowRightLeft, MinusCircle,
    PlusCircle, Eye, Archive, CheckCircle, XCircle, RefreshCw, BarChart3,
    Edit2, Power
} from 'lucide-react';
import InfoTooltip from '../components/common/InfoTooltip';
import InventoryImportDialog from '../components/inventory/InventoryImportDialog';

// ─── Constants ───────────────────────────────────────────────────
const ITEM_TYPES = ['ALL', 'REAGENT', 'CHEMICAL', 'CONSUMABLE', 'STANDARD', 'CRM', 'CONTAINER', 'OTHER'];
const LOCATION_TYPES = ['ROOM', 'FRIDGE', 'FREEZER', 'CABINET', 'SHELF', 'OTHER'];

// Use significant digits so that a small positive balance stays visible even in
// larger units (e.g. litres). Keep arithmetic and submitted values untouched.
function useQuantityFormatter(locale) {
    return useMemo(() => {
        const number = new Intl.NumberFormat(locale, { maximumSignificantDigits: 12 });
        return (value, subtotal = false) => value == null ? '—' : (subtotal ? '≥ ' : '') + number.format(value);
    }, [locale]);
}

function buildLocationTree(rows = []) {
    const byId = new Map(rows.map(r => [r.id, r]));
    const childrenMap = new Map();
    const roots = [];
    for (const row of rows) {
        if (row.parentLocationId && byId.has(row.parentLocationId)) {
            if (!childrenMap.has(row.parentLocationId)) childrenMap.set(row.parentLocationId, []);
            childrenMap.get(row.parentLocationId).push(row);
        } else {
            roots.push(row);
        }
    }
    const sortByName = (a, b) => (a.name || '').localeCompare(b.name || '');
    roots.sort(sortByName);
    for (const list of childrenMap.values()) list.sort(sortByName);
    const ordered = [];
    const visited = new Set();
    const visit = (node, depth) => {
        if (visited.has(node.id)) return;
        visited.add(node.id);
        const kids = childrenMap.get(node.id) || [];
        ordered.push({
            location: node,
            depth,
            hasActiveChild: kids.some(k => k.isActive !== false),
            parentName: node.parentLocationId ? (byId.get(node.parentLocationId)?.name || null) : null
        });
        for (const child of kids) visit(child, depth + 1);
    };
    for (const root of roots) visit(root, 0);
    for (const row of rows) {
        if (!visited.has(row.id)) visit(row, 0);
    }
    return ordered;
}
const TYPE_ICONS = { REAGENT: Beaker, CHEMICAL: FlaskConical, CONSUMABLE: Box, STANDARD: TestTube2, CRM: TestTube2, CONTAINER: Archive, OTHER: Package };
const TYPE_COLORS = {
    REAGENT: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
    CHEMICAL: 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300',
    CONSUMABLE: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
    STANDARD: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
    CRM: 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300',
    CONTAINER: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
    OTHER: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-400'
};
const STATUS_BADGES = {
    AVAILABLE: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
    QUARANTINED: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-300',
    EXPIRED: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
    DISPOSED: 'bg-gray-200 text-gray-500 dark:bg-gray-700 dark:text-gray-500'
};

// ─── Alert Banner ────────────────────────────────────────────────
const AlertBanner = ({ alerts, alertFilter, onSelectFilter, onViewAlerts }) => {
    if (!alerts || alerts.total === 0) return null;
    return (
        <div className="flex items-center gap-3 px-4 py-2.5 rounded-lg bg-gradient-to-r from-red-50 to-amber-50 dark:from-red-900/20 dark:to-amber-900/20 border border-red-200 dark:border-red-800/40">
            <Bell size={16} className="text-red-500 animate-pulse" />
            <div className="flex gap-4 text-sm font-medium flex-1 flex-wrap">
                {alerts.expired > 0 && (
                    <button type="button" onClick={() => onSelectFilter(alertFilter === 'EXPIRED' ? null : 'EXPIRED')}
                        className={`text-red-600 dark:text-red-400 hover:underline ${alertFilter === 'EXPIRED' ? 'font-bold underline' : ''}`}>
                        🔴 {alerts.expired} expired
                    </button>
                )}
                {alerts.expiringSoon > 0 && (
                    <button type="button" onClick={() => onSelectFilter(alertFilter === 'EXPIRING_SOON' ? null : 'EXPIRING_SOON')}
                        className={`text-amber-600 dark:text-amber-400 hover:underline ${alertFilter === 'EXPIRING_SOON' ? 'font-bold underline' : ''}`}>
                        🟡 {alerts.expiringSoon} expiring soon
                    </button>
                )}
                {alerts.lowStock > 0 && (
                    <button type="button" onClick={() => onSelectFilter(alertFilter === 'LOW_STOCK' ? null : 'LOW_STOCK')}
                        className={`text-orange-600 dark:text-orange-400 hover:underline ${alertFilter === 'LOW_STOCK' ? 'font-bold underline' : ''}`}>
                        📦 {alerts.lowStock} low / out of stock
                    </button>
                )}
                {alerts.quarantined > 0 && (
                    <button type="button" onClick={() => onSelectFilter(alertFilter === 'QUARANTINED' ? null : 'QUARANTINED')}
                        className={`text-yellow-600 dark:text-yellow-400 hover:underline ${alertFilter === 'QUARANTINED' ? 'font-bold underline' : ''}`}>
                        🔒 {alerts.quarantined} quarantined
                    </button>
                )}
                {alerts.missingQuantity > 0 && (
                    <button type="button" onClick={() => onSelectFilter(alertFilter === 'MISSING_QUANTITY' ? null : 'MISSING_QUANTITY')}
                        className={`text-purple-600 dark:text-purple-400 hover:underline ${alertFilter === 'MISSING_QUANTITY' ? 'font-bold underline' : ''}`}>
                        ⚠️ {alerts.missingQuantity} missing quantity
                    </button>
                )}
            </div>
            <button onClick={onViewAlerts} className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline">
                {alertFilter ? 'Clear Filter' : 'View All'}
            </button>
        </div>
    );
};

// ─── Quick Consume Modal (New) ──────────────────────────────────
const QuickConsumeModal = ({ show, onClose, item, locations, onSuccess }) => {
    const { t, locale } = useLanguage();
    const formatQuantity = useQuantityFormatter(locale);
    const [lot, setLot] = useState(null);
    const [loading, setLoading] = useState(true);
    const [quantity, setQuantity] = useState('');
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (show && item) {
            setLoading(true);
            axios.get(`/api/inventory/fefo/${item.id}`)
                .then(res => {
                    const available = res.data.filter(l => l.status === 'AVAILABLE' && l.currentQuantity > 0);
                    setLot(available[0] || null);
                })
                .catch(() => setError(t('inventory.dialogs.findLotFailed')))
                .finally(() => setLoading(false));
        } else {
            setLot(null); setQuantity(''); setReason(''); setError('');
        }
    }, [show, item, t]);

    const handleConsume = async () => {
        setSaving(true); setError('');
        try {
            await axios.post(`/api/inventory/lots/${lot.id}/consume`, {
                quantity: parseFloat(quantity),
                reason: reason || undefined
            });
            onSuccess(); onClose();
        } catch (e) {
            setError(e.response?.data?.error || t('inventory.dialogs.consumeFailed'));
        } finally { setSaving(false); }
    };

    if (!show) return null;
    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
            <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-sm mx-4 overflow-hidden" onClick={e => e.stopPropagation()}>
                <div className="px-6 py-4 border-b dark:border-gray-700 bg-blue-50 dark:bg-blue-900/20 flex justify-between items-center">
                    <h3 className="font-bold flex items-center gap-2"><MinusCircle size={18} className="text-blue-600" /> {t('inventory.dialogs.quickConsume')}</h3>
                    <button onClick={onClose} aria-label={t('common.close')} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
                </div>
                <div className="p-6 space-y-4">
                    {loading ? <div className="text-center py-4 text-gray-400">{t('inventory.dialogs.findingLot')}</div> :
                        !lot ? <div className="text-center py-4 text-red-500 text-sm">{t('inventory.dialogs.noAvailableLots')}</div> : (
                            <>
                                <div className="text-sm">
                                    <p className="text-gray-500 mb-1">{t('inventory.dialogs.item')}: <b className="text-sf-text">{item.name}</b></p>
                                    <div className="p-2 rounded bg-sf-canvas/50 border dark:border-gray-600">
                                        <p className="flex justify-between"><span>{t('inventory.dialogs.autoSelectedLot')}:</span> <b className="font-mono text-xs">{lot.lotNumber}</b></p>
                                        <p className="flex justify-between"><span>{t('inventory.dialogs.available')}:</span> <b>{formatQuantity(lot.currentQuantity)} {item.unitOfMeasure}</b></p>
                                        {lot.expiryDate && <p className="flex justify-between text-amber-600"><span>{t('inventory.dialogs.expires')}:</span> <b>{new Date(lot.expiryDate).toLocaleDateString()}</b></p>}
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-gray-500 mb-1">{t('inventory.dialogs.amountToUse', { unit: item.unitOfMeasure })} *</label>
                                    <input type="number" step="0.01" value={quantity} onChange={e => setQuantity(e.target.value)} autoFocus
                                        className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 outline-none focus:ring-2 focus:ring-blue-500" />
                                </div>
                                {error && <p className="text-xs text-red-500">{error}</p>}
                            </>
                        )}
                </div>
                <div className="px-6 py-4 bg-sf-canvas/50 border-t dark:border-gray-700 flex justify-end gap-2">
                    <button onClick={onClose} className="px-4 py-2 text-sm">{t('common.cancel')}</button>
                    <button onClick={handleConsume} disabled={!lot || !quantity || saving}
                        className="px-4 py-2 text-sm font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-40">
                        {saving ? t('common.processing') : t('common.confirm')}
                    </button>
                </div>
            </div>
        </div>
    );
};

// ─── Receive Stock Modal ─────────────────────────────────────────
const ReceiveStockModal = ({ show, onClose, items, locations, onSuccess, initialItemId, canManage = false, actor }) => {
    const { t } = useLanguage();
    const [step, setStep] = useState(1);
    const [form, setForm] = useState({ inventoryItemId: '', lotNumber: '', quantity: '', expiryDate: '', locationId: '', concentration: '', preparedBy: '', traceabilityNotes: '' });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const [parentLots, setParentLots] = useState([]);
    const [parentLotIds, setParentLotIds] = useState([]);
    const [parentSearch, setParentSearch] = useState('');
    const [parentLoading, setParentLoading] = useState(false);
    const [parentError, setParentError] = useState(false);
    const selectedItem = items.find(item => item.id === form.inventoryItemId);
    const selectedLabId = selectedItem?.labId;
    const eligibleItems = items.filter(item => item.isActive && (canManage || ['REAGENT', 'STANDARD'].includes(item.itemType)));

    useEffect(() => {
        if (!show) return;
        setStep(initialItemId ? 2 : 1);
        setForm({ inventoryItemId: initialItemId || '', lotNumber: '', quantity: '', expiryDate: '', locationId: '', concentration: '', preparedBy: canManage ? '' : actor?.username || '', traceabilityNotes: '' });
        setError('');
        setParentLotIds([]);
        setParentSearch('');
    }, [show, initialItemId, canManage, actor?.username]);

    useEffect(() => {
        let current = true;
        setParentLots([]);
        setParentError(false);
        if (!show || !selectedLabId) { setParentLoading(false); return () => { current = false; }; }
        setParentLoading(true);
        axios.get('/api/inventory/lots', { params: { status: 'ALL' } }).then(response => {
            if (current) setParentLots((Array.isArray(response.data) ? response.data : []).filter(lot => lot.labId === selectedLabId && ['AVAILABLE', 'QUARANTINED'].includes(lot.status)));
        }).catch(() => { if (current) setParentError(true); })
            .finally(() => { if (current) setParentLoading(false); });
        return () => { current = false; };
    }, [show, selectedLabId]);

    const handleSubmit = async () => {
        setSaving(true); setError('');
        try {
            const payload = { ...form, quantity: parseFloat(form.quantity),
                ...(parentLotIds.length ? { parentLotIds } : {}),
                ...(!canManage ? { preparedBy: actor?.username || '' } : {}) };
            const response = await axios.post('/api/inventory/lots', payload);
            onSuccess(response.data); onClose();
        } catch (e) {
            const code = e.response?.data?.code;
            setError(t(`preparedLots.errors.${code}`, e.response?.data?.error || t(canManage ? 'inventory.dialogs.receiveFailed' : 'preparedLots.saveFailed')));
        } finally { setSaving(false); }
    };

    if (!show) return null;
    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
            <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-lg mx-4 overflow-hidden" onClick={e => e.stopPropagation()}>
                {/* Header */}
                <div className="flex items-center justify-between px-6 py-4 border-b dark:border-gray-700 bg-gradient-to-r from-emerald-50 to-blue-50 dark:from-emerald-900/20 dark:to-blue-900/20">
                    <div className="flex items-center gap-2">
                        <PlusCircle className="text-emerald-600" size={20} />
                        <h3 className="text-lg font-bold text-sf-text">{t(canManage ? 'inventory.dialogs.receiveStock' : 'preparedLots.addLot')}</h3>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-gray-200 dark:bg-gray-600 text-sf-muted">{t('inventory.dialogs.step', { step, total: 3 })}</span>
                    </div>
                    <button onClick={onClose} aria-label={t('common.close')} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"><X size={20} /></button>
                </div>
                {/* Steps */}
                <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto">
                    {error && <div role="alert" className="p-3 rounded-lg bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm">{error}</div>}

                    {step === 1 && (<>
                        <label className="block text-sm font-medium text-sf-muted">{t('inventory.dialogs.selectItem')} *</label>
                        <select aria-label={t('inventory.dialogs.selectItem')} value={form.inventoryItemId} onChange={e => { setForm(f => ({ ...f, inventoryItemId: e.target.value })); setParentLotIds([]); }}
                            className="w-full px-3 py-2.5 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sf-text focus:ring-2 focus:ring-blue-500 outline-none">
                            <option value="">— {t('inventory.dialogs.chooseItem')} —</option>
                            {eligibleItems.map(i => <option key={i.id} value={i.id}>{i.name} ({t('inventory.dialogs.itemTypes.' + i.itemType, i.itemType)})</option>)}
                        </select>
                        {selectedItem && <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-900/20 text-sm text-blue-800 dark:text-blue-200">{t('inventory.unit')}: <b>{selectedItem.unitOfMeasure}</b> • {t('inventory.category')}: <b>{t('inventory.dialogs.itemTypes.' + selectedItem.itemType, selectedItem.itemType)}</b>{selectedItem.grade && <> • {t('inventory.dialogs.grade')}: <b>{selectedItem.grade}</b></>}</div>}
                    </>)}

                    {step === 2 && (<>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.lotNumber')} *</label>
                                <input aria-label={t('inventory.lotNumber')} value={form.lotNumber} onChange={e => setForm(f => ({ ...f, lotNumber: e.target.value }))} placeholder={t('inventory.dialogs.lotPlaceholder')}
                                    className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sf-text focus:ring-2 focus:ring-blue-500 outline-none text-sm" />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.dialogs.quantity')} *</label>
                                <input type="number" min="0.01" step="0.01" value={form.quantity} onChange={e => setForm(f => ({ ...f, quantity: e.target.value }))}
                                    placeholder={selectedItem?.unitOfMeasure || t('inventory.dialogs.quantity')}
                                    className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sf-text focus:ring-2 focus:ring-blue-500 outline-none text-sm" />
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.expiryDate')}</label>
                                <input type="date" value={form.expiryDate} onChange={e => setForm(f => ({ ...f, expiryDate: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sf-text focus:ring-2 focus:ring-blue-500 outline-none text-sm" />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.location')}</label>
                                <select value={form.locationId} onChange={e => setForm(f => ({ ...f, locationId: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sf-text focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                                    <option value="">{t('inventory.dialogs.defaultLocation')}</option>
                                    {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                                </select>
                            </div>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.dialogs.concentrationNotes')}</label>
                            <input value={form.concentration} onChange={e => setForm(f => ({ ...f, concentration: e.target.value }))} placeholder={t('inventory.dialogs.concentrationPlaceholder')}
                                className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sf-text focus:ring-2 focus:ring-blue-500 outline-none text-sm" />
                        </div>
                        {!canManage && <div>
                            <label htmlFor="prepared-lot-actor" className="block text-xs font-medium text-sf-muted mb-1">{t('preparedLots.preparedBy')}</label>
                            <input id="prepared-lot-actor" data-testid="prepared-lot-actor" value={actor?.username || ''} readOnly className="w-full px-3 py-2 rounded-lg border border-sf-divider bg-sf-canvas text-sm" />
                            <p className="text-xs text-sf-muted mt-1">{t('preparedLots.policyHint')}</p>
                        </div>}
                        <fieldset className="border border-sf-divider rounded-lg p-3 space-y-2">
                            <legend className="px-1 text-xs font-semibold">{t('preparedLots.parentLots')}</legend>
                            <p className="text-xs text-sf-muted">{t('preparedLots.parentHelp')}</p>
                            <input aria-label={t('preparedLots.searchParents')} value={parentSearch} onChange={e => setParentSearch(e.target.value)} placeholder={t('preparedLots.searchParents')} className="w-full px-2 py-1 rounded border border-sf-divider bg-sf-surface text-sm" />
                            {parentLoading ? <p className="text-xs">{t('preparedLots.loadingParents')}</p> : parentError ? <p role="status" className="text-xs text-amber-700">{t('preparedLots.parentsUnavailable')}</p> : <div className="max-h-28 overflow-auto space-y-1">
                                {parentLots.filter(lot => `${lot.lotNumber} ${lot.item?.name || ''}`.toLowerCase().includes(parentSearch.toLowerCase())).map(lot => <label key={lot.id} className="flex gap-2 items-start text-xs">
                                    <input type="checkbox" data-testid={`prepared-lot-parent-${lot.id}`} checked={parentLotIds.includes(lot.id)} onChange={e => setParentLotIds(ids => e.target.checked ? [...ids, lot.id] : ids.filter(id => id !== lot.id))} />
                                    <span>{lot.lotNumber} · {lot.item?.name} ({t(`inventory.lotStatuses.${lot.status}`)})</span>
                                </label>)}
                                {parentLots.length === 0 && <p className="text-xs text-sf-muted">{t('preparedLots.noParents')}</p>}
                            </div>}
                        </fieldset>
                    </>)}

                    {step === 3 && (<>
                        <div className="p-4 rounded-xl bg-sf-canvas/50 space-y-2 text-sm">
                            <h4 className="font-bold text-sf-text mb-2">📋 {t(canManage ? 'inventory.dialogs.confirmReceipt' : 'preparedLots.confirmPreparation')}</h4>
                            <p><span className="text-gray-500">{t('inventory.dialogs.item')}:</span> <b>{selectedItem?.name}</b></p>
                            <p><span className="text-gray-500">{t('inventory.dialogs.lot')}:</span> <b>{form.lotNumber}</b></p>
                            <p><span className="text-gray-500">{t('inventory.dialogs.quantity')}:</span> <b>{form.quantity} {selectedItem?.unitOfMeasure}</b></p>
                            {form.expiryDate && <p><span className="text-gray-500">{t('inventory.expiryDate')}:</span> <b>{form.expiryDate}</b></p>}
                            {form.concentration && <p><span className="text-gray-500">{t('inventory.dialogs.concentration')}:</span> <b>{form.concentration}</b></p>}
                            {!canManage && <p>{t('preparedLots.preparedBy')} <b>{actor?.username}</b></p>}
                            {parentLotIds.length > 0 && <p>{t('preparedLots.parentLots')}: {parentLots.filter(lot => parentLotIds.includes(lot.id)).map(lot => lot.lotNumber).join(', ')}</p>}
                        </div>
                    </>)}
                </div>
                {/* Footer */}
                <div className="flex items-center justify-between px-6 py-4 border-t dark:border-gray-700 bg-sf-canvas/50">
                    <button onClick={() => step > 1 ? setStep(s => s - 1) : onClose()} className="px-4 py-2 text-sm font-medium text-sf-muted hover:text-gray-900 dark:hover:text-gray-200">
                        {step > 1 ? '← ' + t('common.back') : t('common.cancel')}
                    </button>
                    {step < 3 ? (
                        <button onClick={() => setStep(s => s + 1)}
                            disabled={(step === 1 && !form.inventoryItemId) || (step === 2 && (!form.lotNumber || !form.quantity))}
                            className="px-6 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
                            {t('common.next')} →
                        </button>
                    ) : (
                        <button onClick={handleSubmit} disabled={saving}
                            className="px-6 py-2 text-sm font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors flex items-center gap-2">
                            {saving ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle size={14} />} {t(canManage ? 'inventory.dialogs.confirmReceipt' : 'preparedLots.confirmPreparation')}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};

// ─── Item Detail Drawer ──────────────────────────────────────────
const ItemDrawer = ({ item, show, onClose, onAction, canManage, canConsume, locations, canPrepare = false, onPrepare, onEdit }) => {
    const { t, locale } = useLanguage();
    const formatQuantity = useQuantityFormatter(locale);
    const [actionModal, setActionModal] = useState(null); // { type, lotId }
    const [actionForm, setActionForm] = useState({ quantity: '', reason: '', locationId: '' });
    const [actionError, setActionError] = useState('');
    const [actionSaving, setActionSaving] = useState(false);

    if (!show || !item) return null;
    const quarantineExplanation = lot => {
        const hold = lot.transactions?.find(transaction => transaction.actionType === 'QUARANTINE' || transaction.actionType === 'RECEIVE' && transaction.reasonCode === 'TECHNICIAN_PREPARATION_QUARANTINED');
        return hold?.reasonCode === 'TECHNICIAN_PREPARATION_QUARANTINED' ? t('preparedLots.quarantineByPolicy')
            : hold?.freeTextReason ? t('preparedLots.quarantineReason', { reason: hold.freeTextReason }) : t('preparedLots.quarantineHelp');
    };
    const isLotUsable = (l) => l.status === 'AVAILABLE' && (!l.expiryDate || new Date(l.expiryDate) > new Date());
    const usableLots = (item.lots || []).filter(isLotUsable);
    const hasNumericUsable = usableLots.some(l => l.currentQuantity != null && !isNaN(l.currentQuantity));
    const totalAvailable = item.usableStock !== undefined && item.usableStock !== null
        ? item.usableStock
        : (usableLots.length === 0 ? 0 : (!hasNumericUsable ? null : usableLots.reduce((s, l) => (l.currentQuantity != null ? s + Number(l.currentQuantity) : s), 0)));

    const executeAction = async () => {
        if (!actionModal) return;
        setActionSaving(true); setActionError('');
        try {
            const lotId = actionModal.lotId;
            if (actionModal.type === 'consume') {
                await axios.post(`/api/inventory/lots/${lotId}/consume`, { quantity: parseFloat(actionForm.quantity), reason: actionForm.reason || undefined });
            } else if (actionModal.type === 'adjust') {
                await axios.post(`/api/inventory/lots/${lotId}/adjust`, { delta: parseFloat(actionForm.quantity), reason: actionForm.reason });
            } else if (actionModal.type === 'quarantine') {
                await axios.post(`/api/inventory/lots/${lotId}/quarantine`, { reason: actionForm.reason });
            } else if (actionModal.type === 'release') {
                await axios.post(`/api/inventory/lots/${lotId}/release`, { reason: actionForm.reason });
            } else if (actionModal.type === 'dispose') {
                await axios.post(`/api/inventory/lots/${lotId}/dispose`, { reason: actionForm.reason });
            } else if (actionModal.type === 'transfer') {
                await axios.post(`/api/inventory/lots/${lotId}/transfer`, { locationId: actionForm.locationId });
            }
            setActionModal(null); setActionForm({ quantity: '', reason: '', locationId: '' });
            onAction(); // refresh
        } catch (e) {
            setActionError(e.response?.data?.error || t('inventory.dialogs.actionFailed'));
        } finally { setActionSaving(false); }
    };

    const needsQty = ['consume', 'adjust'].includes(actionModal?.type);
    const needsReason = ['adjust', 'quarantine', 'dispose'].includes(actionModal?.type);
    const needsLocation = actionModal?.type === 'transfer';

    return (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-sm" onClick={onClose}>
            <div className="w-full max-w-2xl bg-sf-surface h-full overflow-y-auto shadow-2xl animate-slide-in-right" onClick={e => e.stopPropagation()}>
                {/* Header */}
                <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 border-b dark:border-gray-700 bg-white/95 dark:bg-gray-800/95 backdrop-blur">
                    <div>
                        <h3 className="text-lg font-bold text-sf-text flex items-center gap-2">
                            {React.createElement(TYPE_ICONS[item.itemType] || Package, { size: 18 })}
                            {item.name}
                        </h3>
                        <p className="text-sm text-sf-muted mt-0.5">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${TYPE_COLORS[item.itemType] || TYPE_COLORS.OTHER}`}>{item.itemType}</span>
                            {item.shortCode && <span className="ml-2 font-mono text-xs">{item.shortCode}</span>}
                            {item.grade && <span className="ml-2">• {item.grade}</span>}
                        </p>
                    </div>
                    <div className="flex items-center gap-1">
                        {canManage && onEdit && (
                            <button type="button" onClick={() => onEdit(item)} data-testid="drawer-edit-item"
                                className="p-2 rounded-lg hover:bg-sf-raised text-sf-muted hover:text-sf-text" title={t('inventory.dialogs.editItem')}>
                                <Edit2 size={16} />
                            </button>
                        )}
                        <button onClick={onClose} className="p-2 rounded-lg hover:bg-sf-raised"><X size={20} /></button>
                    </div>
                </div>

                {/* Summary Cards */}
                <div className="grid grid-cols-3 gap-3 p-6 pb-3">
                    <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 text-center">
                        <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-300">
                            {formatQuantity(totalAvailable, item.isUsableStockSubtotal)}
                        </div>
                        <div className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                            {totalAvailable === null
                                ? `${item.unitOfMeasure} (missing qty)`
                                : item.isUsableStockSubtotal
                                    ? t('inventory.usableSubtotalSummary', { unit: item.unitOfMeasure, count: item.usableMissingQuantityLotCount || 1, plural: (item.usableMissingQuantityLotCount || 1) > 1 ? 's' : '' }, `${item.unitOfMeasure} usable subtotal (${item.usableMissingQuantityLotCount || 1} uncounted lot${(item.usableMissingQuantityLotCount || 1) > 1 ? 's' : ''})`)
                                    : `${item.unitOfMeasure} usable stock`}
                        </div>
                        {item.expiredStock > 0 && (
                            <div className="text-[10px] text-red-500 font-semibold mt-0.5">
                                ({formatQuantity(item.expiredStock)} expired)
                            </div>
                        )}
                    </div>
                    <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-900/20 text-center">
                        <div className="text-2xl font-bold text-blue-700 dark:text-blue-300">{item.lotCount || 0}</div>
                        <div className="text-xs text-blue-600 dark:text-blue-400">total lots</div>
                    </div>
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 text-center">
                        <div className="text-2xl font-bold text-amber-700 dark:text-amber-300">{item.nearestExpiry ? Math.max(0, Math.ceil((new Date(item.nearestExpiry) - new Date()) / 86400000)) : '—'}</div>
                        <div className="text-xs text-amber-600 dark:text-amber-400">days to expiry</div>
                    </div>
                </div>

                {/* Details */}
                {(item.hazardClass || item.sopLink || item.preferredVendor || item.notes || item.defaultLocationId) && (
                    <div className="px-6 pb-3">
                        <div className="p-3 rounded-xl bg-sf-canvas/40 text-sm space-y-1">
                            {item.defaultLocationId && <p>📍 <b>{t('inventory.dialogs.defaultLocationLabel')}:</b> {locations.find(l => l.id === item.defaultLocationId)?.name || item.defaultLocationId}</p>}
                            {item.hazardClass && <p>⚠️ <b>Hazard:</b> {item.hazardClass}</p>}
                            {item.preferredVendor && <p>🏪 <b>Vendor:</b> {item.preferredVendor}</p>}
                            {item.reorderPoint > 0 && <p>📦 <b>Reorder at:</b> {formatQuantity(item.reorderPoint)} {item.unitOfMeasure}</p>}
                            {item.sopLink && <p>📄 <a href={item.sopLink} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">View SOP</a></p>}
                            {item.notes && <p className="text-gray-500">{item.notes}</p>}
                        </div>
                    </div>
                )}

                {/* Lots Table */}
                <div className="px-6 pb-6">
                    <div className="flex items-center justify-between gap-2 mb-2">
                        <h4 className="text-sm font-bold text-sf-muted flex items-center gap-2"><Archive size={14} /> {t('preparedLots.lotCount', { count: (item.lots || []).length })}</h4>
                        {(canManage || (canPrepare && item.isActive !== false && ['REAGENT', 'STANDARD'].includes(item.itemType))) && <button type="button" onClick={() => onPrepare?.(item)} data-testid="drawer-add-lot" className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white">{t(canManage ? 'inventory.dialogs.receiveStock' : 'preparedLots.addLot')}</button>}
                    </div>
                    <div className="rounded-xl border dark:border-gray-700 overflow-hidden">
                        <table className="w-full text-sm">
                            <thead className="bg-sf-canvas/60">
                                <tr>
                                    <th className="px-3 py-2 text-left text-xs font-semibold text-sf-muted">Lot #</th>
                                    <th className="px-3 py-2 text-xs font-semibold text-sf-muted">Status</th>
                                    <th className="px-3 py-2 text-right text-xs font-semibold text-sf-muted">Qty</th>
                                    <th className="px-3 py-2 text-xs font-semibold text-sf-muted">Expiry</th>
                                    <th className="px-3 py-2 text-xs font-semibold text-sf-muted">Location</th>
                                    <th className="px-3 py-2 text-right text-xs font-semibold text-sf-muted">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y dark:divide-gray-700">
                                {(item.lots || []).map(lot => {
                                    const isExpired = lot.status === 'EXPIRED' || (lot.expiryDate && new Date(lot.expiryDate) <= new Date());
                                    return (
                                        <tr key={lot.id} className="hover:bg-sf-raised/30">
                                            <td className="px-3 py-2 font-mono text-xs">{lot.lotNumber}
                                                {lot.preparedBy && <p className="font-sans text-xs text-sf-muted mt-1">{t('preparedLots.preparedByValue', { name: lot.preparedBy })}</p>}
                                                {lot.traceabilityNotes && <details className="font-sans text-xs mt-1"><summary>{t('preparedLots.traceability')}</summary><p className="whitespace-pre-wrap">{lot.traceabilityNotes}</p></details>}
                                            </td>
                                            <td className="px-3 py-2 text-center">
                                                <span className={`inline-flex px-2 py-0.5 rounded text-xs font-medium ${isExpired ? STATUS_BADGES.EXPIRED : (STATUS_BADGES[lot.status] || '')}`}>{t(`inventory.lotStatuses.${isExpired ? 'EXPIRED' : lot.status}`)}</span>
                                                {lot.status === 'QUARANTINED' && <p data-testid="lot-quarantine-explanation" className="text-xs text-amber-700 dark:text-amber-300 mt-1">{quarantineExplanation(lot)}</p>}
                                            </td>
                                            <td className="px-3 py-2 text-right font-bold">
                                                {lot.currentQuantity != null ? formatQuantity(lot.currentQuantity) : <span className="text-amber-500 font-medium">{t('inventory.missing')}</span>} <span className="text-xs font-normal text-gray-400">{lot.unitOfMeasure}</span>
                                            </td>
                                            <td className={`px-3 py-2 text-xs text-center ${isExpired ? 'text-red-600 font-bold' : ''}`}>
                                                {lot.expiryDate ? new Date(lot.expiryDate).toLocaleDateString() : '—'}
                                            </td>
                                            <td className="px-3 py-2 text-xs text-center">{lot.location?.name || '—'}</td>
                                            <td className="px-3 py-2 text-right">
                                                <div className="flex items-center justify-end gap-1">
                                                    {canConsume && lot.status === 'AVAILABLE' && lot.currentQuantity > 0 && (
                                                        <button onClick={() => { setActionModal({ type: 'consume', lotId: lot.id }); setActionForm({ quantity: '', reason: '' }); setActionError(''); }}
                                                            className="p-1 rounded hover:bg-blue-100 dark:hover:bg-blue-900/30 text-blue-600" title={t('inventory.dialogs.actions.consume')}><MinusCircle size={14} /></button>
                                                    )}
                                                    {canManage && (<>
                                                        {lot.status === 'AVAILABLE' && (
                                                            <button onClick={() => { setActionModal({ type: 'quarantine', lotId: lot.id }); setActionForm({ reason: '' }); setActionError(''); }}
                                                                className="p-1 rounded hover:bg-yellow-100 dark:hover:bg-yellow-900/30 text-yellow-600" title={t('inventory.dialogs.actions.quarantine')}><ShieldAlert size={14} /></button>
                                                        )}
                                                        {lot.status === 'QUARANTINED' && (
                                                            <button onClick={() => { setActionModal({ type: 'release', lotId: lot.id }); setActionError(''); }}
                                                                className="p-1 rounded hover:bg-green-100 dark:hover:bg-green-900/30 text-green-600" title={t('inventory.dialogs.actions.release')}><CheckCircle size={14} /></button>
                                                        )}
                                                        <button onClick={() => { setActionModal({ type: 'adjust', lotId: lot.id }); setActionForm({ quantity: '', reason: '' }); setActionError(''); }}
                                                            className="p-1 rounded hover:bg-purple-100 dark:hover:bg-purple-900/30 text-purple-600" title={t('inventory.dialogs.actions.adjust')}><BarChart3 size={14} /></button>
                                                        <button onClick={() => { setActionModal({ type: 'transfer', lotId: lot.id }); setActionForm({ locationId: '' }); setActionError(''); }}
                                                            className="p-1 rounded hover:bg-cyan-100 dark:hover:bg-cyan-900/30 text-cyan-600" title={t('inventory.dialogs.actions.transfer')}><ArrowRightLeft size={14} /></button>
                                                        {lot.status !== 'DISPOSED' && (
                                                            <button onClick={() => { setActionModal({ type: 'dispose', lotId: lot.id }); setActionForm({ reason: '' }); setActionError(''); }}
                                                                className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-900/30 text-red-500" title={t('inventory.dialogs.actions.dispose')}><Trash2 size={14} /></button>
                                                        )}
                                                    </>)}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                                {(item.lots || []).length === 0 && (
                                    <tr><td colSpan={6} className="py-8 text-center text-sm text-gray-400">No lots received yet</td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>

                {/* Action Sub-Modal */}
                {actionModal && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setActionModal(null)}>
                        <div className="bg-sf-surface rounded-xl shadow-xl w-full max-w-sm mx-4 p-5" onClick={e => e.stopPropagation()}>
                            <h4 className="font-bold text-sf-text mb-3 capitalize">{t('inventory.dialogs.actionTitles.' + actionModal.type)}</h4>
                            {actionError && <div className="mb-3 p-2 rounded bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm">{actionError}</div>}
                            {needsQty && (
                                <div className="mb-3">
                                    <label className="block text-xs font-medium text-sf-muted mb-1">{actionModal.type === 'adjust' ? t('inventory.dialogs.delta') : t('inventory.dialogs.quantity')} *</label>
                                    <input type="number" step="0.01" value={actionForm.quantity} onChange={e => setActionForm(f => ({ ...f, quantity: e.target.value }))}
                                        className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                                </div>
                            )}
                            {needsReason && (
                                <div className="mb-3">
                                    <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.dialogs.reason')} *</label>
                                    <textarea value={actionForm.reason} onChange={e => setActionForm(f => ({ ...f, reason: e.target.value }))} rows={2}
                                        className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                                </div>
                            )}
                            {needsLocation && (
                                <div className="mb-3">
                                    <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.dialogs.newLocation')} *</label>
                                    <select value={actionForm.locationId} onChange={e => setActionForm(f => ({ ...f, locationId: e.target.value }))}
                                        className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                                        <option value="">— {t('inventory.dialogs.selectLocation')} —</option>
                                        {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                                    </select>
                                </div>
                            )}
                            <div className="flex justify-end gap-2 mt-4">
                                <button onClick={() => setActionModal(null)} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700">{t('common.cancel')}</button>
                                <button onClick={executeAction} disabled={actionSaving || (needsQty && !actionForm.quantity) || (needsReason && actionForm.reason.length < 3) || (needsLocation && !actionForm.locationId)}
                                    className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 transition-colors">
                                    {actionSaving ? t('common.processing') : t('common.confirm')}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

// ─── Create / Edit Item Modal ────────────────────────────────────
const emptyItemForm = () => ({ name: '', itemType: 'REAGENT', unitOfMeasure: 'mL', shortCode: '', grade: '', hazardClass: '', reorderPoint: 0, defaultLocationId: '' });
const CreateItemModal = ({ show, onClose, onSuccess, locations = [], onGoToLocations, editingItem = null }) => {
    const { t } = useLanguage();
    const [form, setForm] = useState(emptyItemForm);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const isEdit = Boolean(editingItem);

    useEffect(() => {
        if (show) {
            if (editingItem) {
                setForm({
                    name: editingItem.name || '',
                    itemType: editingItem.itemType || 'REAGENT',
                    unitOfMeasure: editingItem.unitOfMeasure || 'mL',
                    shortCode: editingItem.shortCode || '',
                    grade: editingItem.grade || '',
                    hazardClass: editingItem.hazardClass || '',
                    reorderPoint: editingItem.reorderPoint ?? 0,
                    defaultLocationId: editingItem.defaultLocationId || ''
                });
            } else {
                setForm(emptyItemForm());
            }
            setError('');
        }
    }, [show, editingItem]);

    const handleSubmit = async () => {
        setSaving(true); setError('');
        try {
            if (isEdit) {
                await axios.put(`/api/inventory/items/${editingItem.id}`, {
                    ...form,
                    defaultLocationId: form.defaultLocationId || null
                });
            } else {
                const { defaultLocationId, ...rest } = form;
                const payload = defaultLocationId ? { ...rest, defaultLocationId } : rest;
                await axios.post('/api/inventory/items', payload);
            }
            onSuccess(); onClose();
        } catch (e) { setError(e.response?.data?.error || t(isEdit ? 'inventory.dialogs.updateFailed' : 'inventory.dialogs.createFailed')); }
        finally { setSaving(false); }
    };

    if (!show) return null;
    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
            <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-md mx-4 overflow-hidden" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between px-6 py-4 border-b dark:border-gray-700">
                    <h3 className="text-lg font-bold text-sf-text flex items-center gap-2">
                        {isEdit ? <Edit2 size={18} /> : <Plus size={18} />} {t(isEdit ? 'inventory.dialogs.editItem' : 'inventory.addItem')}
                    </h3>
                    <button onClick={onClose} aria-label={t('common.close')} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
                </div>
                <div className="p-6 space-y-3 max-h-[60vh] overflow-y-auto">
                    {error && <div className="p-2 rounded bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm">{error}</div>}
                    <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder={t('inventory.itemName') + ' *'}
                        className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                    <div className="grid grid-cols-2 gap-3">
                        <select value={form.itemType} onChange={e => setForm(f => ({ ...f, itemType: e.target.value }))}
                            className="px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none">
                            {ITEM_TYPES.filter(type => type !== 'ALL').map(type => <option key={type} value={type}>{t('inventory.dialogs.itemTypes.' + type)}</option>)}
                        </select>
                        <select value={form.unitOfMeasure} onChange={e => setForm(f => ({ ...f, unitOfMeasure: e.target.value }))}
                            className="px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none">
                            {['g', 'mg', 'kg', 'mL', 'L', 'µL', 'pcs', 'box'].map(u => <option key={u} value={u}>{['pcs', 'box'].includes(u) ? t('inventory.dialogs.units.' + u) : u}</option>)}
                        </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <input value={form.shortCode} onChange={e => setForm(f => ({ ...f, shortCode: e.target.value }))} placeholder={t('inventory.dialogs.shortCode')}
                            className="px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none" />
                        <input value={form.grade} onChange={e => setForm(f => ({ ...f, grade: e.target.value }))} placeholder={t('inventory.dialogs.grade')}
                            className="px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none" />
                    </div>
                    <input value={form.hazardClass} onChange={e => setForm(f => ({ ...f, hazardClass: e.target.value }))} placeholder={t('inventory.dialogs.hazardClass')}
                        className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none" />
                    <input type="number" value={form.reorderPoint} onChange={e => setForm(f => ({ ...f, reorderPoint: parseFloat(e.target.value) || 0 }))} placeholder={t('inventory.dialogs.reorderPoint')}
                        className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none" />
                    <div>
                        <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.dialogs.defaultLocationLabel')}</label>
                        <select aria-label={t('inventory.dialogs.defaultLocationLabel')} value={form.defaultLocationId} onChange={e => setForm(f => ({ ...f, defaultLocationId: e.target.value }))}
                            className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none">
                            <option value="">— {t('inventory.dialogs.noDefaultLocation')} —</option>
                            {locations.map(loc => <option key={loc.id} value={loc.id}>{loc.name}</option>)}
                        </select>
                        {locations.length === 0 && onGoToLocations && (
                            <p className="text-xs text-sf-muted mt-1 flex items-center gap-1.5 flex-wrap">
                                <span>{t('inventory.dialogs.noReagentLocations')}</span>
                                <button type="button" onClick={onGoToLocations} className="text-blue-600 dark:text-blue-400 font-medium hover:underline">
                                    {t('inventory.dialogs.manageLocationsLink')}
                                </button>
                            </p>
                        )}
                    </div>
                </div>
                <div className="flex justify-end gap-2 px-6 py-4 border-t dark:border-gray-700">
                    <button onClick={onClose} className="px-4 py-2 text-sm text-gray-500">{t('common.cancel')}</button>
                    <button onClick={handleSubmit} disabled={saving || !form.name}
                        className="px-5 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40">
                        {saving ? t('common.saving') : t(isEdit ? 'inventory.dialogs.saveItem' : 'inventory.dialogs.createItem')}
                    </button>
                </div>
            </div>
        </div>
    );
};

// ─── Location Form Modal (Add / Edit) ────────────────────────────
const LocationFormModal = ({ show, onClose, onSuccess, editingLocation = null, initialPurpose = 'SAMPLE', sampleLocations = [], reagentLocations = [] }) => {
    const { t } = useLanguage();
    const isEdit = Boolean(editingLocation);
    const [form, setForm] = useState({ name: '', purpose: initialPurpose, locationType: 'SHELF', parentLocationId: '', temperatureRange: '' });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!show) return;
        if (editingLocation) {
            setForm({
                name: editingLocation.name || '',
                purpose: editingLocation.purpose || 'REAGENT',
                locationType: editingLocation.locationType || 'SHELF',
                parentLocationId: editingLocation.parentLocationId || '',
                temperatureRange: editingLocation.temperatureRange || ''
            });
        } else {
            setForm({ name: '', purpose: initialPurpose || 'SAMPLE', locationType: 'SHELF', parentLocationId: '', temperatureRange: '' });
        }
        setError('');
    }, [show, editingLocation, initialPurpose]);

    if (!show) return null;
    const samePurposeLocations = form.purpose === 'SAMPLE' ? sampleLocations : reagentLocations;
    const activeParentChoices = samePurposeLocations.filter(loc => loc.isActive !== false);
    const existingParentName = editingLocation?.parentLocationId
        ? (samePurposeLocations.find(loc => loc.id === editingLocation.parentLocationId)?.name || editingLocation.parentLocationId)
        : null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        setSaving(true); setError('');
        try {
            if (isEdit) {
                await axios.patch(`/api/inventory/locations/${editingLocation.id}`, {
                    name: form.name.trim(),
                    locationType: form.locationType,
                    temperatureRange: form.temperatureRange.trim() || null
                });
            } else {
                await axios.post('/api/inventory/locations', {
                    name: form.name.trim(),
                    purpose: form.purpose,
                    locationType: form.locationType,
                    parentLocationId: form.parentLocationId || undefined,
                    temperatureRange: form.temperatureRange.trim() || undefined
                });
            }
            onSuccess(); onClose();
        } catch (err) {
            const code = err.response?.data?.code;
            setError(t(`inventory.locations.errors.${code}`, err.response?.data?.error || t('inventory.locations.saveFailed')));
        } finally { setSaving(false); }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
            <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-md mx-4 overflow-hidden" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between px-6 py-4 border-b dark:border-gray-700">
                    <h3 className="text-lg font-bold text-sf-text flex items-center gap-2">
                        <MapPin size={18} className="text-blue-600" />
                        {t(isEdit ? 'inventory.locations.editLocation' : 'inventory.locations.addLocation')}
                    </h3>
                    <button type="button" onClick={onClose} aria-label={t('common.close')} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
                </div>
                <form onSubmit={handleSubmit}>
                    <div className="p-6 space-y-3 max-h-[65vh] overflow-y-auto">
                        {error && <div role="alert" className="p-2 rounded bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm">{error}</div>}
                        <div>
                            <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.locations.name')} *</label>
                            <input required value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                                className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.locations.purpose')} *</label>
                                {isEdit ? (
                                    <input readOnly value={t(`inventory.locations.purposes.${form.purpose}`, form.purpose)}
                                        className="w-full px-3 py-2 rounded-lg border border-sf-divider bg-sf-canvas text-sm text-sf-muted" />
                                ) : (
                                    <select value={form.purpose} onChange={e => setForm(f => ({ ...f, purpose: e.target.value, parentLocationId: '' }))}
                                        className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none">
                                        <option value="SAMPLE">{t('inventory.locations.purposes.SAMPLE')}</option>
                                        <option value="REAGENT">{t('inventory.locations.purposes.REAGENT')}</option>
                                    </select>
                                )}
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.locations.type')}</label>
                                <select value={form.locationType} onChange={e => setForm(f => ({ ...f, locationType: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none">
                                    {LOCATION_TYPES.map(type => <option key={type} value={type}>{t(`inventory.locations.types.${type}`, type)}</option>)}
                                </select>
                            </div>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.locations.parent')}</label>
                            {isEdit ? (
                                <input readOnly value={existingParentName || t('inventory.locations.noParent')}
                                    className="w-full px-3 py-2 rounded-lg border border-sf-divider bg-sf-canvas text-sm text-sf-muted" />
                            ) : (
                                <select value={form.parentLocationId} onChange={e => setForm(f => ({ ...f, parentLocationId: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none">
                                    <option value="">— {t('inventory.locations.noParent')} —</option>
                                    {activeParentChoices.map(loc => <option key={loc.id} value={loc.id}>{loc.name}</option>)}
                                </select>
                            )}
                            {isEdit && <p className="text-xs text-sf-muted mt-1">{t('inventory.locations.immutableNote')}</p>}
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-sf-muted mb-1">{t('inventory.locations.temperatureRange')}</label>
                            <input value={form.temperatureRange} onChange={e => setForm(f => ({ ...f, temperatureRange: e.target.value }))}
                                placeholder={t('inventory.locations.temperaturePlaceholder')}
                                className="w-full px-3 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                        </div>
                    </div>
                    <div className="flex justify-end gap-2 px-6 py-4 border-t dark:border-gray-700">
                        <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-gray-500">{t('common.cancel')}</button>
                        <button type="submit" disabled={saving || !form.name.trim()}
                            className="px-5 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40">
                            {saving ? t('common.saving') : t(isEdit ? 'inventory.dialogs.saveItem' : 'inventory.locations.addLocation')}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

// ═════════════════════════════════════════════════════════════════
// MAIN INVENTORY COCKPIT
// ═════════════════════════════════════════════════════════════════
const readInitialInventoryTab = () => {
    try {
        if (typeof window !== 'undefined' && window.URLSearchParams) {
            return new window.URLSearchParams(window.location.search).get('tab') === 'locations' ? 'locations' : 'items';
        }
    } catch {}
    return 'items';
};

const Inventory = () => {
    const { user, hasPermission } = useAuth();
    const { showDialog } = useDialog();
    const { t, locale } = useLanguage();
    const formatQuantity = useQuantityFormatter(locale);
    const canManage = hasPermission('MANAGE_INVENTORY');
    const canPrepare = hasPermission('PREPARE_INVENTORY_LOT');
    const canAddLot = item => canManage || (canPrepare && item.isActive !== false && ['REAGENT', 'STANDARD'].includes(item.itemType));
    const canConsume = hasPermission('CONSUME_INVENTORY');

    const [activeTab, setActiveTab] = useState(readInitialInventoryTab);
    const [items, setItems] = useState([]);
    const [locations, setLocations] = useState([]);
    const [sampleLocationsAll, setSampleLocationsAll] = useState([]);
    const [reagentLocationsAll, setReagentLocationsAll] = useState([]);
    const [locationsLoading, setLocationsLoading] = useState(false);
    const [locationsError, setLocationsError] = useState('');
    const [showLocationModal, setShowLocationModal] = useState(false);
    const [editingLocation, setEditingLocation] = useState(null);
    const [newLocationPurpose, setNewLocationPurpose] = useState('SAMPLE');
    const [togglingLocationId, setTogglingLocationId] = useState(null);
    const [alertCounts, setAlertCounts] = useState(null);
    const [loading, setLoading] = useState(true);
    const [typeFilter, setTypeFilter] = useState('ALL');
    const [search, setSearch] = useState('');
    const [selectedItem, setSelectedItem] = useState(null);
    const [showReceive, setShowReceive] = useState(false);
    const [initialReceiveItemId, setInitialReceiveItemId] = useState(null);
    const [showCreate, setShowCreate] = useState(false);
    const [editingItem, setEditingItem] = useState(null);
    const [showQuickConsume, setShowQuickConsume] = useState(false);
    const [quickConsumeItem, setQuickConsumeItem] = useState(null);
    const [showExportMenu, setShowExportMenu] = useState(false);
    const [showImport, setShowImport] = useState(false);
    const [alertFilter, setAlertFilter] = useState(null);
    const [alertsList, setAlertsList] = useState([]);

    const switchTab = useCallback((nextTab) => {
        setActiveTab(nextTab);
        try {
            if (typeof window !== 'undefined' && window.history?.replaceState && window.URL) {
                const url = new window.URL(window.location.href);
                if (nextTab === 'locations') url.searchParams.set('tab', 'locations');
                else url.searchParams.delete('tab');
                window.history.replaceState(null, '', url.pathname + url.search + url.hash);
            }
        } catch {}
    }, []);

    const fetchAll = useCallback(async () => {
        setLoading(true);
        try {
            const [itemsRes, locsRes, alertsRes] = await Promise.all([
                axios.get('/api/inventory/items', { params: { type: typeFilter !== 'ALL' ? typeFilter : undefined, search: search || undefined } }),
                axios.get('/api/inventory/locations'),
                axios.get('/api/inventory/alerts')
            ]);
            setItems(itemsRes.data);
            setLocations(locsRes.data);
            setAlertCounts(alertsRes.data.counts);
            setAlertsList(alertsRes.data.alerts || []);
        } catch (e) { console.error('[INVENTORY] fetch error:', e); }
        finally { setLoading(false); }
    }, [typeFilter, search]);

    const fetchAllLocations = useCallback(async () => {
        setLocationsLoading(true);
        setLocationsError('');
        try {
            const [sampleRes, reagentRes] = await Promise.all([
                axios.get('/api/inventory/locations', { params: { purpose: 'SAMPLE', includeInactive: '1' } }),
                axios.get('/api/inventory/locations', { params: { purpose: 'REAGENT', includeInactive: '1' } })
            ]);
            setSampleLocationsAll(Array.isArray(sampleRes.data) ? sampleRes.data : []);
            setReagentLocationsAll(Array.isArray(reagentRes.data) ? reagentRes.data : []);
        } catch (e) {
            setLocationsError(t('inventory.locations.loadFailed'));
        } finally {
            setLocationsLoading(false);
        }
    }, [t]);

    useEffect(() => { fetchAll(); }, [fetchAll]);
    useEffect(() => {
        if (activeTab === 'locations') fetchAllLocations();
    }, [activeTab, fetchAllLocations]);

    const handleToggleLocationActive = async (loc) => {
        setTogglingLocationId(loc.id);
        setLocationsError('');
        try {
            await axios.patch(`/api/inventory/locations/${loc.id}`, { isActive: !loc.isActive });
            await Promise.all([fetchAllLocations(), fetchAll()]);
        } catch (e) {
            const code = e.response?.data?.code;
            setLocationsError(t(`inventory.locations.errors.${code}`, e.response?.data?.error || t('inventory.locations.saveFailed')));
        } finally {
            setTogglingLocationId(null);
        }
    };

    const openItem = async (item) => {
        try {
            const res = await axios.get(`/api/inventory/items/${item.id}`);
            setSelectedItem(res.data);
        } catch (e) { console.error(e); }
    };

    const handleQuickReceive = (e, item) => {
        e.stopPropagation();
        setInitialReceiveItemId(item.id);
        setShowReceive(true);
    };

    const handleQuickConsume = (e, item) => {
        e.stopPropagation();
        setQuickConsumeItem(item);
        setShowQuickConsume(true);
    };

    const handleExport = async (type) => {
        try {
            const res = await axios.get(`/api/inventory/export/${type}`, { responseType: 'blob' });
            const url = URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement('a');
            a.href = url; a.download = `inventory_${type}_${new Date().toISOString().split('T')[0]}.csv`;
            a.click(); URL.revokeObjectURL(url);
        } catch (e) { showDialog({ title: t('common.error', 'Error'), message: 'Failed to export inventory data.', type: 'error' }); }
    };

    return (
        <div className="flex flex-col h-full gap-4 pb-4" data-tour="inventory-container">
            {/* Header */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <div>
                    <h1 className="text-2xl font-bold text-sf-text flex items-center gap-2">
                        <Package className="text-blue-600 dark:text-blue-400" size={24} /> {t('inventory.title', 'Inventory & Reagents')}
                    </h1>
                    <p className="text-sm text-sf-muted">{t('inventory.subtitle', 'Track laboratory consumables, certified reference materials, and expiration alerts')}</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                    {canManage && (
                        <>
                            <button onClick={() => { setEditingItem(null); setShowCreate(true); }} className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium rounded-lg border border-sf-divider text-sf-muted hover:bg-sf-raised transition-colors">
                                <Plus size={14} /> {t('inventory.addItem', 'New Item')}
                            </button>
                            <button onClick={() => { setInitialReceiveItemId(null); setShowReceive(true); }} className="flex items-center gap-1.5 px-4 py-2 text-sm font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition-colors shadow-sm">
                                <PlusCircle size={14} /> {t('inventory.dialogs.receiveStock')}
                            </button>
                        </>
                    )}
                    {canManage && <button type="button" onClick={() => setShowImport(true)} className="px-3 py-2 rounded-lg border border-sf-divider text-sm">{t('bulkImport.open')}</button>}
                    <div className="relative">
                        <button onClick={() => setShowExportMenu(!showExportMenu)} className="p-2 rounded-lg border dark:border-gray-600 hover:bg-sf-raised relative">
                            <Download size={16} className="text-gray-500" />
                        </button>
                        {showExportMenu && (
                            <div className="absolute right-0 top-full mt-1 w-44 bg-sf-surface rounded-lg shadow-xl border dark:border-gray-700 py-1 z-30">
                                {['stock', 'expiry', 'transactions'].map(type => (
                                    <button key={type} onClick={() => { handleExport(type); setShowExportMenu(false); }}
                                        className="w-full text-left px-4 py-2 text-sm hover:bg-sf-raised capitalize">{type} Report</button>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Section Tabs */}
            <div role="tablist" className="flex items-center gap-2 border-b border-sf-divider">
                <button type="button" role="tab" aria-selected={activeTab === 'items'} onClick={() => switchTab('items')}
                    className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'items'
                        ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                        : 'border-transparent text-sf-muted hover:text-sf-text'}`}>
                    {t('inventory.tabs.items', 'Items')}
                </button>
                <button type="button" role="tab" aria-selected={activeTab === 'locations'} onClick={() => switchTab('locations')}
                    className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${activeTab === 'locations'
                        ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                        : 'border-transparent text-sf-muted hover:text-sf-text'}`}>
                    <MapPin size={14} /> {t('inventory.tabs.locations', 'Locations')}
                </button>
            </div>

            {activeTab === 'locations' ? (
                <div className="space-y-4 flex-1 overflow-auto" data-testid="inventory-locations-tab">
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                        <h2 className="text-lg font-bold text-sf-text">{t('inventory.locations.title', 'Storage Locations')}</h2>
                        {canManage && (
                            <button type="button" onClick={() => { setEditingLocation(null); setNewLocationPurpose('SAMPLE'); setShowLocationModal(true); }}
                                className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors">
                                <Plus size={14} /> {t('inventory.locations.addLocation', 'Add Location')}
                            </button>
                        )}
                    </div>
                    {locationsError && (
                        <div role="alert" className="p-3 rounded-lg bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800/40 text-red-700 dark:text-red-300 text-sm">
                            {locationsError}
                        </div>
                    )}
                    {locationsLoading ? (
                        <div className="flex items-center justify-center h-40 text-gray-400"><RefreshCw size={20} className="animate-spin mr-2" /> {t('common.loading', 'Loading...')}</div>
                    ) : (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                            {[
                                { purpose: 'SAMPLE', title: t('inventory.locations.sampleStorage', 'Sample storage'), empty: t('inventory.locations.emptySample'), rows: sampleLocationsAll },
                                { purpose: 'REAGENT', title: t('inventory.locations.reagentStorage', 'Reagent storage'), empty: t('inventory.locations.emptyReagent'), rows: reagentLocationsAll }
                            ].map(section => {
                                const tree = buildLocationTree(section.rows);
                                return (
                                    <section key={section.purpose} data-testid={`locations-section-${section.purpose.toLowerCase()}`}
                                        className="card-base rounded-xl border p-4 space-y-3">
                                        <div className="flex items-center justify-between gap-2 border-b border-sf-divider pb-2">
                                            <h3 className="font-bold text-sf-text flex items-center gap-2">
                                                <MapPin size={16} className="text-blue-600 dark:text-blue-400" /> {section.title}
                                            </h3>
                                            {canManage && (
                                                <button type="button" onClick={() => { setEditingLocation(null); setNewLocationPurpose(section.purpose); setShowLocationModal(true); }}
                                                    className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1">
                                                    <Plus size={12} /> {t('inventory.locations.addLocation', 'Add Location')}
                                                </button>
                                            )}
                                        </div>
                                        {tree.length === 0 ? (
                                            <p className="text-sm text-sf-muted py-4 text-center">{section.empty}</p>
                                        ) : (
                                            <ul className="divide-y dark:divide-gray-700">
                                                {tree.map(({ location: loc, depth }) => (
                                                    <li key={loc.id} data-testid={`location-row-${loc.id}`}
                                                        className={`py-2.5 flex items-center justify-between gap-2 ${loc.isActive === false ? 'opacity-60' : ''}`}>
                                                        <div className="min-w-0 flex items-center gap-2 flex-wrap" style={{ paddingLeft: `${depth * 20}px` }}>
                                                            {depth > 0 && <span className="text-sf-muted text-xs" aria-hidden="true">↳</span>}
                                                            <span className="font-medium text-sm text-sf-text">{loc.name}</span>
                                                            <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-gray-100 dark:bg-gray-700 text-sf-muted">
                                                                {t(`inventory.locations.types.${loc.locationType}`, loc.locationType)}
                                                            </span>
                                                            {loc.temperatureRange && (
                                                                <span className="text-xs text-sf-muted">{loc.temperatureRange}</span>
                                                            )}
                                                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${loc.isActive !== false
                                                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                                                                : 'bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-400'}`}>
                                                                {t(loc.isActive !== false ? 'inventory.locations.active' : 'inventory.locations.inactive')}
                                                            </span>
                                                        </div>
                                                        {canManage && (
                                                            <div className="flex items-center gap-1.5 shrink-0">
                                                                <button type="button" onClick={() => { setEditingLocation(loc); setShowLocationModal(true); }}
                                                                    className="px-2 py-1 text-xs rounded border border-sf-divider hover:bg-sf-raised text-sf-muted hover:text-sf-text flex items-center gap-1">
                                                                    <Edit2 size={12} /> {t('common.edit', 'Edit')}
                                                                </button>
                                                                <button type="button" disabled={togglingLocationId === loc.id} onClick={() => handleToggleLocationActive(loc)}
                                                                    className={`px-2 py-1 text-xs rounded border border-sf-divider hover:bg-sf-raised flex items-center gap-1 ${loc.isActive !== false ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                                                                    <Power size={12} /> {t(loc.isActive !== false ? 'inventory.locations.deactivate' : 'inventory.locations.reactivate')}
                                                                </button>
                                                            </div>
                                                        )}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </section>
                                );
                            })}
                        </div>
                    )}
                </div>
            ) : (
            <>
            <AlertBanner
                alerts={alertCounts}
                alertFilter={alertFilter}
                onSelectFilter={setAlertFilter}
                onViewAlerts={() => setAlertFilter(alertFilter ? null : 'LOW_STOCK')}
            />
            {alertFilter && (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-800/40 text-sm">
                    <Filter size={14} className="text-orange-500" />
                    <span className="text-orange-700 dark:text-orange-300 font-medium">
                        {alertFilter === 'LOW_STOCK' && t('inventory.showingLowOrOutOfStock', 'Showing: Low / Out of Stock Items')}
                        {alertFilter === 'EXPIRED' && t('inventory.showingExpired', 'Showing: Expired Items')}
                        {alertFilter === 'EXPIRING_SOON' && t('inventory.showingExpiringSoon', 'Showing: Expiring Soon Items')}
                        {alertFilter === 'QUARANTINED' && t('inventory.showingQuarantined', 'Showing: Quarantined Items')}
                        {alertFilter === 'MISSING_QUANTITY' && t('inventory.showingMissingQuantity', 'Showing: Missing Quantity Items')}
                    </span>
                    <button onClick={() => setAlertFilter(null)} className="ml-auto p-0.5 rounded hover:bg-orange-100 dark:hover:bg-orange-800/40 text-orange-500" aria-label="Clear filter"><X size={14} /></button>
                </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1 max-w-md">
                    <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                    <input value={search} onChange={e => setSearch(e.target.value)} placeholder={t('inventory.searchPlaceholder', 'Search items by name or code...')}
                        className="w-full pl-9 pr-4 py-2 rounded-lg border dark:border-gray-600 bg-white dark:bg-gray-700 text-sm text-sf-text outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div className="flex card-base rounded-lg border p-0.5 overflow-x-auto">
                    {ITEM_TYPES.map(type => (
                        <button key={type} onClick={() => setTypeFilter(type)}
                            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all whitespace-nowrap ${typeFilter === type
                                ? 'bg-slate-700 dark:bg-slate-600 text-white shadow-sm'
                                : 'text-sf-muted hover:text-gray-900 dark:hover:text-gray-200'}`}>
                            {type === 'ALL' ? t('common.all', 'ALL') : type}
                        </button>
                    ))}
                </div>
            </div>

            <div className="card-base rounded-xl shadow-sm border flex-1 overflow-auto">
                {loading ? (
                    <div className="flex items-center justify-center h-48 text-gray-400"><RefreshCw size={24} className="animate-spin mr-2" /> {t('common.loading', 'Loading inventory...')}</div>
                ) : items.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-48 text-gray-400">
                        <Package size={40} className="mb-2 opacity-40" />
                        <p className="text-sm">{t('common.noRecords', 'No inventory items found')}</p>
                    </div>
                ) : (
                    <table className="w-full text-left text-sm">
                        <thead className="bg-sf-canvas/60 border-b dark:border-gray-600 sticky top-0">
                            <tr>
                                <th className="px-4 py-3 text-xs font-semibold text-sf-muted uppercase">{t('inventory.itemName', 'Item')}</th>
                                <th className="px-4 py-3 text-xs font-semibold text-sf-muted uppercase">{t('inventory.category', 'Type')}</th>
                                <th className="px-4 py-3 text-xs font-semibold text-sf-muted uppercase text-right">{t('inventory.currentStock', 'Total Stock')}</th>
                                <th className="px-4 py-3 text-xs font-semibold text-sf-muted uppercase text-center">{t('inventory.expiryDate', 'Nearest Expiry')}</th>
                                <th className="px-4 py-3 text-xs font-semibold text-sf-muted uppercase text-center">Status</th>
                                <th className="px-4 py-3 text-xs font-semibold text-sf-muted uppercase text-right">{t('common.actions', 'Actions')}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y dark:divide-gray-700">
                            {items.filter(item => {
                                if (!alertFilter) return true;
                                if (alertFilter === 'LOW_STOCK') return Boolean(item.isLowStock || item.isOutOfStock);
                                if (alertFilter === 'EXPIRED') return Boolean(item.hasExpired);
                                if (alertFilter === 'EXPIRING_SOON') return Boolean(item.isExpiringSoon);
                                if (alertFilter === 'QUARANTINED') return Boolean(item.hasQuarantined);
                                if (alertFilter === 'MISSING_QUANTITY') return Boolean(item.hasMissingQuantity);
                                return true;
                            }).map(item => (
                                <tr key={item.id} onClick={() => openItem(item)} className="hover:bg-blue-50/50 dark:hover:bg-blue-900/10 cursor-pointer transition-colors group">
                                    <td className="px-4 py-3">
                                        <div className="font-bold text-sf-text group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors">
                                            {item.name}
                                        </div>
                                        {item.shortCode && <div className="text-xs text-gray-400 font-mono">{item.shortCode}</div>}
                                    </td>
                                    <td className="px-4 py-3">
                                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${TYPE_COLORS[item.itemType] || TYPE_COLORS.OTHER}`}>
                                            {React.createElement(TYPE_ICONS[item.itemType] || Package, { size: 10 })}
                                            {item.itemType}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3 text-right">
                                        <span className={`font-bold ${item.isOutOfStock ? 'text-red-600 dark:text-red-400' : (item.isLowStock && !item.hasMissingQuantityInUsableLots) ? 'text-amber-600 dark:text-amber-400' : 'text-sf-text'}`}>
                                            {formatQuantity(item.usableStock === undefined ? item.totalStock : item.usableStock, item.isUsableStockSubtotal)}
                                        </span>
                                        <span className="text-xs text-gray-400 ml-1">{item.unitOfMeasure}</span>
                                        {item.isUsableStockSubtotal && (
                                            <span className="ml-1 px-1 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" title={t('inventory.usableSubtotalTitle', { count: item.usableMissingQuantityLotCount || 1 }, `Known subtotal: ${item.usableMissingQuantityLotCount || 1} usable lot(s) have unrecorded quantities`)}>
                                                {t('inventory.subtotalBadge', 'SUBTOTAL')}
                                            </span>
                                        )}
                                        {item.hasMissingQuantity && !item.isUsableStockSubtotal && (
                                            <span className="ml-1 text-xs text-purple-600 dark:text-purple-400 font-semibold" title={t('inventory.missingQuantityTitle', 'Missing quantity on one or more lots')}>⚠️</span>
                                        )}
                                    </td>
                                    <td className="px-4 py-3 text-center text-xs">
                                        {item.nearestExpiry ? (
                                            <span className={item.isExpiringSoon ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-gray-500'}>
                                                {new Date(item.nearestExpiry).toLocaleDateString()}
                                            </span>
                                        ) : <span className="text-gray-300">—</span>}
                                    </td>
                                    <td className="px-4 py-3 text-center">
                                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                                            {item.isOutOfStock && <span title="Out of usable stock (confirmed)" className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300">{t('inventory.outOfStock', 'OUT OF STOCK')}</span>}
                                            {(item.usableStock === 0 || item.usableStock === null) && item.hasMissingQuantityInUsableLots && (
                                                <span title={t('inventory.countNeededTitle', '0 known usable quantity, but contains uncounted usable lots')} className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 flex items-center gap-0.5">
                                                    <AlertTriangle size={10} /> {t('inventory.countNeeded', 'COUNT NEEDED')}
                                                </span>
                                            )}
                                            {item.isLowStock && !item.isOutOfStock && (
                                                item.hasMissingQuantityInUsableLots ? (
                                                    <span title={t('inventory.lowUncertainTitle', 'Known subtotal is below reorder point, but uncounted lots exist')} className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100/80 text-amber-800 border border-amber-300 dark:bg-amber-900/30 dark:text-amber-300 flex items-center gap-0.5">
                                                        <AlertTriangle size={10} /> {t('inventory.lowUncertain', 'LOW? (UNCERTAIN)')}
                                                    </span>
                                                ) : (
                                                    <span title={t('inventory.lowConfirmedTitle', 'Low stock (confirmed below reorder threshold)')} className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 flex items-center gap-0.5">
                                                        <AlertTriangle size={10} /> {t('inventory.lowConfirmed', 'LOW')}
                                                    </span>
                                                )
                                            )}
                                            {item.hasExpired && <span title={`${item.expiredStock != null ? `${formatQuantity(item.expiredStock)} ${item.unitOfMeasure}` : ''} in expired lots`} className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300 flex items-center gap-0.5"><XCircle size={10} /> {t('inventory.expired', 'EXPIRED')}</span>}
                                            {item.isExpiringSoon && <span title="Expiring soon" className="text-amber-500"><Clock size={14} /></span>}
                                            {item.hasQuarantined && <span title="Has quarantined lots" className="text-yellow-500"><ShieldAlert size={14} /></span>}
                                            {item.hasMissingQuantity && !item.isUsableStockSubtotal && <span title={t('inventory.missingQuantityTitle', 'Missing quantity on one or more lots')} className="text-purple-500 font-bold text-xs">?</span>}
                                        </div>
                                    </td>
                                    <td className="px-4 py-3 text-right">
                                        <div className="flex items-center justify-end gap-2">
                                            {canConsume && ((item.usableStock > 0) || (item.usableStock === null && item.availableLotCount > 0)) && (
                                                <button onClick={(e) => handleQuickConsume(e, item)}
                                                    className="p-1.5 rounded-lg bg-blue-50 dark:bg-blue-900/30 text-blue-600 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors" title={t('inventory.dialogs.quickConsume') + ' (FEFO)'}>
                                                    <MinusCircle size={14} />
                                                </button>
                                            )}
                                            {canAddLot(item) && (
                                                <button data-testid={`add-lot-${item.id}`} onClick={(e) => handleQuickReceive(e, item)}
                                                    className="p-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors" title={t(canManage ? 'inventory.dialogs.receiveStock' : 'preparedLots.addLot')}>
                                                    <PlusCircle size={14} />
                                                </button>
                                            )}
                                            <div className="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1" />
                                            <ChevronRight size={16} className="text-gray-400 group-hover:text-blue-500 transition-colors" />
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>
            </>
            )}

            {/* Modals */}
            {showImport && canManage && <InventoryImportDialog onClose={() => setShowImport(false)} onImported={() => { fetchAll(); if (selectedItem) openItem(selectedItem); }} />}

            <ReceiveStockModal show={showReceive} onClose={() => setShowReceive(false)} items={items} locations={locations} onSuccess={() => { fetchAll(); if (selectedItem) openItem(selectedItem); }} initialItemId={initialReceiveItemId} canManage={canManage} actor={user} />
            <QuickConsumeModal show={showQuickConsume} onClose={() => setShowQuickConsume(false)} item={quickConsumeItem} locations={locations} onSuccess={fetchAll} />
            <CreateItemModal show={showCreate} onClose={() => { setShowCreate(false); setEditingItem(null); }}
                onSuccess={() => { fetchAll(); if (selectedItem) openItem(selectedItem); }}
                locations={locations} editingItem={editingItem}
                onGoToLocations={() => { setShowCreate(false); setEditingItem(null); switchTab('locations'); }} />
            <LocationFormModal show={showLocationModal} onClose={() => { setShowLocationModal(false); setEditingLocation(null); }}
                onSuccess={() => { fetchAllLocations(); fetchAll(); }}
                editingLocation={editingLocation} initialPurpose={newLocationPurpose}
                sampleLocations={sampleLocationsAll} reagentLocations={reagentLocationsAll} />
            <ItemDrawer item={selectedItem} show={!!selectedItem} onClose={() => setSelectedItem(null)} onAction={() => { fetchAll(); if (selectedItem) openItem(selectedItem); }} canManage={canManage} canConsume={canConsume} locations={locations} canPrepare={canPrepare} onPrepare={item => { setInitialReceiveItemId(item.id); setShowReceive(true); }} onEdit={item => { setEditingItem(item); setShowCreate(true); }} />
        </div>
    );
};


export default Inventory;
