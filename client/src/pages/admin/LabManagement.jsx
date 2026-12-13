import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams, Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
    Beaker, Plus, Search, ChevronRight, ChevronLeft, ArrowLeft, Users, FolderOpen,
    Settings, History, Shield, CheckCircle2, AlertTriangle, Clock,
    Power, KeyRound, Globe, MapPin, Mail, Phone, BarChart3, HelpCircle,
    FileText, ExternalLink, RefreshCw, X, PlayCircle, PauseCircle, Archive,
    Sliders, Monitor, Package, Award, AlertCircle, Copy
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useDialog } from '../../context/DialogContext';

import InviteStaffModal from '../../components/staff/InviteStaffModal';
import AccessReviewModal from '../../components/staff/AccessReviewModal';
import RecoveryLinkModal from '../../components/staff/RecoveryLinkModal';
import SuspendUserModal from '../../components/staff/SuspendUserModal';
import LabLifecycleModal from '../../components/lab/LabLifecycleModal';
import LabPolicies from '../../components/lab/LabPolicies';
import { ThemeGallery } from '../../components/appearance/ThemeGallery';
import useLabNames from '../../hooks/useLabNames';

// IANA Timezone helper
const getIanaTimezones = () => {
    try {
        if (typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function') {
            return Intl.supportedValuesOf('timeZone');
        }
    } catch { }
    return [
        'America/Guatemala', 'America/Costa_Rica', 'America/Tegucigalpa', 'America/Panama',
        'America/Bogota', 'America/Lima', 'America/Mexico_City', 'America/New_York',
        'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/Paris',
        'Europe/London', 'Europe/Rome', 'Europe/Berlin', 'Africa/Nairobi',
        'Africa/Lusaka', 'Africa/Accra', 'Africa/Johannesburg', 'Asia/Tokyo', 'UTC'
    ];
};

export default function LabManagement() {
    const labName = useLabNames();
    const { user, hasPermission } = useAuth();
    const canCreateLab = hasPermission('CREATE_LAB');
    const { t, language } = useLanguage();
    const { showDialog } = useDialog();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();

    // Routing State
    const queryLabId = searchParams.get('labId');
    const queryTab = searchParams.get('tab') || 'overview';

    // Global Labs List State (for multi-lab directory)
    const [labs, setLabs] = useState([]);
    const [loadingLabs, setLoadingLabs] = useState(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('all');

    // Selected Lab Workspace State
    const selectedLabId = queryLabId || (user?.role === 'LAB_MANAGER' ? user.labId : null);
    const activeTab = queryTab;
    const [workspace, setWorkspace] = useState(null);
    const [loadingWorkspace, setLoadingWorkspace] = useState(() => !!(queryLabId || (user?.role === 'LAB_MANAGER' ? user?.labId : null)));
    const [workspaceError, setWorkspaceError] = useState(null);
    const latestWorkspaceReqId = useRef(0);

    // Modals
    const [showOnboardModal, setShowOnboardModal] = useState(false);
    const [showInviteModal, setShowInviteModal] = useState(false);
    const [showAccessReviewModal, setShowAccessReviewModal] = useState(false);
    const [showRecoveryModal, setShowRecoveryModal] = useState(false);
    const [showSuspendModal, setShowSuspendModal] = useState(false);
    const [showLifecycleModal, setShowLifecycleModal] = useState(false);
    const [lifecycleTargetState, setLifecycleTargetState] = useState(null);
    const [targetUser, setTargetUser] = useState(null);
    const [showHelpModal, setShowHelpModal] = useState(false);

    // Pending Invitations state
    const [reissuedModalData, setReissuedModalData] = useState(null);
    const [reissuedCopied, setReissuedCopied] = useState(false);
    const [reissuingInviteId, setReissuingInviteId] = useState(null);
    const [revokingInviteId, setRevokingInviteId] = useState(null);

    // People & Projects tab search/filter/paging in workspace
    const [staffSearch, setStaffSearchState] = useState(() => searchParams.get('staffSearch') || '');
    const [staffStatusFilter, setStaffStatusFilterState] = useState(() => searchParams.get('staffStatus') || 'all');
    const [staffPage, setStaffPageState] = useState(() => Math.max(1, parseInt(searchParams.get('staffPage') || '1', 10)));
    const [projectPage, setProjectPageState] = useState(() => Math.max(1, parseInt(searchParams.get('projectPage') || '1', 10)));

    // Lab Settings form state
    const [settingsForm, setSettingsForm] = useState({
        name: '', city: '', address: '', phone: '', email: '', website: '', capacity: '', timezone: '', notes: '', decimalSeparator: '', thousandsSeparator: ''
    });
    const [initialSettings, setInitialSettings] = useState(null);
    const [policyReason, setPolicyReason] = useState('');
    const numberFormatChanged = !!initialSettings && ['decimalSeparator', 'thousandsSeparator'].some(key => settingsForm[key] !== initialSettings[key]);
    const [savingSettings, setSavingSettings] = useState(false);
    const [settingsMsg, setSettingsMsg] = useState(null);

    // Onboard Lab form state (clean - no auto-generated passwords)
    const [onboardForm, setOnboardForm] = useState({
        id: '', code: '', name: '', country: '', city: '', timezone: 'America/Guatemala',
        address: '', phone: '', email: '', capacity: '', notes: ''
    });
    const [submittingOnboard, setSubmittingOnboard] = useState(false);

    // Load Labs Directory
    const fetchLabs = useCallback(async (options = {}) => {
        setLoadingLabs(true);
        try {
            const res = await axios.get('/api/labs');
            setLabs(res.data);
            return true;
        } catch (err) {
            console.error('Failed to load labs:', err);
            if (options.throwOnError) throw err;
            return false;
        } finally {
            setLoadingLabs(false);
        }
    }, []);

    // Load Workspace for selected lab with query-aware server-side filtering and paging
    const fetchWorkspace = useCallback(async (id, overrideParams = {}, options = {}) => {
        if (!id) return false;
        const reqId = ++latestWorkspaceReqId.current;
        setLoadingWorkspace(true);
        setWorkspaceError(null);
        try {
            const queryParams = {
                staffPage: overrideParams.staffPage ?? staffPage,
                staffLimit: 50,
                staffSearch: (overrideParams.staffSearch !== undefined ? overrideParams.staffSearch : staffSearch).trim(),
                staffStatus: (overrideParams.staffStatus !== undefined ? overrideParams.staffStatus : staffStatusFilter),
                projectPage: overrideParams.projectPage ?? projectPage,
                projectLimit: 20
            };
            const res = await axios.get(`/api/labs/${encodeURIComponent(id)}/workspace`, {
                params: queryParams
            });
            if (latestWorkspaceReqId.current !== reqId) return true;
            setWorkspace(res.data);
            if (res.data?.lab) {
                const labCap = (res.data.lab.capacity !== null && res.data.lab.capacity !== undefined)
                    ? String(res.data.lab.capacity)
                    : '';
                const formInit = {
                    name: res.data.lab.name || '',
                    city: res.data.lab.city || '',
                    address: res.data.lab.address || '',
                    phone: res.data.lab.phone || '',
                    email: res.data.lab.email || '',
                    website: res.data.lab.website || '',
                    capacity: labCap,
                    timezone: res.data.lab.timezone || '',
                    notes: res.data.lab.notes || '',
                    decimalSeparator: res.data.lab.numberFormat?.decimal || '',
                    thousandsSeparator: res.data.lab.numberFormat?.thousands ?? ''
                };
                setSettingsForm(formInit);
                setInitialSettings(formInit);
                setPolicyReason('');
            }
            return true;
        } catch (err) {
            if (latestWorkspaceReqId.current !== reqId) return false;
            console.error('Failed to load workspace:', err);
            const status = err.response?.status;
            const msg = err.response?.data?.message || err.response?.data?.error || err.message;
            setWorkspaceError({ status, message: msg || t('labManagement.errors.loadError') });
            if (options.throwOnError) throw err;
            return false;
        } finally {
            if (latestWorkspaceReqId.current === reqId) {
                setLoadingWorkspace(false);
            }
        }
    }, [staffPage, staffSearch, staffStatusFilter, projectPage]);

    useEffect(() => {
        fetchLabs();
    }, [fetchLabs]);

    const initialWorkspaceFetched = useRef(false);

    // Debounced workspace fetch on lab or search/filter/paging change
    useEffect(() => {
        if (!selectedLabId) return;
        const delay = initialWorkspaceFetched.current ? 150 : 0;
        initialWorkspaceFetched.current = true;
        const timer = setTimeout(() => {
            fetchWorkspace(selectedLabId, {
                staffPage,
                staffSearch,
                staffStatus: staffStatusFilter,
                projectPage
            });
        }, delay);
        return () => clearTimeout(timer);
    }, [selectedLabId, staffPage, staffSearch, staffStatusFilter, projectPage, fetchWorkspace]);

    // Handle tab change
    const setTab = (newTab) => {
        const params = new URLSearchParams(searchParams);
        params.set('tab', newTab);
        if (selectedLabId) params.set('labId', selectedLabId);
        setSearchParams(params);
    };

    // Filter and paging setters that keep URL params in sync
    const setStaffPage = (valOrFn) => {
        setStaffPageState(prev => {
            const next = typeof valOrFn === 'function' ? valOrFn(prev) : valOrFn;
            const p = Math.max(1, next);
            const params = new URLSearchParams(searchParams);
            params.set('staffPage', String(p));
            if (selectedLabId) params.set('labId', selectedLabId);
            setSearchParams(params, { replace: true });
            return p;
        });
    };

    const setProjectPage = (valOrFn) => {
        setProjectPageState(prev => {
            const next = typeof valOrFn === 'function' ? valOrFn(prev) : valOrFn;
            const p = Math.max(1, next);
            const params = new URLSearchParams(searchParams);
            params.set('projectPage', String(p));
            if (selectedLabId) params.set('labId', selectedLabId);
            setSearchParams(params, { replace: true });
            return p;
        });
    };

    const setStaffSearch = (term) => {
        setStaffSearchState(term);
        setStaffPageState(1);
        const params = new URLSearchParams(searchParams);
        if (term && term.trim()) {
            params.set('staffSearch', term);
        } else {
            params.delete('staffSearch');
        }
        params.set('staffPage', '1');
        if (selectedLabId) params.set('labId', selectedLabId);
        setSearchParams(params, { replace: true });
    };

    const setStaffStatusFilter = (status) => {
        setStaffStatusFilterState(status);
        setStaffPageState(1);
        const params = new URLSearchParams(searchParams);
        if (status && status !== 'all') {
            params.set('staffStatus', status);
        } else {
            params.delete('staffStatus');
        }
        params.set('staffPage', '1');
        if (selectedLabId) params.set('labId', selectedLabId);
        setSearchParams(params, { replace: true });
    };

    // Handle selecting a lab from directory
    const selectLab = (labId) => {
        setStaffPageState(1);
        setProjectPageState(1);
        setStaffSearchState('');
        setStaffStatusFilterState('all');
        const params = new URLSearchParams();
        params.set('labId', labId);
        params.set('tab', 'overview');
        setSearchParams(params);
    };

    // Return to all labs
    const backToDirectory = () => {
        setStaffPageState(1);
        setProjectPageState(1);
        setStaffSearchState('');
        setStaffStatusFilterState('all');
        const params = new URLSearchParams();
        setSearchParams(params);
        setWorkspace(null);
    };

    // Save Lab Settings Profile
    const handleSaveSettings = async (e) => {
        e.preventDefault();
        setSavingSettings(true);
        setSettingsMsg(null);
        try {
            const patch = {};
            const keys = ['name', 'city', 'address', 'phone', 'email', 'website', 'capacity', 'timezone', 'notes', 'decimalSeparator', 'thousandsSeparator'];
            for (const key of keys) {
                if (!initialSettings || settingsForm[key] !== initialSettings[key]) {
                    if (key === 'capacity') {
                        const trimmed = typeof settingsForm.capacity === 'string' ? settingsForm.capacity.trim() : settingsForm.capacity;
                        patch.capacity = trimmed === '' ? null : trimmed;
                    } else if (key === 'timezone') {
                        const trimmed = typeof settingsForm.timezone === 'string' ? settingsForm.timezone.trim() : settingsForm.timezone;
                        patch.timezone = trimmed === '' ? null : trimmed;
                    } else if (key === 'thousandsSeparator') {
                        patch.thousandsSeparator = settingsForm.thousandsSeparator === '' ? null : settingsForm.thousandsSeparator;
                    } else {
                        patch[key] = settingsForm[key];
                    }
                }
            }

            if (Object.keys(patch).length === 0) {
                setSettingsMsg({ type: 'success', text: t('labManagement.settings.noChanges', 'No changes to save.') });
                setSavingSettings(false);
                return;
            }

            if (!settingsForm.decimalSeparator || settingsForm.decimalSeparator === settingsForm.thousandsSeparator) {
                setSettingsMsg({ type: 'error', text: t('numbers.policyInvalid', 'Laboratory number format is unavailable or invalid.') });
                return;
            }

            if (Object.hasOwn(patch, 'decimalSeparator') || Object.hasOwn(patch, 'thousandsSeparator')) {
                if (!policyReason.trim()) { setSettingsMsg({ type: 'error', text: t('policies.errors.POLICY_REASON_REQUIRED') }); return; }
                patch.reason = policyReason;
                patch.expectedVersion = workspace.lab.policyVersion;
            }
            await axios.patch(`/api/labs/${selectedLabId}/profile`, patch);

            try {
                await Promise.all([
                    fetchWorkspace(selectedLabId, {}, { throwOnError: true }),
                    fetchLabs({ throwOnError: true })
                ]);
                setSettingsMsg({ type: 'success', text: t('labManagement.settings.saveSuccess', 'Laboratory profile updated successfully.') });
            } catch (refreshErr) {
                console.warn('Profile saved but failed to refresh workspace:', refreshErr);
                setSettingsMsg({
                    type: 'success',
                    text: t('labManagement.settings.savedRefreshFailed', 'Laboratory profile updated successfully. Please refresh the page to reload the latest summary.')
                });
            }
        } catch (err) {
            console.error('Failed to save settings:', err);
            const msg = err.response?.data?.message || err.response?.data?.error || err.message;
            setSettingsMsg({ type: 'error', text: msg || t('labManagement.settings.saveFailed', 'Failed to update laboratory profile.') });
        } finally {
            setSavingSettings(false);
        }
    };

    // Reissue staff invitation
    const handleReissueInvite = async (inv) => {
        setReissuingInviteId(inv.id);
        try {
            const res = await axios.post(`/api/staff/invitations/${encodeURIComponent(inv.id)}/reissue`);
            setReissuedModalData(res.data);
            fetchWorkspace(selectedLabId);
        } catch (err) {
            console.error('Failed to reissue invitation:', err);
            const msg = err.response?.data?.message || err.response?.data?.error || err.message;
            showDialog({ title: t('labManagement.invitations.reissue.failed', 'Reissue Failed'), message: msg, type: 'error' });
        } finally {
            setReissuingInviteId(null);
        }
    };

    // Revoke staff invitation
    const handleRevokeInvite = async (inv) => {
        const confirmMsg = t('labManagement.invitations.revoke.confirm', 'Revoke invitation for {{email}}? The activation link will immediately become invalid.').replace('{{email}}', inv.email);
        if (!window.confirm(confirmMsg)) {
            return;
        }
        setRevokingInviteId(inv.id);
        try {
            await axios.post(`/api/staff/invitations/${encodeURIComponent(inv.id)}/revoke`);
            showDialog({
                title: t('labManagement.invitations.revoke.successTitle', 'Invitation Revoked'),
                message: t('labManagement.invitations.revoke.successMessage', 'Invitation for {{email}} has been revoked.').replace('{{email}}', inv.email),
                type: 'success'
            });
            fetchWorkspace(selectedLabId);
        } catch (err) {
            console.error('Failed to revoke invitation:', err);
            const msg = err.response?.data?.message || err.response?.data?.error || err.message;
            showDialog({ title: t('labManagement.invitations.revoke.failed', 'Revoke Failed'), message: msg, type: 'error' });
        } finally {
            setRevokingInviteId(null);
        }
    };

    const copyReissuedUrl = () => {
        if (!reissuedModalData) return;
        const url = reissuedModalData.activationUrl || `${window.location.origin}/activate?token=${reissuedModalData.token}`;
        const markCopied = () => {
            setReissuedCopied(true);
            setTimeout(() => setReissuedCopied(false), 2500);
        };
        if (navigator?.clipboard?.writeText) {
            navigator.clipboard.writeText(url)
                .then(markCopied)
                .catch(() => {
                    try {
                        const textArea = document.createElement('textarea');
                        textArea.value = url;
                        textArea.style.position = 'fixed';
                        textArea.style.left = '-999999px';
                        textArea.style.top = '-999999px';
                        document.body.appendChild(textArea);
                        textArea.focus();
                        textArea.select();
                        document.execCommand('copy');
                        textArea.remove();
                        markCopied();
                    } catch (_) {
                        markCopied();
                    }
                });
        } else {
            try {
                const textArea = document.createElement('textarea');
                textArea.value = url;
                textArea.style.position = 'fixed';
                textArea.style.left = '-999999px';
                textArea.style.top = '-999999px';
                document.body.appendChild(textArea);
                textArea.focus();
                textArea.select();
                document.execCommand('copy');
                textArea.remove();
                markCopied();
            } catch (_) {
                markCopied();
            }
        }
    };

    // Submit Onboard Lab
    const handleOnboardSubmit = async (e) => {
        e.preventDefault();
        setSubmittingOnboard(true);
        try {
            await axios.post('/api/labs', onboardForm);
            setShowOnboardModal(false);
            fetchLabs();
            selectLab(onboardForm.id);
        } catch (err) {
            console.error('Failed to onboard lab:', err);
            const msg = err.response?.data?.message || err.response?.data?.error || err.message;
            showDialog({ title: t('adminDetails.onboardingFailed'), message: msg || t('adminDetails.createLabFailed'), type: 'error' });
        } finally {
            setSubmittingOnboard(false);
        }
    };

    // Local time formatting helper
    const getLocalTime = (tz) => {
        if (!tz) return null;
        try {
            return new Intl.DateTimeFormat(language || 'en', {
                timeZone: tz,
                hour: '2-digit',
                minute: '2-digit',
                timeZoneName: 'short'
            }).format(new Date());
        } catch {
            return '';
        }
    };

    // Role display config
    const getRoleBadge = (roleKey) => {
        switch (roleKey) {
            case 'LAB_MANAGER': return { label: t('roles.labManager', 'Lab Manager'), color: 'bg-violet-100 text-violet-800 dark:bg-violet-950/50 dark:text-violet-300' };
            case 'SAMPLE_RECEPTION': return { label: t('roles.sampleReception', 'Intake Officer'), color: 'bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300' };
            case 'LAB_TECHNICIAN': return { label: t('roles.labTechnician', 'Technician'), color: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300' };
            case 'AUDIT_USER': return { label: t('roles.auditUser', 'Quality & Audit'), color: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300' };
            case 'SUPER_ADMIN': return { label: t('roles.superAdmin', 'Super Admin'), color: 'bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300' };
            case 'MASTER_USER': return { label: t('roles.masterUser', 'National Lead'), color: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300' };
            default: return { label: roleKey?.replace(/_/g, ' ') || t('roles.staff', 'Staff'), color: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300' };
        }
    };

    // Filter labs in directory
    const filteredLabs = useMemo(() => {
        return labs.filter(l => {
            const matchesSearch = !searchQuery.trim() ||
                l.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
                l.code?.toLowerCase().includes(searchQuery.toLowerCase()) ||
                l.country?.toLowerCase().includes(searchQuery.toLowerCase()) ||
                l.id?.toLowerCase().includes(searchQuery.toLowerCase());
            const matchesStatus = statusFilter === 'all' ||
                (statusFilter === 'ACTIVE' && l.isActive !== false) ||
                (statusFilter === 'PAUSED' && l.isActive === false);
            return matchesSearch && matchesStatus;
        });
    }, [labs, searchQuery, statusFilter]);

    // Staff in People tab (server-filtered and bounded)
    const staffList = workspace?.staff || [];

    // ══════════════════════════════════════════════════════════════
    // VIEW 1: LABORATORIES DIRECTORY (Table / Cards for Super Admin & National Lead)
    // ══════════════════════════════════════════════════════════════
    if (!selectedLabId) {
        const totalLabsCount = labs.length;
        const activeLabsCount = labs.filter(l => l.isActive !== false).length;
        const totalStaffCount = labs.reduce((acc, l) => acc + (l.staffCount || 0), 0);
        const totalSamplesCount = labs.reduce((acc, l) => acc + (l.sampleCount || 0), 0);

        return (
            <div className="space-y-6 animate-in fade-in duration-200">
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                        <div className="text-[10px] font-black uppercase tracking-widest text-sf-primary">
                            {t('labDirectory.governance')}
                        </div>
                        <h1 className="text-2xl sm:text-3xl font-black text-sf-text tracking-tight flex items-center gap-3">
                            <Beaker className="text-sf-primary" size={28} />
                            {t('labManagement.laboratories', 'Laboratories')}
                        </h1>
                        <p className="text-xs sm:text-sm text-sf-muted mt-1">
                            {t('labDirectory.description')}
                        </p>
                    </div>

                    {canCreateLab && (
                        <button
                            onClick={() => setShowOnboardModal(true)}
                            className="px-5 py-2.5 bg-sf-primary text-white rounded-xl font-bold text-xs hover:bg-sf-primary/90 transition shadow-md shadow-sf-primary/20 flex items-center gap-2 self-start sm:self-auto"
                        >
                            <Plus size={16} />
                            {t('labDirectory.onboard')}
                        </button>
                    )}
                </div>

                {/* Stat Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
                    <div className="p-4 rounded-xl bg-sf-surface border border-sf-divider">
                        <div className="text-2xl font-black text-sf-text">{totalLabsCount}</div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-sf-muted mt-0.5">{t('labDirectory.totalFacilities')}</div>
                    </div>
                    <div className="p-4 rounded-xl bg-sf-surface border border-sf-divider">
                        <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400">{activeLabsCount}</div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-sf-muted mt-0.5">{t('labDirectory.operational')}</div>
                    </div>
                    <div className="p-4 rounded-xl bg-sf-surface border border-sf-divider">
                        <div className="text-2xl font-black text-sf-text">{totalStaffCount}</div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-sf-muted mt-0.5">{t('labDirectory.authorizedStaff')}</div>
                    </div>
                    <div className="p-4 rounded-xl bg-sf-surface border border-sf-divider">
                        <div className="text-2xl font-black text-sf-text">{totalSamplesCount}</div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-sf-muted mt-0.5">{t('labDirectory.samplesAssigned')}</div>
                    </div>
                </div>

                {/* Filter Toolbar */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                    <div className="relative flex-1 max-w-md">
                        <Search size={16} className="absolute left-3.5 top-3.5 text-sf-muted" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder={t('labDirectory.search')}
                            className="w-full pl-10 pr-4 py-2.5 bg-sf-surface border border-sf-divider rounded-xl text-xs sm:text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none transition"
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <select
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value)}
                            className="px-3.5 py-2.5 bg-sf-surface border border-sf-divider rounded-xl text-xs font-semibold text-sf-text focus:ring-2 focus:ring-sf-primary outline-none transition"
                        >
                            <option value="all">{t('labDirectory.allStates')}</option>
                            <option value="ACTIVE">{t('labDirectory.operationalOnly')}</option>
                            <option value="PAUSED">{t('labDirectory.pausedOnly')}</option>
                        </select>
                    </div>
                </div>

                {/* Laboratories Table */}
                <div className="bg-sf-surface border border-sf-divider rounded-2xl overflow-hidden shadow-sm">
                    {loadingLabs ? (
                        <div className="py-16 text-center text-sf-muted text-sm flex items-center justify-center gap-2">
                            <RefreshCw size={16} className="animate-spin" />
                            {t('labDirectory.loading')}
                        </div>
                    ) : filteredLabs.length === 0 ? (
                        <div className="py-16 text-center text-sf-muted text-sm">
                            {t('labDirectory.empty')}
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="border-b border-sf-divider bg-sf-canvas/50 text-[10px] font-black uppercase tracking-wider text-sf-muted">
                                        <th className="py-3.5 px-4 sm:px-6">{t('labDirectory.laboratory')}</th>
                                        <th className="py-3.5 px-4">{t('labDirectory.location')}</th>
                                        <th className="py-3.5 px-4">{t('labDirectory.status')}</th>
                                        <th className="py-3.5 px-4">{t('labDirectory.workload')}</th>
                                        <th className="py-3.5 px-4">{t('labDirectory.staff')}</th>
                                        <th className="py-3.5 px-4 sm:px-6 text-right">{t('labDirectory.action')}</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-sf-divider text-xs sm:text-sm">
                                    {filteredLabs.map(lab => {
                                        const isPaused = lab.isActive === false;
                                        return (
                                            <tr key={lab.id} className="hover:bg-sf-canvas/40 transition">
                                                <td className="py-4 px-4 sm:px-6">
                                                    <div className="font-bold text-sf-text">{lab.name}</div>
                                                    <div className="text-xs text-sf-muted font-mono">{lab.code} · {lab.id}</div>
                                                </td>
                                                <td className="py-4 px-4 text-sf-muted">
                                                    <div className="flex items-center gap-1 font-medium text-sf-text">
                                                        <MapPin size={13} className="text-sf-muted" />
                                                        {lab.country || t('labDirectory.unspecified')}
                                                    </div>
                                                    {lab.city && <div className="text-xs text-sf-muted">{lab.city}</div>}
                                                </td>
                                                <td className="py-4 px-4">
                                                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold ${
                                                        isPaused
                                                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                                            : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                                    }`}>
                                                        <span className={`w-1.5 h-1.5 rounded-full ${isPaused ? 'bg-amber-500' : 'bg-emerald-500'}`} />
                                                        {isPaused ? t('labDirectory.paused') : t('labDirectory.operational')}
                                                    </span>
                                                </td>
                                                <td className="py-4 px-4">
                                                    <div className="font-semibold text-sf-text">{t('labDirectory.sampleCount', { count: lab.sampleCount || 0 })}</div>
                                                    <div className="text-xs text-sf-muted">{t('labDirectory.projectCount', { count: lab.projects?.length || 0 })}</div>
                                                </td>
                                                <td className="py-4 px-4">
                                                    <div className="font-semibold text-sf-text">{t('labDirectory.memberCount', { count: lab.staffCount || 0 })}</div>
                                                </td>
                                                <td className="py-4 px-4 sm:px-6 text-right">
                                                    <button
                                                        onClick={() => selectLab(lab.id)}
                                                        className="px-3.5 py-1.5 bg-sf-canvas hover:bg-sf-raised border border-sf-divider rounded-xl text-xs font-bold text-sf-primary hover:text-sf-text transition inline-flex items-center gap-1"
                                                    >
                                                        {t('labDirectory.workspace')} <ChevronRight size={14} />
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>

                {/* Onboard Laboratory Modal */}
                {showOnboardModal && canCreateLab && (
                    <div className="fixed inset-0 !m-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-2 sm:p-4 animate-in fade-in duration-200">
                        <div
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="onboard-lab-title"
                            className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-2xl border border-sf-divider max-h-[calc(100dvh-1rem)] max-h-[calc(100vh-1rem)] sm:max-h-[92vh] flex flex-col min-h-0 overflow-hidden"
                        >
                            <div className="p-4 sm:p-6 border-b border-sf-divider flex items-center justify-between shrink-0">
                                <div>
                                    <div className="text-[10px] font-black uppercase tracking-widest text-sf-primary">
                                        {t('adminDetails.facilityProvisioning')}
                                    </div>
                                    <h2 id="onboard-lab-title" className="text-lg sm:text-xl font-black text-sf-text">{t('labDirectory.onboardTitle')}</h2>
                                </div>
                                <button onClick={() => setShowOnboardModal(false)} aria-label={t('common.close')} className="p-2 hover:bg-sf-raised rounded-xl transition text-sf-muted hover:text-sf-text">
                                    <X size={18} />
                                </button>
                            </div>

                            <form onSubmit={handleOnboardSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
                                <div className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1 custom-scrollbar min-h-0">
                                <div className="p-3 bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 rounded-xl text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
                                    <Shield size={16} className="text-emerald-600 shrink-0 mt-0.5" />
                                    <span>
                                        {t('adminDetails.onboardingHelp')}
                                    </span>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                            {t('adminDetails.uniqueLabId')} <span className="text-rose-500">*</span>
                                        </label>
                                        <input
                                            type="text"
                                            required
                                            value={onboardForm.id}
                                            onChange={e => setOnboardForm({ ...onboardForm, id: e.target.value.toUpperCase() })}
                                            placeholder={t('adminDetails.labIdExample')}
                                            className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm font-mono text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                            {t('adminDetails.labCode')} <span className="text-rose-500">*</span>
                                        </label>
                                        <input
                                            type="text"
                                            required
                                            value={onboardForm.code}
                                            onChange={e => setOnboardForm({ ...onboardForm, code: e.target.value.toUpperCase() })}
                                            placeholder={t('adminDetails.labCodeExample')}
                                            className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm font-mono text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                        {t('adminDetails.labFullName')} <span className="text-rose-500">*</span>
                                    </label>
                                    <input
                                        type="text"
                                        required
                                        value={onboardForm.name}
                                        onChange={e => setOnboardForm({ ...onboardForm, name: e.target.value })}
                                        placeholder={t('adminDetails.labNameExample')}
                                        className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                    />
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                    <div>
                                        <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                            {t('adminDetails.country')} <span className="text-rose-500">*</span>
                                        </label>
                                        <input
                                            type="text"
                                            required
                                            value={onboardForm.country}
                                            onChange={e => setOnboardForm({ ...onboardForm, country: e.target.value })}
                                            placeholder="Guatemala"
                                            className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                            {t('adminDetails.city')}
                                        </label>
                                        <input
                                            type="text"
                                            value={onboardForm.city}
                                            onChange={e => setOnboardForm({ ...onboardForm, city: e.target.value })}
                                            placeholder="Guatemala City"
                                            className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                            {t('adminDetails.timeZone')} <span className="text-rose-500">*</span>
                                        </label>
                                        <select
                                            value={onboardForm.timezone}
                                            onChange={e => setOnboardForm({ ...onboardForm, timezone: e.target.value })}
                                            className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-xs text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                        >
                                            {getIanaTimezones().map(tz => (
                                                <option key={tz} value={tz}>{tz}</option>
                                            ))}
                                        </select>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                            {t('adminDetails.contactEmail')}
                                        </label>
                                        <input
                                            type="email"
                                            value={onboardForm.email}
                                            onChange={e => setOnboardForm({ ...onboardForm, email: e.target.value })}
                                            placeholder="lab@soilfer.org"
                                            className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                            {t('adminDetails.phoneNumber')}
                                        </label>
                                        <input
                                            type="text"
                                            value={onboardForm.phone}
                                            onChange={e => setOnboardForm({ ...onboardForm, phone: e.target.value })}
                                            placeholder="+502 2345 6789"
                                            className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                        />
                                    </div>
                                </div>

                                </div>

                                <div className="p-3 sm:p-4 sm:px-6 border-t border-sf-divider bg-sf-canvas/50 flex items-center justify-end gap-3 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => setShowOnboardModal(false)}
                                        className="px-5 py-2.5 rounded-xl border border-sf-divider text-xs font-bold text-sf-muted hover:bg-sf-raised transition"
                                    >
                                        {t('common.cancel')}
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={submittingOnboard}
                                        className="px-6 py-2.5 bg-sf-primary text-white rounded-xl text-xs font-bold hover:bg-sf-primary/90 transition shadow-md shadow-sf-primary/20 disabled:opacity-50"
                                    >
                                        {submittingOnboard ? t('adminDetails.onboarding') : t('adminDetails.onboardFacility')}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    // ══════════════════════════════════════════════════════════════
    // VIEW 2: LABORATORY 6-TAB WORKSPACE
    // ══════════════════════════════════════════════════════════════
    if (loadingWorkspace && !workspace) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[400px] text-sf-muted space-y-3">
                <RefreshCw size={28} className="animate-spin text-sf-primary" />
                <p className="text-xs font-medium">{t('labManagement.loading', 'Loading laboratory workspace...')}</p>
            </div>
        );
    }

    if (workspaceError && !workspace) {
        const is403 = workspaceError.status === 403;
        return (
            <div className="p-8 max-w-xl mx-auto my-12 bg-sf-surface border border-sf-divider rounded-2xl text-center space-y-4 shadow-sm">
                <div className="w-12 h-12 rounded-full bg-rose-100 dark:bg-rose-950/40 text-rose-600 flex items-center justify-center mx-auto">
                    <AlertTriangle size={24} />
                </div>
                <h2 className="text-lg font-black text-sf-text">
                    {is403 ? t('labManagement.errors.accessDeniedTitle', 'Access Denied') : t('labManagement.errors.errorTitle', 'Workspace Error')}
                </h2>
                <p className="text-xs text-sf-muted">
                    {workspaceError.message || (is403
                        ? t('labManagement.errors.accessDenied', 'You do not have permission to view this laboratory workspace.')
                        : t('labManagement.errors.loadError', 'Failed to load laboratory workspace'))}
                </p>
                <div className="flex items-center justify-center gap-3 pt-2">
                    <button
                        onClick={backToDirectory}
                        className="px-4 py-2 border border-sf-divider rounded-xl text-xs font-bold text-sf-text hover:bg-sf-raised transition"
                    >
                        {t('labManagement.errors.returnToDirectory', 'Return to Laboratories')}
                    </button>
                    {!is403 && (
                        <button
                            onClick={() => fetchWorkspace(selectedLabId)}
                            className="px-4 py-2 bg-sf-primary text-white rounded-xl text-xs font-bold hover:bg-sf-primary/90 transition shadow-sm"
                        >
                            {t('labManagement.errors.retry', 'Retry')}
                        </button>
                    )}
                </div>
            </div>
        );
    }

    const lab = workspace?.lab;
    const workload = workspace?.workload;
    const isPaused = workspace?.isPaused || lab?.isActive === false;
    const localTimeStr = getLocalTime(lab?.timezone);
    const responsibleMgr = workspace?.responsibleManager;
    const attentionList = workspace?.attention || [];

    return (
        <div className="space-y-6 animate-in fade-in duration-200">
            {/* Top error banner for background refresh failures */}
            {workspaceError && (
                <div className="p-4 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 rounded-xl text-xs text-rose-900 dark:text-rose-200 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <AlertTriangle size={16} className="text-rose-600 shrink-0" />
                        <span>{workspaceError.message || t('labManagement.errors.loadError', 'Failed to refresh laboratory workspace')}</span>
                    </div>
                    <button onClick={() => setWorkspaceError(null)} className="text-rose-600 hover:text-rose-800 p-1">
                        <X size={14} />
                    </button>
                </div>
            )}

            {/* Breadcrumb & Navigation Back */}
            <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2 text-xs text-sf-muted">
                    {(user?.role === 'SUPER_ADMIN' || user?.role === 'MASTER_USER') ? (
                        <button
                            onClick={backToDirectory}
                            className="hover:text-sf-primary font-bold flex items-center gap-1 transition"
                        >
                            <ArrowLeft size={13} />
                            {t('labManagement.laboratories', 'Laboratories')}
                        </button>
                    ) : (
                        <span className="font-bold">{t('labManagement.laboratories', 'Laboratories')}</span>
                    )}
                    <span>/</span>
                    <span className="text-sf-text font-semibold truncate">{lab?.name || selectedLabId}</span>
                </div>

                <button
                    onClick={() => setShowHelpModal(true)}
                    className="px-3 py-1.5 rounded-xl border border-sf-divider text-xs font-bold text-sf-muted hover:text-sf-text hover:bg-sf-surface transition flex items-center gap-1.5"
                >
                    <HelpCircle size={14} />
                    {t('labManagement.helpWithLab', 'Help with this lab')}
                </button>
            </div>

            {/* Hero Card */}
            <div className="p-6 rounded-2xl bg-sf-surface border border-sf-divider shadow-sm space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start sm:items-center gap-4">
                        {/* Styled Soil Band Stamp */}
                        <div className="w-14 h-16 rounded-xl border-2 border-white dark:border-gray-800 shadow-md flex flex-col overflow-hidden shrink-0" aria-hidden="true">
                            <div className="flex-1 bg-[#48856b]" />
                            <div className="flex-1 bg-[#bda170]" />
                            <div className="flex-1 bg-[#835b40]" />
                        </div>

                        <div>
                            <div className="text-[10px] font-black uppercase tracking-widest text-sf-muted">
                                {lab?.code || selectedLabId} · {lab?.country || t('adminDetails.facility')}
                            </div>
                            <h1 className="text-2xl sm:text-3xl font-black text-sf-text tracking-tight">
                                {lab?.name || t('labManagement.title', 'Laboratory Workspace')}
                            </h1>
                            <div className="flex items-center gap-2.5 mt-1.5 flex-wrap">
                                <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                                    isPaused
                                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                        : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                }`}>
                                    <span className={`w-1.5 h-1.5 rounded-full ${isPaused ? 'bg-amber-500' : 'bg-emerald-500'}`} />
                                    {isPaused ? t('labManagement.status.pausedBadge', 'Ⅱ Lab Paused') : t('labManagement.status.operationalBadge', '● Operational')}
                                </span>
                                <span className="text-xs text-sf-muted flex items-center gap-1 font-mono">
                                    <Clock size={12} />
                                    {lab?.city ? `${lab.city} · ` : ''}
                                    {lab?.timezone
                                        ? (localTimeStr ? `${localTimeStr} (${lab.timezone})` : lab.timezone)
                                        : t('labManagement.settings.timezoneNotConfigured', 'Timezone not configured')}
                                </span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Scope Hint Banner */}
                <div className="p-3 bg-sf-canvas border border-sf-divider rounded-xl flex items-center justify-between gap-3 text-xs text-sf-muted">
                    <span>
                        {user?.role === 'LAB_MANAGER' ? (
                            <><strong>{t('labManagement.scopeHint.manager', 'Your laboratory. Manage your team, local assignments, and settings. Shared project access is managed by its owner.')}</strong></>
                        ) : user?.role === 'SUPER_ADMIN' ? (
                            <><strong>{t('labManagement.scopeHint.admin', 'Administrator view. Operational changes require target scope and recorded audit reason.')}</strong> ({lab?.code})</>
                        ) : (
                            <><strong>{t('labManagement.scopeHint.nationalLead', 'National lead view. Viewing authorized regional laboratory. Staff administration requires explicit delegation.')}</strong> ({lab?.country})</>
                        )}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-sf-raised text-[10px] font-bold text-sf-muted uppercase tracking-wider shrink-0">
                        {t('labManagement.scopedBadge', 'Scoped')}
                    </span>
                </div>
            </div>

            {/* Paused Alert Banner if applicable */}
            {isPaused && (
                <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-xl text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                    <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                    <div>
                        <strong className="font-bold block mb-0.5">{t('labManagement.paused.title', 'This Laboratory is Currently Paused')}</strong>
                        {t('labManagement.paused.desc', 'New sample intake, batch assignments, and operational result writes are held. Historical records and recoverable drafts are preserved.')}
                    </div>
                </div>
            )}

            {/* Tab Navigation */}
            <div className="flex border-b border-sf-divider gap-4 sm:gap-8 overflow-x-auto custom-scrollbar">
                {[
                    { id: 'overview', label: t('labManagement.tabs.overview', 'Overview') },
                    { id: 'people', label: t('labManagement.tabs.people', 'People & Access'), count: workspace?.workload?.staff?.total ?? workspace?.staffPagination?.total ?? workspace?.staff?.length },
                    { id: 'projects', label: t('labManagement.tabs.projects', 'Projects'), count: workspace?.projectsPagination?.total ?? workspace?.projects?.length },
                    { id: 'resources', label: t('labManagement.tabs.resources', 'Methods & Resources') },
                    { id: 'settings', label: t('labManagement.tabs.settings', 'Settings') },
                    { id: 'policies', label: t('policies.title', 'Policies') },
                    { id: 'appearance', label: t('appearance.title', 'Appearance') },
                    { id: 'history', label: t('labManagement.tabs.history', 'History') }
                ].map(tab => (
                    <button
                        key={tab.id}
                        onClick={() => setTab(tab.id)}
                        className={`py-3 px-1 text-xs sm:text-sm font-bold border-b-2 transition whitespace-nowrap flex items-center gap-1.5 ${
                            activeTab === tab.id
                                ? 'border-sf-primary text-sf-primary'
                                : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                    >
                        {tab.label}
                        {tab.count !== undefined && tab.count > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full bg-sf-canvas text-[10px] text-sf-muted font-semibold">
                                {tab.count}
                            </span>
                        )}
                    </button>
                ))}
            </div>

            {/* ────────────────────────────────────────────────────────── */}
            {/* TAB 1: OVERVIEW                                            */}
            {/* ────────────────────────────────────────────────────────── */}
            {activeTab === 'policies' && <LabPolicies key={selectedLabId} labId={selectedLabId} />}
            {activeTab === 'overview' && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-in fade-in duration-150">
                    <div className="lg:col-span-2 space-y-6">
                        {/* Issues / Decisions ("Keep the lab moving") */}
                        <div className="p-6 rounded-2xl bg-sf-surface border border-sf-divider space-y-4">
                            <div className="flex items-center justify-between">
                                <div>
                                    <h2 className="text-base font-black text-sf-text">{t('labDirectory.keepMoving')}</h2>
                                    <p className="text-xs text-sf-muted mt-0.5">{t('adminDetails.decisionsHelp')}</p>
                                </div>
                                <span className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider ${
                                    attentionList.length > 0 ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300' : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                                }`}>
                                    {attentionList.length} {t('adminDetails.toReview')}
                                </span>
                            </div>

                            {attentionList.length === 0 ? (
                                <div className="p-4 bg-sf-canvas rounded-xl text-xs text-emerald-700 dark:text-emerald-300 font-medium flex items-center gap-2">
                                    <CheckCircle2 size={16} /> {t('adminDetails.governanceClear')}
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {attentionList.map((item, idx) => (
                                        <div key={idx} className="p-3.5 bg-sf-canvas border border-sf-divider rounded-xl flex items-start gap-3">
                                            <div className="p-2 rounded-lg bg-amber-100 dark:bg-amber-950/40 text-amber-600 shrink-0">
                                                <AlertTriangle size={15} />
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <div className="text-xs font-bold text-sf-text">{item.message}</div>
                                                <div className="text-[11px] text-sf-muted font-mono">{item.code}</div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Work at this laboratory (Stage Breakdown) */}
                        <div className="p-6 rounded-2xl bg-sf-surface border border-sf-divider space-y-4">
                            <div>
                                <h2 className="text-base font-black text-sf-text">{t('labDirectory.workAtLab')}</h2>
                                <p className="text-xs text-sf-muted mt-0.5">{t('adminDetails.workflowHelp')}</p>
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                <div className="p-4 rounded-xl bg-sf-canvas border border-sf-divider">
                                    <div className="text-2xl font-black text-sf-text">{workload?.samples?.expected || 0}</div>
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-sf-muted mt-0.5">{t('adminDetails.expected')}</div>
                                </div>
                                <div className="p-4 rounded-xl bg-sf-canvas border border-sf-divider">
                                    <div className="text-2xl font-black text-blue-600 dark:text-blue-400">{workload?.samples?.received || 0}</div>
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-sf-muted mt-0.5">{t('adminDetails.received')}</div>
                                </div>
                                <div className="p-4 rounded-xl bg-sf-canvas border border-sf-divider">
                                    <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400">{workload?.samples?.inAnalysis || 0}</div>
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-sf-muted mt-0.5">{t('adminDetails.inAnalysis')}</div>
                                </div>
                                <div className="p-4 rounded-xl bg-sf-canvas border border-sf-divider">
                                    <div className="text-2xl font-black text-amber-600 dark:text-amber-400">{workload?.samples?.review || 0}</div>
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-sf-muted mt-0.5">{t('adminDetails.reviewQueue')}</div>
                                </div>
                            </div>

                            <div className="flex items-center justify-between pt-2">
                                <span className="text-xs text-sf-muted">
                                    {t('adminDetails.totalActiveWork')} {workload?.workItems?.open || 0} {t('adminDetails.assignedTasksAcross')} {workload?.samples?.active || 0} {t('adminDetails.samplesPeriod')}
                                </span>
                                <Link
                                    to="/workbench"
                                    className="text-xs font-bold text-sf-primary hover:underline flex items-center gap-1"
                                >
                                    {t('labDirectory.workQueues')} <ChevronRight size={13} />
                                </Link>
                            </div>
                        </div>
                    </div>

                    {/* Right Column: Responsible Manager & Facility Attributes */}
                    <div className="space-y-6">
                        <div className="p-6 rounded-2xl bg-sf-surface border border-sf-divider space-y-4">
                            <div className="text-[10px] font-black uppercase tracking-widest text-sf-muted">
                                {t('adminDetails.responsibleManager')}
                            </div>

                            {responsibleMgr ? (
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-full bg-violet-100 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 font-bold flex items-center justify-center text-sm shrink-0">
                                        {responsibleMgr.name?.slice(0, 2).toUpperCase() || 'LM'}
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-bold text-sm text-sf-text truncate">{responsibleMgr.name}</div>
                                        <div className="text-xs text-sf-muted truncate">{responsibleMgr.email || responsibleMgr.username}</div>
                                    </div>
                                </div>
                            ) : (
                                <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-xl text-xs text-amber-800 dark:text-amber-200">
                                    {t('adminDetails.noActiveManager')}
                                </div>
                            )}

                            <div className="border-t border-sf-divider pt-3 space-y-2 text-xs">
                                <div className="flex justify-between py-1">
                                    <span className="text-sf-muted">{t('adminDetails.staffMembers')}</span>
                                    <span className="font-bold text-sf-text">{workload?.staff?.total || 0}</span>
                                </div>
                                <div className="flex justify-between py-1">
                                    <span className="text-sf-muted">{t('adminDetails.activeTechnicians')}</span>
                                    <span className="font-bold text-sf-text">{workload?.staff?.active || 0}</span>
                                </div>
                                <div className="flex justify-between py-1">
                                    <span className="text-sf-muted">{t('adminDetails.localTimezone')}</span>
                                    <span className="font-mono text-sf-text">{lab?.timezone || t('labManagement.settings.timezoneNotSet', 'Not configured')}</span>
                                </div>
                                <div className="flex justify-between py-1">
                                    <span className="text-sf-muted">{t('adminDetails.monthlyCapacity')}</span>
                                    <span className="font-mono text-sf-text">
                                        {lab?.capacity !== null && lab?.capacity !== undefined
                                            ? `${lab.capacity} samples/mo`
                                            : t('labManagement.settings.capacityUnconstrained', 'Unconstrained')}
                                    </span>
                                </div>
                                <div className="flex justify-between py-1">
                                    <span className="text-sf-muted">{t('adminDetails.operationalState')}</span>
                                    <span className="font-bold text-sf-text">{isPaused ? t('projects.paused') : t('projects.active')}</span>
                                </div>
                            </div>

                            <button
                                onClick={() => setTab('people')}
                                className="w-full py-2.5 bg-sf-canvas hover:bg-sf-raised border border-sf-divider rounded-xl text-xs font-bold text-sf-primary transition"
                            >
                                {t('adminDetails.peopleAndAccess')}
                            </button>
                        </div>

                        {/* Project Responsibility Summary */}
                        <div className="p-6 rounded-2xl bg-sf-surface border border-sf-divider space-y-3">
                            <div className="text-[10px] font-black uppercase tracking-widest text-sf-muted">
                                {t('adminDetails.projectsContext')}
                            </div>
                            <h3 className="font-bold text-sm text-sf-text">
                                {workspace?.projects?.length || 0} {t('adminDetails.projectsAssigned')}
                            </h3>
                            <p className="text-xs text-sf-muted">
                                {t('adminDetails.labServices')}
                            </p>
                            <button
                                onClick={() => setTab('projects')}
                                className="text-xs font-bold text-sf-primary hover:underline flex items-center gap-1"
                            >
                                {t('adminDetails.projectAccess')} <ChevronRight size={13} />
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ────────────────────────────────────────────────────────── */}
            {/* TAB 2: PEOPLE (Staff Roster & Governance)                  */}
            {/* ────────────────────────────────────────────────────────── */}
            {activeTab === 'people' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                            <h2 className="text-lg font-black text-sf-text">{t('labManagement.people.title', 'People and Access')}</h2>
                            <p className="text-xs text-sf-muted mt-0.5">
                                {t('labManagement.people.subtitle', 'Single authoritative roster for invitations, capability reviews, and open assignment handovers.')}
                            </p>
                        </div>

                        <button
                            id="btn-invite-staff"
                            onClick={() => setShowInviteModal(true)}
                            className="px-4 py-2.5 bg-sf-primary text-white rounded-xl text-xs font-bold hover:bg-sf-primary/90 transition shadow-md shadow-sf-primary/20 flex items-center gap-2 self-start sm:self-auto"
                        >
                            <Plus size={15} /> {t('labManagement.people.invite', 'Invite a Person')}
                        </button>
                    </div>

                    {/* Pending Staff Invitations Roster */}
                    {workspace?.pendingInvitations && workspace.pendingInvitations.length > 0 && (
                        <div id="pending-invitations-section" className="bg-sf-surface border border-amber-200 dark:border-amber-900/50 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-sf-divider/60 pb-3">
                                <div>
                                    <div className="flex items-center gap-2">
                                        <Clock size={16} className="text-amber-600 dark:text-amber-400" />
                                        <h3 className="text-sm font-black text-sf-text">
                                            {t('labManagement.invitations.title', 'Pending Staff Invitations')} ({workspace.pendingInvitations.length})
                                        </h3>
                                    </div>
                                    <p className="text-[11px] text-sf-muted mt-0.5">
                                        {t('labManagement.invitations.subtitle', 'Active, unconsumed invitation links. Share activation links directly; automated email delivery is not configured.')}
                                    </p>
                                </div>
                            </div>

                            <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="border-b border-sf-divider bg-sf-canvas/50 text-[10px] font-black uppercase tracking-wider text-sf-muted">
                                            <th className="py-2.5 px-3">{t('labManagement.invitations.colInvitee', 'Invitee')}</th>
                                            <th className="py-2.5 px-3">{t('labManagement.invitations.colRole', 'Role & Projects')}</th>
                                            <th className="py-2.5 px-3">{t('labManagement.invitations.colDelivery', 'Delivery Status')}</th>
                                            <th className="py-2.5 px-3">{t('labManagement.invitations.colExpires', 'Expires')}</th>
                                            <th className="py-2.5 px-3 text-right">{t('labManagement.invitations.colActions', 'Actions')}</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-sf-divider text-xs">
                                        {workspace.pendingInvitations.map(inv => {
                                            const roleBadge = getRoleBadge(inv.role);
                                            const expiresDate = new Date(inv.expiresAt);
                                            return (
                                                <tr key={inv.id} className="hover:bg-sf-canvas/40 transition">
                                                    <td className="py-3 px-3">
                                                        <div className="font-bold text-sf-text">{inv.name}</div>
                                                        <div className="text-[11px] text-sf-muted font-mono">{inv.email}</div>
                                                    </td>
                                                    <td className="py-3 px-3">
                                                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black tracking-wide border ${roleBadge.bg} ${roleBadge.text} ${roleBadge.border}`}>
                                                            {roleBadge.label}
                                                        </span>
                                                        {inv.projects && inv.projects.length > 0 && (
                                                            <div className="text-[10px] text-sf-muted mt-1 font-mono">
                                                                {t('labManagement.invitations.projects', 'Projects')}: {inv.projects.join(', ')}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-3">
                                                        {inv.isExpired ? (
                                                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                                                                {t('labManagement.invitations.statusExpired', 'Expired')}
                                                            </span>
                                                        ) : (
                                                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                                                                {t('labManagement.invitations.statusManualLink', 'Manual Link Generated')}
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-3 text-sf-muted text-[11px]">
                                                        {expiresDate.toLocaleDateString()} {expiresDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                    </td>
                                                    <td className="py-3 px-3 text-right space-x-2">
                                                        <button
                                                            id={`btn-reissue-invite-${inv.id}`}
                                                            onClick={() => handleReissueInvite(inv)}
                                                            disabled={reissuingInviteId === inv.id}
                                                            className="px-2.5 py-1 bg-sf-raised hover:bg-sf-divider text-sf-text rounded-lg text-[11px] font-bold transition inline-flex items-center gap-1"
                                                        >
                                                            <RefreshCw size={12} className={reissuingInviteId === inv.id ? 'animate-spin' : ''} />
                                                            {t('labManagement.invitations.btnReissue', 'Reissue')}
                                                        </button>
                                                        <button
                                                            id={`btn-revoke-invite-${inv.id}`}
                                                            onClick={() => handleRevokeInvite(inv)}
                                                            disabled={revokingInviteId === inv.id}
                                                            className="px-2.5 py-1 bg-rose-50 dark:bg-rose-950/30 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/40 rounded-lg text-[11px] font-bold border border-rose-200 dark:border-rose-800/60 transition inline-flex items-center gap-1"
                                                        >
                                                            <X size={12} />
                                                            {t('labManagement.invitations.btnRevoke', 'Revoke')}
                                                        </button>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    {/* Filter toolbar */}
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                        <div className="relative flex-1 max-w-md">
                            <Search size={15} className="absolute left-3.5 top-3.5 text-sf-muted" />
                            <input
                                type="text"
                                value={staffSearch}
                                onChange={(e) => setStaffSearch(e.target.value)}
                                placeholder={t('labManagement.people.searchPlaceholder', 'Search people by name, username, or role...')}
                                className="w-full pl-10 pr-4 py-2 bg-sf-surface border border-sf-divider rounded-xl text-xs text-sf-text focus:ring-2 focus:ring-sf-primary outline-none transition"
                            />
                        </div>
                        <select
                            value={staffStatusFilter}
                            onChange={(e) => setStaffStatusFilter(e.target.value)}
                            className="px-3 py-2 bg-sf-surface border border-sf-divider rounded-xl text-xs font-semibold text-sf-text focus:ring-2 focus:ring-sf-primary outline-none transition"
                        >
                            <option value="all">{t('labManagement.people.filterAll', 'All Account States')}</option>
                            <option value="Active">{t('labManagement.people.filterActive', 'Active Only')}</option>
                            <option value="Suspended">{t('labManagement.people.filterSuspended', 'Suspended Only')}</option>
                        </select>
                    </div>

                    {/* Staff Table */}
                    <div className="bg-sf-surface border border-sf-divider rounded-2xl overflow-hidden shadow-sm">
                        {staffList.length === 0 ? (
                            <div className="py-16 text-center text-sf-muted text-xs">
                                {t('labManagement.people.noStaff', 'No staff accounts matching the selected criteria.')}
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="border-b border-sf-divider bg-sf-canvas/50 text-[10px] font-black uppercase tracking-wider text-sf-muted">
                                            <th className="py-3 px-4 sm:px-6">{t('labManagement.people.colPerson', 'Person')}</th>
                                            <th className="py-3 px-4">{t('labManagement.people.colRole', 'Role & Scope')}</th>
                                            <th className="py-3 px-4">{t('labManagement.people.colStatus', 'Status')}</th>
                                            <th className="py-3 px-4">{t('labManagement.people.colWork', 'Current Work')}</th>
                                            <th className="py-3 px-4 sm:px-6 text-right">{t('common.actions', 'Actions')}</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-sf-divider text-xs sm:text-sm">
                                        {staffList.map(member => {
                                            const roleBadge = getRoleBadge(member.role);
                                            const isSuspended = member.isActive === false;
                                            return (
                                                <tr key={member.id} className="hover:bg-sf-canvas/40 transition">
                                                    <td className="py-3.5 px-4 sm:px-6">
                                                        <div className="flex items-center gap-3">
                                                            <div className="w-8 h-8 rounded-full bg-sf-raised text-sf-text font-bold text-xs flex items-center justify-center shrink-0">
                                                                {member.name?.slice(0, 2).toUpperCase() || member.username?.slice(0, 2).toUpperCase()}
                                                            </div>
                                                            <div className="min-w-0">
                                                                <div className="font-bold text-sf-text truncate">{member.name || member.username}</div>
                                                                <div className="text-[11px] text-sf-muted font-mono truncate">{member.email || member.username}</div>
                                                            </div>
                                                        </div>
                                                    </td>
                                                    <td className="py-3.5 px-4">
                                                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${roleBadge.color}`}>
                                                            {roleBadge.label}
                                                        </span>
                                                        <div className="text-[11px] text-sf-muted mt-0.5">
                                                            {member.labId ? `${t('labManagement.people.labPrefix', 'Lab')}: ${labName(member.labId)}` : t('labManagement.people.globalScope', 'Global Scope')}
                                                        </div>
                                                    </td>
                                                    <td className="py-3.5 px-4">
                                                        <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-semibold ${
                                                            isSuspended
                                                                ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
                                                                : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                                                        }`}>
                                                            <span className={`w-1.5 h-1.5 rounded-full ${isSuspended ? 'bg-rose-500' : 'bg-emerald-500'}`} />
                                                            {isSuspended ? t('labManagement.people.statusSuspended', 'Suspended') : t('labManagement.people.statusActive', 'Active')}
                                                        </span>
                                                    </td>
                                                    <td className="py-3.5 px-4 text-xs text-sf-muted">
                                                        {member.openWorkCount ? (
                                                            <span className="font-bold text-amber-600 dark:text-amber-400">
                                                                {member.openWorkCount} {t('labManagement.people.assignments', 'assignments')}
                                                            </span>
                                                        ) : (
                                                            <span>0 {t('labManagement.people.openTasks', 'open tasks')}</span>
                                                        )}
                                                    </td>
                                                    <td className="py-3.5 px-4 sm:px-6 text-right">
                                                        <div className="flex items-center justify-end gap-1.5">
                                                            <button
                                                                onClick={() => {
                                                                    setTargetUser(member);
                                                                    setShowAccessReviewModal(true);
                                                                }}
                                                                className="px-2.5 py-1 bg-sf-canvas hover:bg-sf-raised border border-sf-divider rounded-lg text-xs font-bold text-sf-text transition"
                                                            >
                                                                {t('labManagement.people.reviewAccess', 'Review Access')}
                                                            </button>

                                                            <button
                                                                onClick={() => {
                                                                    setTargetUser(member);
                                                                    setShowRecoveryModal(true);
                                                                }}
                                                                title={t('staffManagement.recovery.title', 'One-Time Recovery Link')}
                                                                aria-label={t('staffManagement.recovery.title', 'One-Time Recovery Link')}
                                                                className="p-1.5 text-sf-muted hover:text-amber-600 hover:bg-sf-raised rounded-lg transition"
                                                            >
                                                                <KeyRound size={14} />
                                                            </button>

                                                            <button
                                                                onClick={() => {
                                                                    setTargetUser(member);
                                                                    setShowSuspendModal(true);
                                                                }}
                                                                title={isSuspended ? t('labManagement.people.reactivateUser', 'Reactivate User') : t('labManagement.people.suspendUser', 'Suspend User')}
                                                                aria-label={isSuspended ? t('labManagement.people.reactivateUser', 'Reactivate User') : t('labManagement.people.suspendUser', 'Suspend User')}
                                                                className={`p-1.5 rounded-lg transition ${
                                                                    isSuspended
                                                                        ? 'text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/30'
                                                                        : 'text-sf-muted hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30'
                                                                }`}
                                                            >
                                                                <Power size={14} />
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>

                    {/* Staff Pagination Toolbar */}
                    {workspace?.staffPagination && (
                        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-sf-surface p-4 rounded-2xl border border-sf-divider shadow-xs">
                            <div className="text-xs text-sf-muted">
                                {t('common.showingRange', {
                                    from: workspace.staffPagination.total > 0 ? ((workspace.staffPagination.page || staffPage) - 1) * (workspace.staffPagination.limit || 50) + 1 : 0,
                                    to: Math.min((workspace.staffPagination.page || staffPage) * (workspace.staffPagination.limit || 50), workspace.staffPagination.total),
                                    total: workspace.staffPagination.total
                                }, `Showing ${workspace.staffPagination.total > 0 ? ((workspace.staffPagination.page || staffPage) - 1) * (workspace.staffPagination.limit || 50) + 1 : 0} - ${Math.min((workspace.staffPagination.page || staffPage) * (workspace.staffPagination.limit || 50), workspace.staffPagination.total)} of ${workspace.staffPagination.total} people`)}
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    disabled={staffPage <= 1 || loadingWorkspace}
                                    onClick={() => setStaffPage(p => Math.max(1, p - 1))}
                                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-sf-divider rounded-lg hover:bg-sf-raised text-sf-muted disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                                >
                                    <ChevronLeft size={14} />
                                    {t('common.previous', 'Previous')}
                                </button>
                                <span className="px-3 py-1 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 font-bold text-xs rounded-full border border-emerald-200 dark:border-emerald-800/60">
                                    {t('common.pageOf', { page: workspace.staffPagination.page || staffPage, totalPages: workspace.staffPagination.totalPages || 1 }, `Page ${workspace.staffPagination.page || staffPage} of ${workspace.staffPagination.totalPages || 1}`)}
                                </span>
                                <button
                                    disabled={staffPage >= (workspace.staffPagination.totalPages || 1) || loadingWorkspace}
                                    onClick={() => setStaffPage(p => p + 1)}
                                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-sf-divider rounded-lg hover:bg-sf-raised text-sf-muted disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                                >
                                    {t('common.next', 'Next')}
                                    <ChevronRight size={14} />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* ────────────────────────────────────────────────────────── */}
            {/* TAB 3: PROJECTS (Serviced Projects & Boundaries)          */}
            {/* ────────────────────────────────────────────────────────── */}
            {activeTab === 'projects' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                            <h2 className="text-lg font-black text-sf-text">{t('labManagement.projects.title', 'Projects Served by this Laboratory')}</h2>
                            <p className="text-xs text-sf-muted mt-0.5">
                                {t('labManagement.projects.subtitle', 'Separation of project ownership from laboratory servicing responsibility.')}
                            </p>
                        </div>
                        {workspace?.projectsPagination?.total !== undefined && (
                            <div className="text-xs text-sf-muted font-medium">
                                {t('labManagement.projects.totalCount', { count: workspace.projectsPagination.total }, `${workspace.projectsPagination.total} projects total`)}
                            </div>
                        )}
                    </div>

                    {(!workspace?.projects || workspace.projects.length === 0) ? (
                        <div className="py-16 text-center text-sf-muted text-xs bg-sf-surface border border-sf-divider rounded-2xl">
                            {t('labManagement.projects.noProjects', 'No projects associated with this laboratory.')}
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            {workspace.projects.map((p, idx) => (
                                <div key={p.id || idx} className="p-5 rounded-2xl bg-sf-surface border border-sf-divider space-y-3">
                                    <div className="flex items-start justify-between gap-3">
                                        <div>
                                            <div className="text-[10px] font-black uppercase tracking-wider text-sf-muted">
                                                {p.isOwned ? t('labManagement.projects.ownedProject', 'LAB-OWNED PROJECT') : t('labManagement.projects.sharedProgramme', 'SHARED PROGRAMME')}
                                            </div>
                                            <h3 className="font-black text-base text-sf-text">{p.name || p.code}</h3>
                                            <div className="text-xs text-sf-muted font-mono">{p.code}</div>
                                        </div>
                                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                                            p.isOwned ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                                        }`}>
                                            {p.isOwned ? t('labManagement.projects.ownerTag', 'Owner') : t('labManagement.projects.servicingTag', 'Servicing Lab')}
                                        </span>
                                    </div>

                                    <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-sf-divider">
                                        <div>
                                            <span className="text-sf-muted block text-[10px] uppercase">{t('labManagement.projects.status', 'Status')}</span>
                                            <span className="font-semibold text-sf-text">{p.status || 'ACTIVE'}</span>
                                        </div>
                                        <div>
                                            <span className="text-sf-muted block text-[10px] uppercase">{t('labManagement.projects.workload', 'Workload')}</span>
                                            <span className="font-semibold text-sf-text">
                                                {t('labManagement.projects.sampleCount', { count: p.sampleCount || 0 }, `${p.sampleCount || 0} samples`)}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="pt-2">
                                        <Link
                                            to={`/projects?code=${encodeURIComponent(p.code)}`}
                                            className="text-xs font-bold text-sf-primary hover:underline flex items-center gap-1"
                                        >
                                            {t('labManagement.projects.viewWorkspace', 'View Project Workspace')} <ChevronRight size={13} />
                                        </Link>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {/* Projects Pagination Toolbar */}
                    {workspace?.projectsPagination && (
                        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-sf-surface p-4 rounded-2xl border border-sf-divider shadow-xs">
                            <div className="text-xs text-sf-muted">
                                {t('common.showingRange', {
                                    from: workspace.projectsPagination.total > 0 ? ((workspace.projectsPagination.page || projectPage) - 1) * (workspace.projectsPagination.limit || 20) + 1 : 0,
                                    to: Math.min((workspace.projectsPagination.page || projectPage) * (workspace.projectsPagination.limit || 20), workspace.projectsPagination.total),
                                    total: workspace.projectsPagination.total
                                }, `Showing ${workspace.projectsPagination.total > 0 ? ((workspace.projectsPagination.page || projectPage) - 1) * (workspace.projectsPagination.limit || 20) + 1 : 0} - ${Math.min((workspace.projectsPagination.page || projectPage) * (workspace.projectsPagination.limit || 20), workspace.projectsPagination.total)} of ${workspace.projectsPagination.total} projects`)}
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    disabled={projectPage <= 1 || loadingWorkspace}
                                    onClick={() => setProjectPage(p => Math.max(1, p - 1))}
                                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-sf-divider rounded-lg hover:bg-sf-raised text-sf-muted disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                                >
                                    <ChevronLeft size={14} />
                                    {t('common.previous', 'Previous')}
                                </button>
                                <span className="px-3 py-1 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 font-bold text-xs rounded-full border border-emerald-200 dark:border-emerald-800/60">
                                    {t('common.pageOf', { page: workspace.projectsPagination.page || projectPage, totalPages: workspace.projectsPagination.totalPages || 1 }, `Page ${workspace.projectsPagination.page || projectPage} of ${workspace.projectsPagination.totalPages || 1}`)}
                                </span>
                                <button
                                    disabled={projectPage >= (workspace.projectsPagination.totalPages || 1) || loadingWorkspace}
                                    onClick={() => setProjectPage(p => p + 1)}
                                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-sf-divider rounded-lg hover:bg-sf-raised text-sf-muted disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                                >
                                    {t('common.next', 'Next')}
                                    <ChevronRight size={14} />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* ────────────────────────────────────────────────────────── */}
            {/* TAB 4: METHODS & RESOURCES (Connected Screens)             */}
            {/* ────────────────────────────────────────────────────────── */}
            {activeTab === 'resources' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                    <div>
                        <h2 className="text-lg font-black text-sf-text">{t('labDirectory.nextBatch')}</h2>
                        <p className="text-xs text-sf-muted mt-0.5">
                            {t('adminDetails.specialistModules')}
                        </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {[
                            {
                                title: t('adminDetails.methodDefaults'),
                                icon: Sliders,
                                path: `/lab-methods?labId=${selectedLabId}`,
                                desc: 'Approved parameter names, analytical packages, and method revisions.',
                                badge: 'Active Catalogue'
                            },
                            {
                                title: t('adminDetails.equipmentAndCalibration'),
                                icon: Monitor,
                                path: `/equipment?labId=${selectedLabId}`,
                                desc: 'Instruments, ISO 17025 calibration status, maintenance records.',
                                badge: `${workload?.equipment?.total || 0} Assets`
                            },
                            {
                                title: t('adminDetails.chemicalInventory'),
                                icon: Package,
                                path: `/inventory?labId=${selectedLabId}`,
                                desc: 'Reagents, reference materials, lots, same-lab storage locations.',
                                badge: 'Inventory Ready'
                            },
                            {
                                title: t('adminDetails.qualityAssurance'),
                                icon: Award,
                                path: `/qa?labId=${selectedLabId}`,
                                desc: 'Control charts, proficiency rounds, duplicate precision monitoring.',
                                badge: 'QA Records'
                            }
                        ].map((res, i) => (
                            <Link
                                key={i}
                                to={res.path}
                                className="p-5 rounded-2xl bg-sf-surface border border-sf-divider hover:border-sf-primary/40 hover:shadow-md transition space-y-3 group"
                            >
                                <div className="flex items-center justify-between">
                                    <div className="p-2.5 rounded-xl bg-sf-canvas text-sf-primary group-hover:bg-sf-primary group-hover:text-white transition">
                                        <res.icon size={20} />
                                    </div>
                                    <span className="px-2 py-0.5 rounded-md bg-sf-canvas text-[10px] font-bold text-sf-muted uppercase tracking-wider">
                                        {res.badge}
                                    </span>
                                </div>
                                <div>
                                    <h3 className="font-bold text-base text-sf-text group-hover:text-sf-primary transition">
                                        {res.title}
                                    </h3>
                                    <p className="text-xs text-sf-muted mt-1 leading-relaxed">{res.desc}</p>
                                </div>
                                <div className="text-xs font-bold text-sf-primary flex items-center gap-1 pt-1">
                                    {t('labDirectory.workspace')} <ChevronRight size={13} />
                                </div>
                            </Link>
                        ))}
                    </div>
                </div>
            )}

            {/* ────────────────────────────────────────────────────────── */}
            {/* TAB 5: SETTINGS (Local Profile & Lifecycle Controls)       */}
            {/* ────────────────────────────────────────────────────────── */}
            {activeTab === 'settings' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                    <div>
                        <h2 className="text-lg font-black text-sf-text">{t('labDirectory.configuration')}</h2>
                        <p className="text-xs text-sf-muted mt-0.5">
                            {t('adminDetails.labSettingsHelp')}
                        </p>
                    </div>

                    {settingsMsg && (
                        <div className={`p-4 rounded-xl text-xs font-semibold flex items-center gap-2 ${
                            settingsMsg.type === 'success'
                                ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200 border border-emerald-200'
                                : 'bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 border border-rose-200'
                        }`}>
                            {settingsMsg.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                            <span>{settingsMsg.text}</span>
                        </div>
                    )}

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        {/* Profile Details Form */}
                        <form onSubmit={handleSaveSettings} className="p-6 rounded-2xl bg-sf-surface border border-sf-divider space-y-4">
                            <p className="text-sm">{t('policies.source')}: {t(`policies.sources.${workspace.lab.numberFormatSources?.decimal?.source}`)} / {t(`policies.sources.${workspace.lab.numberFormatSources?.thousands?.source}`)} · {t('policies.version')} {workspace.lab.policyVersion}</p>
                            <button type="button" className="text-sf-primary underline" onClick={() => setTab('policies')}>{t('policies.manage')}</button>
                            <div className="grid grid-cols-2 gap-4">
                                <label className="text-sm text-sf-text">{t('numbers.decimal', 'Decimal separator')}
                                    <select aria-label={t('numbers.decimal', 'Decimal separator')} value={settingsForm.decimalSeparator}
                                        onChange={e => setSettingsForm({ ...settingsForm, decimalSeparator: e.target.value })} className="block w-full border rounded p-2 bg-sf-canvas">
                                        <option value="" disabled>—</option><option value=".">.</option><option value=",">,</option>
                                    </select>
                                </label>
                                <label className="text-sm text-sf-text">{t('numbers.thousands', 'Thousands separator')}
                                    <select aria-label={t('numbers.thousands', 'Thousands separator')} value={settingsForm.thousandsSeparator}
                                        onChange={e => setSettingsForm({ ...settingsForm, thousandsSeparator: e.target.value })} className="block w-full border rounded p-2 bg-sf-canvas">
                                        <option value="">{t('numbers.noGrouping', 'Not configured')}</option>
                                        {[',', '.', ' ', "'"].map(value => <option key={value} value={value} disabled={value === settingsForm.decimalSeparator}>{value === ' ' ? t('numbers.space', 'Space') : value}</option>)}
                                    </select>
                                </label>
                            </div>
                            {numberFormatChanged && <label className="block text-sm">{t('policies.reason')}
                                <input required value={policyReason} onChange={e => setPolicyReason(e.target.value)} className="block w-full border rounded p-2 bg-sf-canvas" /></label>}
                            <h3 className="font-black text-sm text-sf-text uppercase tracking-wider">
                                {t('adminDetails.profileAndTime')}
                            </h3>

                            <div>
                                <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                    {t('adminDetails.laboratoryName')}
                                </label>
                                <input
                                    type="text"
                                    value={settingsForm.name}
                                    onChange={e => setSettingsForm({ ...settingsForm, name: e.target.value })}
                                    className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                        {t('adminDetails.city')}
                                    </label>
                                    <input
                                        type="text"
                                        value={settingsForm.city}
                                        onChange={e => setSettingsForm({ ...settingsForm, city: e.target.value })}
                                        className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                        {t('labManagement.settings.timezone', 'IANA Timezone')}
                                    </label>
                                    <select
                                        value={settingsForm.timezone}
                                        onChange={e => setSettingsForm({ ...settingsForm, timezone: e.target.value })}
                                        className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-xs text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                    >
                                        <option value="" disabled>
                                            {t('labManagement.settings.selectTimezone', '— Select configured IANA time zone —')}
                                        </option>
                                        {getIanaTimezones().map(tz => (
                                            <option key={tz} value={tz}>{tz}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                        {t('adminDetails.contactEmail')}
                                    </label>
                                    <input
                                        type="email"
                                        value={settingsForm.email}
                                        onChange={e => setSettingsForm({ ...settingsForm, email: e.target.value })}
                                        className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                        {t('adminDetails.phone')}
                                    </label>
                                    <input
                                        type="text"
                                        value={settingsForm.phone}
                                        onChange={e => setSettingsForm({ ...settingsForm, phone: e.target.value })}
                                        className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none"
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                    {t('adminDetails.physicalAddress')}
                                </label>
                                <textarea
                                    rows={2}
                                    value={settingsForm.address}
                                    onChange={e => setSettingsForm({ ...settingsForm, address: e.target.value })}
                                    className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-xs text-sf-text focus:ring-2 focus:ring-sf-primary outline-none resize-none"
                                />
                            </div>

                            <div>
                                <label className="block text-[11px] font-bold text-sf-muted mb-1 uppercase tracking-wider">
                                    {t('labManagement.settings.capacity', 'Monthly Sample Capacity (optional)')}
                                </label>
                                <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    placeholder={t('labManagement.settings.capacityPlaceholder', 'Unconstrained (leave blank)')}
                                    value={settingsForm.capacity}
                                    onChange={e => setSettingsForm({ ...settingsForm, capacity: e.target.value })}
                                    className="w-full px-3 py-2 bg-sf-canvas border border-sf-divider rounded-xl text-sm text-sf-text focus:ring-2 focus:ring-sf-primary outline-none font-mono"
                                />
                                <p className="text-[11px] text-sf-muted mt-1">
                                    {t('labManagement.settings.capacityHelp', 'Maximum planned sample throughput per month. Optional planning value; leaves intake unrestricted if blank.')}
                                </p>
                            </div>

                            <button
                                type="submit"
                                disabled={savingSettings}
                                className="px-6 py-2 bg-sf-primary text-white rounded-xl text-xs font-bold hover:bg-sf-primary/90 transition shadow-md shadow-sf-primary/20 disabled:opacity-50"
                            >
                                {savingSettings ? t('labManagement.settings.savingProfile', 'Saving Profile...') : t('labManagement.settings.saveProfile', 'Save Profile Changes')}
                            </button>
                        </form>

                        {/* Operational Status & Lifecycle Control */}
                        <div className="p-6 rounded-2xl bg-sf-surface border border-sf-divider space-y-4">
                            <h3 className="font-black text-sm text-sf-text uppercase tracking-wider">
                                {t('adminDetails.lifecycleStatus')}
                            </h3>

                            <div className="p-4 bg-sf-canvas rounded-xl border border-sf-divider space-y-2">
                                <div className="text-xs text-sf-muted uppercase tracking-wider">{t('adminDetails.currentState')}</div>
                                <div className="flex items-center gap-2">
                                    <span className={`w-2.5 h-2.5 rounded-full ${isPaused ? 'bg-amber-500' : 'bg-emerald-500'}`} />
                                    <span className="font-bold text-base text-sf-text">
                                        {isPaused ? 'PAUSED' : t('adminDetails.operational')}
                                    </span>
                                </div>
                                <p className="text-xs text-sf-muted">
                                    {isPaused
                                        ? t('adminDetails.writesPaused')
                                        : t('adminDetails.normalOperations')}
                                </p>
                            </div>

                            <div className="p-3.5 bg-sf-raised/50 rounded-xl border border-sf-divider text-xs text-sf-muted space-y-1.5">
                                <strong className="font-bold text-sf-text block">{t('adminDetails.antiCascade')}</strong>
                                <p>
                                    {t('adminDetails.antiCascadeHelp')}
                                </p>
                            </div>

                            {(user?.role === 'SUPER_ADMIN' || user?.role === 'MASTER_USER') ? (
                                <div className="space-y-2 pt-2">
                                    <button
                                        id="btn-lifecycle-action"
                                        type="button"
                                        onClick={() => {
                                            setLifecycleTargetState(isPaused ? 'ACTIVE' : 'PAUSED');
                                            setShowLifecycleModal(true);
                                        }}
                                        className={`w-full py-2.5 rounded-xl text-xs font-bold text-white transition shadow-md ${
                                            isPaused
                                                ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/20'
                                                : 'bg-amber-600 hover:bg-amber-700 shadow-amber-600/20'
                                        }`}
                                    >
                                        {isPaused ? t('adminDetails.reviewResume') : t('adminDetails.reviewPause')}
                                    </button>
                                </div>
                            ) : (
                                <div className="text-xs text-sf-muted italic">
                                    {t('adminDetails.authorizedTransitions')}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* ────────────────────────────────────────────────────────── */}
            {/* TAB: APPEARANCE (Lab Appearance Default)                   */}
            {/* ────────────────────────────────────────────────────────── */}
            {activeTab === 'appearance' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                    <div>
                        <h2 className="text-lg font-black text-sf-text">
                            {t('appearance.labHeading', 'Laboratory Appearance Default')}
                        </h2>
                        <p className="text-xs text-sf-muted mt-0.5">
                            {t('appearance.labDescription', 'Choose the default theme and mode for staff assigned to this laboratory. Personal choices and accessibility overrides remain intact.')}
                        </p>
                    </div>

                    <ThemeGallery
                        targetScope="lab"
                        targetLabId={selectedLabId}
                        targetLabName={workspace?.name || selectedLabId}
                    />
                </div>
            )}

            {/* ────────────────────────────────────────────────────────── */}
            {/* TAB 6: HISTORY (Scoped Audit Events)                       */}
            {/* ────────────────────────────────────────────────────────── */}
            {activeTab === 'history' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                    <div>
                        <h2 className="text-lg font-black text-sf-text">{t('labDirectory.changeHistory')}</h2>
                        <p className="text-xs text-sf-muted mt-0.5">
                            {t('adminDetails.auditHelp')}
                        </p>
                    </div>

                    <div className="p-6 rounded-2xl bg-sf-surface border border-sf-divider space-y-4">
                        <div className="space-y-3">
                            <div className="p-4 bg-sf-canvas border border-sf-divider rounded-xl">
                                <div className="text-[10px] font-black uppercase tracking-wider text-sf-muted">
                                    {t('adminDetails.recentFacilityActivity')}
                                </div>
                                <div className="font-bold text-sm text-sf-text mt-1">
                                    {t('adminDetails.governanceVerified')} {lab?.name}
                                </div>
                                <div className="text-xs text-sf-muted mt-1">
                                    {t('adminDetails.auditSafeguards')}
                                </div>
                            </div>
                        </div>

                        <div className="pt-2">
                            <Link
                                to={`/admin/audit?labId=${selectedLabId}`}
                                className="text-xs font-bold text-sf-primary hover:underline flex items-center gap-1"
                            >
                                {t('adminDetails.fullAudit')} <ChevronRight size={13} />
                            </Link>
                        </div>
                    </div>
                </div>
            )}

            {/* ────────────────────────────────────────────────────────── */}
            {/* MODALS                                                     */}
            {/* ────────────────────────────────────────────────────────── */}
            {showInviteModal && (
                <InviteStaffModal
                    isOpen={showInviteModal}
                    onClose={() => setShowInviteModal(false)}
                    onSuccess={() => {
                        fetchWorkspace(selectedLabId);
                    }}
                    defaultLabId={selectedLabId}
                    availableLabs={labs}
                />
            )}

            {showAccessReviewModal && targetUser && (
                <AccessReviewModal
                    isOpen={showAccessReviewModal}
                    user={targetUser}
                    currentLabId={selectedLabId}
                    onClose={() => {
                        setShowAccessReviewModal(false);
                        setTargetUser(null);
                    }}
                    onSuccess={({ message }) => {
                        showDialog({ title: t('adminDetails.accessUpdated'), message, type: 'success' });
                        fetchWorkspace(selectedLabId);
                    }}
                />
            )}

            {showRecoveryModal && targetUser && (
                <RecoveryLinkModal
                    isOpen={showRecoveryModal}
                    user={targetUser}
                    onClose={() => {
                        setShowRecoveryModal(false);
                        setTargetUser(null);
                    }}
                    onSuccess={() => {
                        fetchWorkspace(selectedLabId);
                    }}
                />
            )}

            {showSuspendModal && targetUser && (
                <SuspendUserModal
                    isOpen={showSuspendModal}
                    user={targetUser}
                    onClose={() => {
                        setShowSuspendModal(false);
                        setTargetUser(null);
                    }}
                    onSuccess={(msg) => {
                        showDialog({ title: t('adminDetails.accountUpdated'), message: msg, type: 'success' });
                        fetchWorkspace(selectedLabId);
                    }}
                />
            )}

            {showLifecycleModal && (
                <LabLifecycleModal
                    isOpen={showLifecycleModal}
                    lab={lab}
                    targetState={lifecycleTargetState}
                    onClose={() => {
                        setShowLifecycleModal(false);
                        setLifecycleTargetState(null);
                    }}
                    onSuccess={() => {
                        fetchWorkspace(selectedLabId);
                        fetchLabs();
                    }}
                />
            )}

            {/* Reissued Invitation Modal */}
            {reissuedModalData && (
                <div className="fixed inset-0 !m-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-2 sm:p-4 animate-in fade-in duration-200">
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="reissued-dialog-title"
                        className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-lg border border-sf-divider p-5 sm:p-6 space-y-4 max-h-[calc(100dvh-1rem)] max-h-[calc(100vh-1rem)] sm:max-h-[92vh] flex flex-col min-h-0 overflow-hidden"
                    >
                        <div className="flex items-center justify-between border-b border-sf-divider pb-3 shrink-0">
                            <div>
                                <div className="text-[10px] font-black uppercase tracking-widest text-emerald-600 dark:text-emerald-400">
                                    {t('labManagement.invitations.reissue.badge', 'Single-Use Activation Token')}
                                </div>
                                <h3 id="reissued-dialog-title" className="font-black text-base text-sf-text">
                                    {t('labManagement.invitations.reissue.title', 'Invitation Reissued')}
                                </h3>
                            </div>
                            <button onClick={() => setReissuedModalData(null)} aria-label={t('common.close')} className="p-1 text-sf-muted hover:text-sf-text">
                                <X size={16} />
                            </button>
                        </div>
                        <div className="space-y-4 overflow-y-auto flex-1 custom-scrollbar min-h-0 text-xs">
                            <p className="text-sf-muted">
                                {t('labManagement.invitations.reissue.description', 'A fresh single-use activation link has been generated for {{email}}. The previous link was revoked and can no longer be used.').replace('{{email}}', reissuedModalData.email)}
                            </p>
                            <div className="space-y-1.5">
                                <label className="text-[10px] font-black uppercase tracking-widest text-sf-muted block">
                                    {t('labManagement.invitations.reissue.link', 'Fresh Activation Link')}
                                </label>
                                <div className="flex items-center gap-2">
                                    <input
                                        readOnly
                                        value={reissuedModalData.activationUrl || `${window.location.origin}/activate?token=${reissuedModalData.token}`}
                                        className="w-full font-mono text-xs p-2.5 bg-sf-canvas border border-sf-divider rounded-xl text-sf-text truncate"
                                    />
                                    <button
                                        onClick={copyReissuedUrl}
                                        className="px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 transition shrink-0"
                                    >
                                        <Copy size={13} />
                                        {reissuedCopied ? t('labManagement.invitations.reissue.copied', 'Copied!') : t('labManagement.invitations.reissue.copy', 'Copy')}
                                    </button>
                                </div>
                                <div className="text-[11px] text-sf-muted flex items-center gap-1.5 mt-1">
                                    <Clock size={12} />
                                    <span>{t('labManagement.invitations.reissue.expiryNotice', 'Expires in 24 hours. Manual link: share directly with invitee (no automated email was sent).')}</span>
                                </div>
                            </div>
                        </div>
                        <div className="pt-2 border-t border-sf-divider flex justify-end shrink-0">
                            <button
                                onClick={() => setReissuedModalData(null)}
                                className="px-5 py-2 bg-sf-primary text-white rounded-xl text-xs font-bold hover:bg-sf-primary/90 transition"
                            >
                                {t('labManagement.invitations.reissue.done', 'Done')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Contextual Help Modal */}
            {showHelpModal && (
                <div className="fixed inset-0 !m-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-2 sm:p-4 animate-in fade-in duration-200">
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="help-guidance-title"
                        className="bg-sf-surface rounded-2xl shadow-2xl w-full max-w-lg border border-sf-divider max-h-[calc(100dvh-1rem)] max-h-[calc(100vh-1rem)] sm:max-h-[92vh] flex flex-col min-h-0 overflow-hidden"
                    >
                        <div className="p-4 sm:p-6 border-b border-sf-divider flex items-center justify-between shrink-0">
                            <h3 id="help-guidance-title" className="font-black text-base text-sf-text">{t('adminDetails.labGuidance')}</h3>
                            <button onClick={() => setShowHelpModal(false)} aria-label={t('common.close')} className="p-1 text-sf-muted hover:text-sf-text">
                                <X size={16} />
                            </button>
                        </div>
                        <div className="p-4 sm:p-6 space-y-4 text-xs text-sf-muted overflow-y-auto flex-1 custom-scrollbar min-h-0">
                            <p>
                                <strong>{t('adminDetails.peopleHeading')}</strong> {t('adminDetails.peopleHelp')}
                            </p>
                            <p>
                                <strong>{t('adminDetails.projectsHeading')}</strong> {t('adminDetails.projectsHelp')}
                            </p>
                            <p>
                                <strong>{t('adminDetails.lifecycleHeading')}</strong> {t('adminDetails.lifecycleHelp')}
                            </p>
                        </div>
                        <div className="p-3 sm:p-4 sm:px-6 border-t border-sf-divider bg-sf-canvas/50 flex justify-end shrink-0">
                            <button
                                onClick={() => setShowHelpModal(false)}
                                className="px-5 py-2 bg-sf-primary text-white rounded-xl text-xs font-bold"
                            >
                                {t('common.close')}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
