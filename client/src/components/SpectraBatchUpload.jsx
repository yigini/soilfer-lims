import React, { useState } from 'react';
import { Upload, FileText, CheckCircle, AlertTriangle, XCircle, ArrowRight, RefreshCw, AlertCircle, Database, Eye, CheckCircle2, AlertOctagon, ShieldCheck, Zap } from 'lucide-react';
import axios from 'axios';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useDialog } from '../context/DialogContext';
import { spectralQuantityLabels } from '../utils/spectralQuantity';
import { requestWithSpectralReopen } from '../utils/spectralWorkflowRequest';

const TRANSLATED_REASONS = new Set(['SPECTRUM_ALREADY_SAVED', 'SPECTRUM_REPEATED_IN_FILE', 'SPECTRUM_NO_SAMPLE', 'SPECTRUM_OTHER_SAMPLE',
    'SPECTRUM_OTHER_LAB', 'SPECTRA_NOT_REQUESTED', 'SPECTRUM_SAVED_QC_FAIL']);
// Files the server refused, and files it skipped (no matching sample, or already in the library).
const notSavedCount = results => (results.failed || 0) + (results.skipped || 0);

/**
 * @param {object} props
 * @param {() => void} props.onUploadSuccess
 * @param {() => void} props.onClose
 * @param {string} [props.currentSampleLabId] - If provided, will verify if uploaded Lab IDs match this sample
 * @param {string} [props.currentSampleId] - If provided, passes context sample ID to backend for matching
 */
const SpectraBatchUpload = ({
    onUploadSuccess,
    onClose,
    currentSampleLabId,
    currentSampleId,
    targetWorkItemId,
    targetAnalysis,
    targetModality
}) => {
    const { user } = useAuth();
    const { t } = useLanguage();
    const { showDialog } = useDialog();
    const isManager = ['SUPER_ADMIN', 'LAB_MANAGER'].includes(user?.role);
    const [step, setStep] = useState(1); // 1: Select, 2: Preview, 3: Result
    const [file, setFile] = useState(null);
    const [files, setFiles] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [previewData, setPreviewData] = useState(null); // { new: [], errors: [] }
    const [uploadResult, setUploadResult] = useState(null);
    const [modality, setModality] = useState(targetModality || 'NIR');
    const [instruments, setInstruments] = useState([]);
    const [selectedEquipmentId, setSelectedEquipmentId] = useState('');
    const [detectedModality, setDetectedModality] = useState(null); // Auto-detected from wavelengths
    const [detectedFormat, setDetectedFormat] = useState(null); // 'wide', 'long', or 'instrument_files'
    const [autoApprove, setAutoApprove] = useState(false);
    const [previewScan, setPreviewScan] = useState(null); // For showing spectrum chart
    const [labIdMatchInfo, setLabIdMatchInfo] = useState(null); // { matched: [], unmatched: [] }
    const [matchCheckResult, setMatchCheckResult] = useState(null); // Backend sample match check
    const [quantity, setQuantity] = useState('');

    // Fetch active spectrometers on mount
    React.useEffect(() => {
        axios.get('/api/equipment?type=SPECTROMETER&status=IN_SERVICE')
            .then(res => {
                const list = res.data?.data || res.data || [];
                setInstruments(list);
                if (list.length > 0) {
                    setSelectedEquipmentId(list[0].id);
                }
            })
            .catch(err => console.warn('[SpectraBatchUpload] Failed to fetch equipment:', err.message));
    }, []);

    const handleFileChange = (e) => {
        const selected = Array.from(e.target.files || []);
        if (selected.length > 0) {
            setFiles(selected);
            setFile(selected[0]);
            setQuantity('');
            setError(null);
        }
    };

    const [parsingProgress, setParsingProgress] = useState(null); // { current: 0, total: 0 }

    // Auto-detect modality from wavelength range (only if targetModality not fixed)
    const detectModality = (wavelengths) => {
        if (targetModality) return targetModality;
        if (!wavelengths || wavelengths.length === 0) return 'NIR';
        const minW = Math.min(...wavelengths);
        const maxW = Math.max(...wavelengths);
        // MIR: wavenumbers typically 600-4000 cm⁻¹
        // NIR: wavelengths typically 350-2500 nm
        if (minW >= 350 && maxW <= 2600) return 'NIR';
        if (minW >= 500 && maxW <= 4500) return 'MIR';
        return 'NIR'; // Default
    };

    // Detect if CSV is wide-format (wavelengths as column headers)
    const isWideFormat = (headerParts) => {
        // Wide format: first cell is empty or label, rest are numeric wavelengths
        // Check if columns 2+ are mostly numeric
        const numericCount = headerParts.slice(1).filter(h => !isNaN(parseFloat(h.trim()))).length;
        return numericCount > 50; // If >50 numeric headers, it's wide-format
    };

    const parseCSVAsync = async (text, onProgress) => {
        const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
        const totalLines = lines.length;
        const errors = [];

        if (totalLines === 0) {
            errors.push({ labId: t('spectralUpload.fileLabel'), message: t('spectralUpload.emptyFile') });
            return { scans: [], errors, format: null, detectedModality: null };
        }

        const headerParts = lines[0].split(',');
        let scans = [];
        let format = null;
        let detectedModality = null;

        // Helper to yield control to UI
        const yieldToUI = () => new Promise(resolve => setTimeout(resolve, 0));

        // ========== WIDE FORMAT ==========
        if (isWideFormat(headerParts)) {
            format = 'wide';
            const wavelengths = headerParts.slice(1).map(h => parseFloat(h.trim())).filter(w => !isNaN(w));
            detectedModality = detectModality(wavelengths);

            if (wavelengths.length < 10) {
                errors.push({ labId: t('spectralUpload.fileLabel'), message: t('spectralUpload.fewColumns') });
                return { scans: [], errors, format, detectedModality };
            }

            for (let i = 1; i < totalLines; i++) {
                // Update progress every 50 lines
                if (i % 50 === 0) {
                    onProgress(i, totalLines);
                    await yieldToUI();
                }

                const parts = lines[i].split(',');
                const labId = (parts[0] || '').trim().replace(/^"|"$/g, '');
                if (!labId) continue;

                const values = parts.slice(1).map(v => parseFloat(v.trim()));
                const validWavelengths = [];
                const validValues = [];
                let invalidCount = 0;
                for (let j = 0; j < wavelengths.length && j < values.length; j++) {
                    if (!isNaN(values[j])) {
                        validWavelengths.push(wavelengths[j]);
                        validValues.push(values[j]);
                    } else {
                        invalidCount++;
                    }
                }

                if (validValues.length < 10) {
                    errors.push({ labId, message: t('spectralUpload.fewPoints', { valid: validValues.length, invalid: invalidCount }) });
                    continue;
                }

                scans.push({
                    labId,
                    modality: detectedModality,
                    wavelengths: validWavelengths,
                    values: validValues,
                    filename: file.name,
                    scanDate: new Date().toISOString()
                });
            }
        }
        // ========== LONG FORMAT ==========
        else {
            format = 'long';
            const hasHeader = isNaN(parseFloat(headerParts[0])) ||
                headerParts[0].toLowerCase().includes('lab') ||
                headerParts[0].toLowerCase().includes('sample') ||
                headerParts[0].toLowerCase().includes('id');

            let startIndex = hasHeader ? 1 : 0;
            const grouped = {};
            let invalidValueRows = 0;

            for (let i = startIndex; i < totalLines; i++) {
                // Update progress every 500 lines (long format has more lines)
                if (i % 500 === 0) {
                    onProgress(i, totalLines);
                    await yieldToUI();
                }

                const line = lines[i];
                const parts = line.split(',');
                if (parts.length < 3) continue;

                const labId = parts[0].trim().replace(/^"|"$/g, '');
                const w = parseFloat(parts[1].trim());
                const v = parseFloat(parts[2].trim());

                if (!grouped[labId]) grouped[labId] = { wavelengths: [], values: [] };
                if (!isNaN(w) && !isNaN(v)) {
                    grouped[labId].wavelengths.push(w);
                    grouped[labId].values.push(v);
                } else {
                    invalidValueRows++;
                }
            }

            // Convert grouped to array
            scans = Object.keys(grouped).map(labId => {
                const g = grouped[labId];
                if (g.wavelengths.length === 0) {
                    errors.push({ labId, message: t('spectralUpload.noNumbers') });
                    return null;
                }
                const autoMod = detectModality(g.wavelengths);
                return {
                    labId, modality: autoMod,
                    wavelengths: g.wavelengths, values: g.values,
                    filename: file.name, scanDate: new Date().toISOString()
                };
            }).filter(Boolean);

            const allModalities = scans.map(p => p.modality);
            detectedModality = allModalities.length > 0 ? allModalities[0] : null;

            if (invalidValueRows > 0 && scans.length > 0) {
                errors.push({ labId: t('spectralUpload.warningLabel'), message: t('spectralUpload.rowsSkipped', { count: invalidValueRows }) });
            }
        }

        return { scans, errors, format, detectedModality };
    };

    const handlePreview = async () => {
        if (!file && files.length === 0) return;
        setLoading(true);
        setError(null);
        setParsingProgress({ current: 0, total: 0 });

        const isSingleCsv = (files.length <= 1) && (files[0] || file).name.toLowerCase().endsWith('.csv');

        if (isSingleCsv) {
            const reader = new FileReader();
            reader.onload = async (evt) => {
                try {
                    const text = evt.target.result;
                    // Use async parser with progress callback
                    const { scans, errors, format, detectedModality: dm } = await parseCSVAsync(text, (current, total) => {
                        setParsingProgress({ current, total });
                    });

                    setDetectedFormat(format);
                    if (dm) {
                        setDetectedModality(dm);
                        if (!targetModality) {
                            setModality(dm);
                        }
                    }

                    if (scans.length === 0 && errors.length === 0) {
                        setError(t('spectralUpload.noDataInFile'));
                    } else {
                        setPreviewData({ scans, errors, isRawInstrumentFiles: false });

                        if (currentSampleLabId && scans.length > 0) {
                            const matched = scans.filter(s =>
                                s.labId.toLowerCase() === currentSampleLabId.toLowerCase()
                            );
                            const unmatched = scans.filter(s =>
                                s.labId.toLowerCase() !== currentSampleLabId.toLowerCase()
                            );
                            setLabIdMatchInfo({ matched, unmatched });
                        } else {
                            setLabIdMatchInfo(null);
                        }

                        // Pre-upload match check: verify all lab IDs against existing samples
                        if (scans.length > 0) {
                            const uniqueLabIds = [...new Set(scans.map(s => s.labId).filter(Boolean))];
                            try {
                                // Reset progress for API call
                                setParsingProgress({ current: scans.length, total: scans.length, message: t('spectralUpload.checkingSamples') });
                                const matchRes = await axios.post('/api/spectral/check-matches', { labIds: uniqueLabIds });
                                setMatchCheckResult(matchRes.data);
                            } catch (err) {
                                console.error('Match check failed:', err);
                                setMatchCheckResult(null);
                            }
                        }

                        setStep(2);
                    }
                } catch (err) {
                    console.error(err);
                    setError(t('spectralUpload.csvUnreadable'));
                } finally {
                    setLoading(false);
                    setParsingProgress(null);
                }
            };
            reader.readAsText(files[0] || file);
        } else {
            // Direct Instrument Files / Multi-File Ingest (SL-06 & SL-13)
            try {
                const targetFiles = files.length > 0 ? files : [file];
                const scans = targetFiles.map(f => {
                    const ext = f.name.slice(f.name.lastIndexOf('.')).toLowerCase();
                    const labId = f.name.replace(/\.[^/.]+$/, '');
                    return {
                        filename: f.name,
                        size: f.size,
                        labId,
                        format: ext.replace('.', '').toUpperCase(),
                        modality,
                        scanDate: new Date().toISOString()
                    };
                });

                setDetectedFormat('instrument_files');
                setPreviewData({ scans, errors: [], isRawInstrumentFiles: true });

                const uniqueLabIds = [...new Set(scans.map(s => s.labId).filter(Boolean))];
                if (uniqueLabIds.length > 0) {
                    try {
                        const matchRes = await axios.post('/api/spectral/check-matches', { labIds: uniqueLabIds });
                        setMatchCheckResult(matchRes.data);
                    } catch (err) {
                        console.error('Match check failed:', err);
                        setMatchCheckResult(null);
                    }
                }

                setStep(2);
            } catch (err) {
                console.error(err);
                setError(t('spectralUpload.filesUnreadable'));
            } finally {
                setLoading(false);
                setParsingProgress(null);
            }
        }
    };

    const handleConfirm = async () => {
        if (!previewData || !spectralQuantityLabels.has(quantity)) return;
        if (!selectedEquipmentId) {
            setError(t('spectralUpload.chooseSpectrometer'));
            return;
        }
        setLoading(true);
        setError(null);
        try {
            const formData = new FormData();
            formData.append('batchId', `BATCH-${Date.now()}`);
            if (currentSampleId) formData.append('contextSampleId', currentSampleId);
            if (targetWorkItemId) formData.append('targetWorkItemId', targetWorkItemId);
            if (targetAnalysis) formData.append('targetAnalysis', targetAnalysis);
            formData.append('equipmentId', selectedEquipmentId);
            formData.append('autoApprove', autoApprove && isManager ? 'true' : 'false');
            if (modality) formData.append('modality', modality);

            // Append raw binary files for byte-identical storage (SL-06 & SL-13)
            const targetFiles = files.length > 0 ? files : (file ? [file] : []);
            targetFiles.forEach(f => formData.append('files', f));

            // The server reads quantity per scan for parsed CSV and from the form for raw uploads.
            if (previewData.scans && !previewData.isRawInstrumentFiles) {
                formData.append('scans', JSON.stringify(previewData.scans.map(scan => ({ ...scan, quantity }))));
            } else {
                formData.append('quantity', quantity);
            }

            const res = await requestWithSpectralReopen((reopenReason, { unrequestedReason } = {}) => {
                if (reopenReason) formData.set('reopenReason', reopenReason);
                if (unrequestedReason) formData.set('unrequestedReason', unrequestedReason);
                return axios.post('/api/spectral/batch', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
            }, showDialog, t);
            if (!res) return;

            const results = res.data.results || {};
            setUploadResult(results);
            setStep(3);
            // Only a batch where every file was saved counts as a success (skipped files were not); otherwise the receipt stays open with the reasons.
            if (onUploadSuccess && notSavedCount(results) === 0) onUploadSuccess(results);
        } catch (err) {
            setError(err.response?.data?.error || err.response?.data?.message || t('spectralUpload.uploadFailed'));
        } finally {
            setLoading(false);
        }
    };

    // --- Renders ---

    if (step === 1) {
        return (
            <div className="p-6">
                <h2 className="text-xl font-bold mb-4 flex items-center gap-2">
                    <Upload className="text-blue-600" /> {t('spectralUpload.title')}
                </h2>

                {currentSampleLabId && (
                    <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-3 mb-4 text-xs text-indigo-900 flex items-center justify-between">
                        <span className="font-semibold">{t('spectralUpload.contextTarget', { sample: currentSampleLabId, analysis: targetAnalysis || t('spectralUpload.spectralAcquisition') })}</span>
                        <span className="font-mono text-indigo-600">{targetWorkItemId ? t('spectralUpload.task', { id: targetWorkItemId.slice(-6) }) : ''}</span>
                    </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                    <div>
                        <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                            {t('spectralUpload.spectrometer')} <span className="text-red-500">*</span>
                        </label>
                        <select
                            value={selectedEquipmentId}
                            onChange={(e) => setSelectedEquipmentId(e.target.value)}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white font-medium focus:ring-2 focus:ring-blue-500 outline-none"
                        >
                            {instruments.length === 0 && (
                                <option value="">{t('spectralUpload.noSpectrometers')}</option>
                            )}
                            {instruments.map(inst => (
                                <option key={inst.id} value={inst.id}>
                                    {inst.name} ({inst.model || inst.code || inst.id})
                                </option>
                            ))}
                        </select>
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                            {t('spectralUpload.modality')}
                        </label>
                        {targetModality ? (
                            <div className="px-3 py-2 bg-indigo-50 border border-indigo-200 text-indigo-800 rounded-lg text-sm font-bold flex items-center justify-between">
                                <span>{targetModality}</span>
                                <span className="text-xs font-normal text-indigo-600 bg-indigo-100 px-2 py-0.5 rounded">{t('spectralUpload.taskEnforced')}</span>
                            </div>
                        ) : (
                            <div className="flex gap-2 h-10 items-center">
                                <button
                                    type="button"
                                    onClick={() => setModality('NIR')}
                                    className={`flex-1 py-2 px-3 text-xs font-bold rounded-lg border transition-colors ${modality === 'NIR' ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
                                >
                                    Vis-NIR
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setModality('MIR')}
                                    className={`flex-1 py-2 px-3 text-xs font-bold rounded-lg border transition-colors ${modality === 'MIR' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
                                >
                                    MIR DRIFTS
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6 text-sm text-blue-800">
                    <p className="font-semibold mb-1">{t('spectralUpload.formatsTitle')}</p>
                    <ul className="mt-1 ml-4 list-disc space-y-0.5">
                        <li><strong>{t('spectralUpload.formatRaw')}</strong> — JCAMP-DX (.dx, .jcamp), Bruker OPUS (.opus), Galactic SPC (.spc), ASD (.asd)</li>
                        <li><strong>{t('spectralUpload.formatWide')}</strong> — {t('spectralUpload.formatWideHelp')}</li>
                        <li><strong>{t('spectralUpload.formatLong')}</strong> — {t('spectralUpload.formatLongHelp')}</li>
                    </ul>
                    <p className="mt-2 text-xs text-blue-700">{t('spectralUpload.rawKept')}</p>
                </div>

                <div className="border-2 border-dashed border-gray-300 rounded-xl h-48 flex flex-col items-center justify-center cursor-pointer hover:bg-gray-50 hover:border-blue-400 transition-colors relative">
                    <input
                        type="file"
                        multiple
                        accept=".csv,.dx,.jdx,.jcamp,.txt,.opus,.spc,.asd"
                        onChange={handleFileChange}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                    {files.length > 1 ? (
                        <div className="text-center">
                            <FileText className="mx-auto text-blue-500 mb-2" size={40} />
                            <p className="font-medium text-gray-700">{t('spectralUpload.filesSelected', { count: files.length })}</p>
                            <p className="text-xs text-gray-400">
                                {t('spectralUpload.totalSize', { size: (files.reduce((acc, f) => acc + f.size, 0) / 1024).toFixed(1) })}
                            </p>
                        </div>
                    ) : file ? (
                        <div className="text-center">
                            <FileText className="mx-auto text-blue-500 mb-2" size={40} />
                            <p className="font-medium text-gray-700">{file.name}</p>
                            <p className="text-xs text-gray-400">{(file.size / 1024).toFixed(1)} KB</p>
                        </div>
                    ) : (
                        <div className="text-center">
                            <Upload className="mx-auto text-gray-400 mb-2" size={40} />
                            <p className="font-medium text-gray-600">{t('spectralUpload.drop')}</p>
                            <p className="text-xs text-gray-400 mt-1">{t('spectralUpload.dropHelp')}</p>
                        </div>
                    )}
                </div>

                {/* Auto-Approve Option (managers only) */}
                {isManager && (
                    <div className="mt-4 p-3 bg-green-50 border border-green-200 rounded-lg flex items-center gap-3">
                        <input
                            type="checkbox"
                            id="autoApprove"
                            checked={autoApprove}
                            onChange={(e) => setAutoApprove(e.target.checked)}
                            className="w-4 h-4 text-green-600 rounded"
                        />
                        <label htmlFor="autoApprove" className="text-sm text-green-800 flex items-center gap-2 cursor-pointer">
                            <ShieldCheck size={16} className="text-green-600" />
                            <span><strong>{t('spectralUpload.autoApprove')}</strong> — {t('spectralUpload.autoApproveHelp')}</span>
                        </label>
                    </div>
                )}

                <div className="mt-6 flex justify-end gap-3">
                    <button onClick={onClose} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg">{t('spectralUpload.cancel')}</button>
                    <button
                        onClick={handlePreview}
                        disabled={(!file && files.length === 0) || loading}
                        className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2"
                    >
                        {loading ? <RefreshCw className="animate-spin" size={18} /> : null}
                        {loading && parsingProgress
                            ? (parsingProgress.message || t('spectralUpload.reading', { current: parsingProgress.current, total: parsingProgress.total }))
                            : t('spectralUpload.readPreview')}
                    </button>
                </div>
                {error && <div className="mt-4 text-red-600 bg-red-50 p-3 rounded flex items-center gap-2"><AlertCircle size={18} />{error}</div>}
            </div>
        );
    }

    if (step === 2) {
        const scanCount = previewData?.scans?.length || 0;
        const errorCount = previewData?.errors?.length || 0;
        const quantityLabel = spectralQuantityLabels.get(quantity) ?? t('spectralWorkflow.quantityNotConfirmed');

        return (
            <div className="p-6">
                <h2 className="text-xl font-bold mb-4 flex items-center gap-2">
                    {t('spectralUpload.checkData')}
                    {detectedModality && (
                        <span className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-black ${detectedModality === 'NIR' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'
                            }`}>
                            <Zap size={12} />
                            {t('spectralUpload.autoDetected', { modality: detectedModality })}
                        </span>
                    )}
                    {detectedFormat && (
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-bold bg-gray-100 text-gray-600">
                            {detectedFormat === 'wide' ? t('spectralUpload.formatWide') : (detectedFormat === 'instrument_files' ? t('spectralUpload.formatRaw') : t('spectralUpload.formatLong'))}
                        </span>
                    )}
                    {autoApprove && (
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-bold bg-green-100 text-green-700">
                            <ShieldCheck size={12} /> {t('spectralUpload.autoApprove')}
                        </span>
                    )}
                </h2>

                <div className="grid grid-cols-2 gap-4 mb-6">
                    <div className="bg-green-50 p-4 rounded-lg border border-green-200">
                        <div className="text-2xl font-bold text-green-700">{scanCount}</div>
                        <div className="text-sm text-green-800">{t('spectralUpload.scansDetected')}</div>
                    </div>
                    <div className="bg-red-50 p-4 rounded-lg border border-red-200">
                        <div className="text-2xl font-bold text-red-700">{errorCount}</div>
                        <div className="text-sm text-red-800">{t('spectralUpload.errors')}</div>
                    </div>
                </div>

                <label className="mb-4 block text-sm font-medium" data-testid="spectral-quantity-field">
                    {t('spectralWorkflow.physicalQuantityYAxis', 'Physical quantity (Y-axis)')} <span className="text-red-600" aria-hidden="true">*</span>
                    <span className="mt-0.5 block text-xs font-normal text-sf-muted">
                        {t('spectralWorkflow.physicalQuantityHelp', 'Physical quantity is what the spectral values measure on the Y-axis. Choose the quantity stated in your instrument export. This choice applies to every scan in the file.')}
                    </span>
                    <select
                        required
                        disabled={loading}
                        value={quantity}
                        onChange={e => setQuantity(e.target.value)}
                        className="mt-1 block w-full rounded-lg border border-sf-divider bg-sf-surface px-3 py-2"
                    >
                        <option value="">{t('spectralWorkflow.selectQuantity')}</option>
                        {[...spectralQuantityLabels].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                </label>

                {/* Pre-upload Sample Match Check */}
                {matchCheckResult && !currentSampleLabId && (
                    <div className="mb-6">
                        {matchCheckResult.matchedCount > 0 && matchCheckResult.unmatchedCount === 0 && (
                            <div className="bg-green-100 border border-green-400 rounded-lg p-4 flex items-start gap-3">
                                <CheckCircle2 className="text-green-600 mt-0.5" size={22} />
                                <div>
                                    <div className="font-bold text-green-800">✓ {t('spectralUpload.allMatch')}</div>
                                    <div className="text-sm text-green-700">
                                        {t('spectralUpload.allMatchHelp', { count: matchCheckResult.matchedCount })}
                                    </div>
                                </div>
                            </div>
                        )}

                        {matchCheckResult.matchedCount > 0 && matchCheckResult.unmatchedCount > 0 && (
                            <div className="bg-amber-50 border border-amber-400 rounded-lg p-4 flex items-start gap-3">
                                <AlertOctagon className="text-amber-600 mt-0.5" size={22} />
                                <div>
                                    <div className="font-bold text-amber-800">⚠ {t('spectralUpload.partialMatch')}</div>
                                    <div className="text-sm text-amber-700 mt-1">
                                        {t('spectralUpload.partialMatchHelp', { matched: matchCheckResult.matchedCount, unmatched: matchCheckResult.unmatchedCount })}
                                    </div>
                                    <div className="mt-2 bg-amber-100 rounded p-2 text-sm max-h-24 overflow-y-auto">
                                        {matchCheckResult.unmatched.slice(0, 10).map((id, i) => (
                                             <span key={i} className="inline-block mr-2 mb-1 px-2 py-0.5 bg-red-100 text-red-800 rounded font-mono text-xs">{id}</span>
                                        ))}
                                        {matchCheckResult.unmatched.length > 10 && (
                                            <span className="text-amber-600 italic text-xs">{t('spectralUpload.andMore', { count: matchCheckResult.unmatched.length - 10 })}</span>
                                        )}
                                    </div>
                                </div>
                            </div>
                        )}

                        {matchCheckResult.matchedCount === 0 && (
                            <div className="bg-red-50 border border-red-400 rounded-lg p-4 flex items-start gap-3">
                                <XCircle className="text-red-600 mt-0.5" size={22} />
                                <div>
                                    <div className="font-bold text-red-800">✗ {t('spectralUpload.noMatch')}</div>
                                    <div className="text-sm text-red-700 mt-1">
                                        {t('spectralUpload.noMatchHelp', { count: matchCheckResult.unmatchedCount })}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* Lab ID Match Confirmation Banner */}
                {labIdMatchInfo && currentSampleLabId && (
                    <div className="mb-6">
                        {labIdMatchInfo.matched.length > 0 && labIdMatchInfo.unmatched.length === 0 && (
                            <div className="bg-green-100 border border-green-400 rounded-lg p-4 flex items-start gap-3">
                                <CheckCircle2 className="text-green-600 mt-0.5" size={22} />
                                <div>
                                    <div className="font-bold text-green-800">✓ {t('spectralUpload.sampleMatch')}</div>
                                    <div className="text-sm text-green-700">
                                        {t('spectralUpload.sampleMatchHelp', { count: labIdMatchInfo.matched.length, sample: currentSampleLabId })}
                                    </div>
                                </div>
                            </div>
                        )}

                        {labIdMatchInfo.unmatched.length > 0 && (
                            <div className="bg-amber-50 border border-amber-400 rounded-lg p-4 flex items-start gap-3">
                                <AlertOctagon className="text-amber-600 mt-0.5" size={22} />
                                <div>
                                    <div className="font-bold text-amber-800">⚠ {t('spectralUpload.otherSamples')}</div>
                                    <div className="text-sm text-amber-700 mt-1">
                                        {t('spectralUpload.otherSamplesHelp', { sample: currentSampleLabId })}
                                    </div>
                                    <div className="mt-2 bg-amber-100 rounded p-2 text-sm">
                                        {labIdMatchInfo.unmatched.slice(0, 5).map((s, i) => (
                                            <div key={i} className="font-mono text-amber-800">
                                                • {s.labId} ({t('spectralUpload.points', { count: s.wavelengths.length })})
                                            </div>
                                        ))}
                                        {labIdMatchInfo.unmatched.length > 5 && (
                                            <div className="text-amber-600 italic">{t('spectralUpload.andMore', { count: labIdMatchInfo.unmatched.length - 5 })}</div>
                                        )}
                                    </div>
                                    <div className="text-sm text-amber-800 mt-2">
                                        <strong>{t('spectralUpload.otherSamplesNotSaved')}</strong>
                                    </div>
                                    {labIdMatchInfo.matched.length > 0 && (
                                        <div className="text-sm text-green-700 mt-2 bg-green-50 rounded p-2">
                                            ✓ {t('spectralUpload.someMatch', { count: labIdMatchInfo.matched.length })}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* Sample List Preview */}
                <h4 className="font-semibold text-gray-700 mb-2">{t('spectralUpload.detectedSamples')}</h4>
                <div className="max-h-60 overflow-y-auto bg-gray-50 border rounded-lg p-2 mb-6">
                    <table className="w-full text-left text-sm">
                        <thead>
                            <tr className="border-b">
                                {currentSampleLabId && <th className="p-2 w-8">{t('spectralUpload.match')}</th>}
                                <th className="p-2">{t('spectralUpload.labId')}</th>
                                <th className="p-2">{t('spectralUpload.pointsFormat')}</th>
                                <th className="p-2">{t('spectralUpload.rangeSize')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {previewData.scans.slice(0, 20).map((s, i) => {
                                const isMatch = currentSampleLabId && s.labId.toLowerCase() === currentSampleLabId.toLowerCase();
                                const isMismatch = currentSampleLabId && !isMatch;
                                return (
                                    <tr key={i}
                                        className={`border-b last:border-0 cursor-pointer hover:bg-blue-50 
                                            ${previewScan?.labId === s.labId ? 'bg-blue-100' : ''} 
                                            ${isMatch ? 'bg-green-50' : ''} 
                                            ${isMismatch ? 'bg-amber-50' : ''}`}
                                        onClick={() => setPreviewScan(s)}>
                                        {currentSampleLabId && (
                                            <td className="p-2">
                                                {isMatch ? (
                                                    <CheckCircle2 size={16} className="text-green-600" />
                                                ) : (
                                                    <AlertTriangle size={16} className="text-amber-500" />
                                                )}
                                            </td>
                                        )}
                                        <td className={`p-2 font-mono ${isMatch ? 'text-green-700 font-bold' : ''} ${isMismatch ? 'text-amber-700' : ''}`}>
                                            {s.labId}
                                        </td>
                                        <td className="p-2">{s.wavelengths ? t('spectralUpload.points', { count: s.wavelengths.length }) : (s.format || t('spectralUpload.rawFile'))}</td>
                                        <td className="p-2 text-gray-500">
                                            {s.wavelengths && s.wavelengths.length > 0 ? `${Math.min(...s.wavelengths)}-${Math.max(...s.wavelengths)}` : (s.size ? `${(s.size / 1024).toFixed(1)} KB` : '-')}
                                        </td>
                                        <td className="p-2 text-right">
                                            <Eye size={16} className={`inline ${previewScan?.labId === s.labId ? 'text-blue-600' : 'text-gray-400'}`} />
                                        </td>
                                    </tr>
                                );
                            })}
                            {previewData.scans.length > 20 && (
                                <tr><td colSpan={currentSampleLabId ? 5 : 4} className="p-2 text-center text-gray-500 italic">{t('spectralUpload.andMore', { count: previewData.scans.length - 20 })}</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>

                {/* Spectrum Preview Chart */}
                {previewScan && previewScan.wavelengths && previewScan.wavelengths.length > 0 && (
                    <div className="mb-6 bg-white border rounded-lg p-4">
                        <h4 className="font-semibold text-gray-700 mb-2 flex items-center gap-2">
                            <Eye size={16} className="text-blue-600" />
                            {t('spectralUpload.preview', { sample: previewScan.labId, count: previewScan.wavelengths.length })}
                        </h4>
                        <div className="h-48">
                            <ResponsiveContainer width="100%" height="100%">
                                <LineChart
                                    data={previewScan.wavelengths.map((w, idx) => ({
                                        wavelength: w,
                                        value: previewScan.values[idx]
                                    }))}
                                    margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
                                >
                                    <CartesianGrid strokeDasharray="3 3" stroke="var(--sf-chart-grid, var(--sf-divider))" />
                                    <XAxis
                                        dataKey="wavelength"
                                        tick={{ fontSize: 10, fill: 'var(--sf-chart-axis, var(--sf-muted))' }}
                                        label={{ value: t('spectralUpload.wavelengthAxis'), position: 'insideBottom', offset: -5, fontSize: 10, fill: 'var(--sf-chart-axis, var(--sf-muted))' }}
                                        stroke="var(--sf-chart-axis, var(--sf-muted))"
                                    />
                                    <YAxis
                                        tick={{ fontSize: 10, fill: 'var(--sf-chart-axis, var(--sf-muted))' }}
                                        label={{ value: quantityLabel, angle: -90, position: 'insideLeft', fontSize: 10, fill: 'var(--sf-chart-axis, var(--sf-muted))' }}
                                        stroke="var(--sf-chart-axis, var(--sf-muted))"
                                    />
                                    <Tooltip
                                        contentStyle={{
                                            backgroundColor: 'var(--sf-surface)',
                                            color: 'var(--sf-text)',
                                            borderColor: 'var(--sf-divider)',
                                            borderRadius: '8px',
                                            fontSize: 11
                                        }}
                                        formatter={(v) => [v?.toFixed(4), quantityLabel]}
                                    />
                                    <Line
                                        type="monotone"
                                        dataKey="value"
                                        stroke={modality === 'NIR' ? '#3b82f6' : '#10b981'}
                                        strokeWidth={1.5}
                                        dot={false}
                                    />
                                </LineChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                )}

                {/* Show errors if any */}
                {errorCount > 0 && (
                    <div className="mb-6">
                        <h4 className="font-semibold text-red-700 mb-2 flex items-center gap-2">
                            <AlertCircle size={16} /> {t('spectralUpload.readErrors', { count: errorCount })}
                        </h4>
                        <div className="max-h-40 overflow-y-auto bg-red-50 border border-red-200 rounded-lg p-3 text-sm">
                            {previewData.errors.map((e, i) => (
                                <div key={i} className="text-red-700 py-1 border-b border-red-100 last:border-0">
                                    <span className="font-mono font-bold">{e.labId || t('spectralUpload.unknown')}:</span> {e.message}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Show help when no scans detected */}
                {scanCount === 0 && (
                    <div className="mb-6 bg-amber-50 border border-amber-200 rounded-lg p-4 text-sm text-amber-800">
                        <div className="font-bold mb-2 flex items-center gap-2">
                            <AlertTriangle size={16} /> {t('spectralUpload.noData')}
                        </div>
                        <p className="mb-2">{t('spectralUpload.noDataHelp')}</p>
                        <div className="bg-white/50 rounded p-2 font-mono text-xs">
                            <div className="font-bold mb-1">{t('spectralUpload.expectedFormat')}</div>
                            <div>LabID,Wavelength,Value</div>
                            <div className="text-gray-500">S002,350,0.123</div>
                            <div className="text-gray-500">S002,351,0.125</div>
                            <div className="text-gray-500">S002,352,0.128</div>
                            <div className="text-gray-500">...</div>
                        </div>
                        <p className="mt-2 text-xs">{t('spectralUpload.expectedHelp')}</p>
                    </div>
                )}

                <div className="flex justify-end gap-3">
                    <button onClick={() => setStep(1)} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg">{t('spectralUpload.back')}</button>
                    <button
                        onClick={handleConfirm}
                        disabled={loading || !spectralQuantityLabels.has(quantity) || scanCount === 0 || (matchCheckResult && matchCheckResult.matchedCount === 0 && !currentSampleId)}
                        className="px-6 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50 flex items-center gap-2"
                    >
                        {loading ? <RefreshCw className="animate-spin" size={18} /> : null}
                        {t('spectralUpload.upload')}
                    </button>
                </div>
                {error && <div className="mt-4 text-red-600 bg-red-50 p-3 rounded flex items-center gap-2"><AlertCircle size={18} />{error}</div>}
            </div>
        );
    }

    if (step === 3) {
        const overwriteCount = uploadResult.overwrites?.length || 0;
        const failures = (uploadResult.errors || []).filter(row => row.error && !row.saved);
        // Saved, but outside the quality limits: not a failure.
        const savedWithQc = (uploadResult.errors || []).filter(row => row.error && row.saved);
        const notSaved = notSavedCount(uploadResult);
        const noneSaved = notSaved > 0 && !(uploadResult.success > 0);
        const someFailed = notSaved > 0;
        // Plain reasons for refusals a user can act on; other errors are shown as the server wrote them.
        const reasonOf = row => row.code === 'AMENDMENT_WORKFLOW_REQUIRED'
            ? t('spectralUi.failApprovedSample', 'The results of this sample are already approved. Spectra cannot be added to an approved sample without an amendment.')
            : TRANSLATED_REASONS.has(row.code) ? t(`spectralUpload.reason.${row.code}`, row.error) : row.error;
        // The rows of one table share the file name, so the Lab ID says which row it is.
        const rowName = row => row.labId || row.filename;

        return (
            <div className="p-8 text-center" data-testid="spectral-upload-receipt">
                <div className={`inline-flex p-4 rounded-full mb-4 ${noneSaved ? 'bg-red-100 text-red-600' : someFailed ? 'bg-amber-100 text-amber-600' : 'bg-green-100 text-green-600'}`}>
                    {noneSaved ? <XCircle size={48} /> : someFailed ? <AlertTriangle size={48} /> : <CheckCircle size={48} />}
                </div>
                <h2 className="text-2xl font-bold text-gray-800 mb-2">
                    {noneSaved ? t('spectralUi.noneSaved', 'No spectrum was saved')
                        : someFailed ? t('spectralUi.someNotSaved', 'Some spectra were not saved')
                            : t('spectralUpload.allSaved')}
                </h2>
                {someFailed && (
                    <p className="text-sm text-gray-600 mb-4 max-w-md mx-auto">
                        {t('spectralUi.notSavedHelp', 'The files below were not saved. See the reason for each file.')}
                    </p>
                )}
                <div className="grid grid-cols-3 gap-4 text-sm mb-6 max-w-md mx-auto">
                    <div className="bg-green-50 p-2 rounded">
                        <div className="font-bold text-green-700">{uploadResult.success}</div>
                        <div>{t('spectralUpload.saved')}</div>
                    </div>
                    <div className="bg-red-50 p-2 rounded">
                        <div className="font-bold text-red-700">{uploadResult.failed}</div>
                        <div>{t('spectralUpload.failed')}</div>
                    </div>
                    {uploadResult.skipped > 0 && (
                        <div className="bg-amber-50 p-2 rounded" data-testid="spectral-upload-skipped">
                            <div className="font-bold text-amber-700">{uploadResult.skipped}</div>
                            <div>{t('spectralUi.skipped', 'Skipped')}</div>
                        </div>
                    )}
                    {overwriteCount > 0 && (
                        <div className="bg-amber-50 p-2 rounded">
                            <div className="font-bold text-amber-700">{overwriteCount}</div>
                            <div>{t('spectralUpload.replaced')}</div>
                        </div>
                    )}
                </div>

                {/* Sample Linked Confirmation */}
                {uploadResult.linkedToSample && uploadResult.success === 1 && (
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6 text-left">
                        <div className="flex items-start gap-3">
                            <CheckCircle2 className="text-blue-600 mt-0.5" size={22} />
                            <div>
                                <div className="font-bold text-blue-800">✓ {t('spectralUpload.linked')}</div>
                                <div className="text-sm text-blue-700 mt-1">
                                    {t('spectralUpload.linkedSample', { sample: uploadResult.linkedToSample.labId || uploadResult.linkedToSample.originalId || uploadResult.linkedToSample.id })}
                                </div>
                                <div className="text-sm text-green-700 mt-2 bg-green-50 rounded p-2">
                                    {t('spectralUpload.linkedHelp')}
                                </div>
                                <a
                                    href={`/samples/${uploadResult.linkedToSample.id}`}
                                    className="inline-block mt-2 text-sm text-blue-600 hover:text-blue-800 underline"
                                >
                                    {t('spectralUpload.viewSample')} →
                                </a>
                            </div>
                        </div>
                    </div>
                )}

                {/* Overwrite Warning */}
                {overwriteCount > 0 && (
                    <div className="text-left text-sm bg-amber-50 p-3 rounded mb-4 border border-amber-200">
                        <div className="font-bold text-amber-800 mb-1 flex items-center gap-2">
                            <AlertTriangle size={16} /> {t('spectralUpload.replacedTitle')}
                        </div>
                        <div className="text-amber-700 text-xs">
                            {uploadResult.overwrites.map((o, i) => (
                                <div key={i}>• {t('spectralUpload.replacedRow', { sample: o.labId, modality: o.modality, count: o.count })}</div>
                            ))}
                        </div>
                    </div>
                )}

                {failures.length > 0 && (
                    <div className="text-left text-xs bg-red-50 p-3 rounded max-h-48 overflow-y-auto mb-4 border border-red-100" data-testid="spectral-upload-failures">
                        {failures.map((e, i) => (
                            <div key={i} className="text-red-700 mb-1"><strong>{rowName(e)}</strong>: {reasonOf(e)}</div>
                        ))}
                    </div>
                )}

                {savedWithQc.length > 0 && (
                    <div className="text-left text-xs bg-amber-50 p-3 rounded max-h-32 overflow-y-auto mb-4 border border-amber-200" data-testid="spectral-upload-qc">
                        {savedWithQc.map((e, i) => (
                            <div key={i} className="text-amber-800 mb-1"><strong>{rowName(e)}</strong>: {reasonOf(e)}{e.flags?.length > 0 && ` (${e.flags.join(', ')})`}</div>
                        ))}
                    </div>
                )}

                <button
                    onClick={onClose}
                    className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                >
                    {t('spectralUpload.close')}
                </button>
            </div>
        );
    }
};

export default SpectraBatchUpload;
