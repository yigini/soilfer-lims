import React, { useState, useEffect } from 'react';
import {useLanguage} from '../../context/LanguageContext';
import * as XLSX from 'xlsx';
import { X, Upload, FileSpreadsheet, Check, AlertCircle, ArrowRight, Save, FolderOpen, RefreshCw } from 'lucide-react';
import { parseCoordinates } from '../../utils/coordParser';
import { MAX_FILE_SIZE } from '../../utils/spreadsheetImport';
import { normalizeSamplingDate, normalizeLandUse, landUseLabelKey, LAND_USE_VALUES } from '../../utils/bagSampling';

const PROFILE_STORAGE_KEY = 'soilfer_manifest_mapping_profiles';

export const normalizeHeader = (header) =>
    String(header ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '_')
        .replace(/^_+|_+$/g, '');

export const LIMS_FIELDS = [
    { key: 'sampleId', label: 'Sample Identifier (Required)', required: true, aliases: ['sample_id', 'sampleid', 'sample_identifier', 'sampleidentifier', 'barcode', 'bag_id', 'bagid', 'field_sample_id', 'fieldsampleid', 'id'] },
    { key: 'profileCode', label: 'Soil profile / sampling point code', required: false, aliases: ['pit_id', 'pitid', 'profile_id', 'profileid', 'profile_code', 'profilecode'] },
    { key: 'profileNamespace', label: 'Configured survey reference', required: false, aliases: ['profile_namespace', 'profilenamespace', 'survey_reference', 'surveyreference'] },
    { key: 'profileRelation', label: 'Recorded profile meaning', required: false, aliases: ['profile_relation', 'profilerelation', 'profile_meaning', 'profilemeaning'] },
    { key: 'collectionDate', label: 'Field collection date', required: false, aliases: ['collection_date', 'collectiondate', 'collected_at', 'collectedat', 'sampling_date', 'samplingdate', 'date_sampled', 'sample_date', 'fecha_muestreo', 'fecha_de_muestreo', 'date_prelevement', 'date_de_prelevement', 'data_colheita', 'data_de_colheita', 'data_amostragem'] },
    { key: 'latitude', label: 'Latitude (DD)', required: false, aliases: ['lat', 'latitude', 'lat_dd', 'latitude_dd', 'latitud'] },
    { key: 'longitude', label: 'Longitude (DD)', required: false, aliases: ['lon', 'long', 'lng', 'longitude', 'lon_dd', 'lng_dd', 'longitude_dd', 'longitud'] },
    { key: 'coordinates', label: 'Combined Coords (DD / DMS / UTM)', required: false, aliases: ['coord', 'coords', 'coordinates', 'gps', 'gps_coords', 'gps_coordinates', 'location'] },
    { key: 'depthTop', label: 'Depth Top / From (cm)', required: false, aliases: ['top', 'depth_top', 'depthtop', 'top_depth', 'depth_from', 'from', 'from_cm', 'upper', 'upper_depth', 'depth_min', 'depthmin', 'min_depth', 'top_cm', 'depth_top_cm'] },
    { key: 'depthBottom', label: 'Depth Bottom / To (cm)', required: false, aliases: ['bottom', 'bot', 'depth_bottom', 'depthbottom', 'depth_bot', 'depthbot', 'bottom_depth', 'depth_to', 'to', 'to_cm', 'lower', 'lower_depth', 'depth_max', 'depthmax', 'max_depth', 'bottom_cm', 'depth_bottom_cm'] },
    { key: 'receivedMass', label: 'Received Mass (g)', required: false, aliases: ['mass', 'mass_g', 'received_mass', 'received_mass_g', 'sample_mass', 'sample_mass_g', 'weight', 'weight_g', 'sample_weight', 'sample_weight_g'] },
    { key: 'positionalUncertaintyM', label: 'Positional uncertainty (m)', required: false, aliases: ['uncertainty', 'positional_uncertainty', 'positional_uncertainty_m', 'uncertainty_m', 'accuracy', 'gps_accuracy', 'gps_accuracy_m', 'accuracy_m'] },
    { key: 'siteName', label: 'Site / Plot Identifier', required: false, aliases: ['site', 'site_name', 'site_id', 'plot', 'plot_name', 'plot_id', 'farm', 'farm_name', 'farm_id'] },
    { key: 'village', label: 'Village / Community', required: false, aliases: ['village', 'community', 'comunidad'] },
    { key: 'admin1', label: 'Department / Province', required: false, aliases: ['dept', 'department', 'departamento', 'province', 'provincia', 'district', 'distrito', 'admin', 'admin1', 'admin_1'] },
    { key: 'crop', label: 'Target Crop', required: false, aliases: ['crop', 'target_crop', 'cultivo'] },
    { key: 'landUse', label: 'Land Use System', required: false, aliases: ['land_use', 'landuse', 'land_use_system', 'uso', 'uso_suelo', 'uso_del_suelo', 'uso_do_solo', 'uso_da_terra', 'occupation_du_sol', 'utilisation_des_terres', 'utilisation_du_sol'] }
];

export const autoMapManifestHeaders = (detectedHeaders, fields = LIMS_FIELDS) => {
    const normalized = detectedHeaders.map(raw => ({ raw, norm: normalizeHeader(raw) }));
    const usedHeaders = new Set();
    const autoMap = {};

    fields.forEach(field => {
        const aliasSet = new Set(field.aliases);
        const match = normalized.find(h => h.norm && !usedHeaders.has(h.raw) && aliasSet.has(h.norm));
        if (match) {
            autoMap[field.key] = match.raw;
            usedHeaders.add(match.raw);
        }
    });

    return autoMap;
};

const ManifestImportModal = ({ isOpen, onClose, onImport }) => {
    const {t} = useLanguage();

    const [step, setStep] = useState(1); // 1: Upload, 2: Map, 3: Preview
    const [fileName, setFileName] = useState('');
    const [sheetNames, setSheetNames] = useState([]);
    const [selectedSheet, setSelectedSheet] = useState('');
    const [rawRows, setRawRows] = useState([]);
    const [headers, setHeaders] = useState([]);
    const [mapping, setMapping] = useState({});
    const [parsedSamples, setParsedSamples] = useState([]);

    // Profile state
    const [profiles, setProfiles] = useState({});
    const [selectedProfile, setSelectedProfile] = useState('');
    const [newProfileName, setNewProfileName] = useState('');
    const [isDragging, setIsDragging] = useState(false);
    const [dropNotice, setDropNotice] = useState('');

    useEffect(() => {
        try {
            const saved = localStorage.getItem(PROFILE_STORAGE_KEY);
            if (saved) setProfiles(JSON.parse(saved));
        } catch (e) {
            console.error('Failed to load profiles:', e);
        }
    }, []);

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onClose]);

    const processFile = (file) => {
        if (!file) return false;

        // Pre-parser file size limit (5 MB bound)
        if (file.size > MAX_FILE_SIZE) {
            alert(`File size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds maximum allowed limit of 5 MB.`);
            return false;
        }

        // Pre-parser extension and MIME type validation
        const validExtensions = ['.xlsx', '.xls', '.csv'];
        const lowerName = file.name.toLowerCase();
        const hasValidExt = validExtensions.some(ext => lowerName.endsWith(ext));
        const validMimes = [
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.ms-excel',
            'text/csv',
            'application/csv',
            'text/plain'
        ];
        if (!hasValidExt || (file.type && !validMimes.includes(file.type))) {
            alert('Invalid file format. Please upload a valid spreadsheet (.xlsx, .xls, .csv).');
            return false;
        }

        setFileName(file.name);
        const reader = new FileReader();

        reader.onload = (evt) => {
            try {
                const data = new Uint8Array(evt.target.result);
                const workbook = XLSX.read(data, { type: 'array' });
                setSheetNames(workbook.SheetNames);
                const firstSheet = workbook.SheetNames[0];
                setSelectedSheet(firstSheet);
                parseSheetData(workbook, firstSheet);
            } catch (err) {
                console.error('Error reading spreadsheet:', err);
                alert('Failed to read spreadsheet: ' + err.message);
            }
        };

        reader.readAsArrayBuffer(file);
        return true;
    };

    const handleFileUpload = (e) => {
        setDropNotice('');
        const file = e.target.files?.[0];
        if (!file) return;
        if (!processFile(file)) {
            e.target.value = '';
        }
    };

    const handleDragEnter = (e) => {
        e.preventDefault();
        setIsDragging(true);
    };

    const handleDragOver = (e) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
    };

    const handleDragLeave = (e) => {
        e.preventDefault();
        if (!e.currentTarget?.contains?.(e.relatedTarget)) {
            setIsDragging(false);
        }
    };

    const handleDrop = (e) => {
        e.preventDefault();
        setIsDragging(false);
        const files = e.dataTransfer?.files;
        const file = files?.[0];
        if (!file) return;
        const multiple = files.length > 1;
        if (processFile(file)) {
            setDropNotice(multiple ? t('batchIntake.manifestMultipleFilesNotice', { name: file.name }) : '');
        } else {
            setDropNotice('');
        }
    };

    const parseSheetData = (workbook, sheetName) => {
        const worksheet = workbook.Sheets[sheetName];
        const json = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
        if (json.length === 0) {
            alert('The selected sheet contains no rows.');
            return;
        }

        const detectedHeaders = Object.keys(json[0]);
        setHeaders(detectedHeaders);
        setRawRows(json);

        // Auto-detect mappings using normalised whole-name aliases (one header per field)
        setMapping(autoMapManifestHeaders(detectedHeaders));
        setStep(2);
    };

    const handleSaveProfile = () => {
        if (!newProfileName.trim()) return;
        const updated = { ...profiles, [newProfileName.trim()]: mapping };
        setProfiles(updated);
        localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(updated));
        setSelectedProfile(newProfileName.trim());
        setNewProfileName('');
    };

    const handleLoadProfile = (name) => {
        setSelectedProfile(name);
        if (profiles[name]) {
            setMapping(profiles[name]);
        }
    };

    const handleGeneratePreview = () => {
        if (!mapping.sampleId) {
            alert('Please select which column contains the Sample Identifier.');
            return;
        }

        const samples = [];
        rawRows.forEach((row, idx) => {
            const rawId = row[mapping.sampleId];
            if (rawId == null || String(rawId).trim() === '') return;

            const originalId = String(rawId).trim();
            let lat = null, lng = null, uncertaintyM = null;

            // Direct lat/lng
            if (mapping.latitude && mapping.longitude && row[mapping.latitude] !== '' && row[mapping.longitude] !== '') {
                const parsedLat = parseFloat(row[mapping.latitude]);
                const parsedLng = parseFloat(row[mapping.longitude]);
                if (!isNaN(parsedLat) && !isNaN(parsedLng)) {
                    lat = parsedLat;
                    lng = parsedLng;
                }
            }

            // Or combined string
            if ((!lat || !lng) && mapping.coordinates && row[mapping.coordinates]) {
                const parsed = parseCoordinates(String(row[mapping.coordinates]));
                if (parsed) {
                    lat = parsed.lat;
                    lng = parsed.lng;
                }
            }

            if (mapping.positionalUncertaintyM && row[mapping.positionalUncertaintyM] != null && String(row[mapping.positionalUncertaintyM]).trim() !== '') {
                uncertaintyM = Number(row[mapping.positionalUncertaintyM]);
            }

            // Per-bag sampling date and land use (#498): saved on the bag, overriding the box value.
            const samplingDate = mapping.collectionDate ? normalizeSamplingDate(row[mapping.collectionDate]) : null;
            const landUse = mapping.landUse ? normalizeLandUse(row[mapping.landUse], t) : null;
            const samplingDetails = { ...(samplingDate ? { date: samplingDate } : {}), ...(landUse ? { landUse } : {}) };

            samples.push({
                ...(Object.keys(samplingDetails).length ? { samplingDetails } : {}),
                ...(mapping.profileCode ? {
                    profileReference: {code: row[mapping.profileCode] == null || String(row[mapping.profileCode]).trim() === '' ? null : String(row[mapping.profileCode]).trim(),
                        relation: row[mapping.profileCode] == null || String(row[mapping.profileCode]).trim() === '' ? 'UNSPECIFIED' : (mapping.profileRelation ? String(row[mapping.profileRelation] || 'SITE_POINT').trim() : 'SITE_POINT'),
                        ...(mapping.profileNamespace && row[mapping.profileNamespace] != null && String(row[mapping.profileNamespace]).trim() ? {namespace:String(row[mapping.profileNamespace]).trim()} : {})},
                    profileSourceEvidence: {column: mapping.profileCode, record:`${fileName}:row:${idx + 1}`}
                } : {}),
                collectionDate: samplingDate || (mapping.collectionDate && row[mapping.collectionDate] ? String(row[mapping.collectionDate]) : null),
                originalId,
                status: 'ACCEPTED',
                latitude: lat,
                longitude: lng,
                positionalUncertaintyM: uncertaintyM,
                depthTopCm: mapping.depthTop && row[mapping.depthTop] !== '' ? parseFloat(row[mapping.depthTop]) : null,
                depthBottomCm: mapping.depthBottom && row[mapping.depthBottom] !== '' ? parseFloat(row[mapping.depthBottom]) : null,
                receivedMass: mapping.receivedMass && row[mapping.receivedMass] !== '' ? parseFloat(row[mapping.receivedMass]) : null,
                siteName: mapping.siteName ? String(row[mapping.siteName] || '') : null,
                village: mapping.village ? String(row[mapping.village] || '') : null,
                admin1: mapping.admin1 ? String(row[mapping.admin1] || '') : null,
                crop: mapping.crop ? String(row[mapping.crop] || '') : null,
                landUse: mapping.landUse ? String(row[mapping.landUse] || '') : null
            });
        });

        setParsedSamples(samples);
        setStep(3);
    };

    const handleConfirmImport = () => {
        if (parsedSamples.length === 0) {
            alert('No valid samples to import.');
            return;
        }
        onImport(parsedSamples);
        onClose();
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-200">
            <div className="bg-sf-surface rounded-2xl shadow-2xl border border-sf-divider w-full max-w-4xl overflow-hidden flex flex-col max-h-[90vh]">
                {/* Header */}
                <div className="p-4 bg-sf-raised border-b border-sf-divider text-sf-text flex justify-between items-center">
                    <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-emerald-600/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center border border-emerald-500/30">
                            <FileSpreadsheet size={20} />
                        </div>
                        <div>
                            <h3 className="font-bold text-sf-text text-base">Client Manifest Spreadsheet Import</h3>
                            <div className="text-xs text-sf-muted">Institutional Delivery Manifests (CSV / XLSX)</div>
                        </div>
                    </div>
                    <button onClick={onClose} className="text-sf-muted hover:text-sf-text p-1 rounded-lg transition-colors">
                        <X size={20} />
                    </button>
                </div>

                {/* Stepper Bar */}
                <div className="bg-sf-canvas px-6 py-3 border-b border-sf-divider flex items-center justify-between text-xs">
                    <div className={`flex items-center gap-2 font-bold ${step === 1 ? 'text-blue-600 dark:text-blue-400' : 'text-sf-muted'}`}>
                        <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${step === 1 ? 'bg-blue-600 text-white' : 'bg-sf-surface border border-sf-divider text-sf-muted'}`}>1</span>
                        Upload File
                    </div>
                    <ArrowRight size={14} className="text-sf-muted opacity-40" />
                    <div className={`flex items-center gap-2 font-bold ${step === 2 ? 'text-blue-600 dark:text-blue-400' : 'text-sf-muted'}`}>
                        <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${step === 2 ? 'bg-blue-600 text-white' : 'bg-sf-surface border border-sf-divider text-sf-muted'}`}>2</span>
                        Map Columns
                    </div>
                    <ArrowRight size={14} className="text-sf-muted opacity-40" />
                    <div className={`flex items-center gap-2 font-bold ${step === 3 ? 'text-blue-600 dark:text-blue-400' : 'text-sf-muted'}`}>
                        <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${step === 3 ? 'bg-blue-600 text-white' : 'bg-sf-surface border border-sf-divider text-sf-muted'}`}>3</span>
                        Review & Batch Receive
                    </div>
                </div>

                {/* Content Area */}
                <div className="p-6 overflow-y-auto flex-1 bg-sf-surface">
                    {dropNotice && (
                        <div role="status" className="mb-4 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                            <AlertCircle size={14} className="shrink-0" />
                            <span>{dropNotice}</span>
                        </div>
                    )}

                    {/* STEP 1: UPLOAD */}
                    {step === 1 && (
                        <div
                            data-testid="manifest-drop-zone"
                            onDragEnter={handleDragEnter}
                            onDragOver={handleDragOver}
                            onDragLeave={handleDragLeave}
                            onDrop={handleDrop}
                            className={`flex flex-col items-center justify-center py-12 border-2 border-dashed rounded-2xl text-center transition-colors ${
                                isDragging
                                    ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30'
                                    : 'border-sf-divider bg-sf-canvas'
                            }`}
                        >
                            <FileSpreadsheet size={48} className="text-emerald-500 mb-4 animate-bounce" />
                            <h4 className="text-lg font-bold text-sf-text mb-1">Select or drop client spreadsheet</h4>
                            <p className="text-xs text-sf-muted mb-6">Supports Microsoft Excel (.xlsx, .xls) and Comma-Separated Values (.csv)</p>
                            
                            <label className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl cursor-pointer shadow-md transition-all flex items-center gap-2">
                                <Upload size={16} /> Choose File
                                <input
                                    type="file"
                                    accept=".xlsx,.xls,.csv"
                                    onChange={handleFileUpload}
                                    className="hidden"
                                />
                            </label>
                        </div>
                    )}

                    {/* STEP 2: COLUMN MAPPING */}
                    {step === 2 && (
                        <div className="space-y-6">
                            {/* Saved Profiles Banner */}
                            <div className="p-3 bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 rounded-xl flex items-center justify-between text-xs">
                                <div className="flex items-center gap-2">
                                    <FolderOpen size={16} className="text-blue-600 dark:text-blue-400" />
                                    <span className="font-bold text-sf-text">Saved Client Mapping Template:</span>
                                    <select
                                        value={selectedProfile}
                                        onChange={(e) => handleLoadProfile(e.target.value)}
                                        className="bg-sf-surface border border-sf-divider text-sf-text rounded-md px-2 py-1 text-xs"
                                    >
                                        <option value="">-- Select Template --</option>
                                        {Object.keys(profiles).map(name => (
                                            <option key={name} value={name}>{name}</option>
                                        ))}
                                    </select>
                                </div>

                                <div className="flex items-center gap-1.5">
                                    <input
                                        type="text"
                                        placeholder="Profile name (e.g. FAO-KE)"
                                        value={newProfileName}
                                        onChange={(e) => setNewProfileName(e.target.value)}
                                        className="bg-sf-surface border border-sf-divider text-sf-text rounded-md px-2 py-1 text-xs w-36"
                                    />
                                    <button
                                        type="button"
                                        onClick={handleSaveProfile}
                                        className="bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1 rounded-md text-xs font-bold flex items-center gap-1"
                                    >
                                        <Save size={12} /> Save
                                    </button>
                                </div>
                            </div>

                            {/* Mapping Grid */}
                            <div className="grid md:grid-cols-2 gap-4">
                                {LIMS_FIELDS.map(field => (
                                    <div key={field.key} className="p-3 bg-sf-surface border border-sf-divider rounded-xl flex flex-col justify-between">
                                        <div className="flex justify-between items-center mb-1.5">
                                            <label className="text-xs font-bold text-sf-text">
                                                {field.key === 'positionalUncertaintyM' ? t('batchIntake.positionalUncertainty') : ['profileCode','profileNamespace','profileRelation','collectionDate'].includes(field.key) ? t(`profileReference.manifest.${field.key}`) : field.label} {field.required && <span className="text-red-500">*</span>}
                                            </label>
                                            {mapping[field.key] && (
                                                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-0.5">
                                                    <Check size={10} /> Mapped
                                                </span>
                                            )}
                                        </div>

                                        <select
                                            value={mapping[field.key] || ''}
                                            onChange={(e) => setMapping(prev => ({ ...prev, [field.key]: e.target.value }))}
                                            className={`w-full p-2 text-xs rounded-lg border bg-sf-surface text-sf-text ${
                                                mapping[field.key]
                                                    ? 'border-emerald-400 dark:border-emerald-600 font-medium'
                                                    : field.required ? 'border-red-300 dark:border-red-850' : 'border-sf-divider'
                                            }`}
                                        >
                                            <option value="">-- Do Not Import --</option>
                                            {headers.map(h => (
                                                <option key={h} value={h}>{h}</option>
                                            ))}
                                        </select>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* STEP 3: PREVIEW & CONFIRM */}
                    {step === 3 && (
                        <div className="space-y-4">
                            <div className="flex justify-between items-center bg-emerald-50 dark:bg-emerald-950/30 p-3 rounded-xl border border-emerald-200 dark:border-emerald-800">
                                <div className="text-xs text-emerald-800 dark:text-emerald-300 font-bold flex items-center gap-2">
                                    <Check size={16} /> Successfully parsed {parsedSamples.length} samples from manifest.
                                </div>
                                <div className="text-[11px] text-sf-muted">Coordinates parsed automatically (DD/DMS/UTM)</div>
                            </div>

                            <div className="border border-sf-divider rounded-xl overflow-hidden max-h-[350px] overflow-y-auto">
                                <table className="w-full text-left text-xs">
                                    <thead className="bg-sf-canvas text-sf-muted sticky top-0 font-bold">
                                        <tr>
                                            <th className="p-2.5">#</th>
                                            <th className="p-2.5">Sample ID</th>
                                            <th className="p-2.5">{t('profileReference.label')}</th>
                                            <th className="p-2.5">Coordinates</th>
                                            <th className="p-2.5">Depths (cm)</th>
                                            <th className="p-2.5">Mass (g)</th>
                                            <th className="p-2.5">{t('batchReception.samplingDate')}</th>
                                            <th className="p-2.5">{t('batchReception.landUse')}</th>
                                            <th className="p-2.5">Site / Village</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-sf-divider font-mono">
                                        {parsedSamples.slice(0, 50).map((s, idx) => (
                                            <tr key={idx} className="hover:bg-sf-canvas">
                                                <td className="p-2 text-sf-muted">{idx + 1}</td>
                                                <td className="p-2 font-bold text-sf-text">{s.originalId}</td>
                                                <td className="p-2 text-sf-text"><div>{s.profileReference?.code ?? t('profileReference.unknown')}</div><div className="text-xs text-sf-muted">{s.profileReference?.namespace || '—'}</div>{s.profileReference?.code != null && <div className="text-xs text-sf-muted">{t(`profileReference.relations.${s.profileReference.relation}`)}</div>}</td>
                                                <td className="p-2">
                                                    {s.latitude && s.longitude
                                                        ? `${s.latitude.toFixed(4)}, ${s.longitude.toFixed(4)}`
                                                        : <span className="text-amber-500 font-sans text-[10px]">No GPS</span>
                                                    }
                                                </td>
                                                <td className="p-2 text-sf-text">
                                                    {s.depthTopCm !== null && s.depthBottomCm !== null
                                                        ? `${s.depthTopCm} - ${s.depthBottomCm}`
                                                        : '-'
                                                    }
                                                </td>
                                                <td className="p-2 text-sf-text">{s.receivedMass || '-'}</td>
                                                <td className="p-2 text-sf-text">{s.samplingDetails?.date || (s.collectionDate
                                                    ? <span className="text-amber-600 font-sans text-[10px]" title={t('batchReception.dateUnreadable')}>{s.collectionDate} ?</span> : '-')}</td>
                                                <td className="p-2 font-sans text-sf-text">{s.samplingDetails?.landUse
                                                    ? (LAND_USE_VALUES.includes(s.samplingDetails.landUse) ? t(landUseLabelKey(s.samplingDetails.landUse)) : s.samplingDetails.landUse) : '-'}</td>
                                                <td className="p-2 font-sans text-sf-muted">{s.siteName || s.village || '-'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {parsedSamples.length > 50 && (
                                <div className="text-center text-[11px] text-sf-muted">Showing first 50 of {parsedSamples.length} rows...</div>
                            )}
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="p-4 bg-sf-canvas border-t border-sf-divider flex justify-between">
                    <div>
                        {step > 1 && (
                            <button
                                type="button"
                                onClick={() => setStep(step - 1)}
                                className="px-4 py-2 rounded-xl text-xs font-bold text-sf-muted hover:bg-sf-raised hover:text-sf-text transition-colors"
                            >
                                Back
                            </button>
                        )}
                    </div>

                    <div className="flex gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-xl text-xs font-bold text-sf-muted hover:bg-sf-raised hover:text-sf-text transition-colors"
                        >
                            Cancel
                        </button>

                        {step === 2 && (
                            <button
                                type="button"
                                onClick={handleGeneratePreview}
                                className="px-5 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-md transition-colors flex items-center gap-1.5"
                            >
                                Preview & Validate <ArrowRight size={14} />
                            </button>
                        )}

                        {step === 3 && (
                            <button
                                type="button"
                                onClick={handleConfirmImport}
                                className="px-5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-md transition-colors flex items-center gap-1.5"
                            >
                                Load {parsedSamples.length} Samples into Batch <Check size={14} />
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default ManifestImportModal;
