import { useAnalysisNames } from '../../context/AnalysisCatalogueContext';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
    Filter, Search, Clipboard, ArrowRight, CheckCircle2,
    AlertTriangle, Sparkles, Check, Layers, LayoutList, Table as TableIcon
} from 'lucide-react';
import NumericEditor from './NumericEditor';
import SampleReplicateEntry from './SampleReplicateEntry';
import CalculationEntry from './CalculationEntry';
import { isBarcodeBurst } from './BarcodeSafeInput';
import { useRunBarcodeScan } from './useRunBarcodeScan';
import TextureEditor from './TextureEditor';
import OperationalTaskEditor from './OperationalTaskEditor';
import WorkbenchInspector from './WorkbenchInspector';
import PastePreviewModal from './PastePreviewModal';
import BatchModal from './BatchModal';
import SingleSampleEditor from './SingleSampleEditor';
import { useHelp } from '../../context/HelpContext';
import { isEntryReady } from './entryReadiness';
import PreviousResultHint from './PreviousResultHint';
import AliquotSelect from '../sample/AliquotSelect';
import ResultValueActions from './ResultValueActions';
import axios from 'axios';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import useSimpleLab from '../../context/useSimpleLab';
import NativeRunPanel from './NativeRunPanel';
import RunHeader from './RunHeader';
import QcRunHistory, { isHistoricalRun } from './QcRunHistory';
import { runWorksheetRows, advanceWorksheetCell } from './qcWorksheetNavigation';
import { itemMissingFields } from './preparationRequired';
import { isResultDraftReady, resultDraftSignature } from './worksheetReady';

const isOperationalGroup = group => group?.category === 'Operational Gates' ||
    ['SPEC_VIS_NIR', 'SPEC_MIR', 'SPEC_NIR', 'SPEC_FTIR'].includes(group?.analysis);
// Confirmation and manager verification are separate actions.
// #520/#524: finished (sent, accepted) or removed (waived, cancelled) tasks
// take no value; they show a read-only summary instead of an empty input.
const CLOSED_STATUSES = ['SUBMITTED', 'ACCEPTED', 'WAIVED', 'CANCELLED'];
const isClosedItem = item => CLOSED_STATUSES.includes(item?.status);
const canConfirmOperation = item => ['NOT_ASSIGNED', 'ASSIGNED', 'IN_PROGRESS', 'REPEAT_REQUIRED',
    'PENDING', 'REJECTED', 'REANALYSIS_REQUIRED'].includes(item.status);

const formatClosedDate = value => {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

// #524: read-only line for a finished or removed task: value, who and when.
function ClosedItemSummary({ item, unit, t }) {
    const record = item.closedRecord || { status: item.status };
    const value = item.currentResult ?? item.previousResult?.value ?? null;
    const shownUnit = item.currentUnit || item.previousResult?.unit || unit || '';
    const date = formatClosedDate(record.reviewedAt || record.submittedAt);
    let detail = '';
    if (record.status === 'ACCEPTED') {
        detail = record.reviewedBy && date ? t('workbenchUi.closedAcceptedBy', { name: record.reviewedBy, date })
            : record.reviewedBy ? t('workbenchUi.closedAcceptedByName', { name: record.reviewedBy }) : '';
    } else if (record.status === 'SUBMITTED' && date) {
        detail = t('workbenchUi.closedSentOn', { date });
    }
    const shownValue = value == null || value === '' ? null
        : typeof value === 'string' && value.trim().startsWith('{') ? null : String(value);
    return (
        <div className="flex flex-col gap-0.5 text-xs" data-testid={`closed-summary-${item.workItemId}`}>
            {['WAIVED', 'CANCELLED'].includes(record.status) ? (
                <span className="text-sf-muted">{t('workbenchUi.closedRemoved')}</span>
            ) : (
                <span className="font-semibold text-sf-text">{shownValue ? `${shownValue}${shownUnit ? ` ${shownUnit}` : ''}` : t('workbenchUi.closedNoValue')}</span>
            )}
            {detail && <span className="text-[11px] text-sf-muted">{detail}</span>}
            {record.reason && <span className="text-[11px] text-sf-muted">{t('workbenchUi.closedReason', { reason: record.reason })}</span>}
        </div>
    );
}

/**
 * WorksheetArea
 * High-performance laboratory worksheet.
 * Renders method-aware editors, row-level readiness and save indicators,
 * docked 240px contextual inspector, and native keyboard Enter navigation.
 */
export default function WorksheetArea({
    activeGroup,
    allGroups = [],
    initialSampleId = null,
    initialWorkItemId = null,
    initialRunId = null,
    onSelectGroup,
    onDraftChange,
    onRevertDraft,
    onUpdateItemMeta,
    onDiscardDraft,
    onResolveConflict,
    onReviewRecord,
    onChooseApproval,
    onConfirmOperation = null,
    onOpenSpectralIntake,
    onBatchUpdated,
    isDiscarding = false
}) {
    const { registerBlockers, clearBlockers } = useHelp();
    const getAnalysisDisplayName = useAnalysisNames();
    const items = activeGroup?.items || [];
    const [selectedItemId, setSelectedItemId] = useState(() => {
        if (initialWorkItemId && items.length > 0) {
            const matchWi = items.find(i => i.id === initialWorkItemId || i.workItemId === initialWorkItemId);
            if (matchWi) return matchWi.workItemId || matchWi.id;
        }
        if (initialSampleId && items.length > 0) {
            const found = items.find(i => i.sampleId === initialSampleId || i.originalId === initialSampleId || i.labId === initialSampleId || i.sampleDisplayId === initialSampleId);
            if (found) return found.workItemId;
        }
        return null;
    });
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedRows, setSelectedRows] = useState(new Set());
    const [excludedDrafts, setExcludedDrafts] = useState(new Map());
    const [isPasteModalOpen, setIsPasteModalOpen] = useState(false);
    const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
    const [viewMode, setViewMode] = useState(() => (typeof window !== 'undefined' && window.innerWidth < 768) ? 'single' : 'table');
    const inputRefs = useRef(new Map());
    const reviewButtonRef = useRef(null);
    const { t } = useLanguage(), { hasPermission } = useAuth();
    // #556: the simple version enters results with the daily reference sample, never in batch runs.
    const simpleVersion = useSimpleLab();
    const canEditQc = hasPermission?.('CHANGE_STATUS') === true;
    const [runList, setRunList] = useState([]), [selectedRun, setSelectedRun] = useState('');
    const selectedRunRef = useRef(selectedRun);
    useEffect(() => { if (initialRunId) setSelectedRun(initialRunId); }, [initialRunId]);
    selectedRunRef.current = selectedRun;
    const [runBatch, setRunBatch] = useState(null), [referenceMaterials, setReferenceMaterials] = useState([]);
    const [runLoading, setRunLoading] = useState(false), [runError, setRunError] = useState(null), [runSuccess, setRunSuccess] = useState(null);
    const scanner = useRunBarcodeScan({ runBatch, selectedRunRef, activeGroup, allGroups, inputRefs,
        onSelectGroup, setSelectedItemId, setSearchQuery, t });
    const runRequest = useRef(0);
    useEffect(() => {
        let current = true;
        setRunList([]);
        if (activeGroup?.analysis && !isOperationalGroup(activeGroup)) axios.get('/api/qc/batches', { params: { analysis: activeGroup.analysis } })
            .then(response => { if (current) setRunList(response.data.data || []); })
            .catch(error => { if (current) setRunError(error.response?.data?.error || error.message); });
        return () => { current = false; };
    }, [activeGroup?.analysis, activeGroup?.category, isBatchModalOpen]);
    useEffect(() => {
        const generation = ++runRequest.current;
        setRunBatch(null); setRunError(null); setRunSuccess(null); setReferenceMaterials([]);
        if (!selectedRun) { setRunLoading(false); return; }
        setRunLoading(true);
        axios.get(`/api/qc/batches/${encodeURIComponent(selectedRun)}`)
            .then(response => { if (runRequest.current === generation) setRunBatch(response.data.data); })
            .catch(error => { if (runRequest.current === generation) setRunError(error.response?.data?.error || error.message); })
            .finally(() => { if (runRequest.current === generation) setRunLoading(false); });
        return () => { if (runRequest.current === generation) runRequest.current++; };
    }, [selectedRun]);
    useEffect(() => {
        let current = true;
        setReferenceMaterials([]);
        if (runBatch?.labId) axios.get('/api/reference-materials', { params: { labId: runBatch.labId } })
            .then(response => { if (current) setReferenceMaterials(response.data.data || []); })
            .catch(() => { if (current) setRunError(t('referenceMaterials.loadFailed')); });
        return () => { current = false; };
    }, [runBatch?.labId, t]);
    const refreshRun = async () => {
        if (selectedRunRef.current !== selectedRun) return;
        const generation = ++runRequest.current;
        const response = await axios.get(`/api/qc/batches/${encodeURIComponent(selectedRun)}`);
        if (runRequest.current !== generation || selectedRunRef.current !== selectedRun) return;
        setRunBatch(response.data.data);
        await onBatchUpdated?.();
    };
    const openWorksheet = id => {
        selectedRunRef.current = id;
        setSelectedRun(id); setViewMode('table'); setSearchQuery(''); setSelectedRows(new Set());
        setIsBatchModalOpen(false);
    };
    const activeRunId = runBatch?.id;
    const updateRunLoading = value => { if (selectedRunRef.current === activeRunId) setRunLoading(value); };
    const updateRunError = value => { if (selectedRunRef.current === activeRunId) setRunError(value); };
    const updateRunSuccess = value => { if (selectedRunRef.current === activeRunId) setRunSuccess(value); };

    useEffect(() => {
        if (initialWorkItemId && items.length > 0) {
            const matchWi = items.find(i => i.id === initialWorkItemId || i.workItemId === initialWorkItemId);
            if (matchWi) {
                setSelectedItemId(matchWi.workItemId || matchWi.id);
                return;
            }
        }
        if (initialSampleId && items.length > 0) {
            const found = items.find(i => i.sampleId === initialSampleId || i.originalId === initialSampleId || i.labId === initialSampleId || i.sampleDisplayId === initialSampleId);
            if (found) setSelectedItemId(found.workItemId);
        }
    }, [initialWorkItemId, initialSampleId, items]);

    const isTexture = ['TEXTURE', 'SOIL_PSD_TEXTURE', 'SOIL_TEXTURE', 'PSA', 'pSA', 'Particle Size Analysis'].includes(activeGroup?.analysis) || activeGroup?.items?.some(i => i.editorKind === 'TEXTURE');
    const isOperationalGate = activeGroup?.category === 'Operational Gates';
    const isSpectral = ['SPEC_VIS_NIR', 'SPEC_MIR', 'SPEC_NIR', 'SPEC_FTIR'].includes(activeGroup?.analysis) || activeGroup?.items?.some(i => i.editorKind === 'SPECTRAL');

    // #524: finished rows stay out of the way unless asked for (or all rows are finished,
    // as when the worksheet is opened from Sent & Completed).
    const [showFinished, setShowFinished] = useState(false);
    const finishedCount = items.filter(isClosedItem).length;
    const finishedVisible = showFinished || finishedCount === items.length;
    // #557: a link to a finished task shows that task (read-only), never quietly another sample.
    const deepLinkTarget = (initialWorkItemId && items.find(i => i.id === initialWorkItemId || i.workItemId === initialWorkItemId)) ||
        (initialSampleId && items.find(i => i.sampleId === initialSampleId || i.originalId === initialSampleId || i.labId === initialSampleId || i.sampleDisplayId === initialSampleId)) || null;
    const deepLinkFinished = Boolean(deepLinkTarget && isClosedItem(deepLinkTarget));
    useEffect(() => { if (deepLinkFinished) setShowFinished(true); }, [deepLinkFinished]);

    // Filter items by search and sort stably by rackPosition
    const filteredItems = useMemo(() => {
        let list = finishedVisible ? items : items.filter(i => !isClosedItem(i));
        if (searchQuery) {
            const q = searchQuery.toLowerCase();
            list = list.filter(i =>
                (i.sampleDisplayId && i.sampleDisplayId.toLowerCase().includes(q)) ||
                (i.labId && i.labId.toLowerCase().includes(q)) ||
                (i.sampleId && i.sampleId.toLowerCase().includes(q)) ||
                (i.originalId && i.originalId.toLowerCase().includes(q))
            );
        }
        return [...list].sort((a, b) => {
            const posA = typeof a.rackPosition === 'number' ? a.rackPosition : null;
            const posB = typeof b.rackPosition === 'number' ? b.rackPosition : null;
            if (posA !== null && posB !== null) return posA - posB;
            if (posA !== null) return -1;
            if (posB !== null) return 1;
            return 0;
        });
    }, [items, searchQuery, finishedVisible]);

    const inspectorRef = useRef(null);
    const inspectItem = workItemId => {
        setSelectedItemId(workItemId);
        const panel = inspectorRef.current;
        if (!panel) return;
        panel.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        panel.classList.remove('sf-inspector-flash');
        void panel.offsetWidth; // restart the highlight on repeated clicks
        panel.classList.add('sf-inspector-flash');
    };

    const visibleItems = runBatch && selectedRun ? runWorksheetRows(runBatch.positions || [], items, activeGroup?.analysis)
        .map(row => row.item).filter(Boolean) : filteredItems;
    const isResultGrid = !isOperationalGate && !isSpectral;
    const selectableItems = isOperationalGate ? visibleItems.filter(canConfirmOperation) : visibleItems;
    const selectedOperations = isOperationalGate ? items.filter(item => selectedRows.has(item.workItemId) && canConfirmOperation(item)) : [];
    const selectedCount = isOperationalGate ? selectedOperations.length : selectedRows.size;
    const readyCandidates = isResultGrid ? visibleItems.filter(item => isResultDraftReady(item, activeGroup, hasPermission?.('ENTER_RESULTS') === true)) : [];
    const readyIds = new Set(readyCandidates.filter(item => excludedDrafts.get(item.workItemId) !== resultDraftSignature(item)).map(item => item.workItemId));
    useEffect(() => {
        setExcludedDrafts(previous => {
            const next = new Map([...previous].filter(([id, signature]) => {
                const item = items.find(row => row.workItemId === id);
                return item && resultDraftSignature(item) === signature;
            }));
            return next.size === previous.size ? previous : next;
        });
    }, [items]);
    useEffect(() => { if (selectedRun) setSelectedRows(new Set()); }, [selectedRun, activeGroup?.analysis]);

    // Active inspected item
    const inspectedItem = useMemo(() => {
        if (!selectedItemId && visibleItems.length > 0) {
            return visibleItems[0];
        }
        // #557: a chosen task that is now hidden is never replaced by another sample.
        return visibleItems.find(i => i.workItemId === selectedItemId) || null;
    }, [visibleItems, selectedItemId]);

    // Synchronize execution readiness blockers with contextual help
    useEffect(() => {
        if (inspectedItem?.readiness && !inspectedItem.readiness.isReady) {
            const rawBlockers = inspectedItem.readiness.blockers || [];
            let codes = [...rawBlockers];
            if (codes.length === 0 && Array.isArray(inspectedItem.readiness.reasons)) {
                codes = inspectedItem.readiness.reasons.map(r => {
                    const low = r.toLowerCase();
                    if (low.includes('drying')) return 'DRYING_PREREQUISITE_BLOCKED';
                    if (low.includes('prep') || low.includes('siev')) return 'PREPARATION_PREREQUISITE_BLOCKED';
                    if (low.includes('instrument') || low.includes('calibrat')) return 'INSTRUMENT_REQUIRED';
                    if (low.includes('hold')) return 'SAMPLE_ON_HOLD';
                    if (low.includes('reject')) return 'SAMPLE_REJECTED';
                    return 'SAMPLE_STATUS_INELIGIBLE';
                });
            }
            registerBlockers(codes);
        } else {
            clearBlockers();
        }
        return () => {
            clearBlockers();
        };
    }, [inspectedItem, registerBlockers, clearBlockers]);

    // Select all handler
    const allSelected = isResultGrid ? readyCandidates.length > 0 && readyCandidates.every(item => readyIds.has(item.workItemId)) :
        selectableItems.length > 0 && selectableItems.every(i => selectedRows.has(i.workItemId));
    const toggleSelectAll = () => {
        if (isResultGrid) {
            setExcludedDrafts(previous => {
                const next = new Map(previous);
                readyCandidates.forEach(item => allSelected ? next.set(item.workItemId, resultDraftSignature(item)) : next.delete(item.workItemId));
                return next;
            });
            return;
        }
        if (allSelected) {
            setSelectedRows(new Set());
        } else {
            setSelectedRows(new Set(selectableItems.map(i => i.workItemId)));
        }
    };

    const toggleRowSelect = (clickedItem) => {
        const { workItemId } = clickedItem;
        if (isResultGrid) {
            const item = readyCandidates.find(row => row.workItemId === workItemId);
            if (!item) return;
            setExcludedDrafts(previous => {
                const next = new Map(previous);
                if (readyIds.has(workItemId)) next.set(workItemId, resultDraftSignature(item));
                else next.delete(workItemId);
                return next;
            });
            return;
        }
        if (isOperationalGate && !canConfirmOperation(clickedItem)) return;
        const next = new Set(selectedRows);
        if (next.has(workItemId)) {
            next.delete(workItemId);
        } else {
            next.add(workItemId);
        }
        setSelectedRows(next);
    };

    const changeResultDraft = (id, value, extra) => {
        setExcludedDrafts(previous => { const next = new Map(previous); next.delete(id); return next; });
        if (extra === undefined) onDraftChange(id, value);
        else onDraftChange(id, value, extra);
    };

    // UX-001: paste only reaches the samples on screen. Inside a run that is the run's own
    // sample positions, and the run is named so the server checks membership again.
    const pasteTargets = visibleItems.filter(item => !isClosedItem(item));
    const handlePasteApply = (pastedUpdates) => {
        const allowed = new Set(pasteTargets.map(item => item.workItemId));
        const runExtra = selectedRun && runBatch?.id ? { batchId: runBatch.id } : undefined;
        pastedUpdates.filter(update => allowed.has(update.workItemId)).forEach(update => {
            if (runExtra) onDraftChange(update.workItemId, update.value, runExtra);
            else onDraftChange(update.workItemId, update.value);
        });
    };

    const handleEnterNext = (currentIndex) => {
        const nextItem = filteredItems.slice(currentIndex + 1).find(item =>
            isEntryReady(item, activeGroup?.eligibleEquipment || []) &&
            inputRefs.current.get(item.workItemId) && !inputRefs.current.get(item.workItemId).disabled);
        if (nextItem) {
            setSelectedItemId(nextItem.workItemId);
            // Focus next input element
            inputRefs.current.get(nextItem.workItemId)?.focus();
        } else {
            reviewButtonRef.current?.focus();
        }
    };

    const renderTable = (nativeControls = null) => (
/* Main Work Area: Table + Docked 240px Inspector */
                <div className="grid grid-cols-1 lg:grid-cols-4 gap-4 items-start">
                    {/* Worksheet Table (3 cols) */}
                    <div className="lg:col-span-3 rounded-xl border border-sf-divider overflow-hidden bg-sf-surface flex flex-col shadow-sm">
                    <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left text-xs" data-testid="worksheet-grid"
                            onKeyDownCapture={!isOperationalGate && !isSpectral ? event => {
                                if (!isBarcodeBurst(event)) advanceWorksheetCell(event, reviewButtonRef.current);
                            } : undefined}>
                            <thead>
                                <tr className="bg-sf-inset text-sf-muted border-b border-sf-divider">
                                    <th className="py-2.5 px-3 w-8">
                                        <input
                                            type="checkbox"
                                            tabIndex={-1}
                                            checked={allSelected}
                                            disabled={isOperationalGate && selectableItems.length === 0}
                                            onChange={toggleSelectAll}
                                            aria-label={t("workbenchUi.selectAllRows")}
                                            className="w-4 h-4 rounded text-sf-primary focus:ring-sf-primary"
                                        />
                                    </th>
                                    <th className="py-2.5 px-3 font-semibold min-w-[130px]">{nativeControls ? t('qcWorksheet.position') : t("instrumentImport.statuses.SAMPLE")}</th>
                                    <th className="py-2.5 px-3 font-semibold min-w-[220px]">
                                        {isTexture ? t("workbenchUi.fractionsSandSiltClay") :
                                         isOperationalGate ? t("workbenchUi.completionChecklist") :
                                         isSpectral ? t("workbenchUi.spectraAcquisitionStatus") :
                                         t("workbenchUi.determinationCount", { value0: activeGroup?.unit || t("workbenchUi.value") })}
                                    </th>
                                    <th className="py-2.5 px-3 font-semibold min-w-[120px]">{nativeControls ? t('qcWorksheet.storedEvidence') : t("workbenchUi.readinessState")}</th>
                                    <th className="py-2.5 px-3 font-semibold text-right w-20">{t("qaSection.colDetails")}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-sf-divider">
                                {(nativeControls ? runWorksheetRows(nativeControls.positions, nativeControls.analyte.analysisCode === activeGroup?.analysis ? items : [], nativeControls.analyte.analysisCode) : filteredItems.map(item => ({ item }))).map(({ item, position }, idx) => {
                                    if (!item) return <tr key={position.id} {...nativeControls.positionProps(position)}>
                                        <td className="p-3" />
                                        <td className="p-3">{nativeControls.renderType(position)}</td>
                                        <td className="p-3">{nativeControls.renderObservation(position)}</td>
                                        <td className="p-3">{nativeControls.renderEvidence(position)}</td>
                                        <td className="p-3" />
                                    </tr>;
                                    const isSelected = item.workItemId === inspectedItem?.workItemId;
                                    const canSelectRow = isResultGrid ? readyCandidates.some(row => row.workItemId === item.workItemId) :
                                        !isOperationalGate || canConfirmOperation(item);
                                    const isChecked = isResultGrid ? readyIds.has(item.workItemId) : canSelectRow && selectedRows.has(item.workItemId);
                                    const draft = item.draft;
                                    const hasConflict = !!draft?.conflictValue;
                                    const isRecorded = item.status === 'COMPLETED';
                                    const closed = isClosedItem(item);

                                    let savedChecks = null;
                                    let savedReceipt = null;
                                    if (item.currentResult) {
                                        try {
                                            const parsed = typeof item.currentResult === 'string' ? JSON.parse(item.currentResult) : item.currentResult;
                                            if (parsed && Array.isArray(parsed.checklist)) {
                                                savedChecks = parsed.checklist;
                                                savedReceipt = parsed;
                                            }
                                        } catch (e) {
                                            // Non-JSON string, e.g. legacy bare "Done"
                                        }
                                    }
                                    const isEvidenceGap = isOperationalGate && isRecorded && !savedReceipt;

                                    const numericEntry = item.sampleReplicates?.requiredCount === 2 ? (
                                                    <SampleReplicateEntry item={item} unit={activeGroup?.unit || ''}
                                                        disabled={!isEntryReady(item, activeGroup?.eligibleEquipment || [])}
                                                        onDraftChange={onDraftChange}
                                                        onRevertDraft={onRevertDraft}
                                                        onBarcodeRejected={scanner.rejectValueBurst}
                                                        onEnterNext={() => handleEnterNext(idx)}
                                                        inputRef={node => node ? inputRefs.current.set(item.workItemId, node) : inputRefs.current.delete(item.workItemId)} />
                                                ) : (
                                                    <NumericEditor
                                                        onBarcodeRejected={scanner.rejectValueBurst}
                                                        numberFormat={item.numberFormat}
                                                        validation={item.valueRules}
                                                        disabled={!isEntryReady(item, activeGroup?.eligibleEquipment || [])}
                                                        value={draft?.value ?? ''}
                                                        onChange={(val) => changeResultDraft(item.workItemId, val)}
                                                        onRevertValue={onRevertDraft && (val => onRevertDraft(item.workItemId, val))}
                                                        unit={activeGroup?.unit || ''}
                                                        placeholder="0.00"
                                                        ariaLabel={t("workbenchUi.sampleDetermination", { sampleId: item.sampleDisplayId || item.sampleId })}
                                                        onEnterNext={() => handleEnterNext(idx)}
                                                        inputRef={node => node ? inputRefs.current.set(item.workItemId, node) : inputRefs.current.delete(item.workItemId)}
                                                    />
                                                    );

                                    return (
                                        <tr
                                            key={position?.id || item.workItemId}
                                            {...(position ? nativeControls.positionProps(position) : {})}
                                            onClick={() => setSelectedItemId(item.workItemId)}
                                            tabIndex={0}
                                            aria-selected={isSelected}
                                            onKeyDown={event => {
                                                if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) {
                                                    event.preventDefault(); setSelectedItemId(item.workItemId);
                                                }
                                            }}
                                            className={`cursor-pointer transition-colors ${
                                                ['FAIL', 'REVIEW_REQUIRED'].includes(item.sampleReplicates?.status)
                                                    ? 'bg-amber-500/10 border-l-4 border-amber-500'
                                                    : isSelected
                                                    ? 'bg-[var(--sf-selected)] shadow-[inset_3px_0_0_var(--sf-primary)]'
                                                    : 'hover:bg-sf-hover/60'
                                            }`}
                                        >
                                            <td className="py-3 px-3" onClick={e => e.stopPropagation()}>
                                                <input
                                                    type="checkbox"
                                                    tabIndex={-1}
                                                    checked={isChecked && !closed}
                                                    disabled={!canSelectRow || closed}
                                                    onChange={() => toggleRowSelect(item)}
                                                    aria-label={t("workbenchUi.selectCount", { value0: item.sampleDisplayId || item.sampleId })}
                                                    className="w-4 h-4 rounded text-sf-primary focus:ring-sf-primary"
                                                />
                                            </td>

                                            <td className="py-3 px-3">
                                                {position && nativeControls.renderType(position)}
                                                <div className="flex items-center gap-1.5">
                                                    {item.rackPosition != null && (
                                                        <span
                                                            data-testid={`rack-pos-${item.workItemId}`}
                                                            className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[var(--sf-blue-bg)] text-[var(--sf-blue)] border border-[var(--sf-blue)]/20 shrink-0"
                                                            title={t("workbenchUi.rackPositionCountCount", { rackPosition: item.rackPosition, value1: item.batchId ? t("workbenchUi.batchCount", { batchId: item.batchId }) : '' })}
                                                        >
                                                            #{item.rackPosition}
                                                        </span>
                                                    )}
                                                    <span className="sf-sample-id">
                                                        {item.sampleDisplayId || item.labId || item.originalId || t("instrumentImport.statuses.SAMPLE")}
                                                    </span>
                                                </div>
                                                {item.originalId && (
                                                    <div className="text-[11px] text-sf-muted font-mono mt-0.5">{t("workbenchUi.field")} {item.originalId}
                                                    </div>
                                                )}
                                                {item.projectCode && (
                                                    <span className="text-[10px] text-sf-muted">
                                                        {item.projectCode}
                                                    </span>
                                                )}
                                            </td>

                                            <td className="py-3 px-3" onClick={e => e.stopPropagation()}>
                                                {closed ? <ClosedItemSummary item={item} unit={activeGroup?.unit} t={t} /> : <>
                                                {isTexture ? (
                                                    <TextureEditor
                                                        onBarcodeRejected={scanner.rejectValueBurst}
                                                        numberFormat={item.numberFormat}
                                                        disabled={!isEntryReady(item, activeGroup?.eligibleEquipment || [])}
                                                        values={draft?.values || []}
                                                        tolerance={activeGroup?.validation?.tolerance ?? null}
                                                        onChange={(vals) => changeResultDraft(item.workItemId, null, { values: vals })}
                                                        onRevertValues={onRevertDraft && (vals => onRevertDraft(item.workItemId, null, { values: vals }))}
                                                        sampleId={item.sampleId}
                                                        onEnterNext={() => handleEnterNext(idx)}
                                                        inputRef={node => node ? inputRefs.current.set(item.workItemId, node) : inputRefs.current.delete(item.workItemId)}
                                                    />
                                                ) : isOperationalGate ? (
                                                    <OperationalTaskEditor
                                                        disabled={!item.readiness?.isReady || !canSelectRow}
                                                        analysis={item.analysis}
                                                        checks={draft?.checks || savedChecks || [false, false, false]}
                                                        savedReceipt={savedReceipt}
                                                        isEvidenceGap={isEvidenceGap}
                                                        onChange={(chk) => onDraftChange(item.workItemId, null, { checks: chk })}
                                                        sampleId={item.sampleId}
                                                        onConfirm={() => onConfirmOperation && onConfirmOperation(item.workItemId, draft?.checks || [true, true, true], null, draft?.records, item.version)}
                                                        preparationSteps={item.preparationSteps}
                                                        records={draft?.records || []}
                                                        onRecordsChange={records => onDraftChange(item.workItemId, null, { records })}
                                                        equipment={item.eligibleEquipment || []}
                                                    />
                                                ) : isSpectral ? (
                                                    <div className="flex items-center gap-2">
                                                        {item.latestSpectralScan || item.hasSpectrum || isRecorded ? (
                                                            <div className="flex items-center gap-2">
                                                                <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                                                    item.latestSpectralScan?.qcStatus === 'PASS' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' :
                                                                    item.latestSpectralScan?.qcStatus === 'WARN' ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' :
                                                                    'bg-sf-primary/15 text-sf-primary'
                                                                }`}>
                                                                    ✓ {item.latestSpectralScan?.qcStatus ? t("workbenchUi.qCCount", { qcStatus: item.latestSpectralScan.qcStatus }) : t("workbenchUi.scanRecorded2")}
                                                                </span>
                                                                {item.latestSpectralScan?.id && (
                                                                    <span className="text-[10px] font-mono text-sf-muted hidden sm:inline">
                                                                        {item.latestSpectralScan.id}
                                                                    </span>
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onOpenSpectralIntake && onOpenSpectralIntake(item)}
                                                                    className="px-2 py-1 bg-sf-raised hover:bg-sf-hover text-sf-text rounded text-xs font-medium transition-colors border border-sf-divider"
                                                                >{t("workbenchUi.inspectRescan")}</button>
                                                            </div>
                                                        ) : (
                                                            <div className="flex items-center gap-2">
                                                                <span className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded font-medium border border-amber-500/20">{t("workbenchUi.spectrumRequired")}</span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onOpenSpectralIntake && onOpenSpectralIntake(item)}
                                                                    disabled={!item.readiness?.isReady || isRecorded}
                                                                    className="px-2.5 py-1 bg-sf-primary hover:bg-sf-primary-hover text-sf-on-primary rounded text-xs font-semibold flex items-center gap-1 shadow-sm transition-colors"
                                                                >{t("workbenchUi.uploadSpectra")}</button>
                                                            </div>
                                                        )}
                                                    </div>
                                                ) : (item.calculationTemplate ? (<CalculationEntry item={item} onDraftChange={onDraftChange}
                                                    disabled={!isEntryReady(item, activeGroup?.eligibleEquipment || [])}
                                                    onBarcodeRejected={scanner.rejectValueBurst}
                                                    inputRef={node => node ? inputRefs.current.set(item.workItemId, node) : inputRefs.current.delete(item.workItemId)}>{numericEntry}</CalculationEntry>) : numericEntry)}
                                                {!isOperationalGate && <PreviousResultHint result={item.previousResult} />}
                                                {!isOperationalGate && !isSpectral && <AliquotSelect sampleId={item.sampleId}
                                                    value={item.draft?.values?.aliquotId} disabled={Boolean(item.currentResult)}
                                                    onChange={aliquotId => onDraftChange(item.workItemId, null, { values: { ...(item.draft?.values || {}), aliquotId } })} />}
                                                {!isOperationalGate && !isTexture && !isSpectral && item.valueRules && <ResultValueActions item={item}
                                                    onChooseApproval={onChooseApproval} onChanged={onBatchUpdated} />}
                                                </>}
                                                {position && nativeControls.renderObservation(position)}
                                            </td>

                                            <td className="py-3 px-3">
                                                {position && nativeControls.renderEvidence(position)}
                                                <div className="flex flex-col gap-1">
                                                    {closed ? (
                                                        <span data-testid={`closed-status-${item.workItemId}`} className="inline-flex w-fit items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-sf-inset text-sf-muted">
                                                            <CheckCircle2 size={10} /> {t(`workbenchUi.closedStatus${item.status}`)}</span>
                                                    ) : <>
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        {item.readiness?.isReady && itemMissingFields(item).length > 0 ? (
                                                            <span data-testid={`record-incomplete-${item.workItemId}`} className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                                                <AlertTriangle size={10} /> {t("workbenchUi.recordIncomplete")}</span>
                                                        ) : item.readiness?.isReady ? (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                                                                <CheckCircle2 size={10} /> {t("workbenchUi.ready")}</span>
                                                        ) : (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                                                <AlertTriangle size={10} /> {t("workflow.kpi.blocked")}</span>
                                                        )}

                                                        {hasConflict ? (
                                                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">{t("workbenchUi.conflict")}</span>
                                                        ) : isRecorded ? (
                                                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">{t("workbench.recordedCount")}</span>
                                                        ) : draft ? (
                                                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-sf-primary/15 text-sf-primary">{t("dashboard.workQueue.status.draftSaved")}</span>
                                                        ) : (
                                                            <span className="text-[10px] text-sf-muted">{t("replicateGrid.status.PENDING")}</span>
                                                        )}
                                                    </div>

                                                    {item.readiness && !item.readiness.isReady && (
                                                        <span className="text-[10px] text-sf-muted max-w-xs truncate">
                                                            {item.readiness.reasons?.[0]}
                                                        </span>
                                                    )}
                                                    </>}
                                                </div>
                                            </td>

                                            <td className="py-3 px-3 text-right">
                                                <button
                                                    type="button"
                                                    onClick={() => inspectItem(item.workItemId)}
                                                    data-testid={`inspect-${item.workItemId}`}
                                                    tabIndex={-1}
                                                    className="px-2 py-1 rounded text-xs text-sf-primary hover:underline font-medium transition-colors"
                                                >{t("workbenchUi.inspect")}</button>
                                            </td>
                                        </tr>
                                    );
                                })}

                                {(nativeControls ? nativeControls.positions.length === 0 : filteredItems.length === 0) && (
                                    <tr>
                                        <td colSpan={5} className="py-8 text-center text-sf-muted">{t("workbenchUi.noSamplesFoundMatchingYourFilter")}</td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Footer */}
                    <div className="p-3 bg-sf-raised border-t border-sf-divider flex items-center justify-between flex-wrap gap-2 text-xs">
                        <span className="text-sf-muted">
                            {isResultGrid ? t('keyboardGrid.readyHint', { count: readyIds.size }) : <><strong className="text-sf-text">{t("workbenchUi.selectedCount", { count: selectedCount })}</strong> · {t("workbenchUi.press")} <kbd className="px-1 py-0.5 rounded border border-sf-divider bg-sf-surface text-sf-text font-mono">{t("workbenchUi.enter")}</kbd> {t("workbenchUi.toAdvanceToNextRow")}</>}
                        </span>

                        {isOperationalGate ? (
                            <button
                                type="button"
                                onClick={() => {
                                    selectedOperations.forEach(item => {
                                        const checksToConfirm = item.draft?.checks || [true, true, true];
                                        onConfirmOperation?.(item.workItemId, checksToConfirm, null, item.draft?.records, item.version);
                                    });
                                }}
                                disabled={selectedCount === 0}
                                className="px-4 py-2 rounded-lg text-xs font-semibold bg-sf-primary text-sf-on-primary hover:bg-sf-primary-hover disabled:opacity-50 transition-colors flex items-center gap-1.5"
                            >
                                <CheckCircle2 size={13} />
                                <span>{t('plainLabels.confirmAnalysisDone', { analysisName: activeGroup?.analysisName || t('resultReports.preparation') })} ({selectedCount})</span>
                            </button>
                        ) : (
                            <button
                                type="button"
                                ref={reviewButtonRef}
                                onClick={() => { const ids = isResultGrid ? readyIds : selectedRows; if (ids.size) onReviewRecord(Array.from(ids)); }}
                                aria-disabled={(isResultGrid ? readyIds : selectedRows).size === 0}
                                data-testid="record-all-ready"
                                className="px-4 py-2 rounded-lg text-xs font-semibold bg-sf-primary text-sf-on-primary hover:bg-sf-primary-hover disabled:opacity-50 transition-colors flex items-center gap-1.5"
                            >
                                <span>{isResultGrid ? t('keyboardGrid.recordAllReady', { count: readyIds.size }) : t("workbenchUi.reviewCompletionCount", { count: selectedRows.size })}</span>
                                <ArrowRight size={13} />
                            </button>
                        )}
                    </div>
                </div>

                {/* Docked Inspector (1 col) */}
                <div ref={inspectorRef} data-testid="worksheet-inspector" className="rounded-xl">
                <WorkbenchInspector
                    runBatch={runBatch}
                    selectedItem={inspectedItem}
                    methodDefinition={activeGroup}
                    eligibleEquipment={activeGroup?.eligibleEquipment || []}
                    onUpdateMeta={onUpdateItemMeta}
                    onDiscardDraft={onDiscardDraft}
                    onResolveConflict={onResolveConflict}
                    isDiscarding={isDiscarding}
                />
                </div>
            </div>
    );

    return (
        <div className="flex flex-col gap-4">
            {/* Toolbar */}
            <div className="flex items-center justify-between flex-wrap gap-3 pb-2">
                <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 text-xs font-semibold text-sf-text">
                        <span>{t('plainLabels.workType')}</span>
                        <select
                            value={activeGroup?.analysis || ''}
                            onChange={(e) => { if (!runBatch?.analytes?.some(row => row.analysisCode === e.target.value)) { selectedRunRef.current = ''; setSelectedRun(''); } onSelectGroup(e.target.value); }}
                            className="px-3 py-1.5 rounded-lg border border-sf-divider bg-sf-surface text-sf-text text-xs font-medium focus:outline-none focus:ring-1 focus:ring-sf-primary"
                        >
                            {allGroups.map(g => (
                                <option key={g.analysis} value={g.analysis}>
                                    {getAnalysisDisplayName(g.analysis, g.analysisName)} ({g.items.length})
                                </option>
                            ))}
                        </select>
                    </label>

                    {deepLinkFinished && (
                        <span data-testid="deep-link-finished" className="text-xs text-sf-muted">
                            {t('workbenchUi.linkedTaskFinished', 'The task you opened was already sent. It is shown read-only.')}
                        </span>
                    )}
                    {finishedCount > 0 && finishedCount < items.length && (
                        <button type="button" data-testid="toggle-finished-rows" onClick={() => setShowFinished(value => !value)}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-sf-divider bg-sf-surface hover:bg-sf-hover transition-colors text-sf-text">
                            {showFinished ? t('workbenchUi.hideFinished') : t('workbenchUi.showFinished', { count: finishedCount })}
                        </button>
                    )}
                    {hasPermission?.('APPROVE_RESULTS') === true && (
                        <a href="/manager-queue" data-testid="workbench-review-link"
                            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-sf-divider bg-sf-surface hover:bg-sf-hover transition-colors text-sf-primary">
                            {t('workbenchUi.reviewResultsLink')}
                        </a>
                    )}

                    {!isSpectral && !isOperationalGate && (
                        <>
                            <button
                                type="button"
                                onClick={() => setIsPasteModalOpen(true)}
                                className="px-3 py-1.5 rounded-lg text-xs font-medium border border-sf-divider bg-sf-surface hover:bg-sf-hover transition-colors flex items-center gap-1.5 text-sf-text"
                            >
                                <Clipboard size={13} />
                                <span>{t("workbenchUi.pasteValues")}</span>
                            </button>

                            {!simpleVersion && <button
                                type="button"
                                onClick={() => setIsBatchModalOpen(true)}
                                data-testid="open-batch-modal-btn"
                                className="px-3 py-1.5 rounded-lg text-xs font-medium border border-sf-divider bg-sf-surface hover:bg-sf-hover transition-colors flex items-center gap-1.5 text-sf-text"
                            >
                                <Layers size={13} />
                                <span>{t("workbenchUi.batchQCRuns")}</span>
                            </button>}
                        </>
                    )}
                </div>

                <div className="flex items-center gap-2">
                    {!isSpectral && !isOperationalGate && !simpleVersion && <label className="grid gap-1 text-xs">
                        {t('qcWorksheet.selectRun')}
                        <select data-testid="worksheet-run-select" value={selectedRun} onChange={event => openWorksheet(event.target.value)}>
                            <option value="">{t('qcWorksheet.assignedSamples')}</option>
                            {(runBatch && !runList.some(row => row.id === runBatch.id) ? [runBatch, ...runList] : runList)
                                .map(row => <option key={row.id} value={row.id}>{row.id} · {t(`status.${row.status}`, row.status)}</option>)}
                        </select>
                    </label>}
                    <button
                        type="button"
                        onClick={() => setViewMode(prev => prev === 'single' ? 'table' : 'single')}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-sf-divider bg-sf-surface hover:bg-sf-hover transition-colors flex items-center gap-1.5 text-sf-text"
                        title={viewMode === 'single' ? t("workbenchUi.switchToBatchTable") : t("workbenchUi.switchToSingleSampleCard")}
                    >
                        {viewMode === 'single' ? <TableIcon size={13} /> : <LayoutList size={13} />}
                        <span>{viewMode === 'single' ? t("workbenchUi.tableView") : t("workbenchUi.cardView")}</span>
                    </button>

                    <div className="relative">
                        <Search size={14} className="absolute left-2.5 top-2.5 text-sf-muted" />
                        <input
                            type="text"
                            disabled={Boolean(selectedRun)}
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder={t("workbenchUi.findSampleID")}
                            className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-sf-divider bg-sf-surface text-sf-text placeholder:text-sf-muted focus:outline-none focus:ring-1 focus:ring-sf-primary w-44 sm:w-56"
                        />
                    </div>
                </div>
            </div>

            {!isOperationalGate && !isSpectral && <label className="flex items-center gap-2 my-2 text-sm">
                {t('barcodeScan.label')}
                <input ref={scanner.scanRef} value={scanner.value} data-testid="worksheet-scan" aria-label={t('barcodeScan.label')}
                    placeholder={t('barcodeScan.placeholder')} onChange={event => scanner.setValue(event.target.value)}
                    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); scanner.scan(); } }}
                    className="px-3 py-2 rounded border border-sf-divider bg-sf-surface text-sf-text" />
            </label>}
            {scanner.error && <p role="alert" data-testid="worksheet-scan-error" data-scan-code={scanner.error.code}
                className="p-3 rounded bg-red-50 text-red-800">{scanner.error.message}</p>}
            {runError && <p role="alert" data-testid="worksheet-run-error">{runError}</p>}
            {runSuccess && <p role="status">{runSuccess}</p>}

            {/* Method Banner (SoilFER Signature Earth Accent) */}
            <div className="sf-method-banner p-4 flex items-center justify-between flex-wrap gap-3 text-xs mb-4">
                <div>
                    <h3 className="font-bold text-base text-[var(--sf-earth)] flex items-center gap-2">
                        <span>{getAnalysisDisplayName(activeGroup?.analysis, activeGroup?.analysisName)}</span>
                    </h3>
                    <p className="text-sf-muted text-xs mt-0.5">
                        {activeGroup?.category} {activeGroup?.unit ? t("workbenchUi.targetUnitCount", { unit: activeGroup.unit }) : ''}
                    </p>
                </div>

                <div className="flex items-center gap-2">
                    {activeGroup?.unit && (
                        <span className="px-2.5 py-1 rounded text-xs font-semibold bg-sf-surface text-sf-text border border-sf-divider shadow-xs">{t("workbenchUi.unit")} {activeGroup.unit}
                        </span>
                    )}
                    <span className="px-2.5 py-1 rounded text-xs font-semibold bg-sf-surface text-sf-text border border-sf-divider shadow-xs">
                        {t(visibleItems.length === 1 ? "workbenchUi.assignedSampleOne" : "workbenchUi.assignedSampleMany", { count: visibleItems.length })}
                    </span>
                </div>
            </div>

            {viewMode === 'single' ? (
                <SingleSampleEditor
                    onBarcodeRejected={scanner.rejectValueBurst}
                    onInputRef={(id, node) => node ? inputRefs.current.set(id, node) : inputRefs.current.delete(id)}
                    activeGroup={activeGroup}
                    items={visibleItems}
                    currentIndex={Math.max(0, visibleItems.findIndex(i => i.workItemId === inspectedItem?.workItemId))}
                    onIndexChange={(idx) => {
                        if (visibleItems[idx]) setSelectedItemId(visibleItems[idx].workItemId);
                    }}
                    onDraftChange={onDraftChange}
                    onUpdateItemMeta={onUpdateItemMeta}
                    onReviewRecord={onReviewRecord}
                    onChooseApproval={onChooseApproval}
                    onChanged={onBatchUpdated}
                    onConfirmOperation={onConfirmOperation}
                    onOpenSpectralIntake={onOpenSpectralIntake}
                />
            ) : (
                selectedRun ? (runLoading || !runBatch ? <p>{t('qcWorksheet.loading')}</p> : <>
                    <RunHeader batch={runBatch} analysisCode={activeGroup?.analysis} canEdit={canEditQc} onChanged={refreshRun} />
                    {
                    isHistoricalRun(runBatch, activeGroup?.analysis) ?
                        <QcRunHistory batch={runBatch} onChanged={refreshRun} loading={runLoading} setLoading={updateRunLoading} setError={updateRunError} /> :
                        <NativeRunPanel key={runBatch.id} batch={runBatch} referenceMaterials={referenceMaterials}
                            onBarcodeRejected={scanner.rejectValueBurst}
                            analysisCode={activeGroup?.analysis} onAnalysisChanged={onSelectGroup} canEdit={canEditQc}
                            onChanged={refreshRun} loading={runLoading} setLoading={updateRunLoading} setError={updateRunError}
                            setSuccessMsg={updateRunSuccess} renderWorksheet={renderTable} />
                    }</>
                ) : renderTable()
            )}

            {/* Paste Preview Modal */}
            <PastePreviewModal
                isOpen={isPasteModalOpen}
                onClose={() => setIsPasteModalOpen(false)}
                onApply={handlePasteApply}
                currentItems={pasteTargets}
                analysisCode={activeGroup?.analysis || ''}
            />

            {/* Batch & QC Modal */}
            <BatchModal
                isOpen={isBatchModalOpen}
                onClose={() => setIsBatchModalOpen(false)}
                analysisCode={activeGroup?.analysis || ''}
                selectedWorkItemIds={Array.from(selectedRows)}
                selectedWorkItems={items.filter(item => selectedRows.has(item.workItemId || item.id))}
                onBatchUpdated={onBatchUpdated}
                onOpenWorksheet={openWorksheet}
            />
        </div>
    );
}
