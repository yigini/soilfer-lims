import { useAnalysisNames } from '../../context/AnalysisCatalogueContext';
import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { X, Droplet, CheckCircle, AlertTriangle, Plus, Search, Trash2, Info, Layers } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useDialog } from '../../context/DialogContext';
import InfoTooltip from '../common/InfoTooltip';

const AnalysisUpdateModal = ({ sample, isOpen, onClose, onUpdateSuccess }) => {
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') onClose();
        };
        if (isOpen) {
            window.addEventListener('keydown', handleKeyDown);
            return () => window.removeEventListener('keydown', handleKeyDown);
        }
    }, [isOpen, onClose]);
    const getAnalysisDisplayName = useAnalysisNames();
    const { token } = useAuth();
    const { t } = useLanguage();
    const { showDialog } = useDialog();
    const [loading, setLoading] = useState(false);
    const [groups, setGroups] = useState([]);
    const [allAnalyses, setAllAnalyses] = useState([]);

    // Form State
    const [selectedGroup, setSelectedGroup] = useState('');
    const [currentAnalyses, setCurrentAnalyses] = useState([]);
    const [reason, setReason] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [error, setError] = useState(null);
    const [orderPreview, setOrderPreview] = useState(null);
    const initializedSampleIdRef = useRef(null);

    // S28: Reset on sample identity change, not on background poll/update
    useEffect(() => {
        if (isOpen && sample?.id && initializedSampleIdRef.current !== sample.id) {
            initializedSampleIdRef.current = sample.id;
            fetchConfig();
            const initialList = Array.isArray(sample.requiredAnalyses)
                ? sample.requiredAnalyses
                : (typeof sample.requiredAnalyses === 'string' ? JSON.parse(sample.requiredAnalyses || '[]') : []);
            setCurrentAnalyses(initialList);
            setReason('');
            setError(null);
            if (sample.analysisGroupIds && sample.analysisGroupIds.length > 0) {
                setSelectedGroup(sample.analysisGroupIds[0]);
            } else {
                setSelectedGroup('');
            }
        }
        if (!isOpen) {
            initializedSampleIdRef.current = null;
            setOrderPreview(null);
        }
    }, [isOpen, sample?.id]);

    // Live order impact preview
    useEffect(() => {
        if (!isOpen || !sample?.id) return;
        const fetchPreview = async () => {
            try {
                const res = await axios.post(`/api/samples/${sample.id}/orders/preview`, {
                    analyses: currentAnalyses
                }, {
                    headers: { Authorization: `Bearer ${token}` }
                });
                setOrderPreview(res.data);
            } catch (err) {}
        };
        const timer = setTimeout(fetchPreview, 250);
        return () => clearTimeout(timer);
    }, [currentAnalyses, isOpen, sample?.id, token]);

    const fetchConfig = async () => {
        try {
            const [gRes, aRes] = await Promise.all([
                axios.get('/api/config/groups'),
                axios.get('/api/config/analyses')
            ]);
            setGroups(gRes.data.filter(g => g.orderable));
            setAllAnalyses(aRes.data);
        } catch (e) {
            setError('Analysis configuration could not be loaded. Close and reopen before changing the selection.');
        }
    };

    const handleToggleAnalysis = (code) => {
        if (currentAnalyses.includes(code)) {
            setCurrentAnalyses(currentAnalyses.filter(c => c !== code));
        } else {
            setCurrentAnalyses([...currentAnalyses, code]);
        }
    };

    // S28: Distinguish Merge Bundle from Replace Selection
    const handleMergeBundle = (groupId) => {
        setSelectedGroup(groupId);
        if (!groupId) return;
        const group = groups.find(g => g.id === groupId);
        if (group && Array.isArray(group.analyses)) {
            const merged = [...new Set([...currentAnalyses, ...group.analyses])];
            setCurrentAnalyses(merged);
        }
    };

    const handleReplaceBundle = (groupId) => {
        setSelectedGroup(groupId);
        if (!groupId) return;
        const group = groups.find(g => g.id === groupId);
        if (group && Array.isArray(group.analyses)) {
            setCurrentAnalyses([...group.analyses]);
        }
    };

    const handleSave = async () => {
        if (!reason.trim()) { setError(t('orderRevision.reasonRequired')); return; }
        setLoading(true);
        setError(null);
        try {
            const response = await axios.put(`/api/samples/${sample.id}/analyses`, {
                analyses: currentAnalyses,
                analysisGroupIds: selectedGroup ? [selectedGroup] : [],
                reason: reason.trim() || undefined
            }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            onUpdateSuccess();
            onClose();
            // #542: scans already on this sample can join the newly added spectroscopy.
            const unlinked = response?.data?.unlinkedScans || [];
            if (unlinked.length) {
                showDialog({ type: 'info', title: t('spectralWorkflow.unlinkedAfterAddTitle'),
                    message: t('spectralWorkflow.unlinkedAfterAdd', { count: unlinked.length }) });
            }
        } catch (e) {
            setError(e.response?.data?.error || e.message);
        } finally {
            setLoading(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-sm animate-in fade-in duration-200 p-4">
            <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-2xl flex flex-col max-h-[90vh] border border-sf-divider overflow-hidden">

                {/* Header */}
                <div className="p-6 border-b border-sf-divider flex items-center justify-between bg-sf-canvas">
                    <div className="flex items-center gap-3">
                        <div className="bg-blue-100 dark:bg-blue-900/30 p-2.5 rounded-xl text-blue-600 dark:text-blue-400">
                            <Droplet size={24} />
                        </div>
                        <div>
                            <h2 className="text-xl font-bold text-sf-text flex items-center gap-2">
                                Adjust Analysis Selection
                                <InfoTooltip text="Add or remove technical tests for this sample. New tests will generate new work items for technicians." />
                            </h2>
                            <p className="text-sm text-gray-500 font-mono">{sample.labId || sample.originalId}</p>
                        </div>
                    </div>
                    <button onClick={onClose} className="p-2 hover:bg-sf-raised rounded-full transition-colors">
                        <X size={20} className="text-gray-400" />
                    </button>
                </div>

                {/* Body */}
                <div className="p-6 overflow-y-auto space-y-6">
                    {error && (
                        <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl text-red-600 dark:text-red-400 text-sm flex items-center gap-3 animate-in shake duration-300">
                            <AlertTriangle size={18} />
                            {error}
                        </div>
                    )}

                    {/* Bundle Selection */}
                    <div>
                        <label className="block text-sm font-bold text-sf-muted mb-2 flex items-center gap-1">
                            Analysis Bundle
                            <InfoTooltip text="Select a predefined group of tests to merge or replace." />
                        </label>
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                            <select
                                value={selectedGroup}
                                onChange={e => setSelectedGroup(e.target.value)}
                                className="flex-1 p-3 bg-blue-50/50 dark:bg-blue-900/10 border border-blue-100 dark:border-blue-800 rounded-xl text-blue-900 dark:text-blue-100 font-bold focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                            >
                                <option value="">-- Choose Bundle --</option>
                                {groups.map(g => (
                                    <option key={g.id} value={g.id}>{g.name} ({g.analyses?.length || 0} tests)</option>
                                ))}
                            </select>
                            {selectedGroup && (
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        onClick={() => handleMergeBundle(selectedGroup)}
                                        className="px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm transition"
                                        title="Add bundle analyses to current selection without removing existing tests"
                                    >
                                        Add Bundle
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleReplaceBundle(selectedGroup)}
                                        className="px-3 py-2 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 text-gray-800 dark:text-gray-200 rounded-xl text-xs font-bold transition"
                                        title="Replace current selection with bundle tests"
                                    >
                                        Replace All
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Order Impact Preview (S28 / P3) */}
                    {orderPreview && (orderPreview.added?.length > 0 || orderPreview.removed?.length > 0 || orderPreview.conflicts?.length > 0) && (
                        <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl text-xs space-y-2">
                            <div className="font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5 text-sm">
                                <Layers size={16} /> Order Revision Impact Preview
                            </div>
                            {orderPreview.added?.length > 0 && (
                                <div className="text-emerald-700 dark:text-emerald-300 font-medium">
                                    + Tests to add ({orderPreview.added.length}): {orderPreview.added.join(', ')}
                                </div>
                            )}
                            {orderPreview.removed?.length > 0 && (
                                <div className="text-red-700 dark:text-red-300 font-medium">
                                    − Tests to remove ({orderPreview.removed.length}): {orderPreview.removed.join(', ')}
                                </div>
                            )}
                            {orderPreview.conflicts?.length > 0 && (
                                <div className="text-red-700 dark:text-red-400 font-bold bg-red-100/60 dark:bg-red-900/40 p-2 rounded-lg">
                                    ⚠️ Conflicts: {orderPreview.conflicts.map(c => `${c.analysis} (${c.status})`).join(', ')} — Cannot be silently removed. A waiver reason is required.
                                </div>
                            )}
                            {orderPreview.requiresReportAmendment && (
                                <div className="text-blue-700 dark:text-blue-300 italic">
                                    ℹ️ Sample has released reports. New testing will create a supplemental order.
                                </div>
                            )}
                        </div>
                    )}

                    {/* Individual Search */}
                    <div>
                        <label className="block text-sm font-bold text-sf-muted mb-2 flex items-center gap-1">
                            Add Individual Tests
                            <InfoTooltip text="Search by test name or chemical code (e.g., pH, P, SOC)." />
                        </label>
                        <div className="relative">
                            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                <Search size={18} className="text-gray-400" />
                            </div>
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                placeholder="Search by name or code..."
                                className="w-full pl-10 pr-4 py-3 bg-sf-canvas border border-sf-divider rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                            />

                            {searchQuery && (
                                <div className="absolute z-10 w-full mt-2 bg-sf-surface border border-sf-divider rounded-xl shadow-xl max-h-60 overflow-y-auto animate-in slide-in-from-top-2">
                                    {allAnalyses
                                        .filter(a => a.orderable && !currentAnalyses.includes(a.code) && (
                                            a.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                            a.code.toLowerCase().includes(searchQuery.toLowerCase())
                                        ))
                                        .map(a => (
                                            <button
                                                key={a.code}
                                                onClick={() => {
                                                    handleToggleAnalysis(a.code);
                                                    setSearchQuery('');
                                                }}
                                                className="w-full text-left px-4 py-3 hover:bg-sf-raised flex items-center justify-between border-b border-sf-divider last:border-0"
                                            >
                                                <div>
                                                    <div className="font-bold text-sm text-sf-text uppercase">{getAnalysisDisplayName(a.code, a.name)}</div>
                                                </div>
                                                <Plus size={16} className="text-blue-500" />
                                            </button>
                                        ))
                                    }
                                    {allAnalyses.filter(a => a.orderable && !currentAnalyses.includes(a.code) && (
                                        a.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        a.code.toLowerCase().includes(searchQuery.toLowerCase())
                                    )).length === 0 && (
                                            <div className="px-4 py-3 text-sm text-gray-500 italic">No matching tests found</div>
                                        )}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Current Selection */}
                    <div>
                        <label className="block text-sm font-bold text-sf-muted mb-3 flex items-center gap-1">
                            Current Selections ({currentAnalyses.length})
                            <InfoTooltip text="These tests are currently required for this sample. Items with existing results cannot be easily removed." />
                        </label>
                        <div className="flex flex-wrap gap-2 p-4 bg-sf-canvas rounded-2xl border border-sf-divider inner-shadow">
                            {currentAnalyses.length === 0 && (
                                <div className="text-gray-400 text-sm italic w-full text-center py-4">No analyses selected</div>
                            )}
                            {currentAnalyses.map(code => {
                                const ana = allAnalyses.find(a => a.code === code);
                                return (
                                    <div key={code} className="group flex items-center gap-2 px-3 py-1.5 bg-sf-surface border border-sf-divider rounded-xl shadow-sm hover:border-red-300 dark:hover:border-red-900/50 transition-all">
                                        <div>
                                            <span className="font-bold text-xs text-blue-600 dark:text-blue-400 uppercase leading-none">{getAnalysisDisplayName(code, ana?.name)}</span>
                                        </div>
                                        <button
                                            onClick={() => handleToggleAnalysis(code)}
                                            className="text-gray-300 hover:text-red-500 transition-colors p-0.5"
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Every submitted revision states the complete target and its reason. */}
                    {(
                        <div className="p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl space-y-1.5">
                            <label className="block text-sm font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1">
                                {t('orderRevision.reason')}
                                <InfoTooltip text={t('orderRevision.completeTarget')} />
                            </label>
                            <input
                                type="text"
                                id="order-revision-reason"
                                aria-label={t('orderRevision.reason')}
                                required
                                value={reason}
                                onChange={e => setReason(e.target.value)}
                                placeholder={t('orderRevision.reasonPlaceholder')}
                                className="w-full p-2.5 bg-sf-surface border border-amber-300 dark:border-amber-700 rounded-lg text-sm text-sf-text outline-none focus:ring-2 focus:ring-amber-500"
                            />
                        </div>
                    )}

                    {['APPROVED', 'ARCHIVED', 'DISPOSED'].includes(sample.status) && currentAnalyses.length > 0 && (
                        <div className="p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl flex gap-3">
                            <Info size={20} className="text-amber-600 shrink-0 mt-0.5" />
                            <div className="text-sm text-amber-800 dark:text-amber-200 font-medium">
                                <p>{t('orderRevision.amendmentRequired')}</p>
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="p-6 border-t border-sf-divider flex items-center justify-end gap-3 bg-sf-canvas">
                    <button
                        onClick={onClose}
                        disabled={loading}
                        className="px-5 py-2.5 rounded-xl text-sf-muted font-bold hover:bg-sf-raised transition-colors"
                    >
                        Discard
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={loading || currentAnalyses.length === 0 || !reason.trim() || ['APPROVED', 'ARCHIVED', 'DISPOSED'].includes(sample.status)}
                        className="px-8 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 dark:disabled:bg-blue-900/20 text-white font-bold rounded-xl shadow-lg shadow-blue-500/20 transition-all flex items-center gap-2 group"
                    >
                        {loading ? 'Saving...' : (
                            <>
                                Save Changes
                                <CheckCircle size={18} className="group-hover:translate-x-1 transition-transform" />
                            </>
                        )}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default AnalysisUpdateModal;
