import { useAnalysisNames } from '../context/AnalysisCatalogueContext';
import { workItemEvidenceText } from '../utils/workItemEvidence';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { getStatusLabel } from '../utils/i18nHelper';
import { useDialog } from '../context/DialogContext';
import { useNotifications } from '../context/NotificationContext';
import WorkItemsTable from '../components/sample/WorkItemsTable';
import RepeatReasonFields from '../components/sample/RepeatReasonFields';
import ReportedValueReview from '../components/sample/ReportedValueReview';
import CalculationEvidence from '../components/sample/CalculationEvidence';
import CrossCheckPanel from '../components/sample/CrossCheckPanel';
import FieldMetadataCard from '../components/sample/FieldMetadataCard';
import {ProfileReferenceSummary} from '../components/reception/ProfileReferenceFields';
import ProfileCorrectionDialog from '../components/sample/ProfileCorrectionDialog';
import AmendmentDialog from '../components/sample/AmendmentDialog';
import FieldMap from '../components/sample/FieldMap';
import IntakeRequestCard from '../components/sample/IntakeRequestCard';
import AnalysisUpdateModal from '../components/sample/AnalysisUpdateModal';
import LabelPrintDialog from '../components/common/LabelPrintDialog';
import ReportViewer from '../components/report/ReportViewer';
import SpectraViewer from '../components/SpectraViewer';
import StorageMovementModal from '../components/sample/StorageMovementModal';
import EvidenceInspectionModal from '../components/sample/EvidenceInspectionModal';
import SampleContainersPanel from '../components/sample/SampleContainersPanel';
import SampleHoldsPanel from '../components/sample/SampleHoldsPanel';
import SimpleAdvice from '../components/simple/SimpleAdvice';
import useLabNames from '../hooks/useLabNames';

import {
    ArrowLeft,
    ArrowRight,
    Eye,
    Printer,
    Map,
    Sliders,
    MoreHorizontal,
    AlertTriangle,
    CheckCircle,
    FileText,
    Layers,
    ShieldCheck,
    History as HistoryIcon,
    Package,
    Clock,
    XCircle,
    RefreshCw,
    AlertCircle,
    Check,
    X,
    RotateCcw,
    FolderInput
} from 'lucide-react';

const parseJsonField = (value) => {
    if (!value) return {};
    if (typeof value === 'string') {
        try { return JSON.parse(value) || {}; } catch { return {}; }
    }
    return typeof value === 'object' ? value : {};
};

const resolveClientSubmitter = (workspace, sample) => {
    const clientName = workspace?.identity?.clientName;
    if (clientName && clientName !== 'Not recorded') return clientName;
    if (sample?.clientName) return sample.clientName;
    const fieldMeta = parseJsonField(sample?.fieldMetadata);
    const metaSubmitter = typeof fieldMeta?.submitterName === 'string'
        ? fieldMeta.submitterName
        : fieldMeta?.submitterName?.value;
    if (metaSubmitter) return metaSubmitter;
    const receptionData = parseJsonField(sample?.receptionData || workspace?.identity?.receptionCondition?.checklist);
    return receptionData?.submitterDetails?.name || 'Not recorded';
};

const SampleDetail = ({ initialWorkspace = null, initialSample = null }) => {
    const labName = useLabNames();
    const getAnalysisDisplayName = useAnalysisNames();
    const { id } = useParams();
    const navigate = useNavigate();
    const location = useLocation();
    const { token, user, hasPermission } = useAuth();
    const { showDialog } = useDialog();
    const { subscribeToEvent } = useNotifications();
    const { t } = useLanguage();

    // Data State
    const [workspace, setWorkspace] = useState(initialWorkspace);
    const [sample, setSample] = useState(initialSample);
    const [workItems, setWorkItems] = useState(initialWorkspace?.workItems || []);
    const [history, setHistory] = useState([]);
    const [existingReport, setExistingReport] = useState(null);
    const [loading, setLoading] = useState(!initialWorkspace);
    const [refreshing, setRefreshing] = useState(false);

    // Active Workspace Tab: 'work', 'review', 'request', 'reports', 'history'
    const [activeTab, setActiveTab] = useState(() => {
        const queryParams = new URLSearchParams(location.search);
        return queryParams.get('tab') || 'work';
    });
    const [selectedSubmissionId, setSelectedSubmissionId] = useState(() => {
        const queryParams = new URLSearchParams(location.search);
        return queryParams.get('submissionId') || null;
    });
    const [selectedWorkItemIds, setSelectedWorkItemIds] = useState([]);

    // Clear selections when transitioning across samples or contexts
    useEffect(() => {
        setSelectedWorkItemIds([]);
    }, [id]);

    // Reconcile selections against current workItems and assignment eligibility
    useEffect(() => {
        setSelectedWorkItemIds(prev => {
            if (!prev || prev.length === 0) return prev;
            const currentEligibleIds = new Set(
                (workItems || [])
                    .filter(item =>
                        !['COMPLETED', 'SUBMITTED', 'ACCEPTED'].includes(item.status) &&
                        !(item.analysis === 'ARCHIVING' && workItems.some(wi => wi.analysis === 'DISPOSAL' && wi.assignedTo)) &&
                        !(item.analysis === 'DISPOSAL' && workItems.some(wi => wi.analysis === 'ARCHIVING' && wi.assignedTo))
                    )
                    .map(item => item.id)
            );
            const reconciled = prev.filter(itemId => currentEligibleIds.has(itemId));
            if (reconciled.length === prev.length && reconciled.every((v, i) => v === prev[i])) {
                return prev;
            }
            return reconciled;
        });
    }, [workItems]);

    // Extract active method context from searchParams or returnTo
    const searchParams = new URLSearchParams(location.search);
    const directAnalysis = searchParams.get('analysis') || searchParams.get('method');
    const returnTo = searchParams.get('returnTo');
    let returnAnalysis = null;
    if (returnTo) {
        try {
            const parsedUrl = new URL(returnTo, window.location.origin);
            returnAnalysis = parsedUrl.searchParams.get('analysis') || parsedUrl.searchParams.get('method');
        } catch (e) {
            const match = returnTo.match(/[?&](?:analysis|method)=([^&]+)/);
            if (match) returnAnalysis = decodeURIComponent(match[1]);
        }
    }
    const activeMethodContext = directAnalysis || returnAnalysis || null;

    // #490: the next-action button must have a visible effect even when Work & results is already open.
    const sectionTabsRef = useRef(null);
    const focusWorkSection = () => {
        setActiveTab('work');
        requestAnimationFrame(() => {
            const el = sectionTabsRef.current;
            if (!el) return;
            el.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
            el.focus?.({ preventScroll: true });
        });
    };

    // Focus & open scoped sample assignment controls without leaving sample page (#119)
    const handleFocusAssignment = () => {
        setActiveTab('work');
        const currentParams = new URLSearchParams(location.search);
        currentParams.set('tab', 'work');
        navigate({ search: `?${currentParams.toString()}` }, { replace: true });

        const unassigned = workItems
            .filter(w => !w.assignedTo && ['NOT_ASSIGNED', 'PENDING', 'UNASSIGNED'].includes(w.status))
            .map(w => w.id);

        if (unassigned.length > 0) {
            setSelectedWorkItemIds(unassigned);
        }

        setTimeout(() => {
            const el = document.getElementById('ordered-analyses-table');
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }, 60);
    };

    // Sync tab and submissionId from external/browser navigation
    useEffect(() => {
        const queryParams = new URLSearchParams(location.search);
        const urlTab = queryParams.get('tab');
        const urlSub = queryParams.get('submissionId');
        if (urlTab && urlTab !== activeTab) {
            setActiveTab(urlTab);
        }
        if (urlSub !== selectedSubmissionId) {
            setSelectedSubmissionId(urlSub);
        }
    }, [location.search]);

    // Sub-view / modal state
    const [isAnalysisModalOpen, setIsAnalysisModalOpen] = useState(false);
    const [printTarget, setPrintTarget] = useState(null);
    const [reportModal, setReportModal] = useState(null);
    const [selectedSpectraScan, setSelectedSpectraScan] = useState(null);
    const [storageModalOpen, setStorageModalOpen] = useState(false);
    const [custodyAction, setCustodyAction] = useState('MOVED');
    const closeStorageModal = useCallback(() => setStorageModalOpen(false), []);
    const [inspectedItem, setInspectedItem] = useState(null);
    // #580: field data is shown by default for samples not yet received; for others the
    // user's last choice is remembered.
    const [showFieldMetadata, setShowFieldMetadataState] = useState(() => {
        try { return window.localStorage.getItem('sampleDetail.showFieldMetadata') === '1'; } catch { return false; }
    });
    const setShowFieldMetadata = useCallback(value => {
        setShowFieldMetadataState(value);
        try { window.localStorage.setItem('sampleDetail.showFieldMetadata', value ? '1' : '0'); } catch { /* storage unavailable */ }
    }, []);
    const expectedOpenedFor = useRef(null);
    useEffect(() => {
        if (!sample?.id || sample.status !== 'EXPECTED' || expectedOpenedFor.current === sample.id) return;
        expectedOpenedFor.current = sample.id;
        if (!new URLSearchParams(location.search).get('tab')) setActiveTab('request');
        setShowFieldMetadataState(true);
    }, [sample?.id, sample?.status, location.search]);
    const [moreActionsOpen, setMoreActionsOpen] = useState(false);
    const moreActionsRef = useRef(null);

    // Review Tab Checkbox State
    const [reviewChecked, setReviewChecked] = useState(false);
    const [qcAcknowledgementReason, setQcAcknowledgementReason] = useState('');
    const [qcAcknowledgementRequested, setQcAcknowledgementRequested] = useState(false);
    const [reportedChoices, setReportedChoices] = useState({});
    useEffect(() => {
        setQcAcknowledgementReason('');
        setQcAcknowledgementRequested(false);
        setReportedChoices({});
    }, [id]);
    const [returningSubmissionId, setReturningSubmissionId] = useState(null);
    const [returnReason, setReturnReason] = useState('');
    const [returnReasonCode, setReturnReasonCode] = useState('');

    // Confirmation & Alert Modals
    const [confirmModal, setConfirmModal] = useState({ isOpen: false, title: '', message: '', onConfirm: null });
    const [infoModal, setInfoModal] = useState({ isOpen: false, title: '', message: '', type: 'info' });
    const [undoApprovalModal, setUndoApprovalModal] = useState({ isOpen: false, reason: '' });
    const [undoIntakeModal, setUndoIntakeModal] = useState({ isOpen: false, reason: '' });
    const [moveProjectModal, setMoveProjectModal] = useState({ isOpen: false, projectCode: '', reason: '', projects: [] });
    const [amendmentModal, setAmendmentModal] = useState({ isOpen: false, type: 'CLERICAL', reason: '', impact: '' });
    const [profileCorrectionOpen, setProfileCorrectionOpen] = useState(false);
    const profileCorrectionTrigger = useRef(null);
    const closeProfileCorrection = () => {
        setProfileCorrectionOpen(false);
        requestAnimationFrame(() => profileCorrectionTrigger.current?.focus());
    };

    // Sync Tab to URL
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        if (params.get('tab') !== activeTab) {
            params.set('tab', activeTab);
            navigate({ search: params.toString() }, { replace: true });
        }
    }, [activeTab, location.search, navigate]);

    // A notice or the dashboard opens the amendments directly (once).
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        if (!params.has('amendments')) return;
        params.delete('amendments');
        setAmendmentModal(previous => ({ ...previous, isOpen: true }));
        navigate({ search: params.toString() }, { replace: true });
    }, [location.search, navigate]);

    // Close More Actions on outside click
    useEffect(() => {
        const handleClickOutside = (e) => {
            if (moreActionsRef.current && !moreActionsRef.current.contains(e.target)) {
                setMoreActionsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Dismiss active modals on Escape key
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                if (infoModal?.isOpen) setInfoModal(prev => ({ ...prev, isOpen: false }));
                else if (confirmModal?.isOpen) setConfirmModal(prev => ({ ...prev, isOpen: false }));
                else if (amendmentModal?.isOpen) setAmendmentModal(prev => ({ ...prev, isOpen: false }));
                else if (undoApprovalModal?.isOpen) setUndoApprovalModal(prev => ({ ...prev, isOpen: false }));
                else if (undoIntakeModal?.isOpen) setUndoIntakeModal(prev => ({ ...prev, isOpen: false }));
                else if (moveProjectModal?.isOpen) setMoveProjectModal(prev => ({ ...prev, isOpen: false }));
                else if (returningSubmissionId) { setReturningSubmissionId(null); setReturnReason(''); }
                else if (reportModal) setReportModal(null);
                else if (selectedSpectraScan) setSelectedSpectraScan(null);
                else if (moreActionsOpen) setMoreActionsOpen(false);
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [infoModal, confirmModal, amendmentModal, undoApprovalModal, undoIntakeModal, moveProjectModal, returningSubmissionId, reportModal, selectedSpectraScan, moreActionsOpen]);

    // Generic Action Wrapper
    const requestConfirmation = (title, message, action) => {
        setConfirmModal({
            isOpen: true,
            title,
            message,
            onConfirm: async () => {
                setConfirmModal(prev => ({ ...prev, isOpen: false }));
                await action();
            }
        });
    };

    const showInfo = (title, message, type = 'info') => {
        const modalType = title.toLowerCase().includes('error') || title.toLowerCase().includes('fail') ? 'error' :
            title.toLowerCase().includes('success') ? 'success' : 'info';
        setInfoModal({ isOpen: true, title, message, type: modalType });
    };

    // ─── Fetch Workspace Projection ───
    const fetchWorkspaceData = useCallback(async (isSilent = false) => {
        if (!id) return;
        if (!isSilent) setRefreshing(true);
        try {
            const [wsRes, detailRes] = await Promise.allSettled([
                axios.get(`/api/samples/${id}/workspace`, {
                    headers: token ? { Authorization: `Bearer ${token}` } : {}
                }),
                axios.get(`/api/samples/${id}/detail`, {
                    headers: token ? { Authorization: `Bearer ${token}` } : {}
                })
            ]);

            if (wsRes.status === 'fulfilled') {
                const wsData = wsRes.value.data;
                setWorkspace(wsData);
                setWorkItems(wsData.workItems || []);
            }

            if (detailRes.status === 'fulfilled') {
                const sampleData = detailRes.value.data.sample || detailRes.value.data;
                sampleData.hasKoboConnection = detailRes.value.data.hasKoboConnection || false;
                setSample(sampleData);
                setHistory(detailRes.value.data.auditLog || []);
                if (!wsRes.value?.data) {
                    setWorkItems(detailRes.value.data.workItems || []);
                }
            } else if (wsRes.status === 'rejected') {
                const err = wsRes.reason;
                if (err.response?.status === 404) {
                    showDialog({ type: 'error', title: t('common.error', 'Error'), message: t('sampleDetail.noSampleFound', 'Sample not found') });
                } else if (err.response?.status === 403) {
                    showDialog({ type: 'error', title: t('common.error', 'Forbidden'), message: 'Sample is outside your authorized laboratory scope.' });
                }
            }
        } catch (err) {
            console.error('[fetchWorkspaceData] Error:', err);
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [id, token, showDialog, t]);

    // Check for existing report
    const checkReport = useCallback(async () => {
        if (!id) return;
        try {
            const res = await axios.get(`/api/reports/sample/${id}`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {}
            });
            setExistingReport(res.data || null);
        } catch {
            setExistingReport(null);
        }
    }, [id, token]);

    useEffect(() => {
        fetchWorkspaceData();
        checkReport();
    }, [fetchWorkspaceData, checkReport]);

    // Real-time Event Subscription
    useEffect(() => {
        if (!subscribeToEvent || !id) return;
        const unsubscribe = subscribeToEvent('WORKITEM_CHANGED', (data) => {
            const affectedIds = data.sampleIds || (data.sampleId ? [data.sampleId] : []);
            if (!affectedIds.includes(id)) return;
            console.log('[SampleDetail] Received WORKITEM_CHANGED, refreshing workspace projection...');
            fetchWorkspaceData(true);
            checkReport();
        });
        return unsubscribe;
    }, [subscribeToEvent, id, fetchWorkspaceData, checkReport]);

    // Role-aware context
    const userRole = user?.role || 'VIEWER';
    const isManager = ['LAB_MANAGER', 'SUPER_ADMIN', 'MASTER_USER'].includes(userRole);
    const isTech = userRole === 'LAB_TECHNICIAN';
    const isReception = ['SAMPLE_RECEPTION', 'LAB_MANAGER', 'SUPER_ADMIN', 'MASTER_USER'].includes(userRole);

    // UX-004: an authorised amendment is issued from the Reports tab, next to the report it replaces.
    const releasedReportId = workspace?.currentReleasedReport?.id || existingReport?.id || null;
    const [issuableAmendments, setIssuableAmendments] = useState([]);
    useEffect(() => {
        if (!isManager || !releasedReportId) { setIssuableAmendments(previous => (previous.length ? [] : previous)); return undefined; }
        let active = true;
        axios.get(`/api/samples/${id}/amendments`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
            .then(({ data }) => { if (active) setIssuableAmendments((data?.amendments || []).filter(row => row.canIssueRevision)); })
            .catch(() => { if (active) setIssuableAmendments([]); });
        return () => { active = false; };
    }, [id, isManager, releasedReportId, workspace?.amendmentSummary, workspace?.currentReleasedReport?.version, token]);

    const roleBadgeText = useMemo(() => {
        if (isManager) return 'Lab manager · review authority';
        if (isTech) return `Technician · ${user?.name || user?.username || 'Analyst'}`;
        if (isReception) return 'Reception · intake authority';
        return 'Auditor · read only';
    }, [isManager, isTech, isReception, user]);

    // ─── Actions & Handlers ───
    const handleUpdateStatus = (itemId) => {
        navigate(`/workbench?workItemId=${encodeURIComponent(itemId)}`);
    };

    // #525: in a simple-mode lab, reviewing your own result needs a written reason.
    const askSelfReviewReason = retry => showDialog({ type: 'prompt', title: t('selfReview.title'), message: t('selfReview.message'),
        inputPlaceholder: t('selfReview.placeholder'), inputRequired: true, confirmText: t('selfReview.confirm'), cancelText: t('common.cancel', 'Cancel'),
        onConfirm: value => retry(String(value || '').trim()) });

    const handleReviewItem = async (itemId, status, note = 'Item review decision', reasonCode = '', selfReviewReason = '') => {
        if (status === 'REANALYSIS_REQUIRED' && !reasonCode) {
            setReturningSubmissionId(itemId);
            setReturnReason('');
            setReturnReasonCode('');
            return false;
        }
        try {
            await axios.post(`/api/work/${itemId}/review`, { status, note,
                ...(status === 'ACCEPTED' && reportedChoices[itemId]?.selection && { reportedValueSelection: reportedChoices[itemId].selection }),
                ...(status === 'REANALYSIS_REQUIRED' && { reasonCode }),
                ...(selfReviewReason && { selfReviewReason }),
                ...(status === 'ACCEPTED' && qcAcknowledgementReason.trim() && { qcAcknowledgement: { reason: qcAcknowledgementReason.trim() } }) });
            fetchWorkspaceData(true);
            return true;
        } catch (err) {
            console.error('Item review failed', err);
            if (err.response?.data?.code === 'SELF_REVIEW_REASON_REQUIRED') {
                askSelfReviewReason(reason => handleReviewItem(itemId, status, note, reasonCode, reason));
                return false;
            }
            if (err.response?.data?.code === 'SELF_REVIEW_FORBIDDEN') {
                showInfo(t('common.error', 'Error'), t('selfReview.forbidden'));
                return false;
            }
            if (err.response?.data?.code === 'QC_ACKNOWLEDGEMENT_REQUIRED') setQcAcknowledgementRequested(true);
            showInfo(t('common.error', 'Error'), t(`repeatCommands.errors.${err.response?.data?.code}`,
                t(`qcGate.errors.${err.response?.data?.code}`, err.response?.data?.error || err.message)));
            return false;
        }
    };

    const handleReviewBulk = async (itemIds, status, selfReviewReason = '') => {
        try {
            const response = await axios.post(`/api/work/review/bulk`, { workItemIds: itemIds, status, note: 'Bulk Review',
                ...(selfReviewReason && { selfReviewReason }),
                ...(status === 'ACCEPTED' && { reportedValueSelections: Object.fromEntries(itemIds.filter(itemId => reportedChoices[itemId]?.selection)
                    .map(itemId => [itemId, reportedChoices[itemId].selection])) }),
                ...(status === 'ACCEPTED' && qcAcknowledgementReason.trim() && { qcAcknowledgement: { reason: qcAcknowledgementReason.trim() } }) });
            const errors = response.data.errors || [];
            const ownWork = errors.filter(row => row.code === 'SELF_REVIEW_REASON_REQUIRED').map(row => row.workItemId);
            if (ownWork.length && !selfReviewReason) {
                fetchWorkspaceData(true);
                askSelfReviewReason(reason => handleReviewBulk(ownWork, status, reason));
                return;
            }
            showInfo(t(errors.length ? 'common.error' : 'common.success', errors.length ? 'Error' : 'Success'),
                t('reportedValue.bulkReceipt', { accepted: response.data.results?.length ?? itemIds.length, refused: errors.length }) +
                (errors.length ? '\n' + errors.map(row => `${row.workItemId}: ${t(`selfReview.errors.${row.code}`, t(`reportedValue.errors.${row.code}`, row.error || row.code))}`).join('\n') : ''));
            fetchWorkspaceData(true);
        } catch (err) {
            console.error('Bulk review failed', err);
            if (err.response?.data?.code === 'SELF_REVIEW_REASON_REQUIRED' && !selfReviewReason) {
                askSelfReviewReason(reason => handleReviewBulk(itemIds, status, reason));
                return;
            }
            if (err.response?.data?.code?.startsWith('SELF_REVIEW_')) {
                showInfo(t('common.error', 'Error'), t(`selfReview.errors.${err.response.data.code}`));
                return;
            }
            if (err.response?.data?.code === 'QC_ACKNOWLEDGEMENT_REQUIRED') setQcAcknowledgementRequested(true);
            showInfo(t('common.error', 'Error'), t(`qcGate.errors.${err.response?.data?.code}`, err.response?.data?.error || err.message));
        }
    };

    // Undo intake: an ACCEPTED sample goes back to RECEIVED (managers only; the server refuses
    // once results or other evidence exist). A reason is required and kept in the history.
    const handleUndoIntake = async () => {
        const reason = undoIntakeModal.reason.trim();
        if (!reason) return;
        try {
            await axios.post(`/api/samples/${id}/undo-intake`, { reason });
            setUndoIntakeModal({ isOpen: false, reason: '' });
            showInfo(t('common.success', 'Success'), t('sampleHolds.undoSuccess'));
            fetchWorkspaceData();
        } catch (e) {
            showInfo(t('common.error', 'Error'), e.response?.data?.error || e.message);
        }
    };

    // Move to project: for samples registered without a project (walk-ins) or in the wrong one.
    // Managers only (MANAGE_PROJECTS); the server refuses paused or closed projects.
    const openMoveProject = async () => {
        setMoveProjectModal({ isOpen: true, projectCode: '', reason: '', projects: [] });
        try {
            const res = await axios.get('/api/projects');
            setMoveProjectModal(prev => ({ ...prev, projects: Array.isArray(res.data) ? res.data : [] }));
        } catch (e) {
            showInfo(t('common.error', 'Error'), e.response?.data?.error || e.message);
        }
    };

    const handleMoveProject = async () => {
        const { projectCode, reason } = moveProjectModal;
        if (!projectCode || !reason.trim()) return;
        try {
            await axios.put(`/api/samples/${id}/project`, { projectCode, reason: reason.trim() });
            setMoveProjectModal({ isOpen: false, projectCode: '', reason: '', projects: [] });
            showInfo(t('common.success', 'Success'), t('sampleDetail.moveProjectDone', 'The sample is now in project {project}.', { project: projectCode }));
            fetchWorkspaceData();
        } catch (e) {
            showInfo(t('common.error', 'Error'), e.response?.data?.message || e.response?.data?.error || e.message);
        }
    };

    const handleUpdateMetadata = async (metadata) => {
        try {
            await axios.put(`/api/samples/${id}/metadata`, { metadata });
            showInfo(t('common.success', 'Success'), 'Metadata Updated Successfully!');
            fetchWorkspaceData(true);
        } catch (e) {
            showInfo(t('common.error', 'Error'), e.response?.data?.error || e.message);
        }
    };

    const handleGenerateReport = async (chosenAmendmentId = null) => {
        const amendmentChosen = typeof chosenAmendmentId === 'string' ? chosenAmendmentId : null;
        requestConfirmation(amendmentChosen ? t('reportRelease.issueAmendedTitle') : 'Generate & Release Report',
            amendmentChosen ? t('reportRelease.issueAmendedConfirm') : 'Authorize and release an official analysis report? This will create an immutable version snapshot.', async () => {
            const headers = token ? { Authorization: `Bearer ${token}` } : {};
            const issue = async (amendmentId) => axios.post(`/api/reports/generate/${id}`, amendmentId ? { amendmentId } : {}, { headers });
            try {
                let res;
                try {
                    res = await issue(amendmentChosen);
                } catch (first) {
                    // #211: a revised report must name the approved amendment it issues.
                    if (first.response?.data?.code !== 'REPORT_AMENDMENT_REQUIRED') throw first;
                    const listed = await axios.get(`/api/samples/${id}/amendments`, { headers });
                    const amendment = (listed.data?.amendments || []).find(row => row.canIssueRevision);
                    if (!amendment) throw Object.assign(new Error(t('amendment.revisionRequiresAmendment')), { response: null });
                    res = await issue(amendment.id);
                }
                setExistingReport(res.data);
                showInfo(t('common.success', 'Success'), [`Report v${res.data.version || 1} released successfully!`,
                    ...(res.data.warnings || []).map(warning => warning.message)].join('\n'));
                fetchWorkspaceData();
                const full = await axios.get(`/api/reports/${res.data.id}`, {
                    headers: token ? { Authorization: `Bearer ${token}` } : {}
                });
                setReportModal(full.data);
            } catch (e) {
                showInfo(t('common.error', 'Error'), e.response ? e.response.data?.error || 'Failed to generate report' : e.message);
            }
        });
    };

    const handleViewReport = async (reportId) => {
        try {
            const targetId = reportId || existingReport?.id || workspace?.currentReleasedReport?.id;
            if (!targetId) return;
            const res = await axios.get(`/api/reports/${targetId}`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {}
            });
            setReportModal(res.data);
        } catch (e) {
            showInfo(t('common.error', 'Error'), 'Failed to load report');
        }
    };

    const handleApproveSample = async () => {
        try {
            await axios.post(`/api/samples/${id}/approve`, {});
            showInfo(t('common.success', 'Success'), 'Sample approved successfully.');
            fetchWorkspaceData(true);
        } catch (err) {
            showInfo(t('common.error', 'Approval Failed'), err.response?.data?.error || err.message);
        }
    };

    const handleArchive = async () => {
        setCustodyAction('ARCHIVING'); setStorageModalOpen(true);
    };

    const handleDispose = async () => {
        setCustodyAction('DISPOSAL'); setStorageModalOpen(true);
    };

    const handleOpenSpectra = (item) => {
        let modality = 'NIR';
        if (item.analysis === 'SPEC_MIR' || item.analysis === 'MIR Soil Spectra') modality = 'MIR';
        axios.get('/api/spectral', { params: { modality, sampleId: id } })
            .then(res => {
                const scans = res.data.data;
                if (!scans || scans.length === 0) {
                    showInfo('No Data', `No spectral scan found for ${getAnalysisDisplayName(item.analysis, item.analysisName)}.`);
                    return;
                }
                const scan = scans.find(s => s.workItemId === item.id) || scans[0];
                axios.get(`/api/spectral/${scan.id}`).then(d => {
                    setSelectedSpectraScan(d.data);
                });
            })
            .catch(e => showInfo('Error', e.message));
    };

    if (loading && !workspace && !sample) {
        return <div className="p-12 text-center text-sf-muted bg-sf-canvas min-h-screen">{t('sampleDetail.loading', 'Loading sample workspace...')}</div>;
    }

    // Normalized Identity
    const identity = workspace?.identity || {
        id: sample?.id || id,
        labSampleCode: sample?.labId || 'Not assigned',
        fieldId: sample?.originalId || '—',
        matrix: sample?.matrix || 'SOIL',
        status: sample?.status || 'UNKNOWN',
        priority: sample?.priority || 'NORMAL',
        project: sample?.project || null,
        projectCode: sample?.projectCode || '',
        assignedLab: sample?.assignedLab || null,
        dates: {
            receivedDateDisplay: sample?.receptionDate ? new Date(sample.receptionDate).toLocaleDateString() : (sample?.status === 'EXPECTED' ? 'Not yet received' : '—')
        }
    };

    // #580: the sampling point (site) right under the sample ID, so the two can be compared.
    const siteCode = (() => {
        if (identity?.profileReference?.code) return identity.profileReference.code;
        try {
            const fm = typeof sample?.fieldMetadata === 'string' ? JSON.parse(sample.fieldMetadata) : sample?.fieldMetadata;
            const site = fm?.site_id?.value ?? fm?.site_id;
            return typeof site === 'string' || typeof site === 'number' ? String(site) : (sample?.siteName || null);
        } catch { return sample?.siteName || null; }
    })();

    const counters = workspace?.counters || {
        ordered: workItems.filter(w => !w.isGate && w.category !== 'Operational Gates').length,
        recorded: workItems.filter(w => ['COMPLETED', 'SUBMITTED', 'ACCEPTED'].includes(w.status)).length,
        submitted: workItems.filter(w => w.status === 'SUBMITTED').length,
        accepted: workItems.filter(w => w.status === 'ACCEPTED').length,
        omitted: workItems.filter(w => w.status === 'WAIVED').length,
        blocked: 0,
        derived: 0,
        unassigned: 0
    };

    const materialCustody = workspace?.materialCustody || {
        storageLocation: 'Not recorded',
        receivedMass: sample?.receivedMass,
        isDisposed: sample?.status === 'DISPOSED',
        isArchived: sample?.status === 'ARCHIVED'
    };

    const integrity = workspace?.integrity || {
        hasHistoricalGap: false,
        historicalGapCount: 0,
        issues: []
    };

    const capabilities = workspace?.capabilities || {
        canManageAnalyses: { allowed: isManager && !materialCustody.isDisposed },
        canReview: { allowed: isManager && counters.submitted > 0 },
        canReleaseReport: { allowed: isManager && !integrity.hasHistoricalGap && counters.accepted > 0 && ['APPROVED', 'PUBLISHED', 'ARCHIVED'].includes(sample?.status) },
        canArchive: { allowed: isManager && sample?.status === 'APPROVED' },
        canDispose: { allowed: isManager && ['APPROVED', 'ARCHIVED'].includes(sample?.status) },
        canAmend: { allowed: isManager && ['APPROVED', 'ARCHIVED', 'DISPOSED'].includes(sample?.status) }
    };

    const nextAction = workspace?.nextAction || {
        label: 'View sample workspace',
        action: 'VIEW'
    };

    const currentReleasedReport = workspace?.currentReleasedReport || existingReport;
    const hasAssignedWork = user?.role !== 'LAB_TECHNICIAN' || (workItems || []).some(wi => wi.assignedTo === user.username || wi.assignedTo === user.id);
    const noAssignedWorkReason = t('workbenchUi.noWorkAssignedForSample');

    return (
        <div className="min-h-screen bg-sf-canvas p-3 sm:p-6 text-left transition-colors duration-200">
            <div className="max-w-7xl mx-auto space-y-6">

                {/* ─── 1. BREADCRUMB & CONTEXT ─── */}
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-sf-muted">
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => {
                                const returnTo = new URLSearchParams(location.search).get('returnTo');
                                if (returnTo) navigate(returnTo);
                                else navigate('/samples');
                            }}
                            className="inline-flex items-center gap-1 font-bold text-sf-muted hover:text-sf-primary transition-colors"
                        >
                            <ArrowLeft size={14} /> {new URLSearchParams(location.search).get('returnTo')?.includes('manager-queue') ? 'Back to queue' : 'Back to samples'}
                        </button>
                        <span>/</span>
                        <span>Sample workspace</span>
                    </div>
                    <div className="flex items-center gap-3">
                        {activeMethodContext && (
                            <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-900/30 px-2.5 py-1 rounded-full border border-blue-200 dark:border-blue-800 text-xs">
                                Queue Method: <strong>{getAnalysisDisplayName(activeMethodContext)}</strong>
                            </span>
                        )}
                        {refreshing && <RefreshCw size={13} className="animate-spin text-sf-primary" />}
                        <span className="font-semibold text-sf-muted bg-sf-raised px-2.5 py-1 rounded-full border border-sf-divider">
                            {roleBadgeText}
                        </span>
                    </div>
                </div>

                {/* ─── 2. ALWAYS-VISIBLE HEADER ─── */}
                <header className="bg-sf-surface rounded-2xl shadow-sm border border-sf-divider overflow-hidden">
                    {/* Decorative Soil-Band Brand Rule (Signature Identity) */}
                    <div className="sf-brand-rule w-full" aria-hidden="true" />

                    <div className="p-5 sm:p-6">
                        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                            {/* Identity Details (Laboratory Record Label) */}
                            <div className="border-l-4 border-l-[var(--sf-earth)] pl-4 space-y-1">
                                <div className="sf-kicker">Laboratory sample</div>
                                <div className="flex flex-wrap items-center gap-3">
                                    <h1 className="text-2xl sm:text-3xl font-mono font-bold text-sf-text tracking-tight">
                                        {identity.labSampleCode !== 'Not assigned' ? identity.labSampleCode : identity.fieldId}
                                    </h1>
                                    <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[var(--sf-blue-bg)] text-[var(--sf-blue)] border border-[var(--sf-blue)]/20">
                                        {labName(identity.assignedLab) || '—'}
                                    </span>
                                    <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                                        identity.status === 'APPROVED' || identity.status === 'ARCHIVED' ? 'bg-[var(--sf-success-bg)] text-[var(--sf-success)] border-[var(--sf-success)]/30' :
                                        identity.status === 'DISPOSED' ? 'bg-sf-inset text-sf-muted border-sf-divider' :
                                        'bg-[var(--sf-blue-bg)] text-[var(--sf-blue)] border-[var(--sf-blue)]/30'
                                    }`}>
                                        {getStatusLabel(identity.status, t)}
                                    </span>
                                    {identity.priority && identity.priority !== 'NORMAL' && (
                                        <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase bg-[var(--sf-danger-bg)] text-[var(--sf-danger)] border border-[var(--sf-danger)]/30">
                                            {identity.priority}
                                        </span>
                                    )}
                                </div>
                                {siteCode && (
                                    <p className="text-sm text-sf-text flex items-center gap-1" data-testid="sample-header-site">
                                        <span className="text-sf-muted">{t('sampleDetail.siteLabel', 'Site:')}</span>
                                        <strong className="font-mono">{siteCode}</strong>
                                    </p>
                                )}
                                <p className="text-xs text-sf-muted font-mono">
                                    Canonical UUID: <span className="text-sf-text">{identity.id}</span>
                                    {identity.fieldId && identity.fieldId !== identity.labSampleCode && (
                                        <span className="ml-3">Field ID: <strong className="text-sf-text">{identity.fieldId}</strong></span>
                                    )}
                                </p>
                            </div>

                            {/* Prominent Action Bar (Top Right) */}
                            <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
                                {/* Primary Next Action Button */}
                                {nextAction?.action !== 'VIEW' && nextAction?.action !== 'VIEW_REPORT' && nextAction?.action !== 'AWAIT_AUDITOR' && (
                                    <button
                                        onClick={() => {
                                            if (nextAction.action === 'RECEIVE') navigate(`/reception?sampleId=${encodeURIComponent(sample.id)}`);
                                            else if (nextAction.action === 'ACCEPT_INTAKE') navigate(`/reception?sampleId=${encodeURIComponent(sample.id)}`);
                                            else if (nextAction.action === 'ASSIGN') {
                                                handleFocusAssignment();
                                            }
                                            else if (nextAction.action === 'REVIEW') {
                                                setActiveTab('review');
                                                navigate({ search: `?tab=review` });
                                            }
                                            else if (nextAction.action === 'APPROVE') handleApproveSample();
                                            else if (nextAction.action === 'RELEASE_REPORT') handleGenerateReport();
                                            else if (nextAction.action === 'PREPARATION') setActiveTab('work');
                                        }}
                                        className="px-4 py-2 rounded-xl text-xs font-bold bg-[var(--sf-primary)] hover:brightness-95 text-[var(--sf-on-primary)] flex items-center gap-2 shadow-sm transition-all animate-pulse"
                                    >
                                        <ArrowRight size={14} />
                                        {nextAction.label}
                                    </button>
                                )}

                                {/* Manage Analyses */}
                                {capabilities.canManageAnalyses?.allowed && (
                                    <button
                                        onClick={() => setIsAnalysisModalOpen(true)}
                                        className="px-3 py-2 rounded-xl text-xs font-semibold border border-sf-divider hover:bg-sf-hover text-sf-text flex items-center gap-1.5 transition-colors"
                                    >
                                        <Sliders size={14} className="text-sf-primary" />
                                        Manage analyses
                                    </button>
                                )}

                                {/* Print Label */}
                                <button
                                    onClick={() => setPrintTarget(sample || { id, labId: identity?.labSampleCode, originalId: identity?.fieldId, receptionDate: sample?.receptionDate || sample?.custodyHandoverAt || null, custodyHandoverAt: sample?.custodyHandoverAt || null, collectionDate: sample?.collectionDate || identity?.collectionDate || null, status: sample?.status })}
                                    className="px-3 py-2 rounded-xl text-xs font-semibold border border-sf-divider hover:bg-sf-hover text-sf-text flex items-center gap-1.5 transition-colors"
                                >
                                    <Printer size={14} className="text-sf-primary" />
                                    Print label
                                </button>

                                {/* Workflow Map */}
                                <button
                                    onClick={() => navigate(`/workflow-map?sampleId=${id}`)}
                                    className="px-3 py-2 rounded-xl text-xs font-semibold border border-sf-divider hover:bg-sf-hover text-sf-text flex items-center gap-1.5 transition-colors"
                                >
                                    <Map size={14} className="text-[var(--sf-earth)]" />
                                    Workflow map
                                </button>

                                {/* View Report vN shortcut */}
                                {currentReleasedReport && (
                                    <button
                                        onClick={() => handleViewReport(currentReleasedReport.id)}
                                        className="px-3 py-2 rounded-xl text-xs font-semibold bg-[var(--sf-success-bg)] text-[var(--sf-success)] border border-[var(--sf-success)]/30 hover:brightness-95 flex items-center gap-1.5 transition-colors"
                                    >
                                        <FileText size={14} />
                                        View report v{currentReleasedReport.version || 1}
                                    </button>
                                )}

                                {/* Open in Workbench Shortcut */}
                                <button
                                    onClick={() => navigate(`/workbench?sampleId=${sample?.id || id}`)}
                                    disabled={!hasAssignedWork}
                                    className={`px-3 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition-colors ${
                                        hasAssignedWork
                                            ? 'bg-[var(--sf-selected)] text-sf-primary border-sf-divider hover:bg-sf-hover'
                                            : 'bg-sf-inset text-sf-muted border-sf-divider opacity-60 cursor-not-allowed'
                                    }`}
                                    title={hasAssignedWork ? t("workbenchUi.openSampleTasks") : noAssignedWorkReason}
                                >
                                    <span>{t("workbenchUi.openWorkbench")}</span>
                                </button>

                                {/* Final Approve Sample Button */}
                                {isManager && identity.status !== 'APPROVED' && (() => {
                                    const isFinalApprovalAllowed = capabilities?.canFinalApprove ? capabilities.canFinalApprove.allowed : false;
                                    const blockReason = capabilities?.canFinalApprove?.reason || (capabilities?.canFinalApprove?.blockers && capabilities.canFinalApprove.blockers[0]) || '';
                                    return (
                                        <button
                                            onClick={handleApproveSample}
                                            data-testid="final-approve-sample-btn"
                                            disabled={!isFinalApprovalAllowed}
                                            title={!isFinalApprovalAllowed ? `Approval blocked: ${blockReason}` : 'Authorize final completion for this sample'}
                                            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors shadow-sm ${
                                                !isFinalApprovalAllowed
                                                    ? 'bg-gray-200 dark:bg-gray-800 text-gray-400 dark:text-gray-500 cursor-not-allowed border border-sf-divider opacity-70'
                                                    : 'bg-sf-primary hover:brightness-95 text-sf-on-primary'
                                            }`}
                                        >
                                            <ShieldCheck size={14} />
                                            Final approve sample
                                        </button>
                                    );
                                })()}

                                {/* More Actions Dropdown */}
                                <div className="relative" ref={moreActionsRef}>
                                    <button
                                        onClick={() => setMoreActionsOpen(!moreActionsOpen)}
                                        className="p-2 rounded-xl border border-sf-divider hover:bg-sf-hover text-sf-muted transition-colors"
                                        title="More actions"
                                    >
                                        <MoreHorizontal size={16} />
                                    </button>

                                    {moreActionsOpen && (
                                        <div className="absolute right-0 mt-2 w-56 bg-sf-surface rounded-xl shadow-xl border border-sf-divider py-1.5 z-50 animate-in fade-in slide-in-from-top-2">
                                            {capabilities.canArchive?.allowed && (
                                                <button
                                                    onClick={() => { setMoreActionsOpen(false); handleArchive(); }}
                                                    className="w-full text-left px-4 py-2 text-xs font-semibold text-sf-text hover:bg-sf-hover flex items-center gap-2"
                                                >
                                                    <Package size={14} /> Archive sample
                                                </button>
                                            )}
                                            {capabilities.canDispose?.allowed && (
                                                <button
                                                    onClick={() => { setMoreActionsOpen(false); handleDispose(); }}
                                                    className="w-full text-left px-4 py-2 text-xs font-semibold text-[var(--sf-danger)] hover:bg-[var(--sf-danger-bg)] flex items-center gap-2"
                                                >
                                                    <XCircle size={14} /> Dispose material
                                                </button>
                                            )}
                                            {hasPermission?.('MANAGE_PROJECTS') && !['DISPOSED', 'ARCHIVED', 'CANCELLED'].includes(identity.status) && (
                                                <button
                                                    data-testid="move-project"
                                                    onClick={() => { setMoreActionsOpen(false); openMoveProject(); }}
                                                    className="w-full text-left px-4 py-2 text-xs font-semibold text-sf-text hover:bg-sf-hover flex items-center gap-2"
                                                >
                                                    <FolderInput size={14} /> {t('sampleDetail.moveProject', 'Move to project')}
                                                </button>
                                            )}
                                            {identity.status === 'ACCEPTED' && isManager && (
                                                <button
                                                    data-testid="undo-intake"
                                                    onClick={() => { setMoreActionsOpen(false); setUndoIntakeModal({ isOpen: true, reason: '' }); }}
                                                    className="w-full text-left px-4 py-2 text-xs font-semibold text-[var(--sf-warning)] hover:bg-[var(--sf-warning-bg)] flex items-center gap-2"
                                                >
                                                    <RotateCcw size={14} /> {t('sampleDetail.undoIntake', 'Undo intake')}
                                                </button>
                                            )}
                                            {['APPROVED', 'ARCHIVED'].includes(identity.status) && isManager && (
                                                <button
                                                    onClick={() => { setMoreActionsOpen(false); setUndoApprovalModal({ isOpen: true, reason: '' }); }}
                                                    className="w-full text-left px-4 py-2 text-xs font-semibold text-[var(--sf-earth)] hover:bg-[var(--sf-earth-bg)] flex items-center gap-2"
                                                >
                                                    <RotateCcw size={14} /> Undo final approval
                                                </button>
                                            )}
                                            {capabilities.canAmend?.allowed && (
                                                <button
                                                    onClick={() => { setMoreActionsOpen(false); setAmendmentModal({ isOpen: true, type: 'CLERICAL', reason: '', impact: '' }); }}
                                                    className="w-full text-left px-4 py-2 text-xs font-semibold text-[var(--sf-blue)] hover:bg-[var(--sf-blue-bg)] flex items-center gap-2"
                                                >
                                                    <FileText size={14} /> Start report amendment
                                                </button>
                                            )}
                                            <button
                                                onClick={() => { setMoreActionsOpen(false); fetchWorkspaceData(); }}
                                                className="w-full text-left px-4 py-2 text-xs font-semibold text-sf-muted hover:bg-sf-hover flex items-center gap-2"
                                            >
                                                <RefreshCw size={14} /> Refresh projection
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Four Column Laboratory Record Metadata Grid */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-5 mt-4 border-t border-sf-divider">
                            <div>
                                <span className="text-[10px] uppercase font-bold text-sf-muted tracking-wider block mb-0.5">Project</span>
                                <strong className="text-xs text-sf-text font-semibold">{identity.project?.name || identity.projectCode || 'None'}</strong>
                            </div>
                            <div>
                                <span className="text-[10px] uppercase font-bold text-sf-muted tracking-wider block mb-0.5">Matrix</span>
                                <strong className="text-xs text-sf-text font-semibold">{identity.matrix}</strong>
                            </div>
                            <div>
                                <span className="text-[10px] uppercase font-bold text-sf-muted tracking-wider block mb-0.5">Received mass</span>
                                <strong className="text-xs text-sf-text font-semibold">{materialCustody.receivedMass ? `${materialCustody.receivedMass} g` : 'Not recorded'}</strong>
                            </div>
                            <div>
                                <span className="text-[10px] uppercase font-bold text-sf-muted tracking-wider block mb-0.5">Storage location</span>
                                <strong className="text-xs text-sf-text font-semibold">{materialCustody.storageLocation || 'Not recorded'}</strong>
                            </div>
                        </div>
                    </div>

                    {/* Operational Summary Sub-row */}
                    <div className="px-5 sm:px-6 py-3 bg-sf-inset border-t border-sf-divider flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="flex flex-wrap items-center gap-2 font-medium text-sf-muted">
                            <span className="font-semibold text-sf-text">{getStatusLabel(identity.status, t)}</span>
                            <span>·</span>
                            <span><strong>{counters.ordered}</strong> ordered analyses</span>
                            {counters.derived > 0 && (
                                <>
                                    <span>·</span>
                                    <span className="text-sf-muted"><strong>{counters.derived}</strong> derived fractions</span>
                                </>
                            )}
                            <span>·</span>
                            <span><strong>{counters.accepted}</strong> verified results</span>
                            {counters.submitted > 0 && (
                                <>
                                    <span>·</span>
                                    <span className="text-[var(--sf-primary)] font-bold"><strong>{counters.submitted}</strong> submitted for review</span>
                                </>
                            )}
                            {counters.blocked > 0 && (
                                <>
                                    <span>·</span>
                                    <span className="text-[var(--sf-warning)] font-bold">review blocked</span>
                                </>
                            )}
                        </div>
                        <div className="text-sf-muted">
                            {materialCustody.isDisposed ? (
                                <span className="text-[var(--sf-danger)] font-semibold">Material: disposed · no retained aliquot</span>
                            ) : (
                                <span>Material: {materialCustody.receivedMass ? `${materialCustody.receivedMass} g` : 'Not recorded'} · Location: <strong>{materialCustody.storageLocation || 'Not recorded'}</strong></span>
                            )}
                        </div>
                    </div>
                </header>

                <SampleHoldsPanel sampleId={id} refreshKey={workspace} onResolved={() => fetchWorkspaceData(true)} />

                {/* ─── 3. ORDER INTEGRITY WARNING (W001: Order Revision vs Tasks Mismatch) ─── */}
                {(workspace?.orderIntegrityWarning || workspace?.order?.warning) && (
                    <div className="p-4 sm:p-5 bg-[var(--sf-danger-bg)] border-l-4 border-l-[var(--sf-danger)] rounded-xl shadow-sm text-left">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="space-y-1">
                                <div className="flex items-center gap-2 font-bold text-[var(--sf-danger)]">
                                    <AlertTriangle size={18} className="text-[var(--sf-danger)] flex-shrink-0" />
                                    <span>Order & Analysis Discrepancy Detected</span>
                                </div>
                                <p className="text-xs text-sf-text leading-relaxed">
                                    {(workspace?.orderIntegrityWarning || workspace?.order?.warning)?.message}
                                </p>
                            </div>
                            {isManager && (
                                <button
                                    onClick={() => setIsAnalysisModalOpen(true)}
                                    className="px-3.5 py-1.5 bg-[var(--sf-danger)] hover:brightness-95 text-white rounded-lg text-xs font-bold shadow transition-colors flex-shrink-0"
                                >
                                    Reconcile analyses
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {/* ─── 3B. HISTORICAL EVIDENCE GAP ALERT (Finding S003) ─── */}
                {integrity.hasHistoricalGap && (
                    <div className="p-4 sm:p-5 bg-[var(--sf-warning-bg)] border-l-4 border-l-[var(--sf-warning)] rounded-xl shadow-sm text-left">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="space-y-1">
                                <div className="flex items-center gap-2 font-bold text-[var(--sf-warning)]">
                                    <AlertTriangle size={18} className="text-[var(--sf-warning)] flex-shrink-0" />
                                    Historical approval — evidence needs verification
                                </div>
                                <p className="text-xs text-sf-text leading-relaxed">
                                    {integrity.historicalGapCount} analysis record(s) are marked ACCEPTED without linked raw results, valid spectral scans, or an authorized waiver. Report release is blocked until records are verified.
                                </p>
                            </div>
                            <button
                                onClick={() => setActiveTab('work')}
                                className="px-3.5 py-1.5 bg-[var(--sf-warning)] hover:brightness-95 text-white rounded-lg text-xs font-bold shadow transition-colors flex-shrink-0"
                            >
                                Inspect work & evidence
                            </button>
                        </div>
                    </div>
                )}

                {/* ─── 4. OPERATIONAL NEXT ACTION BANNER ─── */}
                <div className="bg-[var(--sf-selected)] rounded-xl p-4 sm:p-5 border border-sf-divider border-l-4 border-l-sf-primary flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
                    <div className="space-y-0.5">
                        <span className="sf-kicker">Recommended Next Action</span>
                        <h3 className="font-bold text-sf-text text-base">
                            {integrity.hasHistoricalGap ? 'Resolve the historical evidence gap' : nextAction.simple
                                ? t('sampleDetail.simple.passLabel', { count: counters.unassigned }, 'Pass {count} analyses to the shared workbench') : nextAction.label}
                        </h3>
                        <p className="text-xs text-sf-muted">
                            {integrity.hasHistoricalGap ? 'Manager · Inspect recorded acceptance decisions and verify original physical records.' :
                             counters.submitted > 0 ? 'Manager · Inspect submitted evidence and QC before accepting.' :
                             identity.status === 'EXPECTED' ? 'Reception · Confirm physical specimen condition, label, and requested methods.' :
                             currentReleasedReport ? 'Report v' + (currentReleasedReport.version || 1) + ' is the released record. Subsequent changes require an amendment.' :
                             nextAction.action === 'AWAIT_AUDITOR' ? (nextAction.code === 'AUDITOR_SAID_NO' ? t('reportRelease.auditorSaidNo') : t('reportRelease.awaitingAuditor')) :
                             nextAction.simple ? t('sampleDetail.simple.passHint', 'Manager · Pass the work to the shared workbench. An analyst takes it, enters the results and sends them for your review. Drying and grinding are not recorded.') :
                             (nextAction.action === 'ASSIGN' || (counters.unassigned > 0 && isManager)) ? 'Manager · Assign unassigned analytical tasks to laboratory technicians for testing.' :
                             !hasAssignedWork ? noAssignedWorkReason :
                             'Technician · Record laboratory results and submit package for managerial review.'}
                        </p>
                    </div>
                    {(() => {
                        const isWorksheetFallback = !integrity.hasHistoricalGap && !(counters.submitted > 0) && identity.status !== 'EXPECTED' && identity.status !== 'RECEIVED' && !currentReleasedReport && !(counters.accepted >= counters.ordered && counters.ordered > 0) && !(nextAction.action === 'ASSIGN' || (counters.unassigned > 0 && isManager));
                        const canOpenWorksheet = isWorksheetFallback && hasAssignedWork && Boolean(hasPermission?.('ENTER_RESULTS'));
                        // Without results permission the fallback only shows the work section, which is always available.
                        const worksheetDisabled = isWorksheetFallback && !hasAssignedWork && Boolean(hasPermission?.('ENTER_RESULTS'));
                        return (
                    <button
                        onClick={() => {
                            if (integrity.hasHistoricalGap) setActiveTab('work');
                            else if (counters.submitted > 0) setActiveTab('review');
                            else if (identity.status === 'EXPECTED' || identity.status === 'RECEIVED') setActiveTab('request');
                            else if (currentReleasedReport) handleViewReport();
                            else if (counters.accepted >= counters.ordered && counters.ordered > 0) setActiveTab('reports');
                            else if (nextAction.simple) navigate('/shared-workbench');
                            else if (nextAction.action === 'ASSIGN' || (counters.unassigned > 0 && isManager)) handleFocusAssignment();
                            else if (canOpenWorksheet) navigate(`/workbench?sampleId=${encodeURIComponent(sample?.id || id)}`);
                            else focusWorkSection();
                        }}
                        disabled={worksheetDisabled}
                        title={worksheetDisabled ? noAssignedWorkReason : undefined}
                        className={`px-5 py-2.5 rounded-xl text-xs font-bold shadow-sm transition-all flex-shrink-0 ${
                            worksheetDisabled
                                ? 'bg-sf-inset text-sf-muted border border-sf-divider opacity-60 cursor-not-allowed'
                                : 'bg-sf-primary text-sf-on-primary hover:brightness-95'
                        }`}
                    >
                        {integrity.hasHistoricalGap ? 'Inspect evidence' :
                         counters.submitted > 0 ? 'Review submission' :
                         identity.status === 'EXPECTED' ? 'Review intake' :
                         currentReleasedReport ? 'View report' :
                         counters.accepted >= counters.ordered && counters.ordered > 0 ? 'Preview report' :
                         nextAction.simple ? t('sampleDetail.simple.openSharedWorkbench', 'Open the shared workbench') :
                         (nextAction.action === 'ASSIGN' || (counters.unassigned > 0 && isManager)) ? 'Assign to technician' :
                         canOpenWorksheet ? t('sampleDetail.openWorksheet', 'Open worksheet') : t('sampleDetail.viewWorkAndResults', 'View work & results')}
                    </button>
                        );
                    })()}
                </div>

                {/* ─── 5. FIVE TABS NAVIGATION ─── */}
                <nav ref={sectionTabsRef} tabIndex={-1} className="flex items-center gap-1 border-b border-sf-divider overflow-x-auto" aria-label="Sample sections">
                    <button
                        onClick={() => setActiveTab('work')}
                        className={`px-4 py-3 text-xs font-bold border-b-2 whitespace-nowrap transition-colors flex items-center gap-2 ${
                            activeTab === 'work' ? 'border-sf-primary text-sf-primary font-bold' : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                    >
                        <Layers size={15} />
                        Work & results
                        <span className="ml-1 px-2 py-0.5 rounded-full text-[10px] bg-sf-inset text-sf-muted border border-sf-divider">
                            {counters.ordered}
                        </span>
                    </button>

                    <button
                        onClick={() => setActiveTab('review')}
                        className={`px-4 py-3 text-xs font-bold border-b-2 whitespace-nowrap transition-colors flex items-center gap-2 ${
                            activeTab === 'review' ? 'border-sf-primary text-sf-primary font-bold' : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                    >
                        <ShieldCheck size={15} />
                        Review
                        {counters.submitted > 0 && (
                            <span className="ml-1 px-2 py-0.5 rounded-full text-[10px] bg-[var(--sf-blue-bg)] text-[var(--sf-blue)] font-bold border border-[var(--sf-blue)]/20">
                                {counters.submitted}
                            </span>
                        )}
                    </button>

                    <button
                        onClick={() => setActiveTab('request')}
                        className={`px-4 py-3 text-xs font-bold border-b-2 whitespace-nowrap transition-colors flex items-center gap-2 ${
                            activeTab === 'request' ? 'border-sf-primary text-sf-primary font-bold' : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                    >
                        <Package size={15} />
                        Sample & request
                    </button>

                    <button
                        onClick={() => setActiveTab('reports')}
                        className={`px-4 py-3 text-xs font-bold border-b-2 whitespace-nowrap transition-colors flex items-center gap-2 ${
                            activeTab === 'reports' ? 'border-sf-primary text-sf-primary font-bold' : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                    >
                        <FileText size={15} />
                        Reports
                        {workspace?.reports?.length > 0 && (
                            <span className="ml-1 px-2 py-0.5 rounded-full text-[10px] bg-[var(--sf-success-bg)] text-[var(--sf-success)] font-bold border border-[var(--sf-success)]/20">
                                {workspace.reports.length}
                            </span>
                        )}
                    </button>

                    <button
                        onClick={() => setActiveTab('history')}
                        className={`px-4 py-3 text-xs font-bold border-b-2 whitespace-nowrap transition-colors flex items-center gap-2 ${
                            activeTab === 'history' ? 'border-sf-primary text-sf-primary font-bold' : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                    >
                        <HistoryIcon size={15} />
                        History
                    </button>
                </nav>

                {/* ─── 6. TAB CONTENT PANELS ─── */}

                {activeTab === 'work' && (
                    <div className="space-y-6">
                        <SampleContainersPanel sampleId={sample?.id || id} sampleCode={sample?.labSampleCode || sample?.originalId}
                            attempts={workItems.flatMap(item => item.attempts || [])} />
                        {/* Preparation Gates Card */}
                        <div className="bg-sf-surface rounded-2xl p-5 border border-sf-divider shadow-sm">
                            <div className="flex items-center justify-between mb-3">
                                <h3 className="text-xs font-bold uppercase tracking-wider text-sf-muted">{t('sampleDetail.prepPrerequisites', 'Preparation Prerequisites')}</h3>
                                <button
                                    onClick={() => navigate(`/workbench?sampleId=${sample?.id || id}`)}
                                    disabled={!hasAssignedWork}
                                    title={hasAssignedWork ? undefined : noAssignedWorkReason}
                                    className={`text-xs font-semibold flex items-center gap-1 ${
                                        hasAssignedWork ? 'text-sf-emerald hover:underline' : 'text-sf-muted opacity-60 cursor-not-allowed'
                                    }`}
                                >
                                    <span>{t('sampleDetail.executeInWorkbench', 'Execute in Workbench →')}</span>
                                </button>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="p-4 rounded-xl bg-sf-canvas border border-sf-divider flex items-center justify-between">
                                    <div>
                                        <div className="font-bold text-sf-text text-sm">{t('dynamic.gate.DRYING.name', t('workflow.airDrying', 'Air Drying'))}</div>
                                        <div className="text-xs text-sf-muted mt-0.5">
                                            {workspace?.operationalGates?.drying?.receipt?.schemaVersion || 'operational-checklist-v1'} · {t('sampleDetail.constantWeight', 'Constant weight')}
                                        </div>
                                    </div>
                                    {workspace?.operationalGates?.drying?.notRecorded ? (
                                        <span data-gate-not-recorded="DRYING" className="px-2.5 py-1 rounded-full text-xs font-bold bg-sf-raised text-sf-muted border border-sf-divider">
                                            {t('sampleDetail.simple.notRecorded', 'Not recorded (simple version)')}
                                        </span>
                                    ) : <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                                        workspace?.operationalGates?.drying?.isDone || sample?.dryingStatus === 'DONE'
                                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                                            : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                                    }`}>
                                        {workspace?.operationalGates?.drying?.isDone || sample?.dryingStatus === 'DONE' ? t('status.COMPLETED', 'Completed') : t('status.PENDING', 'Pending')}
                                    </span>}
                                </div>

                                <div className="p-4 rounded-xl bg-sf-canvas border border-sf-divider flex items-center justify-between">
                                    <div>
                                        <div className="font-bold text-sf-text text-sm">{t('dynamic.gate.PREPARATION.name', t('workflow.samplePreparation', 'Sample Preparation'))}</div>
                                        <div className="text-xs text-sf-muted mt-0.5">
                                            {workspace?.operationalGates?.preparation?.receipt?.schemaVersion || 'operational-checklist-v1'} · {t('sampleDetail.homogenizedFraction', 'Homogenized fraction')}
                                        </div>
                                    </div>
                                    {(() => {
                                        const isPrepDone = workspace?.operationalGates?.preparation?.isDone || sample?.preparationStatus === 'DONE';
                                        const hasReceipt = !!workspace?.operationalGates?.preparation?.receipt?.receiptId;
                                        const isGap = isPrepDone && !hasReceipt;

                                        if (workspace?.operationalGates?.preparation?.notRecorded) {
                                            return (
                                                <span data-gate-not-recorded="PREPARATION" className="px-2.5 py-1 rounded-full text-xs font-bold bg-sf-raised text-sf-muted border border-sf-divider">
                                                    {t('sampleDetail.simple.notRecorded', 'Not recorded (simple version)')}
                                                </span>
                                            );
                                        }

                                        if (isGap) {
                                            return (
                                                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 flex items-center gap-1">
                                                    <AlertTriangle size={12} />
                                                    {t('sampleDetail.evidenceNeedsVerification', 'Evidence needs verification')}
                                                </span>
                                            );
                                        }

                                        return (
                                            <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                                                isPrepDone
                                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                                                    : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                                            }`}>
                                                {isPrepDone ? t('status.COMPLETED', 'Completed') : t('status.PENDING', 'Pending')}
                                            </span>
                                        );
                                    })()}
                                </div>
                            </div>
                        </div>

                        {/* Ordered Analyses Table */}
                        <div id="ordered-analyses-table" className="bg-sf-surface rounded-2xl shadow-sm border border-sf-divider overflow-hidden">
                            <div className="p-4 border-b border-sf-divider flex flex-wrap items-center justify-between gap-3">
                                <h3 className="font-bold text-sf-text text-sm flex items-center gap-2">
                                    <span>{t('workItemsTable.ordered', { count: counters.ordered ?? workItems.filter(w => !w.isGate && w.category !== 'Operational Gates').length })}</span>
                                    {counters.derived > 0 && (
                                        <span className="text-xs font-normal text-sf-muted">
                                            {t('workItemsTable.derivedFractions', { count: counters.derived })}
                                        </span>
                                    )}
                                    {activeMethodContext && (
                                        <span className="text-xs font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-900/40 px-2 py-0.5 rounded-full border border-blue-200 dark:border-blue-800">
                                            {t('workItemsTable.queueContext', { method: getAnalysisDisplayName(activeMethodContext) })}
                                        </span>
                                    )}
                                </h3>
                                <div className="text-xs text-sf-muted flex items-center gap-2">
                                    {counters.unassigned > 0 && (
                                        <span className="text-amber-600 font-semibold bg-amber-50 dark:bg-amber-900/30 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800">
                                            {t('workItemsTable.unassignedCount', { count: counters.unassigned })}
                                        </span>
                                    )}
                                    <span>{isTech ? t('workItemsTable.showingAll') : t('workItemsTable.allVisible')}</span>
                                </div>
                            </div>

                            <WorkItemsTable
                                workItems={workItems}
                                isGateOpen={workspace?.operationalGates?.allGatesPassed || (sample?.dryingStatus === 'DONE' && sample?.preparationStatus === 'DONE')}
                                onUpdateStatus={handleUpdateStatus}
                                onAssignmentSuccess={() => fetchWorkspaceData(true)}
                                onReview={handleReviewItem}
                                onReviewBulk={handleReviewBulk}
                                selectedWorkItemIds={selectedWorkItemIds}
                                onSelectionChange={setSelectedWorkItemIds}
                                methodContext={activeMethodContext}
                                sampleId={identity.id || id}
                            />
                        </div>

                        {/* Review Coverage & Counters Card */}
                        <div className="bg-sf-surface rounded-2xl p-5 border border-sf-divider shadow-sm">
                            <h3 className="text-xs font-bold uppercase tracking-wider text-sf-muted mb-3">Scientific Review Coverage</h3>
                            <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 text-center">
                                <div className="p-3 bg-sf-canvas rounded-xl">
                                    <div className="text-xl font-bold text-sf-text">{counters.ordered}</div>
                                    <div className="text-[11px] text-sf-muted uppercase font-semibold">Ordered</div>
                                </div>
                                <div className="p-3 bg-sf-canvas rounded-xl">
                                    <div className="text-xl font-bold text-blue-600">{counters.recorded}</div>
                                    <div className="text-[11px] text-sf-muted uppercase font-semibold">Recorded</div>
                                </div>
                                <div className="p-3 bg-sf-canvas rounded-xl">
                                    <div className="text-xl font-bold text-purple-600">{counters.submitted}</div>
                                    <div className="text-[11px] text-sf-muted uppercase font-semibold">Submitted</div>
                                </div>
                                <div className="p-3 bg-sf-canvas rounded-xl">
                                    <div className="text-xl font-bold text-emerald-600">{counters.accepted}</div>
                                    <div className="text-[11px] text-sf-muted uppercase font-semibold">Accepted</div>
                                </div>
                                <div className="p-3 bg-sf-canvas rounded-xl">
                                    <div className="text-xl font-bold text-gray-500">{counters.omitted}</div>
                                    <div className="text-[11px] text-sf-muted uppercase font-semibold">Omitted</div>
                                </div>
                                <div className="p-3 bg-sf-canvas rounded-xl">
                                    <div className="text-xl font-bold text-amber-600">{counters.blocked}</div>
                                    <div className="text-[11px] text-sf-muted uppercase font-semibold">Blocked</div>
                                </div>
                            </div>
                            <p className="text-xs text-sf-muted mt-3 text-center">
                                Only submitted evidence can be reviewed and accepted. Blanket approval without submitted evidence is prohibited.
                            </p>
                        </div>
                    </div>
                )}

                {/* TAB 2: REVIEW */}
                {activeTab === 'review' && (
                    <div className="space-y-6">
                        {counters.submitted === 0 ? (
                            <div className="bg-sf-surface rounded-2xl p-8 border border-sf-divider text-center space-y-4 shadow-sm">
                                <div className="w-12 h-12 rounded-full bg-sf-raised flex items-center justify-center mx-auto text-sf-muted">
                                    <ShieldCheck size={24} />
                                </div>
                                <div>
                                    <h3 className="font-bold text-sf-text text-base">No reviewable submission pending</h3>
                                    <p className="text-xs text-sf-muted max-w-md mx-auto mt-1">
                                        {integrity.hasHistoricalGap
                                            ? 'Accepted labels do not establish that testing or submission occurred. Investigate the original records.'
                                            : 'Recorded laboratory work must be frozen and submitted by an analyst before managerial review can proceed.'}
                                    </p>
                                </div>
                                <button
                                    onClick={() => setActiveTab('work')}
                                    className="px-4 py-2 bg-sf-canvas text-sf-emerald border border-sf-divider rounded-xl text-xs font-bold hover:bg-sf-raised transition-colors"
                                >
                                    View work & evidence
                                </button>
                            </div>
                        ) : (
                            <div className="bg-sf-surface rounded-2xl p-6 border border-sf-divider shadow-sm space-y-6">
                                <div className="flex flex-wrap justify-between items-center gap-3 border-b border-sf-divider pb-4">
                                    <div>
                                        <h3 className="text-base font-bold text-sf-text flex items-center gap-2">
                                            <ShieldCheck size={20} className="text-purple-600" />
                                            Review Submitted Package ({counters.submitted} item(s))
                                        </h3>
                                        <p className="text-xs text-gray-500 mt-0.5">
                                            Freeze snapshot • Inspect evidence, method revisions, and batch QC status
                                        </p>
                                    </div>
                                    <span className="px-3 py-1 bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-bold text-xs rounded-full">
                                        Awaiting review
                                    </span>
                                </div>

                                {/* Items awaiting review */}
                                <div className="space-y-3">
                                    {workItems.filter(w => w.status === 'SUBMITTED').map(item => (
                                        <div key={item.id} className="p-4 rounded-xl border border-sf-divider bg-sf-canvas space-y-3">
                                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                            <div className="space-y-1">
                                                <div className="flex items-center gap-2">
                                                    <span className="font-bold text-sf-text text-sm">{getAnalysisDisplayName(item.analysis, item.analysisName)}</span>
                                                    <span className="text-xs text-gray-400">({item.category || 'Analytical'})</span>
                                                </div>
                                                <div className="text-xs text-gray-500 flex flex-wrap gap-3">
                                                    <span>{t("workbenchUi.assignedLabel")} <strong>{item.assigneeName || item.assignedTo || t("workbenchUi.technician")}</strong></span>
                                                    <span>{t("workbenchUi.methodLabel")} <strong>{item.methodology?.name || t("workbenchUi.standard")}</strong></span>
                                                    <span>{t("workbenchUi.qcLabel")} <strong className={item.qcGateCode ? 'text-red-500' : 'text-emerald-500'}>{item.qcStatus === 'NOT_REQUIRED' ? t('qcRuns.notRequired') : item.qcStatus}</strong></span>
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-3">
                                                <div className="font-mono font-bold text-base text-sf-text">
                                                    {workItemEvidenceText(item, t)}
                                                </div>
                                                <button
                                                    onClick={() => setInspectedItem(item)}
                                                    className="px-3 py-1.5 bg-sf-surface border border-sf-divider rounded-lg text-xs font-bold hover:bg-sf-raised text-sf-text transition-colors"
                                                >
                                                    {t("qaSection.inspect")}
                                                </button>
                                                {isManager && (
                                                    <div className="flex items-center gap-1">
                                                        <button
                                                            onClick={() => handleReviewItem(item.id, 'ACCEPTED')}
                                                            disabled={!reportedChoices[item.id]?.ready || Boolean(item.qcGateCode && item.qcGateCode !== 'QC_ACKNOWLEDGEMENT_REQUIRED') || item.qcAcknowledgementRequired && !qcAcknowledgementReason.trim()}
                                                            className="p-1.5 bg-emerald-50 text-emerald-600 hover:bg-emerald-100 rounded-lg transition-colors"
                                                            title={t("workbenchUi.acceptItem")}
                                                        >
                                                            <Check size={16} />
                                                        </button>
                                                        <button
                                                            onClick={() => handleReviewItem(item.id, 'REANALYSIS_REQUIRED')}
                                                            className="p-1.5 bg-red-50 text-red-600 hover:bg-red-100 rounded-lg transition-colors"
                                                            title={t("workbenchUi.returnForCorrection")}
                                                        >
                                                            <X size={16} />
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                          </div>
                                          <ReportedValueReview itemId={item.id} itemVersion={item.version} itemStatus={item.status} token={token} t={t}
                                              canReview={Boolean(hasPermission?.('APPROVE_RESULTS'))}
                                              onChoice={choice => setReportedChoices(previous => ({ ...previous, [item.id]: choice }))} />
                                        </div>
                                    ))}
                                </div>

                                {isManager && <SimpleAdvice whenSimple sampleId={sample?.id || id} refreshKey={workItems.filter(item => item.status === 'SUBMITTED').length} />}

                                {/* Confirmation & Bulk Accept */}
                                {isManager && (
                                    <div className="pt-4 border-t border-sf-divider space-y-4">
                                        {(qcAcknowledgementRequested || workItems.some(item => item.status === 'SUBMITTED' && item.qcAcknowledgementRequired)) && (
                                            <label className="block text-xs text-sf-text space-y-2">
                                                <span className="font-bold">{t('qcGate.acknowledgementReason')}</span>
                                                <p className="text-sf-muted">{t('qcGate.acknowledgementHelp')}</p>
                                                <textarea rows={3} value={qcAcknowledgementReason} onChange={event => setQcAcknowledgementReason(event.target.value)}
                                                    className="w-full rounded-lg border border-sf-divider bg-sf-surface p-3" required />
                                            </label>
                                        )}
                                        <label className="flex items-start gap-3 cursor-pointer text-xs text-sf-muted">
                                            <input
                                                type="checkbox"
                                                checked={reviewChecked}
                                                onChange={(e) => setReviewChecked(e.target.checked)}
                                                className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                                            />
                                            <span>I have independently checked the submitted raw evidence, instrument qualifications, and QC batch results for these items.</span>
                                        </label>

                                        <div className="flex flex-wrap items-center justify-end gap-3">
                                            <button
                                                onClick={() => {
                                                    const subItems = workItems.filter(w => w.status === 'SUBMITTED');
                                                    handleReviewBulk(subItems.map(i => i.id), 'ACCEPTED');
                                                }}
                                                disabled={!reviewChecked || workItems.some(item => item.status === 'SUBMITTED' &&
                                                    (!reportedChoices[item.id]?.ready || item.qcGateCode && item.qcGateCode !== 'QC_ACKNOWLEDGEMENT_REQUIRED' || item.qcAcknowledgementRequired && !qcAcknowledgementReason.trim()))}
                                                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs font-bold shadow transition-colors"
                                            >
                                                Accept {counters.submitted} submitted result(s)
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                        {hasPermission?.('APPROVE_RESULTS') && <CrossCheckPanel sampleId={id} reviewVersion={workspace}
                            token={token} t={t} canReview />}
                        {hasPermission?.('APPROVE_RESULTS') && workItems.filter(item => item.status === 'ACCEPTED').map(item =>
                            <div key={item.id} className="bg-sf-surface rounded-xl p-4 border border-sf-divider">
                                <h3 className="font-bold text-sm">{getAnalysisDisplayName(item.analysis, item.analysisName)}</h3>
                                <ReportedValueReview itemId={item.id} itemVersion={item.version} itemStatus={item.status} token={token} t={t} canReview
                                    onSaved={() => fetchWorkspaceData(true)} />
                            </div>)}
                    </div>
                )}

                {/* TAB 3: SAMPLE & REQUEST */}
                {activeTab === 'request' && (
                    <div className="space-y-6">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                            {/* Request & Identity Card */}
                            <div className="bg-sf-surface rounded-2xl p-6 border border-sf-divider shadow-sm space-y-4">
                                <h3 className="font-bold text-sf-text text-base">Request & Laboratory Accession</h3>
                                <div className="space-y-3 text-xs">
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Accession Code</span>
                                        <span className="font-bold font-mono">{identity.labSampleCode}</span>
                                    </div>
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Field Sample ID</span>
                                        <span className="font-bold font-mono">{identity.fieldId}</span>
                                    </div>
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Date Received</span>
                                        <span className="font-semibold">{identity.dates?.receivedDateDisplay || 'Not yet received'}</span>
                                    </div>
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Owning Laboratory</span>
                                        <span className="font-semibold">{labName(identity.assignedLab) || '—'}</span>
                                    </div>
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Client / Submitter</span>
                                        <span className="font-semibold">{resolveClientSubmitter(workspace, sample)}</span>
                                    </div>
                                </div>

                                {capabilities.canManageAnalyses?.allowed && (
                                    <button
                                        onClick={() => setIsAnalysisModalOpen(true)}
                                        className="w-full py-2 bg-sf-canvas hover:bg-sf-raised text-sf-text rounded-xl text-xs font-bold border border-sf-divider transition-colors"
                                    >
                                        Change requested analyses (Revision {workspace?.order?.revisionNumber || 1})
                                    </button>
                                )}
                            </div>

                            {/* Physical Material & Custody */}
                            <div className="bg-sf-surface rounded-2xl p-6 border border-sf-divider shadow-sm space-y-4">
                                <div className="flex justify-between items-center">
                                    <h3 className="font-bold text-sf-text text-base">Physical Material & Custody</h3>
                                    <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                                        materialCustody.isDisposed ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'
                                    }`}>
                                        {materialCustody.isDisposed ? 'DISPOSED' : materialCustody.isArchived ? 'ARCHIVED' : 'ACTIVE'}
                                    </span>
                                </div>

                                <div className="space-y-3 text-xs">
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Available Mass</span>
                                        <span className="font-semibold">{materialCustody.receivedMass ? `${materialCustody.receivedMass} g` : 'Not recorded'}</span>
                                    </div>
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Storage Location</span>
                                        <span className="font-bold font-mono">{materialCustody.storageLocation || 'Not recorded'}</span>
                                    </div>
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Custody Carrier</span>
                                        <span className="font-semibold">{materialCustody.carrierName || 'Not recorded'}</span>
                                    </div>
                                    <div className="flex justify-between py-1.5 border-b border-sf-divider">
                                        <span className="text-sf-muted">Receiving Officer</span>
                                        <span className="font-semibold">{materialCustody.receivingOfficerName || 'Not recorded'}</span>
                                    </div>
                                </div>

                                {hasPermission('ARCHIVE_SAMPLE') && !materialCustody.isDisposed && (
                                    <button
                                        onClick={() => { setCustodyAction('MOVED'); setStorageModalOpen(true); }}
                                        className="w-full py-2 bg-sf-canvas text-sf-emerald border border-sf-divider hover:bg-sf-raised rounded-xl text-xs font-bold transition-colors"
                                    >
                                        {t('custody.recordMovement')}
                                    </button>
                                )}
                                <p className="text-xs">{t('custody.retainUntil')}: {materialCustody.retainUntil ? new Date(materialCustody.retainUntil).toLocaleDateString() : t('custody.notRecorded')}</p>
                                {materialCustody.acknowledgement && <p className="text-xs">{t(materialCustody.acknowledgement.authenticated ? 'custody.acknowledgement' : 'custody.legacy')}: {materialCustody.acknowledgement.by}</p>}
                                <details className="text-xs"><summary>{t('custody.history')}</summary><ul className="space-y-2 mt-2">
                                    {(materialCustody.events || []).map(event => <li key={event.id}>{t(`custody.types.${event.type}`)} · {event.by} · {new Date(event.at).toLocaleString()}{event.containerId && ` · ${event.containerId}`}</li>)}
                                </ul></details>
                            </div>
                        </div>

                        {/* Intake Condition Card */}
                        <IntakeRequestCard sample={sample || identity} />
                        <section className="bg-sf-surface rounded-2xl p-6 border border-sf-divider space-y-4">
                            <ProfileReferenceSummary profile={identity?.profileReference}/>
                            {(capabilities.canAmend?.allowed || capabilities.canEditProfileReference?.allowed) && <button ref={profileCorrectionTrigger} className="btn-secondary text-xs" onClick={()=>setProfileCorrectionOpen(true)}>{t('profileReference.correct')}</button>}
                            <p className="text-xs text-sf-muted">{t('profileReference.help')}</p>
                        </section>

                        {/* Expandable Field Metadata & Map */}
                        <div className="bg-sf-surface rounded-2xl p-6 border border-sf-divider shadow-sm space-y-4">
                            <div className="flex justify-between items-center">
                                <div>
                                    <h3 className="font-bold text-sf-text text-sm">{t('sampleDetail.fieldMetadataTitle')}</h3>
                                    <p className="text-xs text-sf-muted">{t('sampleDetail.fieldMetadataSubtitle')}</p>
                                </div>
                                <button
                                    onClick={() => setShowFieldMetadata(!showFieldMetadata)}
                                    className="px-3 py-1.5 rounded-lg text-xs font-bold border border-sf-divider hover:bg-sf-raised text-sf-text transition-colors"
                                >
                                    {showFieldMetadata ? t('sampleDetail.hideFieldMetadata') : t('sampleDetail.showFieldMetadata')}
                                </button>
                            </div>

                            {showFieldMetadata && (
                                <div className="space-y-4 pt-3 border-t border-sf-divider">
                                    <FieldMetadataCard
                                        sample={sample || identity}
                                        canEdit={['INTAKE_OFFICER', 'LAB_MANAGER', 'SUPER_ADMIN'].includes(userRole)}
                                        onUpdateMetadata={handleUpdateMetadata}
                                    />
                                    <div className="h-[250px] rounded-xl overflow-hidden border border-sf-divider">
                                        <FieldMap sample={sample || identity} />
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* TAB 4: REPORTS */}
                {activeTab === 'reports' && (
                    <div className="space-y-6">
                        <div className="bg-sf-surface rounded-2xl p-6 border border-sf-divider shadow-sm space-y-6">
                            <div className="flex flex-wrap justify-between items-center gap-3 border-b border-sf-divider pb-4">
                                <div>
                                    <h3 className="font-bold text-sf-text text-base">Analytical Report Releases</h3>
                                    <p className="text-xs text-gray-500 mt-0.5">Immutable certificate snapshots authorized by laboratory sign-off</p>
                                </div>
                                {currentReleasedReport ? (
                                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                                        Report v{currentReleasedReport.version || 1} Released
                                    </span>
                                ) : (
                                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-sf-raised text-sf-muted border border-sf-divider">
                                        DRAFT • Not Released
                                    </span>
                                )}
                            </div>

                            {/* Release Eligibility Check */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="p-4 bg-sf-canvas rounded-xl border border-sf-divider">
                                    <span className="block text-[11px] uppercase font-bold text-gray-400 mb-1">Coverage Status</span>
                                    <div className="font-bold text-sf-text text-sm">
                                        {counters.accepted} of {counters.ordered} required results reviewed & accepted
                                    </div>
                                </div>
                                <div className="p-4 bg-sf-canvas rounded-xl border border-sf-divider">
                                    <span className="block text-[11px] uppercase font-bold text-gray-400 mb-1">Release Integrity Check</span>
                                    <div className="font-bold text-sm">
                                        {integrity.hasHistoricalGap ? (
                                            <span className="text-amber-600 flex items-center gap-1.5">
                                                <AlertTriangle size={15} /> Blocked by historical evidence gap
                                            </span>
                                        ) : counters.submitted > 0 ? (
                                            <span className="text-purple-600 flex items-center gap-1.5">
                                                <Clock size={15} /> Blocked: {counters.submitted} review(s) pending
                                            </span>
                                        ) : ['AUDITOR_OK_REQUIRED', 'AUDITOR_SAID_NO'].includes(capabilities.canReleaseReport?.code) ? (
                                            <span className="text-amber-600 flex items-center gap-1.5" data-release-auditor={capabilities.canReleaseReport.code}>
                                                <Clock size={15} /> {capabilities.canReleaseReport.code === 'AUDITOR_SAID_NO' ? t('reportRelease.auditorSaidNo') : t('reportRelease.awaitingAuditor')}
                                            </span>
                                        ) : capabilities.canReleaseReport?.code === 'FINAL_APPROVAL_REQUIRED' ? (
                                            <span className="text-amber-600 flex items-center gap-1.5" data-release-final-approval="true">
                                                <Clock size={15} /> {t('reportRelease.awaitingFinalApproval')}
                                            </span>
                                        ) : counters.accepted > 0 && counters.accepted >= counters.ordered && capabilities.canReleaseReport?.allowed ? (
                                            <span className="text-emerald-600 flex items-center gap-1.5">
                                                <CheckCircle size={15} /> Ready for official release
                                            </span>
                                        ) : (
                                            <span className="text-sf-muted">Incomplete laboratory analysis</span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Release / View Actions */}
                            <div className="flex flex-wrap items-center justify-end gap-3 pt-4 border-t border-sf-divider">
                                {currentReleasedReport ? (
                                    <>
                                        <button
                                            onClick={() => handleViewReport(currentReleasedReport.id)}
                                            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow flex items-center gap-1.5 transition-colors"
                                        >
                                            <Eye size={14} /> View Report v{currentReleasedReport.version || 1}
                                        </button>
                                        {isManager && issuableAmendments.map(amendment => (
                                            <button
                                                key={amendment.id}
                                                type="button"
                                                data-testid={`issue-amended-report-${amendment.id}`}
                                                onClick={() => handleGenerateReport(amendment.id)}
                                                title={amendment.reason || undefined}
                                                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow transition-colors"
                                            >
                                                {t('reportRelease.issueAmended', { replaces: currentReleasedReport.version || 1, type: t('amendment.types.' + amendment.type) })}
                                            </button>
                                        ))}
                                        {isManager && (
                                            <button
                                                onClick={() => setAmendmentModal({ isOpen: true, type: 'CLERICAL', reason: '', impact: '' })}
                                                className="px-4 py-2 border border-sf-divider hover:bg-sf-raised text-sf-text rounded-xl text-xs font-bold transition-colors"
                                            >
                                                Start amendment
                                            </button>
                                        )}
                                    </>
                                ) : (
                                    <button
                                        onClick={() => handleGenerateReport()}
                                        disabled={!capabilities.canReleaseReport?.allowed}
                                        className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-xl text-xs font-bold shadow-md transition-all"
                                    >
                                        Authorize & release report
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* TAB 5: HISTORY */}
                {activeTab === 'history' && (
                    <div className="bg-sf-surface rounded-2xl p-6 border border-sf-divider shadow-sm space-y-4">
                        <h3 className="font-bold text-sf-text text-base">Traceable Event Audit Trail</h3>
                        <div className="divide-y divide-sf-divider text-xs">
                            {history && history.length > 0 ? (
                                history.map((event, idx) => (
                                    <div key={event.id || idx} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                        <div className="space-y-0.5">
                                            <div className="font-bold text-sf-text flex items-center gap-2">
                                                <span>{event.action || event.entity}</span>
                                                {event.action?.includes('BULK') && (
                                                    <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.2 rounded font-mono">
                                                        bulk verification required
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-gray-500">{event.details || 'Action completed'}</div>
                                            {event.entity === 'RESULT_CALCULATION' && <CalculationEvidence evidence={event.after} t={t} />}
                                        </div>
                                        <div className="text-gray-400 font-mono text-[11px] sm:text-right">
                                            <div>{event.performedBy || 'System'}</div>
                                            <div>{event.timestamp ? new Date(event.timestamp).toLocaleString() : '—'}</div>
                                        </div>
                                    </div>
                                ))
                            ) : (
                                <div className="py-8 text-center text-gray-400 italic">No events recorded in audit log.</div>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* ─── MODALS & UTILITIES ─── */}

            {/* Label Print Dialog */}
            <LabelPrintDialog
                isOpen={!!printTarget}
                onClose={() => setPrintTarget(null)}
                sample={printTarget}
            />

            {/* Analysis Update Modal */}
            <AnalysisUpdateModal
                sample={sample || identity}
                isOpen={isAnalysisModalOpen}
                onClose={() => setIsAnalysisModalOpen(false)}
                onUpdateSuccess={() => {
                    fetchWorkspaceData();
                    showInfo(t('common.success', 'Success'), 'Analysis requirements updated. Order revision committed.');
                }}
            />

            {/* Storage Movement Modal */}
            <StorageMovementModal
                sampleId={id}
                action={custodyAction}
                currentLocation={materialCustody.storageLocation}
                isOpen={storageModalOpen}
                onClose={closeStorageModal}
                onSuccess={() => {
                    fetchWorkspaceData(true);
                    showInfo(t('common.success', 'Success'), t('custody.saved'));
                }}
            />

            {/* Evidence Inspection Modal */}
            <EvidenceInspectionModal
                item={inspectedItem}
                sample={sample || identity}
                isOpen={!!inspectedItem}
                onClose={() => setInspectedItem(null)}
                onViewSpectra={handleOpenSpectra}
            />

            {/* Spectra Viewer Modal */}
            {selectedSpectraScan && (
                <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[130] flex items-center justify-center p-4">
                    <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden border border-sf-divider">
                        <div className="px-6 py-4 border-b border-sf-divider flex justify-between items-center">
                            <h3 className="font-bold text-sf-text">Linked Spectral Scan — {selectedSpectraScan.sampleId}</h3>
                            <button onClick={() => setSelectedSpectraScan(null)} className="p-1 hover:bg-sf-raised rounded text-sf-muted"><X size={20} /></button>
                        </div>
                        <div className="p-6 overflow-y-auto">
                            <SpectraViewer scan={selectedSpectraScan} />
                        </div>
                    </div>
                </div>
            )}

            {/* Report Viewer Modal */}
            {reportModal && <ReportViewer report={reportModal} onClose={() => setReportModal(null)} />}

            {/* Return for Correction Modal */}
            {returningSubmissionId && (
                <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-md p-6 border border-sf-divider">
                        <h3 className="text-lg font-bold text-sf-text mb-2">{t('repeatCommands.returnTitle')}</h3>
                        <p className="text-xs text-gray-500 mb-4">{t('repeatCommands.returnHelp')}</p>
                        <RepeatReasonFields reasonCode={returnReasonCode} note={returnReason}
                            onReasonChange={setReturnReasonCode} onNoteChange={setReturnReason} />
                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => setReturningSubmissionId(null)}
                                className="px-4 py-2 text-xs font-bold text-sf-muted hover:bg-sf-raised rounded-lg"
                            >
                                {t('common.cancel', 'Cancel')}
                            </button>
                            <button
                                onClick={async () => {
                                    if (!returnReasonCode || !returnReason.trim()) return;
                                    const reviewed = await handleReviewItem(returningSubmissionId, 'REANALYSIS_REQUIRED', returnReason.trim(), returnReasonCode);
                                    if (reviewed) setReturningSubmissionId(null);
                                }}
                                disabled={!returnReasonCode || !returnReason.trim()}
                                className="px-4 py-2 text-xs font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg disabled:opacity-50"
                            >
                                {t('repeatCommands.confirmReturn')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Reopening / Undo Approval Modal */}
            {undoApprovalModal.isOpen && (
                <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-md p-6 border border-sf-divider">
                        <h3 className="text-lg font-bold text-sf-text mb-2">Undo Final Approval</h3>
                        <p className="text-xs text-gray-500 mb-4">Reverting approval will return the sample to PROCESSING. To maintain defensible audit traceability, a mandatory reason is required.</p>
                        <textarea
                            value={undoApprovalModal.reason}
                            onChange={(e) => setUndoApprovalModal(prev => ({ ...prev, reason: e.target.value }))}
                            placeholder="Enter mandatory reason (e.g., Client requested re-analysis, QC verification issue)..."
                            className="w-full text-xs p-3 rounded-lg border border-sf-divider bg-sf-canvas text-sf-text outline-none resize-none h-24 mb-4 focus:border-sf-emerald"
                            autoFocus
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => setUndoApprovalModal({ isOpen: false, reason: '' })}
                                className="px-4 py-2 text-xs font-bold text-sf-muted hover:bg-sf-raised rounded-lg"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={async () => {
                                    const reason = undoApprovalModal.reason.trim();
                                    if (!reason) return;
                                    try {
                                        await axios.post(`/api/samples/${id}/undo-approve`, { reason });
                                        setUndoApprovalModal({ isOpen: false, reason: '' });
                                        showInfo(t('common.success', 'Success'), 'Approval Undone. Reverted to PROCESSING.');
                                        fetchWorkspaceData();
                                    } catch (err) {
                                        showInfo(t('common.error', 'Error'), err.response?.data?.error || err.message);
                                    }
                                }}
                                disabled={!undoApprovalModal.reason.trim()}
                                className="px-4 py-2 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg disabled:opacity-50"
                            >
                                Reopen Sample
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Move to Project Modal */}
            {moveProjectModal.isOpen && (
                <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-md p-6 border border-sf-divider" data-testid="move-project-dialog">
                        <h3 className="text-lg font-bold text-sf-text mb-2">{t('sampleDetail.moveProject', 'Move to project')}</h3>
                        <p className="text-xs text-sf-muted mb-4">
                            {t('sampleDetail.moveProjectHelp', 'Current project: {project}. The sample keeps its Lab ID, analyses and history; the change and its reason are recorded.',
                                { project: identity.projectCode || sample?.projectCode || t('sampleDetail.noProject', 'none') })}
                        </p>
                        <select
                            value={moveProjectModal.projectCode}
                            onChange={(e) => setMoveProjectModal(prev => ({ ...prev, projectCode: e.target.value }))}
                            className="w-full text-sm p-2.5 rounded-lg border border-sf-divider bg-sf-canvas text-sf-text mb-3"
                            aria-label={t('sampleDetail.moveProjectTarget', 'Project')}
                        >
                            <option value="">{t('sampleDetail.moveProjectChoose', 'Choose a project')}</option>
                            {moveProjectModal.projects
                                .filter(project => project.code !== (identity.projectCode || sample?.projectCode))
                                .map(project => (
                                    <option key={project.id || project.code} value={project.code}>
                                        {project.name && project.name !== project.code ? `${project.code} - ${project.name}` : project.code}
                                    </option>
                                ))}
                        </select>
                        <textarea
                            value={moveProjectModal.reason}
                            onChange={(e) => setMoveProjectModal(prev => ({ ...prev, reason: e.target.value }))}
                            placeholder={t('sampleDetail.moveProjectReason', 'Reason (required), e.g. walk-in sample that belongs to this project')}
                            className="w-full text-xs p-3 rounded-lg border border-sf-divider bg-sf-canvas text-sf-text outline-none resize-none h-20 mb-4 focus:border-sf-emerald"
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => setMoveProjectModal({ isOpen: false, projectCode: '', reason: '', projects: [] })}
                                className="px-4 py-2 text-xs font-bold text-sf-muted hover:bg-sf-raised rounded-lg"
                            >
                                {t('common.cancel', 'Cancel')}
                            </button>
                            <button
                                onClick={handleMoveProject}
                                disabled={!moveProjectModal.projectCode || !moveProjectModal.reason.trim()}
                                className="px-4 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50"
                            >
                                {t('sampleDetail.moveProjectConfirm', 'Move sample')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Undo Intake Modal */}
            {undoIntakeModal.isOpen && (
                <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-md p-6 border border-sf-divider" data-testid="undo-intake-dialog">
                        <h3 className="text-lg font-bold text-sf-text mb-2">{t('sampleDetail.undoIntake', 'Undo intake')}</h3>
                        <p className="text-xs text-sf-muted mb-4">{t('sampleHolds.undoConfirmation')}</p>
                        <textarea
                            value={undoIntakeModal.reason}
                            onChange={(e) => setUndoIntakeModal(prev => ({ ...prev, reason: e.target.value }))}
                            placeholder={t('sampleDetail.undoIntakeReason', 'Reason (required), e.g. sample accepted by mistake')}
                            className="w-full text-xs p-3 rounded-lg border border-sf-divider bg-sf-canvas text-sf-text outline-none resize-none h-24 mb-4 focus:border-sf-emerald"
                            autoFocus
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => setUndoIntakeModal({ isOpen: false, reason: '' })}
                                className="px-4 py-2 text-xs font-bold text-sf-muted hover:bg-sf-raised rounded-lg"
                            >
                                {t('common.cancel', 'Cancel')}
                            </button>
                            <button
                                onClick={handleUndoIntake}
                                disabled={!undoIntakeModal.reason.trim()}
                                className="px-4 py-2 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-lg disabled:opacity-50"
                            >
                                {t('sampleDetail.undoIntake', 'Undo intake')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Amendment Modal */}
            {profileCorrectionOpen && <ProfileCorrectionDialog sampleId={id} profile={identity?.profileReference} released={!capabilities.canEditProfileReference?.allowed} onClose={closeProfileCorrection} onSaved={()=>{setProfileCorrectionOpen(false); fetchWorkspaceData();}}/>}
            {amendmentModal.isOpen && <AmendmentDialog sampleId={id} sampleStatus={sample.status} orderedAnalyses={sample.requiredAnalyses} workItems={workItems} initialType={amendmentModal.type} onClose={()=>setAmendmentModal(previous=>({...previous,isOpen:false}))} onChanged={fetchWorkspaceData}/> }

            {/* General Confirm Modal */}
            {confirmModal.isOpen && (
                <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-md p-6 border border-sf-divider">
                        <h3 className="text-lg font-bold text-sf-text mb-2">{confirmModal.title}</h3>
                        <p className="text-xs text-sf-muted mb-6 whitespace-pre-wrap">{confirmModal.message}</p>
                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => setConfirmModal({ ...confirmModal, isOpen: false })}
                                className="px-4 py-2 text-xs font-bold text-sf-muted hover:bg-sf-raised rounded-lg"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={confirmModal.onConfirm}
                                className="px-4 py-2 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg shadow"
                            >
                                Confirm
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Info / Alert Modal */}
            {infoModal.isOpen && (
                <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-md p-6 border border-sf-divider">
                        <div className="flex items-center gap-2 mb-2">
                            {infoModal.type === 'error' ? (
                                <AlertCircle size={20} className="text-red-500" />
                            ) : (
                                <CheckCircle size={20} className="text-emerald-500" />
                            )}
                            <h3 className="text-lg font-bold text-sf-text">{infoModal.title}</h3>
                        </div>
                        <p className="text-xs text-sf-muted mb-6 whitespace-pre-wrap">{infoModal.message}</p>
                        <div className="flex justify-end">
                            <button
                                onClick={() => setInfoModal({ ...infoModal, isOpen: false })}
                                className="px-5 py-2 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg shadow"
                            >
                                OK
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default SampleDetail;
