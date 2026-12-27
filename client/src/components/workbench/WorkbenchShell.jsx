import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import useSimpleLab from '../../context/useSimpleLab';
import { useNotifications } from '../../context/NotificationContext';
import { useHelp } from '../../context/HelpContext';
import {
    Activity, Save, CheckCircle2, AlertTriangle, Clock, Send,
    RefreshCw, Layers, ShieldCheck, Check
} from 'lucide-react';

import WorkbenchQueue from './WorkbenchQueue';
import { preparationPayload } from './preparationPayload';
import MyRunsPanel from './MyRunsPanel';
import ResultOverrideInbox from './ResultOverrideInbox';
import WorksheetArea from './WorksheetArea';
import { entryInstrumentId } from './entryReadiness';
import ReviewCompletionView from './ReviewCompletionView';
import ReviewSubmissionView from './ReviewSubmissionView';
import ActivityReceiptsView from './ActivityReceiptsView';
import CompletionReceipt from './CompletionReceipt';
import SpectralIntakeModal from './SpectralIntakeModal';
import { mergeLocalDraft, getLocalDraft, deleteLocalDraft, removePendingDraftOperations, getPendingOutboxOperations, purgeUserOfflineState } from '../../services/offline/offlineDb';
import { recordSyncOperation, triggerSync } from '../../services/offline/syncEngine';
import BenchMode from './BenchMode';
import BenchDensity, { readBenchDensity } from './BenchDensity';
import './benchDensity.css';
import useLabNames from '../../hooks/useLabNames';

/**
 * WorkbenchShell
 * Central container for the technician workbench redesign.
 * Coordinates real-time queue synchronization, isolated draft persistence,
 * the two-step completion/submission lifecycle, and specialized modality routing.
 */
export default function WorkbenchShell({
    initialAnalysis = null,
    initialMethodologyId = null,
    initialRevision = null,
    initialSampleId = null,
    initialWorkItemId = null,
    initialRunId = null,
    initialQueue = null
}) {
    const labName = useLabNames();
    const { user, hasPermission, logout } = useAuth();
    const { t } = useLanguage();
    const { clearBlockers } = useHelp();
    const [toast, setToast] = useState(null);
    const [density, setDensity] = useState(readBenchDensity);

    // Clean up blockers when navigating away from Workbench
    useEffect(() => {
        return () => {
            clearBlockers();
        };
    }, [clearBlockers]);
    const addToast = useCallback((message, type = 'info') => {
        setToast({ message, type });
        setTimeout(() => setToast(null), 4000);
    }, []);

    const [queueView, setQueueView] = useState(() => {
        if (initialQueue === 'bench.toSubmit') return 'ready_to_submit';
        return 'my_work';
    });

    const [activeTab, setActiveTab] = useState(() => {
        if (initialQueue === 'bench.toSubmit') return 'review';
        if (initialAnalysis || initialSampleId || initialRunId || initialWorkItemId) return 'worksheet';
        return initialQueue ? 'queue' : 'runs';
    });
    // #556: the simple version has no batches or runs, so it opens on the work list.
    const simpleVersion = useSimpleLab();
    useEffect(() => { if (simpleVersion && activeTab === 'runs') setActiveTab('queue'); }, [simpleVersion, activeTab]);
    const [reviewSubView, setReviewSubView] = useState(() => {
        if (initialQueue === 'bench.toSubmit') return 'submission';
        return 'completion';
    });
    const [groups, setGroups] = useState([]);
    const [stats, setStats] = useState({});
    const [activeAnalysis, setActiveAnalysis] = useState(initialAnalysis);
    const [openedRun, setOpenedRun] = useState(null);
    const [activeRunId, setActiveRunId] = useState(initialRunId);
    const [activeSampleId, setActiveSampleId] = useState(initialSampleId);
    const [unassignedSampleTarget, setUnassignedSampleTarget] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const [queueSearchQuery, setQueueSearchQuery] = useState('');

    // Save & sync state
    const [syncStatus, setSyncStatus] = useState('saved'); // saving | saved | conflict | offline
    const [conflictCount, setConflictCount] = useState(0);
    const [isSpectralModalOpen, setIsSpectralModalOpen] = useState(false);
    const [selectedSpectralItem, setSelectedSpectralItem] = useState(null);

    // Preflight review state
    const [completionPreview, setCompletionPreview] = useState(null);
    const [completionReceipt, setCompletionReceipt] = useState(null);
    const [submissionPreview, setSubmissionPreview] = useState(null);
    const [receipts, setReceipts] = useState([]);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const debounceTimers = useRef({});
    const recordGuard = useRef(() => Promise.resolve(true));
    const registerRecordGuard = useCallback(guard => { recordGuard.current = guard; }, []);
    // #202 B15: pending saves are flushed, never dropped, and read live groups.
    const pendingSaves = useRef({});
    const groupsRef = useRef(groups);
    groupsRef.current = groups;
    const hasResolvedDeepLink = useRef(false);
    const activeTargetRef = useRef({
        workItemId: initialWorkItemId,
        sampleId: initialSampleId
    });

    useEffect(() => {
        activeTargetRef.current = {
            workItemId: initialWorkItemId,
            sampleId: initialSampleId
        };
        hasResolvedDeepLink.current = false;
        setUnassignedSampleTarget(null);
        if (initialWorkItemId || initialSampleId) {
            setActiveAnalysis(initialAnalysis || null);
        }
    }, [initialAnalysis, initialWorkItemId, initialSampleId]);

    // ─────────────────────────────────────────────────────────────────────────
    // Queue & Draft Fetching
    // ─────────────────────────────────────────────────────────────────────────
    const fetchQueue = useCallback(async (viewToFetch = queueView, bypassDeepLink = false) => {
        try {
            const params = { view: viewToFetch };
            const target = activeTargetRef.current;
            if (!bypassDeepLink && (target.workItemId || target.sampleId)) {
                if (target.workItemId) params.workItemId = target.workItemId;
                if (target.sampleId) params.sampleId = target.sampleId;
            }
            const res = await axios.get('/api/workbench/queue', { params });
            const fetchedGroups = res.data.groups || [];

            // Rehydrate with durable offline local drafts if present
            if (user?.id) {
                for (const g of fetchedGroups) {
                    if (Array.isArray(g.items)) {
                        for (const item of g.items) {
                            try {
                                const localDraft = await getLocalDraft(`draft:${user.id}:${item.workItemId}`);
                                // #202 B15: texture/checklist drafts carry values/checks without a scalar value.
                                const hasLocal = localDraft && ((localDraft.value !== undefined && localDraft.value !== null) ||
                                    localDraft.extra?.values !== undefined || localDraft.extra?.checks !== undefined ||
                                    localDraft.extra?.records !== undefined);
                                if (hasLocal) {
                                    if (!item.draft || item.draft.value === undefined || item.draft.value === null ||
                                        (localDraft.updatedAt && new Date(localDraft.updatedAt) > new Date(item.draft.updatedAt || 0))) {
                                        item.draft = {
                                            ...(item.draft || {}),
                                            workItemId: item.workItemId,
                                            value: localDraft.value ?? item.draft?.value ?? null,
                                            values: localDraft.extra?.values || item.draft?.values,
                                            checks: localDraft.extra?.checks || item.draft?.checks,
                                            records: localDraft.extra?.records || item.draft?.records,
                                            basis: localDraft.extra?.basis || item.draft?.basis || 'AIR_DRY',
                                            replicateNo: localDraft.extra?.replicateNo || item.draft?.replicateNo || 1,
                                            ...(localDraft.extra?.instrumentId !== undefined && { instrumentId: localDraft.extra.instrumentId }),
                                            draftVersion: localDraft.draftVersion || item.draft?.draftVersion || 1,
                                            updatedAt: localDraft.updatedAt
                                        };
                                    }
                                }
                            } catch (_) {}
                        }
                    }
                }
            }

            setGroups(fetchedGroups);
            setStats(res.data.stats || {});

            const hasPendingTarget = !bypassDeepLink && Boolean(target.workItemId || target.sampleId);
            if (!bypassDeepLink && target.sampleId && !target.workItemId && res.data.target?.status === 'NO_ASSIGNED_WORK_FOR_SAMPLE') {
                setUnassignedSampleTarget({ sampleId: res.data.target.sampleId || target.sampleId });
                setActiveAnalysis(null);
                setActiveSampleId(null);
                hasResolvedDeepLink.current = true;
            } else if (!hasPendingTarget) {
                // Set active analysis default if not set (functional update to prevent dependency loop)
                setActiveAnalysis(prev => prev || (fetchedGroups.length > 0 ? fetchedGroups[0].analysis : null));
            }

            // Count conflicts
            let conflicts = 0;
            fetchedGroups.forEach(g => {
                g.items?.forEach(i => {
                    if (i.draft?.conflictValue) conflicts++;
                });
            });
            setConflictCount(conflicts);
            if (conflicts > 0) {
                setSyncStatus('conflict');
            } else {
                setSyncStatus('saved');
            }
        } catch (err) {
            console.error('[workbench] Failed to fetch queue:', err);
            const status = err.response?.status;
            const errData = err.response?.data;

            // Only fallback once for failed targeted requests
            const hadActiveTarget = Boolean(activeTargetRef.current.workItemId || activeTargetRef.current.sampleId);
            if (!bypassDeepLink && hadActiveTarget) {
                activeTargetRef.current = { workItemId: null, sampleId: null };
                hasResolvedDeepLink.current = true;
                setSyncStatus('saved');

                if (status === 400 && errData?.error === 'CONTRADICTORY_IDENTIFIERS') {
                    addToast(errData.message || t("workbenchUi.contradictoryIdentifiersWorkItemCountDoesNotBelongToSample", { initialWorkItemId: initialWorkItemId, initialSampleId: initialSampleId }), 'error');
                } else if (status === 403) {
                    addToast(errData?.message || t("workbenchUi.accessDeniedRequestedItemBelongsToAnotherLaboratory"), 'error');
                } else if (status === 404) {
                    addToast(errData?.message || t("workbenchUi.requestedItemCountWasNotFound", { value0: initialWorkItemId || initialSampleId }), 'error');
                } else {
                    addToast(errData?.message || t("workbenchUi.failedToLoadRequestedDeepLinkItem"), 'error');
                }

                fetchQueue(viewToFetch, true);
                return;
            }

            // Normal queue failure or persistent error after fallback: show stable error without re-fetching
            setSyncStatus('offline');
            addToast(errData?.message || t("workbenchUi.failedToLoadWorkbenchQueue"), 'error');
        } finally {
            setIsLoading(false);
        }
    }, [addToast, initialSampleId, initialWorkItemId, queueView, user?.id]);

    const fetchReceipts = useCallback(async () => {
        try {
            const res = await axios.get('/api/workbench/v2/receipts');
            setReceipts(res.data.receipts || []);
        } catch (err) {
            console.error('[workbench] Failed to fetch receipts:', err);
        }
    }, []);

    useEffect(() => {
        fetchQueue(queueView);
        fetchReceipts();
    }, [fetchQueue, fetchReceipts, queueView]);

    // Open submission review independently on bench.toSubmit
    useEffect(() => {
        if (initialQueue === 'bench.toSubmit') {
            handleOpenSubmissionReview();
        }
    }, [initialQueue]);

    // Deep link navigation - executed once per navigation intent change
    useEffect(() => {
        if (hasResolvedDeepLink.current || isLoading) return;

        if (initialQueue === 'bench.toSubmit') {
            setActiveTab('review');
            setReviewSubView('submission');
            hasResolvedDeepLink.current = true;
            return;
        }

        if (initialRunId && groups.length > 0) {
            const runGroup = groups.find(g => g.items?.some(i => i.batchId === initialRunId));
            if (runGroup) {
                setActiveAnalysis(runGroup.analysis);
                setActiveTab('worksheet');
                hasResolvedDeepLink.current = true;
                return;
            }
        }

        if (initialWorkItemId && groups.length > 0) {
            let found = false;
            for (const g of groups) {
                const targetItem = g.items?.find(i => i.id === initialWorkItemId || i.workItemId === initialWorkItemId);
                if (targetItem) {
                    setActiveAnalysis(g.analysis);
                    setActiveSampleId(targetItem.sampleId);
                    setActiveTab('worksheet');
                    hasResolvedDeepLink.current = true;
                    found = true;
                    return;
                }
            }
            if (!found) {
                addToast(t("workbenchUi.workItemCountIsNotInCurrentActiveQueueMayBeCompletedOrInAn", { initialWorkItemId: initialWorkItemId }), 'info');
                hasResolvedDeepLink.current = true;
                return;
            }
        }

        if (initialMethodologyId && groups.length > 0) {
            const methGroup = groups.find(g => g.items?.some(i => i.methodologyId === initialMethodologyId));
            if (methGroup) {
                setActiveAnalysis(methGroup.analysis);
                setActiveTab('worksheet');
                hasResolvedDeepLink.current = true;
                return;
            }
        }

        if (initialAnalysis) {
            setUnassignedSampleTarget(null);
            setActiveAnalysis(initialAnalysis);
            if (initialSampleId) setActiveSampleId(initialSampleId);
            setActiveTab('worksheet');
            hasResolvedDeepLink.current = true;
        } else if (initialSampleId) {
            const foundGroup = groups.find(g => g.items?.some(i => i.sampleId === initialSampleId || i.originalId === initialSampleId || i.labId === initialSampleId));
            if (foundGroup) {
                setUnassignedSampleTarget(null);
                setActiveAnalysis(foundGroup.analysis);
                setActiveSampleId(initialSampleId);
                setActiveTab('worksheet');
                hasResolvedDeepLink.current = true;
            } else {
                setUnassignedSampleTarget({ sampleId: initialSampleId });
                setActiveAnalysis(null);
                setActiveSampleId(null);
                hasResolvedDeepLink.current = true;
            }
        }
    }, [initialAnalysis, initialMethodologyId, initialRevision, initialSampleId, initialWorkItemId, initialRunId, initialQueue, groups, isLoading, addToast]);

    // ─────────────────────────────────────────────────────────────────────────
    // Debounced Draft Persistence
    // ─────────────────────────────────────────────────────────────────────────
    // Runs a pending debounced save now. Review, pagehide and analyst switch
    // call this so a typed value is never dropped.
    const flushDraft = useCallback(async (workItemId) => {
        clearTimeout(debounceTimers.current[workItemId]);
        delete debounceTimers.current[workItemId];
        const pending = pendingSaves.current[workItemId];
        delete pendingSaves.current[workItemId];
        if (pending) await pending.save();
    }, []);
    const flushAllDrafts = useCallback(() => Promise.all(Object.keys(pendingSaves.current).map(flushDraft)), [flushDraft]);

    const handleDraftChange = useCallback((workItemId, value, extra = {}, { localOnly = false } = {}) => {
        // Look up current draft version
        let currentItemSnapshot = null;
        for (const g of groupsRef.current) {
            const match = g.items?.find(i => i.workItemId === workItemId);
            if (match) {
                currentItemSnapshot = match;
                break;
            }
        }
        const nextDraftVersion = (Number(currentItemSnapshot?.draft?.draftVersion) || 0) + 1;

        // Immediately patch in local UI state
        setGroups(prevGroups => {
            return prevGroups.map(group => ({
                ...group,
                items: group.items.map(item => {
                    if (item.workItemId !== workItemId) return item;
                    const existingDraft = item.draft || {};
                    return {
                        ...item,
                        draft: {
                            ...existingDraft,
                            workItemId,
                            value: value !== null && value !== undefined ? value : existingDraft.value,
                            values: extra.values !== undefined ? extra.values : existingDraft.values,
                            checks: extra.checks !== undefined ? extra.checks : existingDraft.checks,
                            records: extra.records !== undefined ? extra.records : existingDraft.records,
                            basis: extra.basis || existingDraft.basis || 'AIR_DRY',
                            replicateNo: extra.replicateNo || existingDraft.replicateNo || 1,
                            instrumentId: entryInstrumentId(item, extra.instrumentId),
                            draftVersion: nextDraftVersion,
                            updatedAt: new Date().toISOString()
                        }
                    };
                })
            }));
        });

        // Persist local offline draft immediately to IndexedDB
        if (user?.id) {
            // #202 B15: a meta change (value null) merges into the stored draft and never erases the typed value.
            const key = `draft:${user.id}:${workItemId}`;
            mergeLocalDraft(key, { workItemId, value, extra, draftVersion: nextDraftVersion, updatedAt: new Date().toISOString() })
                .catch(e => console.warn('[workbench] Failed to persist local draft:', e));
        }

        if (localOnly) {
            clearTimeout(debounceTimers.current[workItemId]);
            delete debounceTimers.current[workItemId];
            delete pendingSaves.current[workItemId];
            // An Escape restoration must not replay a queued draft command.
            if (user?.id) removePendingDraftOperations(workItemId, user.id).catch(() => {});
            return;
        }

        setSyncStatus('saving');

        // Debounce server draft save
        if (debounceTimers.current[workItemId]) {
            clearTimeout(debounceTimers.current[workItemId]);
        }

        const save = async () => {
            // Find current item snapshot
            let currentItem = null;
            for (const g of groupsRef.current) {
                const match = g.items?.find(i => i.workItemId === workItemId);
                if (match) {
                    currentItem = match;
                    break;
                }
            }

            const draftVal = value !== null && value !== undefined ? value : currentItem?.draft?.value;

            if (typeof navigator !== 'undefined' && !navigator.onLine) {
                setSyncStatus('offline');
                if (user?.id) {
                    try {
                        await recordSyncOperation({
                            type: 'SAVE_WORK_DRAFT',
                            target: workItemId,
                            baseVersion: currentItem?.version || 1,
                            payload: {
                                workItemId,
                                value: draftVal,
                                values: extra.values || currentItem?.draft?.values,
                                checks: extra.checks || currentItem?.draft?.checks,
                                records: extra.records || currentItem?.draft?.records,
                                basis: extra.basis || currentItem?.draft?.basis || 'AIR_DRY',
                                replicateNo: extra.replicateNo || currentItem?.draft?.replicateNo || 1,
                                equipmentId: entryInstrumentId(currentItem, extra.instrumentId),
                                draftVersion: nextDraftVersion,
                                clientDraftVersion: nextDraftVersion
                            },
                            userId: user.id,
                            labId: user.labId
                        });
                    } catch (syncErr) {
                        console.warn('[workbench] Failed to queue outbox sync operation:', syncErr);
                    }
                }
                return;
            }

            try {
                await axios.post('/api/workbench/batch-save', {
                    draft: true,
                    entries: [
                        {
                            workItemId,
                            value: draftVal,
                            values: extra.values || currentItem?.draft?.values,
                            checks: extra.checks || currentItem?.draft?.checks,
                            records: extra.records || currentItem?.draft?.records,
                            basis: extra.basis || currentItem?.draft?.basis || 'AIR_DRY',
                            replicateNo: extra.replicateNo || currentItem?.draft?.replicateNo || 1,
                            equipmentId: entryInstrumentId(currentItem, extra.instrumentId),
                            version: currentItem?.version || 0,
                            draftVersion: nextDraftVersion,
                            ...(extra.batchId ? { batchId: extra.batchId } : {})
                        }
                    ]
                });

                setSyncStatus('saved');
            } catch (err) {
                console.error('[workbench] Draft save error:', err);
                setSyncStatus('offline');
                if (user?.id) {
                    try {
                        await recordSyncOperation({
                            type: 'SAVE_WORK_DRAFT',
                            target: workItemId,
                            baseVersion: currentItem?.version || 1,
                            payload: {
                                workItemId,
                                value: draftVal,
                                values: extra.values || currentItem?.draft?.values,
                                checks: extra.checks || currentItem?.draft?.checks,
                                records: extra.records || currentItem?.draft?.records,
                                basis: extra.basis || currentItem?.draft?.basis || 'AIR_DRY',
                                replicateNo: extra.replicateNo || currentItem?.draft?.replicateNo || 1,
                                equipmentId: entryInstrumentId(currentItem, extra.instrumentId),
                                draftVersion: nextDraftVersion,
                                clientDraftVersion: nextDraftVersion
                            },
                            userId: user.id,
                            labId: user.labId
                        });
                    } catch (syncErr) {
                        console.warn('[workbench] Failed to queue outbox sync operation:', syncErr);
                    }
                }
            }
        };
        // The save reads the merged draft from live groups, so earlier unsaved fields ride along.
        pendingSaves.current[workItemId] = { save };
        debounceTimers.current[workItemId] = setTimeout(() => flushDraft(workItemId), 800);
    }, [user, flushDraft]);


    useEffect(() => {
        if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
        const onHide = () => { if (typeof document === 'undefined' || document.visibilityState !== 'visible') flushAllDrafts(); };
        window.addEventListener('pagehide', onHide);
        document.addEventListener('visibilitychange', onHide);
        window.addEventListener('soilfer:flush-drafts', onHide);
        return () => {
            window.removeEventListener('pagehide', onHide);
            document.removeEventListener('visibilitychange', onHide);
            window.removeEventListener('soilfer:flush-drafts', onHide);
        };
    }, [flushAllDrafts]);

    // #202 B12: switching analyst saves every pending draft, sends the outbox,
    // then removes this analyst's local drafts and outbox before signing out.
    // Anything still unsent stays on the device and the analyst is warned.
    const handleSwitchAnalyst = useCallback(async () => {
        await flushAllDrafts().catch(() => {});
        if (user?.id) {
            await triggerSync().catch(() => {});
            const unsent = await getPendingOutboxOperations(user.id).catch(() => []);
            if (unsent.length) {
                addToast(t('bench.unsentKept', { count: unsent.length }), 'error');
                return;
            }
            await purgeUserOfflineState(user.id).catch(() => {});
        }
        logout();
        window.location.href = '/login?switch=1';
    }, [flushAllDrafts, user?.id, logout, addToast, t]);

    // ─────────────────────────────────────────────────────────────────────────
    // Update Item Metadata (Basis, Replicate, Instrument)
    // ─────────────────────────────────────────────────────────────────────────
    const handleUpdateItemMeta = useCallback((workItemId, metaKey, metaValue) => {
        handleDraftChange(workItemId, null, { [metaKey]: metaValue });
    }, [handleDraftChange]);

    // ─────────────────────────────────────────────────────────────────────────
    // Discard Single Draft
    // ─────────────────────────────────────────────────────────────────────────
    const handleDiscardDraft = async (workItemId) => {
        if (debounceTimers.current[workItemId]) {
            clearTimeout(debounceTimers.current[workItemId]);
            delete debounceTimers.current[workItemId];
        }
        try {
            if (user?.id) {
                deleteLocalDraft(`draft:${user.id}:${workItemId}`).catch(() => {});
                removePendingDraftOperations(workItemId, user.id).catch(() => {});
            }
            await axios.delete(`/api/workbench/drafts/item/${workItemId}`);
            addToast(t("workbenchUi.draftDiscardedSuccessfully"), 'info');
            fetchQueue(queueView);
            fetchReceipts();
        } catch (err) {
            console.error('[workbench] Failed to discard draft:', err);
            addToast(err.response?.data?.error || t("workbenchUi.failedToDiscardDraft"), 'error');
        }
    };

    // ─────────────────────────────────────────────────────────────────────────
    // Confirm Operational Gate Checklist (Drying / Preparation)
    // ─────────────────────────────────────────────────────────────────────────
    const handleConfirmOperation = async (workItemId, checklist, observations = null, records = [], version = undefined) => {
        if (debounceTimers.current[workItemId]) {
            clearTimeout(debounceTimers.current[workItemId]);
            delete debounceTimers.current[workItemId];
        }
        try {
            setIsLoading(true);
            const res = await axios.post('/api/workbench/operations/confirm', {
                workItemId,
                checklist,
                observations,
                records: preparationPayload(records || []),
                ...(Number.isInteger(version) && { version })
            });
            addToast(t("workbenchUi.operationConfirmedSuccessfullyCount", { value0: res.data.receipt?.receiptId || t("workbenchUi.verified") }), 'success');
            await fetchQueue(queueView);
            await fetchReceipts();
        } catch (err) {
            console.error('[workbench] Failed to confirm operation:', err);
            const missing = err.response?.data?.details?.missing;
            addToast([err.response?.data?.error || err.response?.data?.message || t("workbenchUi.failedToConfirmOperationalChecklist"),
                missing?.length ? missing.join(', ') : null].filter(Boolean).join(': '), 'error');
        } finally {
            setIsLoading(false);
        }
    };

    // ─────────────────────────────────────────────────────────────────────────
    // Resolve Concurrency Conflict
    // ─────────────────────────────────────────────────────────────────────────
    const handleResolveConflict = async (workItemId, resolution, reason = '') => {
        try {
            await axios.post(`/api/workbench/drafts/item/${workItemId}/resolve-conflict`, {
                resolution,
                reason
            });
            addToast(t("workbenchUi.conflictResolvedCount", { resolution: resolution }), 'success');
            fetchQueue(queueView);
            fetchReceipts();
        } catch (err) {
            console.error('[workbench] Failed to resolve conflict:', err);
            addToast(err.response?.data?.error || t("workbenchUi.failedToResolveConflict"), 'error');
        }
    };

    // ─────────────────────────────────────────────────────────────────────────
    // Preflight Preview & Review Initiation
    // ─────────────────────────────────────────────────────────────────────────
    const handleReviewRecord = async (selectedWorkItemIds) => {
        if (!selectedWorkItemIds || selectedWorkItemIds.length === 0) return;

        // #202 B15: save pending debounces for these items before recording, never drop them.
        await Promise.all(selectedWorkItemIds.map(id => flushDraft(id).catch(() => {})));

        try {
            setIsLoading(true);
            const activeGrp = groups.find(g => g.analysis === activeAnalysis);
            const selectedItems = activeGrp?.items?.filter(i => selectedWorkItemIds.includes(i.workItemId)) || [];

            const entries = selectedItems.map(i => ({
                workItemId: i.workItemId,
                value: i.draft?.value,
                values: i.draft?.values,
                checks: i.draft?.checks,
                basis: i.draft?.basis || 'AIR_DRY',
                replicateNo: i.draft?.replicateNo || 1,
                equipmentId: entryInstrumentId(i),
                ...(i.overrideRequestId && { overrideRequestId: i.overrideRequestId, unit: i.valueRules?.unit }),
                version: i.version
            }));

            const res = await axios.post('/api/workbench/v2/completion/preview', { entries });
            setCompletionPreview(res.data);
            setCompletionReceipt(null);
            setReviewSubView('completion');
            setActiveTab('review');
        } catch (err) {
            console.error('[workbench] Failed to preview completion:', err);
            addToast(t("workbenchUi.failedToGenerateReviewPreview"), 'error');
        } finally {
            setIsLoading(false);
        }
    };

    // ─────────────────────────────────────────────────────────────────────────
    // Commit Record Determinations (Step 1)
    // ─────────────────────────────────────────────────────────────────────────
    const handleCommitCompletion = async (includedItems) => {
        // #202: in bench mode the lab may require the analyst's PIN at Record.
        if (!(await recordGuard.current())) return;
        setIsSubmitting(true);
        const showIncomplete = data => {
            const errors = (data.errors || []).map(error => {
                const item = groups.flatMap(group => group.items || []).find(row => row.workItemId === error.workItemId);
                return { ...error, sampleDisplayId: item?.sampleDisplayId, analysis: item?.analysis };
            });
            // A partial response without row errors must still stop the handoff.
            if (errors.length === 0) {
                const savedIds = new Set((data.results || []).map(row => row.workItemId));
                includedItems.filter(item => !savedIds.has(item.workItemId)).forEach(item => errors.push({
                    workItemId: item.workItemId, error: t('workbench.recordingUnconfirmed', 'Recording was not confirmed for this row.')
                }));
            }
            setCompletionReceipt({ saved: data.saved || 0, errors });
            setCompletionPreview({ included: [], excluded: errors.map(error => ({ ...error, reasons: [error.error || error.code] })) });
            addToast(t('workbench.recordingIncomplete', 'Recording incomplete'), 'warning');
        };
        try {
            const draftRecords = workItemId => groups.flatMap(group => group.items || [])
                .find(item => item.workItemId === workItemId)?.draft?.records;
            const entries = includedItems.map(i => ({
                workItemId: i.workItemId,
                value: i.value,
                values: i.values,
                checks: i.checks,
                ...(draftRecords(i.workItemId)?.length && { preparationRecords: preparationPayload(draftRecords(i.workItemId)) }),
                basis: i.basis,
                replicateNo: i.replicateNo,
                equipmentId: i.equipmentId,
                ...(i.overrideRequestId && { overrideRequestId: i.overrideRequestId, unit: i.unit }),
                version: i.version
            }));

            const res = await axios.post('/api/workbench/v2/completion/commit', { entries });
            if (res.data.partial || res.data.errors?.length || res.data.success === false) {
                showIncomplete(res.data);
                await fetchQueue();
                await fetchReceipts();
                return;
            }
            setCompletionReceipt(null);
            addToast(t("workbenchUi.successfullyRecordedCountDeterminationS", { count: res.data.saved }), 'success');
            await fetchQueue();
            await fetchReceipts();

            // Transition to Submission review
            await handleOpenSubmissionReview();
        } catch (err) {
            console.error('[workbench] Failed to commit determinations:', err);
            if (err.response?.data?.errors?.length) {
                showIncomplete(err.response.data);
                await fetchQueue();
                await fetchReceipts();
            } else {
                addToast(err.response?.data?.error || t("workbenchUi.failedToRecordDeterminations"), 'error');
            }
        } finally {
            setIsSubmitting(false);
        }
    };

    // ─────────────────────────────────────────────────────────────────────────
    // Open Submission Review (Step 2)
    // ─────────────────────────────────────────────────────────────────────────
    const handleOpenSubmissionReview = async () => {
        try {
            setIsLoading(true);
            const res = await axios.post('/api/workbench/v2/submissions/preview', {});
            setSubmissionPreview(res.data.eligibleSamples || []);
            setReviewSubView('submission');
            setActiveTab('review');
        } catch (err) {
            console.error('[workbench] Failed to preview submissions:', err);
        } finally {
            setIsLoading(false);
        }
    };

    // ─────────────────────────────────────────────────────────────────────────
    // Commit Review Submission (Step 2 Commit)
    // ─────────────────────────────────────────────────────────────────────────
    const handleCommitSubmissions = async (sampleIds, note) => {
        setIsSubmitting(true);
        try {
            const res = await axios.post('/api/workbench/v2/submissions/commit', {
                sampleIds,
                note
            });
            addToast(t("workbenchUi.successfullySubmittedCountSampleSForReview", { count: res.data.receipt?.sampleCount }), 'success');
            await fetchQueue();
            await fetchReceipts();
            setActiveTab('activity');
        } catch (err) {
            console.error('[workbench] Failed to commit submissions:', err);
            addToast(err.response?.data?.error || t("workbenchUi.failedToSubmitSamples"), 'error');
        } finally {
            setIsSubmitting(false);
        }
    };

    // Active Group
    const targetBlocksDefault = Boolean(unassignedSampleTarget) || (!hasResolvedDeepLink.current && Boolean(initialSampleId || initialWorkItemId));
    const currentGroup = groups.find(g => g.analysis === activeAnalysis) || (openedRun && openedRun.analysis === activeAnalysis ? {
        analysis: openedRun.analysis, analysisName: openedRun.analysis,
        items: (openedRun.workItems || []).map(item => ({ ...item, workItemId: item.id, sampleDisplayId: item.sample?.originalId || item.sampleId,
            originalId: item.sample?.originalId, readiness: { isReady: false, blockers: [] } }))
    } : (targetBlocksDefault ? null : groups[0] || null));

    return (
        <div data-testid="workbench-shell" data-density={density} className={`flex flex-col gap-4 max-w-7xl mx-auto px-4 py-6 font-sans ${density === 'bench' ? 'workbench-density-bench' : ''}`}>
            {/* Top Ribbon */}
            <div className="flex items-center justify-between text-[11px] text-sf-muted border-b border-sf-divider pb-2">
                <span className="sf-kicker">{t("workbenchUi.soilFERLIMSTechnicianWorkspace")}</span>
                <span>{t("workbenchUi.roleLab", { role: user?.role, lab: labName(user?.labId) || t("appearance.defaultLabel") })}</span>
            </div>

            {/* Header */}
            <div className="flex items-center justify-between flex-wrap gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-sf-text tracking-tight">{t("workbenchUi.technicianWorkbench")}</h1>
                    <p className="text-xs text-sf-muted mt-0.5">{t("workbenchUi.unifiedDeterminationQueueMethodAwareWorksheetsAndTwoStepRe")}</p>
                </div>

                {/* Save / Sync Status Pill */}
                <div className="flex items-center gap-2">
                    <BenchDensity value={density} onChange={setDensity} />
                    <BenchMode user={user} t={t} canManage={hasPermission?.('MANAGE_LAB_POLICIES')}
                        onSwitchAnalyst={handleSwitchAnalyst} registerRecordGuard={registerRecordGuard} />
                    {syncStatus === 'saving' ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[var(--sf-blue-bg)] text-[var(--sf-blue)] border border-[var(--sf-blue)]/20">
                            <RefreshCw size={12} className="animate-spin" /> {t("workbenchUi.savingDrafts")}</span>
                    ) : syncStatus === 'conflict' ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[var(--sf-warning-bg)] text-[var(--sf-warning)] border border-[var(--sf-warning)]/20">
                            <AlertTriangle size={12} /> {t(conflictCount === 1 ? "workbenchUi.conflictToCompareOne" : "workbenchUi.conflictToCompareMany", { count: conflictCount })}</span>
                    ) : syncStatus === 'offline' ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[var(--sf-danger-bg)] text-[var(--sf-danger)] border border-[var(--sf-danger)]/20">{t("workbenchUi.offlineLocalEditsPreserved")}</span>
                    ) : (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[var(--sf-success-bg)] text-[var(--sf-success)] border border-[var(--sf-success)]/20">
                            <CheckCircle2 size={12} /> {t("workbenchUi.draftsSaved")}</span>
                    )}

                    <button
                        type="button"
                        onClick={fetchQueue}
                        disabled={isLoading}
                        className="p-1.5 rounded-lg border border-sf-divider hover:bg-sf-hover transition-colors text-sf-muted hover:text-sf-text"
                        title={t("workbenchUi.refreshQueue")}
                    >
                        <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
                    </button>
                </div>
            </div>

            {/* Navigation Tabs */}
            <nav className="flex items-center gap-1.5 border-b border-sf-divider text-xs font-semibold" aria-label={t("workbenchUi.workbenchNavigation")}>
                {[
                    ...(simpleVersion ? [] : [{ id: 'runs', label: t('runFirst.myRuns') }]),
                    { id: 'queue', label: t("workbenchUi.myWorkCount", { count: stats.myWorkCount ?? stats.totalItems ?? 0 }) },
                    { id: 'worksheet', label: t("workbenchUi.worksheetCount", { count: currentGroup?.items?.length || 0 }) },
                    { id: 'review', label: t("workbenchUi.readyToSubmitCount", { count: stats.readyToSubmitCount ?? 0 }) },
                    { id: 'completed', label: t("workbenchUi.sentCompletedCount", { count: (stats.submittedCount || 0) + (stats.completedCount || 0) }) },
                    { id: 'activity', label: t('plainLabels.confirmationLog', { count: receipts.length }) },
                    ...(hasPermission?.('APPROVE_RESULTS') ? [{ id: 'overrides', label: t('overrideRequests.inbox') }] : [])
                ].map(tab => (
                    <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                            if (tab.id === 'review') {
                                handleOpenSubmissionReview();
                            } else if (tab.id === 'completed') {
                                setQueueView('completed');
                                fetchQueue('completed');
                            } else if (tab.id === 'queue') {
                                setQueueView('my_work');
                                fetchQueue('my_work');
                            }
                            setActiveTab(tab.id);
                        }}
                        className={`px-4 py-2.5 border-b-2 transition-colors ${
                            activeTab === tab.id
                                ? 'border-sf-primary text-sf-primary font-bold'
                                : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                    >
                        {tab.label}
                    </button>
                ))}
            </nav>

            {/* Tab Views */}
            <div className="pt-2">
                {activeTab === 'overrides' && <ResultOverrideInbox actorId={user?.id} />}
                {activeTab === 'runs' && !simpleVersion && <MyRunsPanel groups={groups} onStarted={() => fetchQueue(queueView)} onOpenRun={run => {
                    setUnassignedSampleTarget(null); setOpenedRun(run); setActiveRunId(run.id); setActiveAnalysis(run.analysis); setActiveSampleId(null); setActiveTab('worksheet');
                }} />}
                {(activeTab === 'queue' || activeTab === 'completed') && (
                    <WorkbenchQueue
                        groups={groups}
                        onOpenWorksheet={(analysis, sampleId) => {
                            setUnassignedSampleTarget(null);
                            setActiveRunId(null); setOpenedRun(null);
                            setActiveAnalysis(analysis);
                            if (sampleId) setActiveSampleId(sampleId);
                            setActiveTab('worksheet');
                        }}
                        onOpenSpectralIntake={(item) => {
                            setSelectedSpectralItem(item);
                            setIsSpectralModalOpen(true);
                        }}
                        searchQuery={queueSearchQuery}
                        onSearchChange={setQueueSearchQuery}
                    />
                )}

                {activeTab === 'worksheet' && unassignedSampleTarget && !currentGroup && (
                    <div data-testid="workbench-no-assigned-work" className="rounded-2xl border border-sf-divider bg-sf-surface p-6 text-center space-y-3">
                        <div className="flex justify-center text-amber-600 dark:text-amber-400">
                            <AlertTriangle size={24} />
                        </div>
                        <p className="text-sm font-semibold text-sf-text">
                            {t('workbenchUi.noWorkAssignedForSample')}
                        </p>
                        <div>
                            <Link
                                to={`/samples/${encodeURIComponent(unassignedSampleTarget.sampleId)}`}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sf-primary text-sf-on-primary hover:brightness-95 transition-colors"
                            >
                                {t('workbenchUi.backToSample')}
                            </Link>
                        </div>
                    </div>
                )}

                {activeTab === 'worksheet' && currentGroup && (
                    <WorksheetArea
                        activeGroup={currentGroup}
                        allGroups={groups}
                        initialSampleId={activeSampleId || initialSampleId}
                        initialWorkItemId={initialWorkItemId}
                        initialRunId={activeRunId}
                        onSelectGroup={(analysis) => setActiveAnalysis(analysis)}
                        onDraftChange={handleDraftChange}
                        onUpdateItemMeta={handleUpdateItemMeta}
                        onDiscardDraft={handleDiscardDraft}
                        onResolveConflict={handleResolveConflict}
                        onReviewRecord={handleReviewRecord}
                        onChooseApproval={(id, requestId) => setGroups(previous => previous.map(group => ({ ...group,
                            items: group.items.map(item => item.workItemId === id ? { ...item, overrideRequestId: requestId } : item)
                        })))}
                        onRevertDraft={(id, value, extra) => handleDraftChange(id, value, extra, { localOnly: true })}
                        onConfirmOperation={handleConfirmOperation}
                        onOpenSpectralIntake={(item) => {
                            setSelectedSpectralItem(item);
                            setIsSpectralModalOpen(true);
                        }}
                        onBatchUpdated={() => fetchQueue(queueView)}
                    />
                )}

                {activeTab === 'review' && reviewSubView === 'completion' && (
                    <>
                    <CompletionReceipt receipt={completionReceipt} disabled={isSubmitting || isLoading}
                        onRetry={() => handleReviewRecord(completionReceipt.errors.map(error => error.workItemId))} />
                    <ReviewCompletionView
                        previewData={completionPreview}
                        onBack={() => setActiveTab('worksheet')}
                        onCommit={handleCommitCompletion}
                        isSubmitting={isSubmitting}
                    />
                    </>
                )}

                {activeTab === 'review' && reviewSubView === 'submission' && (
                    <ReviewSubmissionView
                        eligibleSamples={submissionPreview || []}
                        onBack={() => setActiveTab('worksheet')}
                        onSubmit={handleCommitSubmissions}
                        isSubmitting={isSubmitting}
                    />
                )}

                {activeTab === 'activity' && (
                    <ActivityReceiptsView
                        receipts={receipts}
                        onRefresh={fetchReceipts}
                        isLoading={isLoading}
                    />
                )}
            </div>

            {/* Spectral Intake Modal */}
            <SpectralIntakeModal
                isOpen={isSpectralModalOpen}
                onClose={() => setIsSpectralModalOpen(false)}
                onImportComplete={() => {
                    setIsSpectralModalOpen(false);
                    fetchQueue();
                    fetchReceipts();
                }}
                assignedWorkItems={currentGroup?.items || []}
                selectedItem={selectedSpectralItem}
                modality={selectedSpectralItem?.analysis || 'SPEC_MIR'}
                eligibleEquipment={selectedSpectralItem?.eligibleEquipment || currentGroup?.eligibleEquipment || []}
            />

            {/* Toast Notification */}
            {toast && (
                <div className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-lg shadow-lg text-xs font-medium border flex items-center gap-2 ${
                    toast.type === 'error' ? 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/80 dark:text-red-300 dark:border-red-900' :
                    toast.type === 'success' ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/80 dark:text-emerald-300 dark:border-emerald-900' :
                    'bg-sf-raised text-sf-text border-sf-divider'
                }`}>
                    <span>{toast.message}</span>
                </div>
            )}
        </div>
    );
}
