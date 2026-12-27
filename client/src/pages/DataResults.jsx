import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { Download, Filter, Search, FlaskConical, Table, CheckCircle, FileText, XCircle, Eye, AlertTriangle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDialog } from '../context/DialogContext';
import { useNotifications } from '../context/NotificationContext';
import { useLanguage } from '../context/LanguageContext';
import * as XLSX from 'xlsx';
import SpectraViewer from '../components/SpectraViewer';
import InfoTooltip from '../components/common/InfoTooltip';
import { resultRowsBySample } from '../utils/resultRowsBySample';
import { spectraTable, spectraCsv } from '../utils/spectraTables';

// A spectrum has thousands of columns; more than this makes the browser run out of memory with Excel.
const EXCEL_MAX_SPECTRA = 400;

// Where a sample's results stand (server: sampleLifecycleStage.resultStage), grouped for the status filter.
const RESULT_STAGE_GROUPS = [
    { key: 'noResults', stages: ['WAITING_TO_START', 'IN_PREPARATION', 'PROCESSING'] },
    { key: 'incomplete', stages: ['PARTLY_ACCEPTED'] },
    { key: 'inReview', stages: ['SUBMITTED_PARTIAL', 'SUBMITTED_FULL'] },
    { key: 'final', stages: ['APPROVED'] },
    { key: 'sampleClosed', stages: ['ARCHIVED', 'DISPOSED'] }
];
const RESULT_STAGE_LABELS = {
    WAITING_TO_START: 'Received – waiting to start',
    IN_PREPARATION: 'In preparation (drying / grinding)',
    PROCESSING: 'In analysis – no results yet',
    PARTLY_ACCEPTED: 'In analysis – some results accepted',
    SUBMITTED_PARTIAL: 'Some results submitted – awaiting review',
    SUBMITTED_FULL: 'All results submitted – awaiting approval',
    APPROVED: 'Results approved (final)',
    ARCHIVED: 'Sample archived',
    DISPOSED: 'Sample disposed'
};
const RESULT_STAGE_GROUP_LABELS = { noResults: 'No results yet', incomplete: 'Results incomplete', inReview: 'Results under review', final: 'Results final', sampleClosed: 'Physical sample closed' };

const DataResults = () => {
    const { user } = useAuth();
    const { t } = useLanguage();
    const { showDialog } = useDialog();
    const { subscribeToEvent } = useNotifications();
    const [data, setData] = useState([]);
    const [columns, setColumns] = useState([]);
    const [loading, setLoading] = useState(true);

    // SPECTRA VIEWER STATE
    const [selectedScan, setSelectedScan] = useState(null);
    const [availableScans, setAvailableScans] = useState([]); // All scans for multi-scan selector
    const [viewerLoading, setViewerLoading] = useState(false);

    const loadScanDetail = async (scanSummary) => {
        const detailRes = await axios.get(`/api/spectral/${scanSummary.id}`);
        const chartData = detailRes.data.wavelengths.map((w, i) => ({
            wavelength: w,
            absorbance: detailRes.data.values ? detailRes.data.values[i] : 0
        }));
        setSelectedScan({ ...detailRes.data, chartData });
    };

    const handleViewSpectra = async (sampleId, key) => {
        setViewerLoading(true);
        try {
            let modality = 'NIR';
            if (key === 'SPEC_MIR' || key === 'MIR Soil Spectra') {
                modality = 'MIR';
            }

            const searchRes = await axios.get('/api/spectral', {
                params: { sampleId, search: sampleId, modality }
            });

            const scans = searchRes.data.data;
            if (!scans || scans.length === 0) {
                showDialog({ title: 'No Data', message: 'No spectral data found for this analysis.', type: 'info' });
                return;
            }

            setAvailableScans(scans);

            // Prefer the most recent approved scan, fallback to most recent overall
            const approvedScan = scans.find(s => s.status === 'APPROVED');
            const bestScan = approvedScan || scans[0];

            await loadScanDetail(bestScan);

        } catch (e) {
            console.error(e);
            showDialog({ title: 'Load Failed', message: 'Failed to load spectral data: ' + e.message, type: 'error' });
        } finally {
            setViewerLoading(false);
        }
    };

    const handleScanSwitch = async (scanId) => {
        const scan = availableScans.find(s => s.id === scanId);
        if (!scan) return;
        setViewerLoading(true);
        try {
            await loadScanDetail(scan);
        } catch (e) {
            console.error(e);
        } finally {
            setViewerLoading(false);
        }
    };

    const handleDownload = () => {
        if (!selectedScan) return;

        const headers = ["Wavelength,Absorbance"];
        const rows = selectedScan.wavelengths.map((w, i) =>
            `${w},${selectedScan.values ? selectedScan.values[i] : 0}`
        );
        const csvContent = "data:text/csv;charset=utf-8," + [headers, ...rows].join("\n");
        const encodedUri = encodeURI(csvContent);
        const link = document.createElement("a");
        link.setAttribute("href", encodedUri);
        link.setAttribute("download", `${selectedScan.labId}_${selectedScan.modality}_${selectedScan.id}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    // Filters
    const [projectFilter, setProjectFilter] = useState('');
    const [countryFilter, setCountryFilter] = useState('');
    const [analysisType, setAnalysisType] = useState('ALL'); // 'ALL', 'SPECTRAL', 'WET_CHEM'
    const [search, setSearch] = useState('');
    const [profileFilter, setProfileFilter] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [originFilter, setOriginFilter] = useState('');   // '', 'LIMS', 'HISTORICAL'
    const [sampleCount, setSampleCount] = useState({ total: 0, shown: 0 });
    const [stageCounts, setStageCounts] = useState({});
    // Sample columns come from the server in English; analysis columns keep their analysis names.
    const columnLabel = col => col.isResult ? col.label : t(`dataResults.columnLabels.${col.key}`, col.label);
    const stageLabel = stage => stage ? t(`dataResults.stages.${stage}`, RESULT_STAGE_LABELS[stage] || stage) : '';
    const [profiles, setProfiles] = useState([]);
    const [projects, setProjects] = useState([]);

    useEffect(() => {
        axios.get('/api/projects').then(res => setProjects(Array.isArray(res.data) ? res.data : [])).catch(() => setProjects([]));
    }, []);

    // Column Visibility
    const [visibleColumns, setVisibleColumns] = useState({
        labId: true,
        originalId: true,
        project: true,
        stage: true,
        replicateNo: true
        // Dynamic results default to true (handled in render)
    });
    const [showColumnMenu, setShowColumnMenu] = useState(false);

    useEffect(() => {
        fetchData();
    }, [projectFilter, countryFilter, analysisType, statusFilter, originFilter]);

    // Real-time: subscribe to WORKITEM_CHANGED + SPECTRAL_UPDATE for instant refresh
    const refetchTimerRef = useRef(null);
    useEffect(() => {
        if (!subscribeToEvent) return;
        const debouncedRefetch = () => {
            if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
            refetchTimerRef.current = setTimeout(() => fetchData(), 1000);
        };
        const unsubs = [
            subscribeToEvent('WORKITEM_CHANGED', debouncedRefetch),
            subscribeToEvent('SPECTRAL_UPDATE', debouncedRefetch),
        ];
        return () => {
            unsubs.forEach(u => u && u());
            if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
        };
    }, [subscribeToEvent]);

    const fetchData = async () => {
        setLoading(true);
        try {
            const params = {};
            if (projectFilter) params.project = projectFilter;
            if (countryFilter) params.country = countryFilter;
            if (analysisType !== 'ALL') params.analysisType = analysisType;
            if (statusFilter) params.status = statusFilter;
            if (originFilter) params.origin = originFilter;

            const res = await axios.get('/api/data-results', { params });
            setData(resultRowsBySample(res.data.data));   // one row per sample
            setColumns(res.data.columns);
            setProfiles(res.data.profiles || []);
            setStageCounts(res.data.stageCounts || {});
            setSampleCount({ total: res.data.totalSamples || 0, shown: res.data.shownSamples || 0 });
        } catch (e) {
            console.error(e);
        } finally {
            setLoading(false);
        }
    };

    const setColumnVisible = (key, visible) => {
        setVisibleColumns(prev => ({ ...prev, [key]: visible }));
    };

    // The page filters, for the downloads.
    const exportParams = params => {
        if (projectFilter) params.project = projectFilter;
        if (countryFilter) params.country = countryFilter;
        if (analysisType !== 'ALL') params.analysisType = analysisType;
        if (profileFilter) params.profile = profileFilter;
        if (statusFilter) params.status = statusFilter;
        if (originFilter) params.origin = originFilter;
        if (search) params.search = search;
        return params;
    };
    const exportErrorText = e => {
        const { code, count, limit, error } = e.response?.data || {};
        if (code === 'TOO_MANY_SAMPLES') return t('dataResults.tooManySamples', { count, limit });
        return code === 'TOO_MANY_SPECTRA' ? t('dataResults.tooManySpectra', { count, limit }) : error || e.message;
    };
    // Approved spectra of the samples shown, with the plain-language status in the user's language.
    const fetchSpectra = async limit => {
        const payload = (await axios.get('/api/data-results', { params: exportParams({ format: 'spectra', ...(limit && { limit }) }) })).data;
        for (const group of payload.groups) for (const row of group.rows) row.sample['Status description'] = stageLabel(row.sample['Status description']);
        return payload;
    };
    const tellUnreadable = payload => {
        if (!payload?.unreadable?.length) return false;
        showDialog({ title: t('dataResults.unreadableTitle'), message: t('dataResults.unreadableSpectra', { samples: payload.unreadable.join(', ') }), type: 'info' });
        return true;
    };
    const saveCsv = (csv, filename) => {
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
        const link = document.createElement('a');
        link.setAttribute('href', url);
        link.setAttribute('download', filename);
        link.click();
        URL.revokeObjectURL(url);
    };

    // One row per approved spectrum: sample, scan details, chemistry, and one column per wavelength.
    // Spectra with another modality, quantity or axis go to their own file.
    const handleSpectraCsv = async () => {
        try {
            const payload = await fetchSpectra();
            for (const group of payload.groups) saveCsv(spectraCsv(payload, group), `Chemistry_and_spectra_${group.name.replace(/[^\w-]+/g, '_')}.csv`);
            if (!tellUnreadable(payload) && !payload.groups.length) {
                showDialog({ title: t('dataResults.exportEmptyTitle', 'Nothing to export'), message: t('dataResults.noApprovedSpectra'), type: 'info' });
            }
        } catch (e) {
            showDialog({ title: t('dataResults.exportFailed', 'Export failed'), message: exportErrorText(e), type: 'error' });
        }
    };

    // Export by analytical profile: samples with the same analyses, methods and units share one
    // header; each result column names its analysis, method and unit. Excel: one sheet per profile
    // plus a "Methods" sheet. CSV: one profile.
    const handleExport = async (type) => {
        if (type === 'csv' && analysisType === 'SPECTRAL') return handleSpectraCsv();
        if (type === 'csv' && !profileFilter && profiles.length > 1) {
            showDialog({ title: t('dataResults.csvNeedsProfileTitle', 'Choose an analysis profile'),
                message: t('dataResults.csvNeedsProfile', 'A CSV file holds one table. Choose an analysis profile, or use Excel to get one sheet per profile.'), type: 'info' });
            return;
        }
        const withSpectra = type === 'xlsx' && ['ALL', 'SPECTRAL'].includes(analysisType);
        let payload = {}, spectra = null, spectraLeftOut = null;
        try {
            if (analysisType !== 'SPECTRAL') payload = (await axios.get('/api/data-results', { params: exportParams({ format: 'profiles' }) })).data;
            if (withSpectra) {
                try {
                    spectra = await fetchSpectra(EXCEL_MAX_SPECTRA);
                } catch (e) {
                    // Too many spectra must not stop the chemistry; the user is told they are not in the file.
                    if (e.response?.data?.code !== 'TOO_MANY_SPECTRA' || analysisType === 'SPECTRAL') throw e;
                    spectraLeftOut = exportErrorText(e);
                }
            }
        } catch (e) {
            showDialog({ title: t('dataResults.exportFailed', 'Export failed'), message: exportErrorText(e), type: 'error' });
            return;
        }
        const chosen = payload.profiles || [];
        if (!chosen.length && !spectra?.groups.length) {
            if (spectraLeftOut) showDialog({ title: t('dataResults.exportFailed', 'Export failed'), message: spectraLeftOut, type: 'error' });
            else if (!tellUnreadable(spectra)) showDialog({ title: t('dataResults.exportEmptyTitle', 'Nothing to export'), message: t('dataResults.exportEmpty', 'No samples with analyses match the current filters.'), type: 'info' });
            return;
        }
        const sampleColumns = payload.sampleColumns || [];
        // The plain-language status, in the user's language (the Status column keeps the system code).
        for (const profile of payload.profiles || []) for (const row of profile.rows) {
            if (row.values['Status description']) row.values['Status description'] = stageLabel(row.values['Status description']);
        }
        const tableOf = profile => [
            [...sampleColumns, ...profile.columns.map(col => col.label)],
            ...profile.rows.map(row => [...sampleColumns.map(col => row.values[col] ?? ''), ...profile.columns.map(col => row.values[col.key] ?? '')])
        ];
        const methodsTable = [
            ['Profile', 'Column', 'Analysis code', 'Analysis', 'Method', 'Standard', 'Unit', 'LOD', 'LOQ', 'Samples'],
            ...chosen.flatMap(profile => profile.columns.map(col => [profile.name, col.label, col.analysisCode, col.analysisName,
                col.method || 'not set', col.standard, col.unit, col.lod, col.loq, profile.sampleCount]))
        ];
        if (type === 'xlsx') {
            const wb = XLSX.utils.book_new();
            const used = new Set(['Methods']);
            for (const profile of chosen) {
                let name = profile.sheetName, n = 2;
                while (used.has(name)) name = `${profile.sheetName.slice(0, 27)} (${n++})`;
                used.add(name);
                XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(tableOf(profile)), name);
            }
            for (const group of spectra?.groups || []) {
                let name = group.name, n = 2;
                while (used.has(name)) name = `${group.name.slice(0, 26)} ${n++}`;
                used.add(name);
                XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(spectraTable(spectra, group)), name);
            }
            if (chosen.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(methodsTable), 'Methods');
            XLSX.writeFile(wb, 'Analytical_Results_by_profile.xlsx');
            if (spectraLeftOut) showDialog({ title: t('dataResults.spectraLeftOutTitle'), message: spectraLeftOut, type: 'info' });
            else tellUnreadable(spectra);
        } else {
            const profile = chosen[0];
            const csv = XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet(tableOf(profile)));
            saveCsv(csv, `Analytical_Results_${profile.sheetName.replace(/[^\w-]+/g, '_')}.csv`);
        }
    };

    // Client-side Search Filter
    const filteredData = data.filter(row => {
        if (profileFilter && row.profileId !== profileFilter) return false;
        if (!search) return true;
        const term = search.toLowerCase();
        return (
            String(row.labId).toLowerCase().includes(term) ||
            String(row.originalId).toLowerCase().includes(term) ||
            String(row.project).toLowerCase().includes(term)
        );
    });

    // Pagination Logic
    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage, setItemsPerPage] = useState(50);
    const totalPages = Math.ceil(filteredData.length / itemsPerPage);
    const startIndex = (currentPage - 1) * itemsPerPage;
    const paginatedData = filteredData.slice(startIndex, startIndex + itemsPerPage);

    useEffect(() => { setCurrentPage(1); }, [projectFilter, countryFilter, search, profileFilter, statusFilter, originFilter, itemsPerPage]);

    const handlePageChange = (newPage) => {
        if (newPage >= 1 && newPage <= totalPages) setCurrentPage(newPage);
    };

    // Analysis columns: those of the chosen profile, otherwise those with a value or a pending
    // analysis in at least one row shown (a project's table does not list every analysis in the LIMS).
    const profileCodes = profileFilter ? new Set(profiles.find(profile => profile.id === profileFilter)?.analysisCodes || []) : null;
    const isColVisible = (key, isResult) => {
        if (isResult) {
            if (profileCodes && profileCodes.size) return profileCodes.has(key);
            return filteredData.some(row => row[key] !== undefined && row[key] !== null && row[key] !== '');
        }
        return visibleColumns[key] !== false; // Default true if undefined
    };

    const renderCellContent = (value, col, row) => {
        // Handle DRAFT Object — show value with draft indicator
        if (value && typeof value === 'object' && value.status === 'DRAFT') {
            return (
                <div className="flex items-center justify-end gap-1.5">
                    <span className="font-mono font-medium text-sf-text">{value.value}</span>
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300" title={`Draft by ${value.assignedTo}`}>
                        draft
                    </span>
                </div>
            );
        }

        // Handle SUBMITTED Object — result awaiting approval
        if (value && typeof value === 'object' && value.status === 'SUBMITTED') {
            return (
                <div className="flex items-center justify-end gap-1.5">
                    <span className="font-mono font-medium text-sf-text">{value.value}</span>
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300" title={`Submitted by ${value.assignedTo} — pending review`}>
                        pending review
                    </span>
                </div>
            );
        }

        // Handle PENDING Object
        if (value && typeof value === 'object' && value.status === 'PENDING') {
            return (
                <div className="flex justify-end">
                    <FlaskConical size={16} className="text-amber-500 animate-pulse" />
                    <InfoTooltip
                        text={`${value.note || 'Analysis Pending'}. Assigned to: ${value.assignedTo}${value.lastUpdated ? ' (Updated: ' + new Date(value.lastUpdated).toLocaleDateString() + ')' : ''}`}
                        position="bottom"
                    />
                </div>
            );
        }

        // #192: the reported value cannot be read; show why instead of a number.
        if (value && typeof value === 'object' && value.status === 'UNAVAILABLE') {
            return (
                <div className="flex justify-end" title={value.code}>
                    <AlertTriangle size={16} className="text-red-500" />
                    <InfoTooltip text={`${t('dataResults.reportedValueUnavailable', 'Reported value unavailable')}: ${value.code || 'UNKNOWN'}`} position="bottom" />
                </div>
            );
        }

        // Legacy/Simple String Pending (Fallback)
        if (value === 'PENDING') {
            return (
                <div className="flex justify-end" title="Analysis Pending">
                    <FlaskConical size={16} className="text-amber-500 animate-pulse" />
                </div>
            );
        }

        if (value === 'N/A' || value === undefined || value === null || value === '') {
            // N/A - Icon only
            return (
                <div className="flex justify-end" title="Not Applicable / Not Requested">
                    <span className="text-gray-300 transform rotate-45 text-lg leading-3 select-none">+</span>
                </div>
            );
        }

        // SPECTRAL COMPLETED STATUS
        const isSpectral = col && (col.key === 'SPEC_VIS_NIR' || col.key === 'SPEC_MIR');
        if (isSpectral && (value === 'Done' || value === 'Spectrum Uploaded' || String(value).includes('Uploaded') || String(value).includes('Done'))) {
            return (
                <div className="flex justify-end items-center" onClick={() => handleViewSpectra(row.sampleId || row.id, col.key)}>
                    <CheckCircle size={16} className="text-green-500 hover:text-green-600 transition-colors cursor-pointer" />
                    <InfoTooltip text="View Spectrum" position="bottom" />
                </div>
            );
        }

        // Never hand React an unknown status object.
        if (value && typeof value === 'object') return <span className="font-mono font-medium text-sf-text">{String(value.value ?? value.status ?? '')}</span>;
        return <span className="font-mono font-medium text-sf-text">{value}</span>;
    };

    return (
        <div className="h-full flex flex-col bg-sf-canvas p-4 md:p-6">
            {/* Header */}
            <div className="flex flex-wrap justify-between items-start xl:items-center gap-4 mb-6">
                <div>
                    <h1 className="text-2xl font-bold text-sf-text flex items-center gap-2">
                        <Table className="text-emerald-600" /> {t('dataResults.title', 'Analytical Results Master')}
                    </h1>
                    <p className="text-sf-muted text-sm">
                        {t('dataResults.subtitle', 'Master view of all analytical results (Approved & Pending).')}
                    </p>
                </div>

                <div className="flex flex-wrap gap-2">
                    <div className="relative">
                        <button
                            aria-expanded={showColumnMenu}
                            onClick={() => setShowColumnMenu(!showColumnMenu)}
                            className="bg-sf-surface text-sf-text border border-sf-divider hover:bg-gray-50 px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 shadow-sm"
                        >
                            <Filter size={16} /> {t('dataResults.columns', 'Columns')}
                        </button>
                        {showColumnMenu && (
                            <div className="absolute left-0 top-full mt-1 w-56 max-w-[calc(100vw-4rem)] max-h-[50vh] overflow-y-auto bg-sf-surface border dark:border-gray-700 shadow-lg rounded-lg z-50 p-2">
                                <h4 className="text-xs font-semibold text-gray-500 uppercase mb-2 px-2">{t('dataResults.metadataColumns', 'Metadata Columns')}</h4>
                                {columns.filter(c => !c.isResult && !c.frozen && !['country', 'receptionDate'].includes(c.key)).map(col => (
                                    <label key={col.key} className="flex items-center gap-2 min-h-11 md:min-h-0 px-2 py-1 hover:bg-sf-raised rounded cursor-pointer text-sm">
                                        <input
                                            type="checkbox"
                                            checked={isColVisible(col.key, false)}
                                            onChange={e => setColumnVisible(col.key, e.target.checked)}
                                            className="rounded text-emerald-600 focus:ring-emerald-500"
                                        />
                                        {columnLabel(col)}
                                    </label>
                                ))}
                            </div>
                        )}
                    </div>
                    <button onClick={() => handleExport('csv')} className="bg-sf-surface text-sf-text border border-sf-divider hover:bg-gray-50 px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 shadow-sm">
                        <Download size={16} /> {t('dataResults.exportCsv', 'CSV')}
                    </button>
                    <button onClick={handleSpectraCsv} disabled={!['ALL', 'SPECTRAL', 'WET_CHEM'].includes(analysisType)} data-testid="data-results-spectra-csv" title={t('dataResults.exportSpectraHelp')} className="disabled:opacity-50 bg-sf-surface text-sf-text border border-sf-divider hover:bg-gray-50 px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 shadow-sm">
                        <Download size={16} /> {t('dataResults.exportSpectra')}
                    </button>
                    <button onClick={() => handleExport('xlsx')} className="bg-emerald-600 text-white hover:bg-emerald-700 px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 shadow-sm">
                        <Download size={16} /> {t('dataResults.exportExcel', 'Excel')}
                    </button>
                </div>
            </div>

            {sampleCount.total > sampleCount.shown && (
                <p role="status" data-testid="data-results-limited" className="mb-3 text-sm text-amber-700 dark:text-amber-400">
                    {t('dataResults.limited', { shown: sampleCount.shown, total: sampleCount.total })}
                </p>
            )}

            {/* Filters */}
            <div className="card-base p-4 rounded-lg shadow-sm border mb-4 flex flex-wrap gap-4 items-center bg-sf-surface border-sf-divider">
                <div className="flex items-center gap-2 text-sf-muted font-medium">
                    <Filter size={18} /> {t('dataResults.filters', 'Filters')}:
                </div>

                {/* Analysis Type Filter */}
                <select
                    value={analysisType}
                    onChange={e => { setAnalysisType(e.target.value); setProfileFilter(''); }}
                    className="input-base border rounded px-3 py-2 text-sm w-40 bg-white"
                >
                    <option value="ALL">{t('dataResults.allData', 'All Data')}</option>
                    <option value="SPECTRAL">{t('dataResults.spectralOnly', 'Spectral Only')}</option>
                    <option value="WET_CHEM">{t('dataResults.wetChemistry', 'Wet Chemistry')}</option>
                    <option disabled>--- Specific ---</option>
                    <option value="P_OLSEN">P Available (Olsen)</option>
                    <option value="SOC">Organic Carbon</option>
                    <option value="PH_H2O">pH (H2O)</option>
                    <option value="TEXTURE">Texture (Sand/Silt/Clay)</option>
                </select>

                <select
                    data-testid="data-results-project"
                    value={projectFilter}
                    onChange={e => { setProjectFilter(e.target.value); setProfileFilter(''); }}
                    className="input-base border rounded px-3 py-2 text-sm w-48 bg-white"
                    aria-label={t('dataResults.projectFilter', 'Project')}
                >
                    <option value="">{t('dataResults.allProjects', 'All projects')}</option>
                    {projects.map(project => (
                        <option key={project.id || project.code} value={project.code}>{project.name && project.name !== project.code ? `${project.code} - ${project.name}` : project.code}</option>
                    ))}
                </select>

                <select
                    data-testid="data-results-profile"
                    value={profileFilter}
                    onChange={e => setProfileFilter(e.target.value)}
                    className="input-base border rounded px-3 py-2 text-sm w-56 bg-white"
                    aria-label={t('dataResults.profileFilter', 'Analysis profile')}
                    title={t('dataResults.profileHelp', 'Samples with the same analyses, methods and units. Each profile is one sheet in the Excel export.')}
                >
                    <option value="">{t('dataResults.allProfiles', 'All analysis profiles')}</option>
                    {profiles.map(profile => (
                        <option key={profile.id} value={profile.id}>{`${profile.name} (${profile.sampleCount})`}</option>
                    ))}
                </select>

                <select
                    data-testid="data-results-status"
                    value={statusFilter}
                    onChange={e => setStatusFilter(e.target.value)}
                    className="input-base border rounded px-3 py-2 text-sm w-72 max-w-full bg-white"
                    aria-label={t('dataResults.statusFilter', 'Result status')}
                >
                    <option value="">{t('dataResults.allStatuses', 'All statuses')}</option>
                    {RESULT_STAGE_GROUPS.map(group => (
                        <optgroup key={group.key} label={t(`dataResults.stageGroups.${group.key}`, RESULT_STAGE_GROUP_LABELS[group.key])}>
                            {group.stages.map(stage => (
                                <option key={stage} value={stage}>{`${stageLabel(stage)} (${stageCounts[stage] ?? 0})`}</option>
                            ))}
                        </optgroup>
                    ))}
                </select>

                <select
                    data-testid="data-results-origin"
                    value={originFilter}
                    onChange={e => { setOriginFilter(e.target.value); setProfileFilter(''); }}
                    className="input-base border rounded px-3 py-2 text-sm w-48 bg-white"
                    aria-label={t('dataResults.originFilter')}
                >
                    <option value="">{t('dataResults.allOrigins')}</option>
                    <option value="LIMS">{t('dataResults.originLims')}</option>
                    <option value="HISTORICAL">{t('dataResults.historical')}</option>
                </select>

                <div className="relative ml-auto max-w-full">
                    <Search className="absolute left-3 top-2.5 text-gray-400" size={16} />
                    <input type="text" data-testid="data-results-search"
                        placeholder={t('dataResults.searchSamplePlaceholder', 'Lab ID or field sample ID...')} value={search} onChange={e => setSearch(e.target.value)}
                        className="input-base pl-9 pr-4 py-2 border rounded text-sm w-64 max-w-full focus:ring-2 focus:ring-emerald-500 outline-none" />
                </div>
            </div>

            {/* Data Table */}
            <div className="card-base rounded-xl shadow border flex-1 overflow-hidden flex flex-col bg-sf-surface border-sf-divider">
                <div className="overflow-auto flex-1 relative">
                    {loading ? (
                        <div className="flex items-center justify-center h-full text-gray-400">{t('dataResults.loadingMasterData', 'Loading Master Data...')}</div>
                    ) : (
                        <table className="w-full text-left border-collapse text-sm">
                            <thead className="bg-gray-100 dark:bg-gray-750 sticky top-0 z-10 shadow-sm">
                                <tr>
                                    {columns.filter(c => !['country', 'receptionDate'].includes(c.key)).filter(c => isColVisible(c.key, c.isResult)).map((col) => (
                                        <th key={col.key} className={`px-4 py-3 font-semibold text-sf-muted uppercase tracking-wider border-b dark:border-gray-600 whitespace-nowrap ${col.frozen ? 'sticky left-0 z-20 bg-gray-100 dark:bg-gray-750 border-r shadow-sm' : ''} ${col.isResult ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50/50 dark:bg-emerald-900/10' : ''}`} style={col.frozen ? { left: 0 } : {}}>
                                            {columnLabel(col)}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-sf-divider">
                                {paginatedData.length === 0 ? (
                                    <tr>
                                        <td colSpan={columns.filter(c => !['country', 'receptionDate'].includes(c.key)).filter(c => isColVisible(c.key, c.isResult)).length || 4} className="text-center py-16 text-sf-muted">
                                            <FlaskConical size={36} className="mx-auto mb-2 opacity-40 text-emerald-600" />
                                            <p className="font-semibold text-sf-text text-sm">No Analytical Results Found</p>
                                            <p className="text-xs text-sf-muted mt-1">Samples will appear here once intake is completed and testing work items begin.</p>
                                        </td>
                                    </tr>
                                ) : (
                                    paginatedData.map((row) => (
                                        <tr key={row.id} className="hover:bg-sf-raised/50 transition-colors">
                                            {columns.filter(c => !['country', 'receptionDate'].includes(c.key)).filter(c => isColVisible(c.key, c.isResult)).map((col) => (
                                                <td key={`${row.id}-${col.key}`} className={`px-4 py-2 text-sf-muted whitespace-nowrap ${col.frozen ? 'sticky left-0 z-10 bg-sf-surface font-medium border-r border-sf-divider' : ''} ${col.isResult ? 'text-right' : ''}`} style={col.frozen ? { left: 0 } : {}}>
                                                    {col.isResult ? renderCellContent(row[col.key], col, row) : (
                                                        (col.key === 'labId' || col.key === 'originalId') ? (
                                                            <Link to={`/samples/${row.sampleId || row.id}`} className="text-emerald-600 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300 hover:underline font-medium">
                                                                {row[col.key]}
                                                            </Link>
                                                        ) : col.key === 'stage' && row.historical
                                                            ? <span data-testid="historical-badge" title={t('dataResults.historicalHelp')} className="px-2 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-800">{t('dataResults.historical')}</span>
                                                            : col.key === 'stage'
                                                            ? <span title={row.status}>{stageLabel(row.stage) || '-'}</span>
                                                            : (row[col.key] || '-')
                                                    )}
                                                </td>
                                            ))}
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    )}
                </div>
                {/* Footer */}
                <div className="p-3 border-t dark:border-gray-700 flex items-center justify-between bg-sf-canvas">
                    <div className="flex items-center gap-4 text-sm text-sf-muted">
                        <select value={itemsPerPage} onChange={(e) => setItemsPerPage(Number(e.target.value))} className="bg-white dark:bg-gray-700 border rounded px-2 py-1">
                            <option value={50}>50</option>
                            <option value={100}>100</option>
                            <option value={200}>200</option>
                        </select>
                        <span>{filteredData.length > 0 ? `${startIndex + 1}-${Math.min(startIndex + itemsPerPage, filteredData.length)} of ${filteredData.length}` : '0 results'}</span>
                    </div>
                    <div className="flex gap-2">
                        <button onClick={() => handlePageChange(currentPage - 1)} disabled={currentPage === 1} className="p-1 px-3 rounded border bg-white dark:bg-gray-700 disabled:opacity-50">Prev</button>
                        <button onClick={() => handlePageChange(currentPage + 1)} disabled={currentPage === totalPages} className="p-1 px-3 rounded border bg-white dark:bg-gray-700 disabled:opacity-50">Next</button>
                    </div>
                </div>
            </div>


            {/* VIEWER MODAL */}
            {
                selectedScan && (
                    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
                        <div className="bg-white rounded-xl shadow-2xl w-full max-w-5xl h-[80vh] flex flex-col">
                            <div className="p-4 border-b flex justify-between items-center bg-gray-50 rounded-t-xl">
                                <div className="flex items-center gap-4">
                                    <div>
                                        <h2 className="text-lg font-bold text-gray-800">
                                            {selectedScan.labId} <span className="text-gray-400">|</span> {selectedScan.modality}
                                        </h2>
                                        <p className="text-xs text-gray-500">{selectedScan.id}</p>
                                    </div>
                                    {availableScans.length > 1 && (
                                        <select
                                            value={selectedScan.id}
                                            onChange={(e) => handleScanSwitch(e.target.value)}
                                            className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm font-medium bg-white shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        >
                                            {availableScans.map((s, idx) => (
                                                <option key={s.id} value={s.id}>
                                                    Scan {idx + 1} — {new Date(s.metadata?.scanDate || s.timestamp).toLocaleDateString()} {s.status === 'APPROVED' ? '✓' : ''}
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                </div>
                                <div className="flex gap-2">
                                    <button onClick={handleDownload} className="p-2 hover:bg-gray-200 rounded-full text-blue-600" title="Download CSV">
                                        <Download size={20} />
                                    </button>
                                    <button onClick={() => { setSelectedScan(null); setAvailableScans([]); }} className="p-2 hover:bg-gray-200 rounded-full">
                                        <XCircle size={24} className="text-gray-500" />
                                    </button>
                                </div>
                            </div>

                            <div className="flex-1 flex overflow-hidden">
                                {/* Chart Area */}
                                <div className="flex-1 p-6 overflow-hidden flex flex-col">
                                    <SpectraViewer data={selectedScan} />
                                </div>

                                {/* Sidebar Info */}
                                <div className="w-80 border-l bg-gray-50 p-6 overflow-y-auto">
                                    <h3 className="font-bold text-gray-700 mb-4 flex items-center gap-2">
                                        <FileText size={16} /> Metadata
                                    </h3>
                                    <div className="space-y-4 text-sm">
                                        <div>
                                            <label className="text-xs text-gray-400 uppercase">Instrument</label>
                                            <div className="font-medium">{selectedScan.metadata.instrument}</div>
                                        </div>
                                        <div>
                                            <label className="text-xs text-gray-400 uppercase">Scan Date</label>
                                            <div className="font-medium">{new Date(selectedScan.metadata.scanDate).toLocaleString()}</div>
                                        </div>
                                        <div>
                                            <label className="text-xs text-gray-400 uppercase">Operator</label>
                                            <div className="font-medium">{selectedScan.metadata.operator}</div>
                                        </div>
                                        <div>
                                            <label className="text-xs text-gray-400 uppercase">Filename</label>
                                            <div className="break-all text-xs text-gray-600">{selectedScan.metadata.filename}</div>
                                        </div>

                                        <hr className="border-gray-200" />

                                        <h3 className="font-bold text-gray-700 mb-2 flex items-center gap-2">
                                            <CheckCircle size={16} /> QC Report
                                        </h3>
                                        <div className={`p-3 rounded-lg border ${selectedScan.qcStatus === 'PASS' ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
                                            <div className="font-bold mb-1">Status: {selectedScan.qcStatus}</div>
                                            {selectedScan.qcFlags && selectedScan.qcFlags.length > 0 ? (
                                                <ul className="list-disc pl-4 text-xs">
                                                    {selectedScan.qcFlags.map(f => <li key={f}>{f}</li>)}
                                                </ul>
                                            ) : (
                                                <div className="text-xs opacity-75">No flags detected.</div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                )
            }
        </div >
    );
};

export default DataResults;
