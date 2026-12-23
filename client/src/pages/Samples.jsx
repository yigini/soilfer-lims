import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useDialog } from '../context/DialogContext';
import SamplesHeader from '../components/samples/SamplesHeader';
import SamplesFilterBar from '../components/samples/SamplesFilterBar';
import SamplesFilterDrawer from '../components/samples/SamplesFilterDrawer';
import SamplesTable from '../components/samples/SamplesTable';
import BulkAssignmentDialog from '../components/sample/BulkAssignmentDialog';
import { ChevronLeft, ChevronRight, AlertTriangle, X, Printer, Trash2 } from 'lucide-react';
import LabelPrintDialog from '../components/common/LabelPrintDialog';
import ExportModal from '../components/common/ExportModal';
import LegacyBackfillModal from '../components/projects/LegacyBackfillModal';
import DisposalQueue from '../components/samples/DisposalQueue';
import deletableSampleStatuses from '../../../shared/deletableSampleStatuses.json';

const extractUrlState = (searchParams) => {
    const urlView = searchParams.get('view') || 'daily';
    const urlSearch = searchParams.get('search') || searchParams.get('q') || '';
    const urlFilters = {};

    if (searchParams.get('status')) urlFilters.status = searchParams.get('status');
    // #574: held samples only (open holds such as duplicate Kobo IDs).
    if (searchParams.get('held')) urlFilters.held = searchParams.get('held');
    if (searchParams.get('koboCheck')) urlFilters.koboCheck = searchParams.get('koboCheck');

    // Canonical 'projects' with fallback to 'project' or 'projectId'
    const projects = searchParams.get('projects') || searchParams.get('project') || searchParams.get('projectId');
    if (projects) urlFilters.projects = projects;

    // Canonical 'labs' with fallback to 'lab', 'labId', 'assignedLab'
    const labs = searchParams.get('labs') || searchParams.get('lab') || searchParams.get('labId') || searchParams.get('assignedLab');
    if (labs) urlFilters.labs = labs;

    // Canonical 'countries' with fallback to 'country'
    const countries = searchParams.get('countries') || searchParams.get('country');
    if (countries) urlFilters.countries = countries;

    return { view: urlView, search: urlSearch, filters: urlFilters };
};

const Samples = () => {
    const { token, user, hasPermission } = useAuth();
    const { showDialog } = useDialog();
    const { t } = useLanguage();
    const [searchParams, setSearchParams] = useSearchParams();

    // Data State
    const [data, setData] = useState([]);
    const [meta, setMeta] = useState({ page: 1, limit: 50, total: 0, pages: 1 });
    const [facets, setFacets] = useState({});
    const [loading, setLoading] = useState(false);

    // Initial Filter State from URL
    const initialUrlState = extractUrlState(searchParams);
    const [view, setView] = useState(() => initialUrlState.view);
    const [search, setSearch] = useState(() => initialUrlState.search);
    const [filters, setFilters] = useState(() => initialUrlState.filters);
    const [sort, setSort] = useState('attention');
    const [order, setOrder] = useState('desc');

    const searchRef = useRef(initialUrlState.search);
    const filtersRef = useRef(initialUrlState.filters);

    // UI State
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [selection, setSelection] = useState(() => new Map());
    const selected = [...selection.keys()];
    // Sample ID and project of each selected row, to open a box reception for samples still expected.
    const selectedRows = useRef(new Map());
    const navigate = useNavigate();
    const selectedDeletableIds = selected.filter(id => deletableSampleStatuses.includes(selection.get(id)));
    const [assignmentSelection, setAssignmentSelection] = useState(null);
    const [options, setOptions] = useState({
        projects: [], countries: [], labs: []
    });

    // Delete Flow State
    const [deleteTarget, setDeleteTarget] = useState(null); // ID pending confirmation
    const [deletingIds, setDeletingIds] = useState([]); // IDs in undo window
    const [undoTimers, setUndoTimers] = useState({}); // { id: timeoutId }
    const [countdowns, setCountdowns] = useState({}); // { id: remainingSeconds }
    const [printTarget, setPrintTarget] = useState(null); // Sample to print
    const [syncing, setSyncing] = useState(false); // Kobo sync in progress
    const [isExportModalOpen, setExportModalOpen] = useState(false);
    // The export takes the list's view and filters, so the CSV holds the samples the list shows.
    const exportFilters = useMemo(() => ({ ...filters, view }), [filters, view]);
    const [legacyModalOpen, setLegacyModalOpen] = useState(false);

    // Update options when facets change
    useEffect(() => {
        if (!facets) return;
        setOptions({
            projects: Object.keys(facets.projects || {}).map(k => ({ code: k, name: k })),
            countries: Object.keys(facets.countries || {}).map(k => ({ code: k, name: k })),
            labs: Object.keys(facets.labs || {}).map(k => ({ id: k, name: k }))
        });
    }, [facets]);

    const getSampleParams = useCallback((page, limit) => {
        const params = { page, limit, sort, order, search, view, ...filters };
        return Object.fromEntries(Object.entries(params).filter(([, value]) => value));
    }, [sort, order, search, view, filters]);

    const fetchData = useCallback(async () => {
        setLoading(true);
        try {
            const params = getSampleParams(meta.page, meta.limit);

            const res = await axios.get('/api/samples', {
                params,
                headers: { Authorization: `Bearer ${token}` }
            });

            setData(res.data.data);
            const visibleStatuses = new Map(res.data.data.map(sample => [sample.id, sample.status]));
            setSelection(previous => previous.size
                ? new Map([...previous].map(([id, status]) => [id, visibleStatuses.get(id) ?? status]))
                : previous);
            setMeta(res.data.meta);
            setFacets(res.data.facets || {});
        } catch (err) {
            console.error("Failed to fetch samples", err);
        } finally {
            setLoading(false);
        }
    }, [token, meta.page, meta.limit, getSampleParams]);

    // Synchronize component state when URL search parameters change (e.g. notification deep link navigation)
    useEffect(() => {
        const urlState = extractUrlState(searchParams);
        setView(prev => (prev !== urlState.view ? urlState.view : prev));
        setSearch(prev => {
            if (prev !== urlState.search) {
                searchRef.current = urlState.search;
                return urlState.search;
            }
            return prev;
        });
        setFilters(prev => {
            const prevKeys = Object.keys(prev);
            const newKeys = Object.keys(urlState.filters);
            if (prevKeys.length === newKeys.length && prevKeys.every(k => prev[k] === urlState.filters[k])) {
                return prev;
            }
            filtersRef.current = urlState.filters;
            return urlState.filters;
        });
        setMeta(prev => (prev.page === 1 ? prev : { ...prev, page: 1 }));
    }, [searchParams]);

    const handleViewChange = (newView) => {
        setView(newView);
        // Clear quick status filter when changing views so the selected view takes effect
        const nextFilters = { ...filtersRef.current };
        delete nextFilters.status;
        filtersRef.current = nextFilters;
        setFilters(nextFilters);
        setMeta(prev => ({ ...prev, page: 1 }));

        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (newView === 'daily') {
                next.delete('view');
            } else {
                next.set('view', newView);
            }
            // Status is intentionally cleared when switching views
            next.delete('status');

            // Explicitly preserve current search
            const currentSearch = searchRef.current;
            if (currentSearch && currentSearch.trim()) {
                next.set('search', currentSearch.trim());
            } else {
                next.delete('search');
                next.delete('q');
            }

            // Explicitly preserve advanced filters (projects, labs, countries)
            ['projects', 'labs', 'countries'].forEach(key => {
                if (nextFilters[key]) {
                    next.set(key, nextFilters[key]);
                } else {
                    next.delete(key);
                }
            });
            next.delete('project');
            next.delete('projectId');
            next.delete('lab');
            next.delete('labId');
            next.delete('assignedLab');
            next.delete('country');

            return next;
        }, { replace: true });
    };

    useEffect(() => {
        if (deletingIds.length === 0) return;

        const interval = setInterval(() => {
            setCountdowns(prev => {
                const updated = { ...prev };
                Object.keys(updated).forEach(id => {
                    if (updated[id] > 0) updated[id] -= 1;
                });
                return updated;
            });
        }, 1000);

        return () => clearInterval(interval);
    }, [deletingIds]);

    useEffect(() => {
        fetchData();
    }, [fetchData]);

    // Sync from Kobo
    const handleSync = async () => {
        setSyncing(true);
        try {
            const res = await axios.post('/api/kobo/sync-all', {}, {
                headers: { Authorization: `Bearer ${token}` }
            });
            const newCount = res.data.newSamples || 0;
            const skipped = res.data.skipped || 0;
            if (newCount > 0) {
                showDialog({
                    title: t('common.success', 'Sync Complete'),
                    message: t('forms.syncSuccess', `Successfully synced ${newCount} new sample(s) from Kobo.`),
                    type: 'success'
                });
                fetchData(); // Refresh the table
            } else {
                showDialog({
                    title: t('common.success', 'Sync Complete'),
                    message: t('forms.syncNoNew', 'No new samples found in Kobo. All samples are already in the system.'),
                    type: 'info'
                });
            }
        } catch (err) {
            console.error('Sync failed:', err);
            showDialog({
                title: t('common.error', 'Sync Failed'),
                message: err.response?.data?.error || err.message,
                type: 'error'
            });
        } finally {
            setSyncing(false);
        }
    };

    // Handlers
    const handleSort = (field, newOrder) => {
        setSort(field);
        setOrder(newOrder);
    };

    const handlePageChange = (newPage) => {
        if (newPage > 0 && newPage <= meta.pages) setMeta(prev => ({ ...prev, page: newPage }));
    };

    const handleSearchChange = (val) => {
        const cleanVal = (val || '').trim();
        searchRef.current = val || '';
        setSearch(val || '');
        setMeta(prev => ({ ...prev, page: 1 }));
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (cleanVal) {
                next.set('search', cleanVal);
            } else {
                next.delete('search');
                next.delete('q');
            }
            return next;
        }, { replace: true });
    };

    const handleQuickFilter = (param, value) => {
        const current = filtersRef.current[param] || '';
        let currentList = current ? current.split(',').map(v => v.trim()) : [];
        const incomingList = String(value).split(',').map(v => v.trim());

        // For multi-value filters (like "Complete"), we toggle based on whether 
        // ALL incoming values are already present.
        const allPresent = incomingList.every(v => currentList.includes(v));

        let newList;
        if (allPresent) {
            // Remove all values in the incoming set
            newList = currentList.filter(v => !incomingList.includes(v));
        } else {
            // Add any missing values from the incoming set
            const toAdd = incomingList.filter(v => !currentList.includes(v));
            newList = [...currentList, ...toAdd];
        }

        const nextVal = newList.join(',');
        const nextFilters = { ...filtersRef.current };
        if (nextVal) {
            nextFilters[param] = nextVal;
        } else {
            delete nextFilters[param];
        }
        filtersRef.current = nextFilters;
        setFilters(nextFilters);
        setMeta(prev => ({ ...prev, page: 1 }));

        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (nextVal) {
                next.set(param, nextVal);
            } else {
                next.delete(param);
            }
            if (param === 'projects') { next.delete('project'); next.delete('projectId'); }
            if (param === 'labs') { next.delete('lab'); next.delete('labId'); next.delete('assignedLab'); }
            if (param === 'countries') { next.delete('country'); }
            return next;
        }, { replace: true });
    };

    const handleAdvancedApply = (newFilters) => {
        filtersRef.current = newFilters;
        setFilters(newFilters);
        setMeta(prev => ({ ...prev, page: 1 }));
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            ['status', 'projects', 'labs', 'countries'].forEach(key => {
                if (newFilters[key]) {
                    next.set(key, newFilters[key]);
                } else {
                    next.delete(key);
                }
            });
            next.delete('project');
            next.delete('projectId');
            next.delete('lab');
            next.delete('labId');
            next.delete('assignedLab');
            next.delete('country');
            return next;
        }, { replace: true });
    };

    const handleReset = () => {
        filtersRef.current = {};
        searchRef.current = '';
        setFilters({});
        setSearch('');
        setMeta(prev => ({ ...prev, page: 1 }));
        setSearchParams(prev => {
            const next = new URLSearchParams();
            if (view && view !== 'daily') {
                next.set('view', view);
            }
            return next;
        }, { replace: true });
    };
    const handleSelect = (id, checked) => {
        setSelection(previous => {
            const next = new Map(previous);
            const row = data.find(sample => sample.id === id);
            if (checked) { next.set(id, row?.status); if (row) selectedRows.current.set(id, row); }
            else { next.delete(id); selectedRows.current.delete(id); }
            return next;
        });
    };
    const handleSelectAll = (checked) => {
        selectedRows.current = new Map(checked ? data.map(sample => [sample.id, sample]) : []);
        setSelection(new Map(checked ? data.map(sample => [sample.id, sample.status]) : []));
    };
    // Expected samples have not arrived: they are received (as a box), not given to technicians.
    const isExpectedView = view === 'expected';
    // A sample with a Kobo record to check, or on hold, can't be received until that is resolved.
    const blockedForReceipt = selected.map(id => selectedRows.current.get(id)).filter(row => row && (row.koboCheck || row.held));
    const handleReceiveSelected = () => {
        const rows = selected.map(id => selectedRows.current.get(id)).filter(Boolean);
        if (rows.some(row => row.koboCheck || row.held)) return;
        const projects = [...new Set(rows.map(row => row.projectCode).filter(Boolean))];
        if (!rows.length) return;
        // Always the batch window, also for one sample (a box of one bag): one way to receive expected samples.
        if (projects.length !== 1 || rows.some(row => !row.projectCode)) {
            showDialog({ title: t('samples.receiveExpected.oneProjectTitle', 'One project per box'),
                message: t('samples.receiveExpected.oneProject', 'A box is received for one project. Select expected samples of a single project.'), type: 'info' });
            return;
        }
        const params = new URLSearchParams({ mode: 'CONSIGNMENT', project: projects[0], expected: rows.map(row => row.originalId).join(',') });
        navigate(`/reception?${params.toString()}`);
    };

    // --- Delete Flow ---

    // Deletes are kept to samples still at intake on purpose: once a sample is accepted
    // its custody and work history must stay traceable. Explain that in plain words.
    const deleteErrorMessage = (err, fallback) => {
        const code = err.response?.data?.error;
        const known = {
            ILLEGAL_STATUS_TRANSITION: 'samples.deleteBlockedAccepted',
            CANNOT_DELETE_SAMPLE_WITH_RESULTS: 'samples.deleteBlockedResults',
            ACTIVE_WORK_IN_PROGRESS: 'samples.deleteBlockedWork',
            SAMPLE_CUSTODY_RETAINED: 'samples.deleteBlockedCustody'
        };
        if (known[code]) return t(known[code]);
        return err.response?.data?.message || (typeof code === 'string' ? code : null) || fallback;
    };
    const blockedSelectedCount = selected.length - selectedDeletableIds.length;

    const initiateDelete = (id) => {
        setDeleteTarget(id);
    };

    const confirmDelete = () => {
        if (!deleteTarget) return;
        const id = deleteTarget;
        setDeleteTarget(null);

        // Add to deleting list (Visual Strikethrough)
        setDeletingIds(prev => [...prev, id]);
        setCountdowns(prev => ({ ...prev, [id]: 10 }));

        // Start Timer
        const timer = setTimeout(() => {
            performFinalDelete(id);
        }, 10000); // 10 seconds

        setUndoTimers(prev => ({ ...prev, [id]: timer }));
    };

    const undoDelete = (id) => {
        // Clear Timer
        if (undoTimers[id]) {
            clearTimeout(undoTimers[id]);
            setUndoTimers(prev => {
                const updated = { ...prev };
                delete updated[id];
                return updated;
            });
        }
        setCountdowns(prev => {
            const updated = { ...prev };
            delete updated[id];
            return updated;
        });
        // Remove from deleting UI
        setDeletingIds(prev => prev.filter(mid => mid !== id));
    };

    const performFinalDelete = async (id) => {
        try {
            await axios.delete(`/api/samples/${id}`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            // Check if user is still on page, refresh if so
            // We blindly refresh. But ideally we remove from 'data' locally to avoid jump
            // For now refresh is safest.
            fetchData();
        } catch (err) {
            console.error("Failed to delete sample", err);
            const msg = deleteErrorMessage(err, t('samples.deleteFailed'));
            showDialog({ title: t('common.error', 'Error'), message: msg, type: 'error' });
            // Revert UI if failed
            undoDelete(id);
        } finally {
            // Cleanup timer ref
            setUndoTimers(prev => {
                const newT = { ...prev };
                delete newT[id];
                return newT;
            });
            setCountdowns(prev => {
                const updated = { ...prev };
                delete updated[id];
                return updated;
            });
            setDeletingIds(prev => prev.filter(mid => mid !== id));
        }
    };

    const handleBatchDelete = async () => {
        if (!selectedDeletableIds.length) return;
        if (!window.confirm(t('samples.batchDeleteConfirm', { count: selectedDeletableIds.length }))) return;

        setLoading(true);
        try {
            const res = await axios.post('/api/samples/batch-delete', { ids: selectedDeletableIds }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            showDialog({ title: t('common.success', 'Success'), message: res.data.message || 'Samples deleted successfully', type: 'success' });
            setSelection(new Map());
            fetchData();
        } catch (err) {
            console.error("Batch delete failed", err);
            const message = deleteErrorMessage(err, t('samples.batchDeleteFailed'));
            showDialog({ title: t('common.error', 'Error'), message, type: 'error' });
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="p-6 max-w-[1600px] mx-auto min-h-screen relative">
            {/* Floating Bulk Actions Bar */}
            {selected.length > 0 && user?.role === 'SUPER_ADMIN' && (
                <div className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[100] animate-in slide-in-from-bottom-8 duration-300 w-[calc(100%-2rem)] max-w-lg md:w-auto md:max-w-none">
                    <div className="bg-sf-raised border border-sf-divider shadow-2xl rounded-2xl px-4 md:px-6 py-3 md:py-4 backdrop-blur-xl text-sf-text md:max-w-xl" data-testid="samples-bulk-bar">
                        <div className="flex items-center gap-4 md:gap-6">
                        <div className="flex items-center gap-3 border-r border-sf-divider pr-4 md:pr-6 whitespace-nowrap">
                            <span className="text-sf-text font-medium text-sm">{t('samples.samplesSelected', { count: selected.length })}</span>
                        </div>

                        <div className="flex items-center gap-4">
                            <button
                                onClick={handleBatchDelete}
                                disabled={loading || !selectedDeletableIds.length}
                                title={blockedSelectedCount > 0 ? t('samples.deleteOnlyIntakeHint') : undefined}
                                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white transition-all duration-200 font-semibold text-sm disabled:opacity-50 disabled:cursor-not-allowed group"
                            >
                                <Trash2 size={18} className="transition-transform group-hover:scale-110" />
                                <span>{t('samples.batchDelete', 'Batch Delete')}</span>
                            </button>

                            <button
                                onClick={() => setSelection(new Map())}
                                className="text-sf-muted hover:text-sf-text transition-colors text-sm font-medium px-2"
                            >
                                {t('common.cancel', 'Cancel')}
                            </button>
                        </div>
                        </div>
                        {blockedSelectedCount > 0 && (
                            <p className="mt-2 text-xs leading-relaxed text-sf-muted" role="note" data-testid="samples-bulk-delete-note">
                                {t('samples.deleteSomeBlocked', { count: blockedSelectedCount })}{' '}
                                {t('samples.deleteOnlyIntakeHint')}
                            </p>
                        )}
                    </div>
                </div>
            )}
            <SamplesHeader
                facets={facets}
                onSync={handleSync}
                onExport={() => setExportModalOpen(true)}
                onLegacyBackfill={() => setLegacyModalOpen(true)}
                loadingSync={syncing}
                onToggleQuickFilter={handleQuickFilter}
            />

            {hasPermission('DISPOSE_SAMPLE') && <DisposalQueue />}
            <SamplesFilterBar
                search={search}
                onSearchChange={handleSearchChange}
                activeFilters={filters}
                onToggleQuickFilter={handleQuickFilter}
                onOpenAdvanced={() => setDrawerOpen(true)}
                onReset={handleReset}
                totalResults={meta.total}
                facets={facets}
                page={meta.page}
                pages={meta.pages}
                onPageChange={handlePageChange}
                view={view}
                onViewChange={handleViewChange}
                views={facets.views}
            />

            {isExpectedView && hasPermission('RECEIVE_SAMPLE') && (
                <div className="mb-3 flex flex-wrap items-center gap-3" data-testid="expected-receive-bar">
                    <button type="button" disabled={!selected.length || loading || blockedForReceipt.length > 0} data-testid="receive-expected-selected"
                        className="rounded bg-sf-primary px-3 py-2 text-sm font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed"
                        onClick={handleReceiveSelected}>
                        {t('samples.receiveExpected.button', { count: selected.length }, `Receive ${selected.length} samples awaiting arrival`)}
                    </button>
                    {blockedForReceipt.length > 0 ? (
                        <div role="alert" data-testid="receive-expected-blocked" className="flex flex-wrap items-center gap-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
                            <AlertTriangle size={14} />
                            <span>{t('samples.receiveExpected.blocked', { count: blockedForReceipt.length, ids: blockedForReceipt.map(row => row.originalId).join(', ') },
                                `Can't be received yet (Kobo record to check or on hold): ${blockedForReceipt.map(row => row.originalId).join(', ')}`)}</span>
                            <button type="button" className="font-bold underline" onClick={() => navigate('/reception/field-check')}>
                                {t('batchReception.openKoboCheck', 'Open Check Kobo records')}</button>
                            <button type="button" data-testid="unselect-blocked" className="font-bold underline" onClick={() => {
                                for (const row of blockedForReceipt) handleSelect(row.id, false);
                            }}>{t('samples.receiveExpected.unselectBlocked', 'Unselect them')}</button>
                        </div>
                    ) : (
                        <span className="text-xs text-sf-muted">{t('samples.receiveExpected.help', 'Opens a box reception with these samples. Work is assigned once the samples are received.')}</span>
                    )}
                </div>
            )}
            {!isExpectedView && hasPermission('ASSIGN_WORK') && (
                <div className="mb-3 flex flex-wrap items-center gap-3">
                    <button type="button" disabled={!selected.length || loading}
                        className="rounded bg-sf-primary px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                        onClick={() => setAssignmentSelection({ sampleIds: selected })}>
                        {t('bulkAssignment.assignSelected', { count: selected.length })}
                    </button>
                    <button type="button" disabled={!meta.total || loading}
                        className="rounded border border-sf-divider px-3 py-2 text-sm font-semibold disabled:opacity-50"
                        onClick={() => setAssignmentSelection({ sampleQuery: getSampleParams(1, 100) })}>
                        {t('bulkAssignment.selectFiltered')}
                    </button>
                </div>
            )}

            <SamplesTable
                data={data}
                sort={sort}
                order={order}
                onSort={handleSort}
                selected={selected}
                onSelect={handleSelect}
                onSelectAll={handleSelectAll}
                canDelete={user && user.role === 'SUPER_ADMIN'}
                onDelete={initiateDelete}
                deletingIds={deletingIds}
                onPrintLabel={(sample) => setPrintTarget(sample)}
                loading={loading}
            />

            {assignmentSelection && hasPermission('ASSIGN_WORK') && <BulkAssignmentDialog
                selection={assignmentSelection} onClose={() => setAssignmentSelection(null)}
                onAssigned={() => { setSelection(new Map()); fetchData(); }} />}

            <LabelPrintDialog
                isOpen={!!printTarget}
                onClose={() => setPrintTarget(null)}
                sample={printTarget}
            />

            {/* Pagination ... */}
            <div className="flex justify-between items-center mt-4 border-t border-sf-divider pt-4">
                <span className="text-sm text-sf-muted">
                    {meta.total > 0
                        ? `Showing ${(meta.page - 1) * meta.limit + 1} to ${Math.min(meta.page * meta.limit, meta.total)} of ${meta.total} entries`
                        : 'No entries found'}
                </span>
                <div className="flex gap-2">
                    <button
                        onClick={() => handlePageChange(meta.page - 1)}
                        disabled={meta.page === 1}
                        className="p-2 rounded border border-sf-divider disabled:opacity-50 hover:bg-sf-canvas text-sf-text transition"
                    >
                        <ChevronLeft size={16} />
                    </button>
                    <button
                        onClick={() => handlePageChange(meta.page + 1)}
                        disabled={meta.page === meta.pages}
                        className="p-2 rounded border border-sf-divider disabled:opacity-50 hover:bg-sf-canvas text-sf-text transition"
                    >
                        <ChevronRight size={16} />
                    </button>
                </div>
            </div>

            <SamplesFilterDrawer
                isOpen={drawerOpen}
                onClose={() => setDrawerOpen(false)}
                filters={filters}
                onApply={handleAdvancedApply}
                onReset={handleReset}
                options={options}
            />

            {/* Confirmation Modal */}
            {deleteTarget && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
                    <div className="bg-sf-surface rounded-lg shadow-xl p-6 max-w-md w-full mx-4 border border-sf-divider">
                        <div className="flex items-center gap-3 text-red-600 mb-4">
                            <AlertTriangle size={24} />
                            <h3 className="text-lg font-bold text-sf-text">{t('samples.deleteSample', 'Delete Sample?')}</h3>
                        </div>
                        <p className="text-sf-muted mb-6">
                            {t('samples.deleteConfirm', 'Are you sure you want to delete this sample? This action will permanently remove all associated work items and audit logs.')}
                        </p>
                        <div className="flex justify-end gap-3">
                            <button
                                onClick={() => setDeleteTarget(null)}
                                className="px-4 py-2 text-sf-text hover:bg-sf-canvas border border-sf-divider rounded transition"
                            >
                                {t('common.cancel', 'Cancel')}
                            </button>
                            <button
                                onClick={confirmDelete}
                                className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700 transition font-medium"
                            >
                                {t('common.delete', 'Delete')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Undo Toast */}
            {deletingIds.length > 0 && (
                <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 flex flex-col gap-2 z-50">
                    {deletingIds.map(id => (
                        <div key={id} className="bg-sf-raised text-sf-text border border-sf-divider px-4 py-3 rounded-lg shadow-lg flex items-center gap-4 animate-in slide-in-from-bottom duration-300">
                            <span>{t('samples.sampleDeleted', 'Sample deleted.')}</span>
                            <button
                                onClick={() => undoDelete(id)}
                                className="text-indigo-400 font-bold hover:text-indigo-300 hover:underline"
                            >
                                Undo ({countdowns[id] || 0}s)
                            </button>
                            <button onClick={() => undoDelete(id)} className="ml-2 text-gray-500 hover:text-white">
                                <X size={16} />
                            </button>
                        </div>
                    ))}
                </div>
            )}
            {/* EXPORT MODAL */}
            <ExportModal
                isOpen={isExportModalOpen}
                onClose={() => setExportModalOpen(false)}
                currentFilters={exportFilters}
                searchQuery={search}
            />

            {/* PRE-DELIVERY HISTORICAL ANALYSIS BACKFILL MODAL */}
            <LegacyBackfillModal
                isOpen={legacyModalOpen}
                onClose={() => setLegacyModalOpen(false)}
                projects={options.projects}
            />
        </div>
    );
};

export default Samples;
