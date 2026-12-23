import { useAnalysisNames } from '../context/AnalysisCatalogueContext';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
    ShieldCheck, UserPlus, FileText, CheckCircle, AlertOctagon,
    ArrowRight, ArrowLeft, Loader, Clock, Calendar, FlaskConical,
    Microscope, Building2, AlertTriangle, MoreHorizontal, RefreshCw
} from 'lucide-react';
import { useRealtimeData, formatLastUpdated } from '../hooks/useRealtimeData';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { useNotifications } from '../context/NotificationContext';
import BatchInspectionModal from '../components/qc/BatchInspectionModal';
import BulkAssignmentDialog from '../components/sample/BulkAssignmentDialog';
import SpectraToReview from '../components/dashboard/SpectraToReview';

const QUEUE_Tabs = {
    EXCEPTIONS: 'exceptions',
    INTAKE: 'intake',
    ASSIGN: 'assign',
    REVIEW: 'review',
    APPROVE: 'approve'
};

// ─── Live Indicator ───
const LiveBadge = ({ isLive, isStale, lastUpdated, t }) => (
    <div className="flex items-center gap-2">
        <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${isStale ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'
            : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
            }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${isStale ? 'bg-amber-500' : isLive ? 'bg-emerald-500 animate-pulse' : 'bg-emerald-500'
                }`} />
            {isStale ? t('queue.stale', 'Stale') : t('queue.live', 'Live')}
        </div>
        {lastUpdated && (
            <span className="text-[10px] text-sf-muted">{formatLastUpdated(lastUpdated, t)}</span>
        )}
    </div>
);

const ManagerQueue = () => {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const { t } = useLanguage();
    const { hasPermission } = useAuth();

    const laneParam = (searchParams.get('lane') || searchParams.get('tab') || '').toLowerCase();
    const initialTab = Object.values(QUEUE_Tabs).includes(laneParam) ? laneParam : QUEUE_Tabs.INTAKE;
    const [activeTab, setActiveTab] = useState(initialTab);
    const [userSelected, setUserSelected] = useState(Boolean(laneParam));
    const [selectedSamples, setSelectedSamples] = useState([]);
    const [assignmentSelection, setAssignmentSelection] = useState(null);
    const canAssignBulk = activeTab === QUEUE_Tabs.ASSIGN && hasPermission('ASSIGN_WORK');
    const selectedAnalysis = searchParams.get('analysis') || '';
    const selectedLabId = (searchParams.get('labId') || searchParams.get('labs') || '').trim();
    useEffect(() => {
        setSelectedSamples([]);
    }, [activeTab, selectedAnalysis, selectedLabId]);
    const activeRequestIdRef = useRef(0);
    const isMountedRef = useRef(true);

    // Track component mount status and cancel pending requests on unmount
    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
            activeRequestIdRef.current++;
        };
    }, []);

    // Batch inspection modal support for ?batchId=
    const batchIdParam = searchParams.get('batchId');
    const [selectedBatchId, setSelectedBatchId] = useState(batchIdParam);
    const [isInspectionOpen, setIsInspectionOpen] = useState(Boolean(batchIdParam));

    useEffect(() => {
        if (batchIdParam) {
            setSelectedBatchId(batchIdParam);
            setIsInspectionOpen(true);
        }
    }, [batchIdParam]);

    const handleCloseInspection = () => {
        setIsInspectionOpen(false);
        setSelectedBatchId(null);
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            next.delete('batchId');
            return next;
        }, { replace: true });
    };

    // Data States
    const [data, setData] = useState([]);
    const [meta, setMeta] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 });
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    // Live counts from dashboard API for tab badges (scoped to selected lab when present)
    const liveEndpoint = selectedLabId
        ? `/api/dashboard/live?labId=${encodeURIComponent(selectedLabId)}`
        : '/api/dashboard/live';

    const { data: liveData, isLive, isStale, lastUpdated, refresh: refreshLive } = useRealtimeData(liveEndpoint, {
        interval: 15000,
        wsEvents: ['WORKITEM_CHANGED', 'WORKITEM_UPDATE', 'SPECTRAL_UPDATE'],
    });

    const handleTabChange = (newTab) => {
        setActiveTab(newTab);
        setUserSelected(true);
        const next = { lane: newTab };
        if (selectedLabId) next.labId = selectedLabId;
        if (newTab === QUEUE_Tabs.ASSIGN && selectedAnalysis) {
            next.analysis = selectedAnalysis;
        }
        setSearchParams(next, { replace: true });
    };

    const handleClearAnalysisFilter = () => {
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            next.delete('analysis');
            return next;
        }, { replace: true });
    };

    // If unparameterized, prioritize highest actionable lane once live data arrives
    useEffect(() => {
        if (!laneParam && !userSelected && liveData?.kpis) {
            const { awaitingReview, unassignedTasks, pendingIntakes, pendingApproval } = liveData.kpis;
            const exceptions = liveData?.kpis?.exceptionsCount || liveData?.kpis?.exceptionBatchCount || liveData?.metrics?.find(m => m.key === 'manager.exceptions')?.value || 0;
            if (exceptions > 0) {
                setActiveTab(QUEUE_Tabs.EXCEPTIONS);
                setUserSelected(true);
            } else if (pendingApproval > 0) {
                setActiveTab(QUEUE_Tabs.APPROVE);
                setUserSelected(true);
            } else if (awaitingReview > 0 || liveData.kpis.spectraToReview > 0) {
                setActiveTab(QUEUE_Tabs.REVIEW);
                setUserSelected(true);
            } else if (unassignedTasks > 0) {
                setActiveTab(QUEUE_Tabs.ASSIGN);
                setUserSelected(true);
            } else if (pendingIntakes > 0) {
                setActiveTab(QUEUE_Tabs.INTAKE);
                setUserSelected(true);
            }
        }
    }, [liveData, laneParam, userSelected]);

    // Fetch Trigger — normalized selectedLabId in callback and dependencies
    const fetchQueueData = useCallback(async (page = 1) => {
        const requestId = ++activeRequestIdRef.current;
        setLoading(true);
        setError(null);
        try {
            let endpoint = '';
            let params = { page, limit: 20 };
            if (selectedLabId) {
                params.labId = selectedLabId;
            }

            switch (activeTab) {
                case QUEUE_Tabs.EXCEPTIONS:
                    endpoint = '/api/dashboard/queues/manager.exceptions';
                    break;
                case QUEUE_Tabs.INTAKE:
                    endpoint = '/api/samples';
                    params.status = 'RECEIVED,COLLECTED';
                    break;
                case QUEUE_Tabs.ASSIGN:
                    endpoint = '/api/work';
                    params.status = 'NOT_ASSIGNED';
                    params.limit = 100;
                    if (selectedAnalysis) {
                        params.analysis = selectedAnalysis;
                    }
                    break;
                case QUEUE_Tabs.REVIEW:
                    endpoint = '/api/submissions';
                    break;
                case QUEUE_Tabs.APPROVE:
                    endpoint = '/api/dashboard/queues/manager.finalApproval';
                    break;
            }

            const res = await axios.get(endpoint, { params });

            // Invalidate stale in-flight responses if a newer request was dispatched or unmounted
            if (!isMountedRef.current || requestId !== activeRequestIdRef.current) {
                return;
            }

            if (res.data.rows && (activeTab === QUEUE_Tabs.APPROVE || activeTab === QUEUE_Tabs.EXCEPTIONS)) {
                const total = res.data.total || res.data.rows.length;
                const limit = params.limit || 20;
                setData(res.data.rows.map(r => ({
                    ...r,
                    id: r.id || r.batchId || r.key,
                    batchId: r.batchId || r.id,
                    sampleId: r.sampleId || r.key,
                    labId: r.labId || null,
                    originalId: r.originalId || null,
                    sampleDisplayId: r.sampleDisplayId || r.title,
                    projectCode: r.projectCode || null,
                    analysis: r.context || r.analysis,
                    status: r.status,
                    dryingStatus: r.dryingStatus,
                    preparationStatus: r.preparationStatus,
                    isEligibleForFinalApproval: r.isEligibleForFinalApproval,
                    notes: r.notes || r.reason,
                    createdAt: r.createdAt || new Date().toISOString()
                })));
                setMeta({
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit) || 1
                });
                return;
            }

            const result = res.data.data ? res.data : { data: res.data, meta: { page: 1, limit: 100, total: res.data.length, totalPages: 1 } };

            // Client-side filtering logic: use server eligibility and allow skipped/waived operational gates
            if (activeTab === QUEUE_Tabs.APPROVE) {
                const isGatePassed = (status) => !status || ['DONE', 'SKIPPED', 'WAIVED', 'NOT_APPLICABLE', 'N/A', 'COMPLETED', 'PASSED'].includes(status);
                result.data = result.data.filter(s => {
                    if (s.isEligibleForFinalApproval !== undefined) return s.isEligibleForFinalApproval;
                    if (s.status === 'Ready for final check') return true;
                    return isGatePassed(s.dryingStatus) && isGatePassed(s.preparationStatus);
                });
            }
            if (activeTab === QUEUE_Tabs.REVIEW) {
                result.data = result.data.filter(s => s.status === 'PENDING_REVIEW');

                const groups = {};
                result.data.forEach(sub => {
                    const sId = sub.sampleId;
                    if (!groups[sId]) {
                        groups[sId] = {
                            ...sub,
                            id: sId,
                            sampleId: sId,
                            labId: sub.sampleLabId || null,
                            originalId: sub.originalId || null,
                            projectCode: sub.projectCode || null,
                            submissionIds: [sub.id],
                            taskCount: sub.workItemCount || 0,
                            isAggregated: true,
                            // #568: the analyses on the card, never the submission type (PARTIAL/FULL).
                            types: [...(sub.analyses || [])]
                        };
                    } else {
                        groups[sId].submissionIds.push(sub.id);
                        groups[sId].taskCount += (sub.workItemCount || 0);
                        for (const code of sub.analyses || []) {
                            if (!groups[sId].types.includes(code)) groups[sId].types.push(code);
                        }
                        if (new Date(sub.submittedAt) > new Date(groups[sId].submittedAt)) {
                            groups[sId].submittedAt = sub.submittedAt;
                            groups[sId].submittedBy = sub.submittedBy;
                        }
                    }
                });
                result.data = Object.values(groups);
            }

            let finalData = result.data;

            // Aggregation logic for Assign tab
            if (activeTab === QUEUE_Tabs.ASSIGN) {
                const groups = {};
                finalData.forEach(item => {
                    const sId = item.sampleId;
                    if (!groups[sId]) {
                        groups[sId] = {
                            ...item,
                            id: sId,
                            sampleId: sId,
                            labId: item.sampleLabId || item.sample?.labId || null,
                            originalId: item.originalId || item.sample?.originalId || null,
                            projectCode: item.projectCode || item.sample?.projectCode || null,
                            analyses: [item.analysis],
                            itemIds: [item.id],
                            count: 1,
                            isAggregated: true
                        };
                    } else {
                        groups[sId].analyses.push(item.analysis);
                        groups[sId].itemIds.push(item.id);
                        groups[sId].count++;
                    }
                });
                finalData = Object.values(groups);
            }

            setData(finalData);
            // Preserve authoritative server pagination / honest units
            if (result.meta && (activeTab === QUEUE_Tabs.ASSIGN || activeTab === QUEUE_Tabs.REVIEW)) {
                setMeta({
                    page: result.meta.page || page,
                    limit: result.meta.limit || 20,
                    total: result.meta.total ?? finalData.length,
                    totalPages: result.meta.totalPages ?? Math.max(1, Math.ceil((result.meta.total || finalData.length) / (result.meta.limit || 20))),
                    cardCount: finalData.length
                });
            } else if (result.meta) {
                setMeta(result.meta);
            } else {
                const total = finalData.length;
                setMeta({
                    page,
                    limit: 20,
                    total,
                    totalPages: Math.max(1, Math.ceil(total / 20))
                });
            }

        } catch (e) {
            if (!isMountedRef.current || requestId !== activeRequestIdRef.current) {
                return;
            }
            console.error("Queue fetch failed", e);
            setError(t('queue.loadError', 'Failed to load queue. Please try again.'));
        } finally {
            if (isMountedRef.current && requestId === activeRequestIdRef.current) {
                setLoading(false);
            }
        }
    }, [activeTab, selectedAnalysis, selectedLabId]);
 
     useEffect(() => {
         fetchQueueData(1);
     }, [activeTab, fetchQueueData]);
 
     // Clear stale data on lab scope change
     const prevLabIdRef = useRef(selectedLabId);
     useEffect(() => {
         if (prevLabIdRef.current !== selectedLabId) {
             prevLabIdRef.current = selectedLabId;
             setData([]);
         }
     }, [selectedLabId]);

    // WebSocket-driven queue refresh (replaces old 15s polling)
    const { subscribeToEvent } = useNotifications();
    useEffect(() => {
        if (!subscribeToEvent) return;
        let debounceTimer = null;
        const debouncedRefresh = () => {
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                fetchQueueData(meta.page);
            }, 500);
        };
        const unsubs = [
            subscribeToEvent('WORKITEM_CHANGED', debouncedRefresh),
            subscribeToEvent('WORKITEM_UPDATE', debouncedRefresh),
        ];
        return () => {
            if (debounceTimer) clearTimeout(debounceTimer);
            unsubs.forEach(u => u && u());
        };
    }, [subscribeToEvent, fetchQueueData, meta.page]);

    const handlePageChange = (newPage) => {
        if (newPage > 0 && newPage <= meta.totalPages) {
            fetchQueueData(newPage);
        }
    };

    const spectraToReview = liveData?.kpis?.spectraToReview || 0;
    // Tab badge counts from live data
    const tabCounts = {
        exceptions: liveData?.kpis?.exceptionsCount || liveData?.kpis?.exceptionBatchCount || liveData?.metrics?.find(m => m.key === 'manager.exceptions')?.value || 0,
        intake: liveData?.kpis?.pendingIntakes || 0,
        assign: liveData?.kpis?.unassignedTasks || 0,
        review: (liveData?.kpis?.awaitingReview || 0) + spectraToReview,
        approve: liveData?.kpis?.pendingApproval || 0,
    };

    const TabButton = ({ id, icon: Icon, label }) => {
        const count = tabCounts[id];
        return (
            <button
                onClick={() => handleTabChange(id)}
                className={`flex shrink-0 items-center gap-2 px-4 sm:px-6 py-3 sm:py-4 border-b-2 font-medium transition-colors relative whitespace-nowrap touch-target ${activeTab === id
                    ? 'border-sf-emerald text-sf-emerald bg-emerald-50/50 dark:bg-emerald-950/20 font-bold'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-sf-raised/30'
                    }`}
            >
                <Icon size={18} />
                {label}
                {count > 0 && (
                    <span className={`ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-black ${activeTab === id
                        ? 'bg-sf-emerald text-white'
                        : 'bg-sf-raised text-sf-muted'
                        }`}>
                        {count}
                    </span>
                )}
            </button>
        );
    };

    return (
        <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-6 sm:space-y-8" data-tour="manager-queue-container">
            <header className="flex items-center justify-between">
                <div>
                    <h1 className="text-3xl font-bold text-sf-text">{t('queue.title', 'Manager Task List')}</h1>
                    <p className="text-gray-500">{t('queue.subtitle', 'Pending Actionable Items & QC Exceptions')}</p>
                </div>
                <div className="flex items-center gap-3">
                    <LiveBadge isLive={isLive} isStale={isStale} lastUpdated={lastUpdated} t={t} />
                    <button onClick={() => { refreshLive(); fetchQueueData(meta.page); }} className="p-2 rounded-lg hover:bg-sf-raised transition-colors" title="Refresh now" aria-label="Refresh queue">
                        <RefreshCw size={16} className="text-gray-400" />
                    </button>
                </div>
            </header>

            <div className="bg-sf-surface rounded-xl shadow-sm border border-sf-divider overflow-hidden min-h-[600px] flex flex-col">
                {/* TABS */}
                <div className="flex border-b border-sf-divider overflow-x-auto">
                    <TabButton id={QUEUE_Tabs.EXCEPTIONS} icon={AlertTriangle} label={t('queue.tabExceptions', 'QC Exceptions')} />
                    <TabButton id={QUEUE_Tabs.INTAKE} icon={AlertOctagon} label={t('queue.tabIntake', 'New (Intake)')} />
                    <TabButton id={QUEUE_Tabs.ASSIGN} icon={UserPlus} label={t('queue.tabAssign', 'Assign Work')} />
                    <TabButton id={QUEUE_Tabs.REVIEW} icon={FileText} label={t('queue.tabReview', 'Review Submissions')} />
                    <TabButton id={QUEUE_Tabs.APPROVE} icon={ShieldCheck} label={t('queue.tabApprove', 'Final Approvals')} />
                </div>

                {/* CONTENT */}
                <div className="flex-1 p-6 relative bg-sf-canvas">
                    {loading && (
                        <div className="absolute inset-0 bg-sf-surface/50 flex items-center justify-center z-10 backdrop-blur-sm">
                            <Loader className="animate-spin text-indigo-600" size={32} />
                        </div>
                    )}

                    {error && (
                        <div className="p-4 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 rounded-lg mb-4 border border-red-200 dark:border-red-800">
                            {error}
                        </div>
                    )}

                    {selectedAnalysis && activeTab === QUEUE_Tabs.ASSIGN && (
                        <div className="mb-4 flex items-center justify-between p-3 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 rounded-xl text-xs font-semibold border border-indigo-200 dark:border-indigo-800">
                            <div className="flex items-center gap-2">
                                <Microscope size={16} />
                                <span>{t('queue.filteredByMethod', 'Filtered by method: {method}', { method: selectedAnalysis })}</span>
                            </div>
                            <button
                                onClick={handleClearAnalysisFilter}
                                className="px-2 py-1 hover:bg-indigo-200 dark:hover:bg-indigo-900 rounded-lg transition-colors cursor-pointer"
                            >
                                {t('queue.clearFilter', 'Clear filter')}
                            </button>
                        </div>
                    )}

                    {activeTab === QUEUE_Tabs.REVIEW && spectraToReview > 0 && (
                        <SpectraToReview labId={selectedLabId} total={spectraToReview} refreshKey={lastUpdated} t={t} />
                    )}

                    {!loading && data.length === 0 && !(activeTab === QUEUE_Tabs.REVIEW && spectraToReview > 0) && (
                        <div className="h-64 flex flex-col items-center justify-center text-sf-muted italic">
                            <CheckCircle size={48} className="mb-4 text-sf-muted/40" />
                            <p>{t('queue.empty', 'Queue is empty. Good job!')}</p>
                        </div>
                    )}

                    {canAssignBulk && data.length > 0 && <button type="button"
                        disabled={!selectedSamples.length || loading}
                        className="mb-3 rounded bg-sf-primary px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                        onClick={() => setAssignmentSelection({ sampleIds: selectedSamples })}>
                        {t('bulkAssignment.assignSelected', { count: selectedSamples.length })}
                    </button>}

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                        {data.map(item => {
                            const card = <QueueCard
                                item={item}
                                type={activeTab}
                                navigate={navigate}
                                t={t}
                                selectedAnalysis={selectedAnalysis}
                                onInspectBatch={(batchId) => {
                                    setSelectedBatchId(batchId);
                                    setIsInspectionOpen(true);
                                }}
                            />;
                            if (!canAssignBulk) return <React.Fragment key={item.id}>{card}</React.Fragment>;
                            const id = item.sampleId || item.id;
                            return <div key={item.id} className="flex flex-col gap-2">
                                <label className="flex items-center gap-2 text-sm">
                                    <input type="checkbox" checked={selectedSamples.includes(id)} onChange={event => {
                                        const checked = event.target.checked;
                                        setSelectedSamples(previous => checked ? [...new Set([...previous, id])] : previous.filter(value => value !== id));
                                    }} />
                                    {t('bulkAssignment.selectSample', { sample: item.labId || item.originalId || id })}
                                </label>
                                {card}
                            </div>;
                        })}
                    </div>
                </div>

                {/* PAGINATION */}
                {meta && meta.totalPages > 1 && (
                    <div className="px-6 py-4 border-t border-sf-divider bg-sf-surface flex items-center justify-between">
                        <span className="text-sm text-gray-500">
                            {t('common.pagination', 'Page {page} of {totalPages}', { page: meta.page, totalPages: meta.totalPages })} ({meta.total} {activeTab === QUEUE_Tabs.EXCEPTIONS ? t('queue.batches', 'QC batches') : (activeTab === QUEUE_Tabs.ASSIGN ? t('queue.tasks', 'tasks') : (activeTab === QUEUE_Tabs.REVIEW ? t('queue.submissions', 'submissions') : t('queue.samples', 'samples')))}{meta.cardCount && meta.cardCount !== meta.total ? ` ${t('queue.acrossSamples', 'across {count} samples', { count: meta.cardCount })}` : ''})
                        </span>
                        <div className="flex gap-2">
                            <button
                                disabled={meta.page === 1}
                                onClick={() => handlePageChange(meta.page - 1)}
                                className="p-2 border rounded hover:bg-sf-raised disabled:opacity-50"
                            >
                                <ArrowLeft size={16} />
                            </button>
                            <button
                                disabled={meta.page === meta.totalPages}
                                onClick={() => handlePageChange(meta.page + 1)}
                                className="p-2 border rounded hover:bg-sf-raised disabled:opacity-50"
                            >
                                <ArrowRight size={16} />
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {assignmentSelection && canAssignBulk && <BulkAssignmentDialog
                selection={assignmentSelection} initialAnalysis={selectedAnalysis}
                onClose={() => setAssignmentSelection(null)}
                onAssigned={() => { setSelectedSamples([]); fetchQueueData(meta.page); refreshLive(); }} />}

            <BatchInspectionModal
                batchId={selectedBatchId}
                isOpen={isInspectionOpen}
                onClose={handleCloseInspection}
                onDispositionSuccess={() => {
                    fetchQueueData(meta.page);
                    refreshLive();
                }}
            />
        </div>
    );
};

// Internal Component for Card Rendering
const QueueCard = ({ item, type, navigate, t, selectedAnalysis, onInspectBatch }) => {
    const getAnalysisDisplayName = useAnalysisNames();
    const config = {
        exceptions: {
            icon: AlertTriangle,
            color: 'text-amber-600',
            bg: 'bg-amber-100 dark:bg-amber-900/40',
            label: t('queue.cardQcException', 'QC Exception'),
            action: t('queue.cardInspectBatch', 'Inspect Batch')
        },
        intake: {
            icon: FlaskConical,
            color: 'text-blue-600',
            bg: 'bg-blue-100 dark:bg-blue-900/40',
            label: t('queue.cardNewSample', 'New Sample'),
            action: t('queue.cardReviewIntake', 'Review Intake')
        },
        assign: {
            icon: Microscope,
            color: 'text-purple-600',
            bg: 'bg-purple-100 dark:bg-purple-900/40',
            label: t('queue.cardAnalysisPending', 'Analysis Pending'),
            action: t('queue.cardAssignTech', 'Assign Tech')
        },
        review: {
            icon: FileText,
            color: 'text-orange-600',
            bg: 'bg-orange-100 dark:bg-orange-900/40',
            label: t('queue.cardResultsPending', 'Results Pending'),
            action: t('queue.cardReview', 'Review')
        },
        approve: {
            icon: ShieldCheck,
            color: 'text-green-600',
            bg: 'bg-green-100 dark:bg-green-900/40',
            label: t('queue.cardFinalApproval', 'Final Approval'),
            action: t('queue.cardApprove', 'Approve')
        }
    }[type] || {
        icon: AlertTriangle,
        color: 'text-gray-600',
        bg: 'bg-gray-100',
        label: 'Item',
        action: 'View'
    };

    const Icon = config.icon;

    const title = type === 'exceptions'
        ? (item.sampleDisplayId || item.batchId || item.id || `QC Batch`)
        : (type === 'assign' || type === 'review')
            ? (item.labId || item.originalId || `Sample ${item.sampleId || item.id}`)
            : (item.labId || item.originalId || item.sampleId || item.id);

    const subtitle = type === 'exceptions'
        ? (item.analysis ? getAnalysisDisplayName(item.analysis) : (item.notes || 'Unresolved QC Batch Exception'))
        : type === 'assign'
            ? (item.analyses ? item.analyses.map(a => getAnalysisDisplayName(a)).join(', ') : t('queue.noAnalyses', 'No analyses'))
            : (type === 'review' && item.isAggregated)
                ? (item.types?.length ? `${item.types.map(code => getAnalysisDisplayName(code)).join(' / ')} ${t('queue.cardReview', 'Review')}` : t('queue.cardResultsPending', 'Results Pending'))
                : (item.clientName || (item.analysis ? getAnalysisDisplayName(item.analysis) : t('queue.unknownClient', 'Unknown Client')));
    const date = new Date(item.createdAt || item.receptionDate).toLocaleDateString();

    const isUrgent = item.priority === 'URGENT' || (item.tags && item.tags.includes('URGENT'));
    const returnUrl = `/manager-queue?lane=${type}${selectedAnalysis ? `&analysis=${selectedAnalysis}` : ''}`;
    let tabParam = '';
    if (type === 'assign') tabParam = 'tab=work&';
    else if (type === 'review') tabParam = 'tab=review&';
    const targetUrl = `/samples/${item.sampleId || item.id}?${tabParam}${selectedAnalysis ? `analysis=${encodeURIComponent(selectedAnalysis)}&` : ''}returnTo=${encodeURIComponent(returnUrl)}`;

    const handleCardClick = () => {
        if (type === 'exceptions') {
            onInspectBatch?.(item.batchId || item.id);
            return;
        }
        navigate(targetUrl);
    };

    return (
        <button
            onClick={handleCardClick}
            className="group bg-sf-surface rounded-xl border border-sf-divider shadow-sm hover:shadow-md hover:border-sf-emerald transition-all cursor-pointer flex flex-col relative overflow-hidden text-left w-full focus:outline-none focus:ring-2 focus:ring-sf-emerald"
            aria-label={`${config.label}: ${title}`}
        >
            {isUrgent && <div className="absolute top-0 right-0 bg-red-500 text-white text-[10px] uppercase font-bold px-2 py-0.5 rounded-bl-lg z-10">{t('queue.urgent', 'Urgent')}</div>}

            <div className="p-5 flex-1">
                <div className="flex justify-between items-start mb-4">
                    <div className={`p-3 rounded-lg ${config.bg} ${config.color}`}>
                        <Icon size={20} />
                    </div>
                    <div className="text-right">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-sf-muted bg-sf-canvas px-2 py-1 rounded-full">
                            {config.label}
                        </span>
                    </div>
                </div>

                <div className="mb-4">
                    <h3 className="font-bold text-sf-text text-lg truncate leading-tight" title={title}>{title}</h3>
                    
                    {/* Explicit disambiguated identifiers */}
                    <div className="space-y-0.5 text-[11px] font-mono mt-1.5 text-sf-muted">
                        {item.labId && (
                            <div className="flex items-center gap-1.5">
                                <span className="text-[10px] uppercase font-bold text-sf-muted/80">Lab ID:</span>
                                <span className="font-semibold text-sf-text">{item.labId}</span>
                            </div>
                        )}
                        {item.originalId && (
                            <div className="flex items-center gap-1.5">
                                <span className="text-[10px] uppercase font-bold text-sf-muted/80">Field ID:</span>
                                <span className="font-semibold text-sf-text">{item.originalId}</span>
                            </div>
                        )}
                        {item.projectCode && (
                            <div className="flex items-center gap-1.5 text-[10px] text-sf-muted">
                                <span className="uppercase font-bold">Project:</span>
                                <span>{item.projectCode}</span>
                            </div>
                        )}
                        <div className="flex items-center gap-1.5 text-[10px] text-sf-muted/60">
                            <span className="uppercase font-bold">UUID:</span>
                            <span className="truncate max-w-[170px]" title={item.sampleId || item.id}>{item.sampleId || item.id}</span>
                        </div>
                    </div>

                    <div className="text-[11px] text-sf-muted font-bold mt-2 min-h-[1.5rem] line-clamp-2">
                        {subtitle}
                    </div>
                    {item.isAggregated && (
                        <div className="text-[10px] text-sf-muted uppercase tracking-wider mt-1 font-bold">
                            {(item.itemIds?.length || item.taskCount || 0)} {t('queue.tasksPending', 'Tasks Pending')}
                        </div>
                    )}
                </div>

                {type === 'approve' && (
                    <div className="flex gap-2 mb-4">
                        <span className="text-[10px] bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300 px-2 py-1 rounded font-bold border border-green-100 dark:border-green-800">
                            DRY: {item.dryingStatus ? (item.dryingStatus === 'DONE' ? 'OK' : item.dryingStatus) : 'OK'}
                        </span>
                        <span className="text-[10px] bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300 px-2 py-1 rounded font-bold border border-green-100 dark:border-green-800">
                            PREP: {item.preparationStatus ? (item.preparationStatus === 'DONE' ? 'OK' : item.preparationStatus) : 'OK'}
                        </span>
                    </div>
                )}

                {type === 'review' && (
                    <div className="flex gap-2 mb-4">
                        <span className="text-[10px] bg-orange-50 dark:bg-orange-900/30 text-orange-700 dark:text-orange-300 px-2 py-1 rounded font-bold border border-orange-100 dark:border-orange-800">
                            By: {item.submittedBy || 'Tech'}
                        </span>
                    </div>
                )}
            </div>

            <div className="px-5 py-3 border-t border-sf-divider bg-sf-canvas flex justify-between items-center group-hover:bg-sf-raised transition-colors">
                <div className="flex items-center gap-1.5 text-xs text-sf-muted font-medium">
                    <Calendar size={12} />
                    {date}
                </div>
                <div className="flex items-center gap-1 text-xs font-bold text-sf-emerald opacity-0 group-hover:opacity-100 transition-opacity -translate-x-2 group-hover:translate-x-0 duration-300">
                    {config.action} <ArrowRight size={12} />
                </div>
            </div>
        </button>
    );
};

export default ManagerQueue;
