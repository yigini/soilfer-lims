import React, { useState, useRef, useEffect } from 'react';
import { 
    PackageCheck, Truck, FileText, AlertTriangle, CheckCircle, Plus, 
    Trash2, Edit3, Upload, ArrowLeft, Loader2, Layers, Check, RefreshCw,
    Scale, Droplet, Hash, Printer, ListChecks, PauseCircle
} from 'lucide-react';
import axios from 'axios';
import BatchExceptionModal from './BatchExceptionModal';
import ComplianceChecklist from './ComplianceChecklist';
import IntakeContextFields from './IntakeContextFields';
import useIntakeRules, { intakeRulesErrorText } from './useIntakeRules';
import ManifestImportModal from './ManifestImportModal';
import AwaitingArrivalPicker from './AwaitingArrivalPicker';
import { receptionDepth, formatDepthLabel } from '../../utils/sampleDepth';
import { toLocalDateTimeInput, localDateTimeInputToIso } from '../../utils/localDateTime';
import { LAND_USE_VALUES, landUseLabelKey, bagSampling, setBagSamplingField } from '../../utils/bagSampling';
import LabelPrintDialog from '../common/LabelPrintDialog';
import { playSuccessChime, playErrorBuzz } from '../../utils/audioCues';
import { useLanguage } from '../../context/LanguageContext';

const BatchIntake = ({ 
    user, 
    availableProjects = [], 
    analysisGroups = [], 
    onBack, 
    onSuccess,
    onWorkChange,
    initialProjectCode = '',
    initialExpectedIds = []
}) => {
    const { t } = useLanguage();
    // --- CONSIGNMENT HEADER STATE (RC-12) ---
    const [consignment, setConsignment] = useState({
        deliveryNoteRef: '',
        deliveredBy: '',
        deliveredAt: toLocalDateTimeInput(),
        declaredExpectedCount: '',
        notes: '',
        submitterName: '',
        submitterOrg: '',
        submitterPhone: '',
        submitterEmail: '',
        projectCode: initialProjectCode || availableProjects[0]?.code || ''
    });

    // --- BULK DEFAULTS (RC-13) ---
    const [defaults, setDefaults] = useState({
        receivedMass: '',
        moistureOnArrival: '',
        foreignMaterial: [],
        analysisBundle: analysisGroups[0]?.id || '',
        requiredAnalyses: analysisGroups[0]?.analyses || ['PH_H2O'],
        compositeRadiusM: '',
        samplingDetails: {},
        checklist: { items: {}, nonConformance: false, reason: '' }
    });

    const needsReceivingLab = user?.role === 'SUPER_ADMIN' && !user.labId && user.isActive !== false && user.status !== 'INACTIVE';
    const [selectedLab, setSelectedLab] = useState('');
    const [receivingLabs, setReceivingLabs] = useState([]);
    const [labsFailed, setLabsFailed] = useState(false);
    const receivingLabId = user?.labId || (needsReceivingLab ? selectedLab : undefined);
    const labRequired = needsReceivingLab && !receivingLabId;
    // Required fields still empty when the user tried to save the box: shown in red until filled.
    const [missingFields, setMissingFields] = useState([]);
    const labMissing = labRequired && missingFields.includes('receivingLab');
    const labSelectRef = useRef(null);
    useEffect(() => {
        if (!needsReceivingLab) return;
        let current = true;
        axios.get('/api/labs/directory')
            .then(({ data }) => { if (current) setReceivingLabs(data.filter(lab => lab.isActive)); })
            .catch(() => { if (current) setLabsFailed(true); });
        return () => { current = false; };
    }, [needsReceivingLab]);

    const { rules: intakeRules, error: intakeRulesFailed } = useIntakeRules({ projectId: consignment.projectCode,
        isWalkIn: !consignment.projectCode, labId: receivingLabId, enabled: !labRequired });

    // --- SAMPLES LIST IN BATCH ---
    const [samples, setSamples] = useState([]);
    const [scanInput, setScanInput] = useState('');
    const [isScanning, setIsScanning] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [bulkApplications, setBulkApplications] = useState([]);
    const [massRequirements, setMassRequirements] = useState({});
    const [massCheckFailed, setMassCheckFailed] = useState(false);
    const requirementKey = codes => JSON.stringify([...new Set(codes || [])].sort());
    const massKeys = JSON.stringify([...new Set(samples.filter(sample => sample.status !== 'REJECTED')
        .map(sample => requirementKey(sample.requiredAnalyses ?? defaults.requiredAnalyses)))]);

    useEffect(() => {
        let cancelled = false;
        if (labRequired) return;
        const keys = JSON.parse(massKeys);
        Promise.all(keys.map(async key => [key, (await axios.post('/api/reception/mass-check', {
            analysisCodes: JSON.parse(key), ...(needsReceivingLab && { assignedLab: receivingLabId })
        })).data]))
            .then(entries => { if (!cancelled) { setMassRequirements(Object.fromEntries(entries)); setMassCheckFailed(false); } })
            .catch(() => { if (!cancelled) setMassCheckFailed(true); });
        return () => { cancelled = true; };
    }, [massKeys, labRequired, needsReceivingLab, receivingLabId]);

    const hasMassDeficit = sample => sample.status !== 'REJECTED' && sample.receivedMass !== null && sample.receivedMass !== '' &&
        sample.receivedMass !== undefined && Number(sample.receivedMass) < massRequirements[requirementKey(sample.requiredAnalyses ?? defaults.requiredAnalyses)]?.totalRequiredMass;

    const handleApplyObservations = () => {
        const fields = {};
        if (defaults.receivedMass !== '') fields.receivedMass = Number(defaults.receivedMass);
        if (defaults.moistureOnArrival) fields.moistureOnArrival = defaults.moistureOnArrival;
        if (!samples.length || !Object.keys(fields).length) return;
        setSamples(previous => previous.map(sample => ({ ...sample, ...fields, massWarningAcknowledged: false })));
        setBulkApplications(previous => [...previous, { fields, sampleIds: samples.map(sample => sample.originalId) }]);
    };

    // --- MODALS ---
    const [editingSampleIdx, setEditingSampleIdx] = useState(null);
    const [isManifestModalOpen, setIsManifestModalOpen] = useState(false);
    const [submissionResult, setSubmissionResult] = useState(null);
    const [isLabelModalOpen, setIsLabelModalOpen] = useState(false);

    // Tells the page whether leaving this screen would lose something.
    const hasWork = !submissionResult && (samples.length > 0 || ['deliveryNoteRef', 'deliveredBy', 'declaredExpectedCount', 'notes',
        'submitterName', 'submitterOrg', 'submitterPhone', 'submitterEmail'].some(field => String(consignment[field] || '').trim()));
    useEffect(() => { onWorkChange?.(hasWork); }, [hasWork]);

    const scanInputRef = useRef(null);

    useEffect(() => {
        // Auto-focus the scan bar on mount, without scrolling past the box details at the top (#498).
        scanInputRef.current?.focus({ preventScroll: true });
    }, []);

    // Sync bundle selection to analyses
    const handleBundleChange = (groupId) => {
        const group = analysisGroups.find(g => g.id === groupId);
        setDefaults(prev => ({
            ...prev,
            analysisBundle: groupId,
            requiredAnalyses: group ? group.analyses : ['PH_H2O']
        }));
        setSamples(previous => previous.map(sample => ({ ...sample, massWarningAcknowledged: false })));
    };

    const consignmentProject = availableProjects.find(p => p.code === consignment.projectCode || p.id === consignment.projectCode);

    // The project's analysis bundle is the box default, as in single-sample reception. It is applied
    // when the project is chosen (or the bundles load); a bundle picked by hand afterwards is kept.
    const projectBundle = consignmentProject?.defaultAnalysisBundle || '';
    const [appliedProjectBundle, setAppliedProjectBundle] = useState('');
    useEffect(() => {
        const key = `${consignment.projectCode || ''}|${projectBundle}`;
        if (!projectBundle || key === appliedProjectBundle) return;
        if (!analysisGroups.some(group => group.id === projectBundle)) return;
        setAppliedProjectBundle(key);
        if (defaults.analysisBundle !== projectBundle) handleBundleChange(projectBundle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [consignment.projectCode, projectBundle, analysisGroups]);

    // Bags not in the Kobo records of a Kobo project. Each one is checked on the server (ID free in the
    // LIMS and in the project's Kobo records, project ID rules) and shown before the box is saved: "Not
    // in Kobo" bags are added to the project with one reason for the box; bags with an error stop it.
    const [lastKoboCheck, setKoboIdCheck] = useState(null);
    // What the last check said about the project, only while that project is still chosen.
    const koboIdCheck = lastKoboCheck?.projectCode === (consignment.projectCode || '') ? lastKoboCheck : { isKoboProject: false, canRegister: true, needsManager: false };
    const [notInKoboReason, setNotInKoboReason] = useState('');
    const [reasonMissing, setReasonMissing] = useState(false);
    const [checksMissing, setChecksMissing] = useState(false);
    const checklistRef = useRef(null);
    const reasonRef = useRef(null);
    useEffect(() => {
        // A new project: check again every bag the project doesn't already expect.
        setSamples(previous => previous.map(row => row.sampleId ? row : { ...row, koboStatus: undefined, koboProblems: undefined }));
    }, [consignment.projectCode]);
    useEffect(() => {
        // Every box is checked for samples already received; a Kobo project also for samples not in Kobo.
        const projectCode = consignment.projectCode || '';
        const pending = samples.filter(row => !row.sampleId && row.koboStatus === undefined).map(row => row.originalId);
        if (!pending.length) return;
        // Each row remembers which project it is being checked for, so a late answer for a project
        // the user has since changed is ignored.
        const waiting = row => row.koboStatus === 'CHECKING' && row.koboCheckProject === projectCode && pending.includes(row.originalId) && !row.sampleId;
        setSamples(previous => previous.map(row => pending.includes(row.originalId) ? { ...row, koboStatus: 'CHECKING', koboCheckProject: projectCode } : row));
        axios.post('/api/kobo/not-in-kobo/check-ids', { projectCode, sampleIds: pending }).then(({ data }) => {
            setKoboIdCheck({ projectCode, isKoboProject: data.isKoboProject === true, canRegister: data.canRegister !== false, needsManager: Boolean(data.needsManager) });
            const byId = new Map((data.results || []).map(result => [result.sampleId, result]));
            const received = new Map((data.alreadyReceived || []).map(hit => [hit.sampleId, hit]));
            setSamples(previous => previous.map(row => {
                if (!waiting(row)) return row;
                const hit = received.get(row.originalId.trim());
                if (hit) return { ...row, koboStatus: 'ALREADY_RECEIVED', koboProblems: [{ code: 'ALREADY_RECEIVED', message: hit.message }] };
                if (!data.isKoboProject) return { ...row, koboStatus: 'NONE', koboProblems: undefined };
                const result = byId.get(row.originalId.trim());
                // Already expected by the project (in Kobo): received normally.
                if (result?.expected) return { ...row, koboStatus: 'IN_KOBO', sampleId: result.expectedSampleId, koboProblems: undefined };
                return result?.available ? { ...row, koboStatus: 'NOT_IN_KOBO', koboProblems: undefined }
                    : { ...row, koboStatus: 'ERROR', koboProblems: result?.problems || [] };
            }));
        }).catch(error => {
            const message = error.response?.data?.message || t('notInKobo.checkFailed', 'The ID could not be checked.');
            setSamples(previous => previous.map(row => waiting(row)
                ? { ...row, koboStatus: 'ERROR', koboProblems: [{ code: 'CHECK_FAILED', message }] } : row));
        });
    }, [samples, consignment.projectCode, t]);
    const notInKoboRows = samples.filter(row => row.koboStatus === 'NOT_IN_KOBO');
    const koboErrorRows = samples.filter(row => row.koboStatus === 'ERROR');
    const alreadyReceivedRows = samples.filter(row => row.koboStatus === 'ALREADY_RECEIVED');
    const koboChecking = samples.some(row => row.koboStatus === 'CHECKING' || (!row.sampleId && row.koboStatus === undefined));

    // One box row for a sample, using what the project already knows about it (Kobo GPS, depth, holds).
    const rowFromExpected = (originalId, hit) => {
        const depth = hit ? receptionDepth({ depthTopCm: hit.depthTopCm, depthBottomCm: hit.depthBottomCm, metadata: { depth: hit.depthLayer } }, consignmentProject)
            : { top: null, bottom: null, source: null };
        return {
            originalId,
            status: 'ACCEPTED',
            rejectionReason: null,
            receivedMass: null,
            moistureOnArrival: null,
            massWarningAcknowledged: false,
            latitude: hit?.coordinates?.lat ?? null,
            longitude: hit?.coordinates?.lng ?? null,
            positionalUncertaintyM: hit?.coordinates?.accuracy ?? null,
            sampleId: hit?.id,
            siteName: hit?.location || null,
            village: null,
            admin1: hit?.country || null,
            intakePhotos: [],
            notes: '',
            // A project default is saved with its provenance, like single-sample reception does.
            ...(depth.source === 'PROJECT_LAYER_DEFAULT' ? { depthTopCm: depth.top, depthBottomCm: depth.bottom,
                samplingDetails: { depthSource: 'PROJECT_LAYER_DEFAULT', depthLayer: hit?.depthLayer || null } } : {}),
            depthShown: depth.source ? { top: depth.top, bottom: depth.bottom } : null,
            depthLayer: hit?.depthLayer || null,
            depthSource: depth.source,
            held: hit?.held === true,
            // Its Kobo record still needs checking: the bag can't be received until it is resolved.
            koboCheck: hit?.koboCheck === true
        };
    };
    const [isPickerOpen, setIsPickerOpen] = useState(false);
    const handleAddFromPicker = hits => {
        setSamples(prev => {
            const existing = new Set(prev.map(row => row.originalId.toLowerCase()));
            const rows = hits.filter(hit => !existing.has(hit.originalId.toLowerCase())).map(hit => rowFromExpected(hit.originalId, hit));
            return [...rows, ...prev];
        });
        if (hits.length) playSuccessChime();
    };
    // Samples chosen in Samples > Expected arrive already in the box.
    const loadedExpected = useRef(false);
    useEffect(() => {
        if (loadedExpected.current || !initialExpectedIds.length || !initialProjectCode) return;
        loadedExpected.current = true;
        axios.get('/api/samples/expected', { params: { projectId: initialProjectCode, ids: initialExpectedIds.join(','), limit: 500 } })
            .then(({ data }) => { if (Array.isArray(data) && data.length) handleAddFromPicker(data); })
            .catch(() => alert(t('samples.receiveExpected.loadFailed', 'The selected samples could not be loaded. Add them with "Add samples awaiting arrival".')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [initialExpectedIds, initialProjectCode]);
    const heldRows = samples.filter(row => row.held);
    const koboCheckRows = samples.filter(row => row.koboCheck);
    // Per-bag sampling date and land use (#498). Columns follow the lab's intake rules.
    const contextRule = name => intakeRules?.context?.[name];
    // A box value is only a fallback for bags without their own value. Once every bag has its own
    // date, land use or depth (usually from the imported file), that box field is hidden.
    const fieldsFromBags = (() => {
        const bags = samples.filter(row => row.status !== 'REJECTED');
        if (!bags.length) return [];
        const has = value => value !== undefined && value !== null && String(value).trim() !== '';
        const own = {
            samplingDate: row => has(row.samplingDetails?.date),
            landUse: row => has(row.samplingDetails?.landUse),
            samplingDepth: row => has(row.depthTopCm) && has(row.depthBottomCm)
        };
        return Object.keys(own).filter(name => contextRule(name)?.enabled && bags.every(own[name]));
    })();
    const showBagDate = contextRule('samplingDate')?.enabled === true;
    const showBagLandUse = contextRule('landUse')?.enabled === true;
    const boxSampling = defaults.samplingDetails || {};
    const handleBagSampling = (originalId, key, value) => setSamples(previous => previous.map(row =>
        row.originalId === originalId ? setBagSamplingField(row, key, value) : row));
    // Display-only row fields that the server does not need.
    const submittedRow = ({ held: _held, koboCheck: _koboCheck, depthLayer: _depthLayer, depthSource: _depthSource, depthShown: _depthShown, koboStatus, koboProblems: _koboProblems, koboCheckProject: _koboCheckProject, ...row }) =>
        koboStatus === 'NOT_IN_KOBO' ? { ...row, notInKobo: true, notInKoboReason: notInKoboReason.trim() } : row;

    // Fast Add / Scan Handler
    const handleAddSample = async (idToAdd) => {
        const cleanId = (idToAdd || scanInput).trim();
        if (!cleanId) return;

        // Duplicate check within batch
        if (samples.some(s => s.originalId.toLowerCase() === cleanId.toLowerCase())) {
            playErrorBuzz();
            alert(t('batchReception.alreadyScanned', { id: cleanId }));
            setScanInput('');
            return;
        }

        setIsScanning(true);
        try {
            // Optional lookup against project expected samples
            let foundExpected = null;
            if (consignment.projectCode) {
                try {
                    const lookupRes = await axios.get('/api/samples/expected', {
                        params: { q: cleanId, projectId: consignment.projectCode, limit: 1 }
                    });
                    if (Array.isArray(lookupRes.data) && lookupRes.data.length > 0) {
                        const hit = lookupRes.data.find(h => h.originalId?.toLowerCase() === cleanId.toLowerCase());
                        if (hit) foundExpected = hit;
                    }
                } catch (e) {
                    // non-fatal lookup error
                }
            }

            const newSample = rowFromExpected(cleanId, foundExpected);

            setSamples(prev => [newSample, ...prev]);
            setScanInput('');
            playSuccessChime();
        } finally {
            setIsScanning(false);
            scanInputRef.current?.focus();
        }
    };

    const handleRemoveSample = (index) => {
        const removedId = samples[index].originalId;
        setSamples(prev => prev.filter((_, i) => i !== index));
        setBulkApplications(previous => previous.map(action => ({ ...action, sampleIds: action.sampleIds.filter(id => id !== removedId) }))
            .filter(action => action.sampleIds.length));
    };

    const handleUpdateSample = (updatedSample) => {
        if (editingSampleIdx === null) return;
        setSamples(prev => {
            const copy = [...prev];
            copy[editingSampleIdx] = { ...updatedSample, massWarningAcknowledged:
                updatedSample.receivedMass === copy[editingSampleIdx].receivedMass && copy[editingSampleIdx].massWarningAcknowledged === true };
            return copy;
        });
    };

    const handleImportFromManifest = (importedList) => {
        // Merge with deduplication
        setSamples(prev => {
            const existingIds = new Set(prev.map(s => s.originalId.toLowerCase()));
            const newToAdd = importedList.filter(s => !existingIds.has(s.originalId.toLowerCase()));
            return [...newToAdd, ...prev];
        });
    };

    // Atomic Consignment Submission (RC-12, RC-13, RC-14)
    const handleSubmitBatch = async () => {
        if (labRequired) {
            // The button stays clickable so the user is told what is missing instead of facing a dead button.
            playErrorBuzz();
            setMissingFields(['receivingLab']);
            labSelectRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            labSelectRef.current?.focus();
            return;
        }
        setMissingFields([]);
        if (samples.length === 0) {
            alert(t('batchReception.noSamples'));
            return;
        }
        // UX-016: the box checks must be answered first. Take the clerk to them instead of a server error.
        if (pendingCheckKeys.length > 0) {
            playErrorBuzz();
            setChecksMissing(true);
            checklistRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            checklistRef.current?.focus?.();
            return;
        }
        setChecksMissing(false);

        if (consignment.declaredExpectedCount.trim() && (!Number.isSafeInteger(Number(consignment.declaredExpectedCount)) || Number(consignment.declaredExpectedCount) < 1)) {
            alert(t('reception.expectedCountInvalid'));
            return;
        }
        const missingContext = ['samplingDate', 'landUse'].filter(name => contextRule(name)?.enabled && contextRule(name)?.required)
            .flatMap(name => samples.filter(row => row.status !== 'REJECTED' && !(name === 'samplingDate'
                ? bagSampling(row, boxSampling).date : String(bagSampling(row, boxSampling).landUse || '').trim()))
                .map(row => ({ name, id: row.originalId })));
        if (missingContext.length) {
            playErrorBuzz();
            alert(t('batchReception.bagDetailsMissing', { ids: [...new Set(missingContext.map(item => item.id))].join(', ') }));
            return;
        }
        if (koboChecking) { alert(t('notInKobo.stillChecking', 'The sample IDs are still being checked against Kobo. Try again in a moment.')); return; }
        if (koboCheckRows.length) {
            playErrorBuzz();
            alert(t('batchReception.koboCheckBlock', { count: koboCheckRows.length, ids: koboCheckRows.map(row => row.originalId).join(', ') },
                `These samples have a Kobo record to check: ${koboCheckRows.map(row => row.originalId).join(', ')}. Resolve them in Check Kobo records, or take them out of the box, before saving it.`));
            return;
        }
        if (alreadyReceivedRows.length) {
            playErrorBuzz();
            alert(t('notInKobo.alreadyReceivedBlock', { count: alreadyReceivedRows.length, total: samples.length, ids: alreadyReceivedRows.map(row => row.originalId).join(', ') },
                `${alreadyReceivedRows.length} of ${samples.length} samples were already received: ${alreadyReceivedRows.map(row => row.originalId).join(', ')}. Remove them before saving the box.`));
            return;
        }
        if (koboErrorRows.length) {
            playErrorBuzz();
            alert(t('notInKobo.boxErrors', { ids: koboErrorRows.map(row => row.originalId).join(', ') },
                `These samples can't be added: ${koboErrorRows.map(row => row.originalId).join(', ')}. Correct or remove them first.`));
            return;
        }
        if (notInKoboRows.length && !koboIdCheck.canRegister) {
            playErrorBuzz();
            alert(t('notInKobo.managerOnly', { project: consignment.projectCode }, `In project ${consignment.projectCode}, only a lab manager can add a sample not in Kobo.`));
            return;
        }
        if (notInKoboRows.length && notInKoboReason.trim().length < 5) {
            // Not an error in the samples: the box only needs one reason for its bags not in Kobo.
            // Take the user to the reason box instead of showing a pop-up.
            playErrorBuzz();
            setReasonMissing(true);
            reasonRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            reasonRef.current?.focus();
            return;
        }
        setSubmitting(true);
        try {
            const payload = {
                ...(needsReceivingLab && { assignedLab: receivingLabId }),
                consignment: {
                    deliveryNoteRef: consignment.deliveryNoteRef.trim() || null,
                    deliveredBy: consignment.deliveredBy.trim() || null,
                    deliveredAt: localDateTimeInputToIso(consignment.deliveredAt),
                    ...(consignment.declaredExpectedCount.trim() ? { declaredExpectedCount: Number(consignment.declaredExpectedCount) } : {}),
                    notes: consignment.notes.trim() || null,
                    submitterName: consignment.submitterName.trim() || null,
                    submitterOrg: consignment.submitterOrg.trim() || null,
                    submitterPhone: consignment.submitterPhone.trim() || null,
                    submitterEmail: consignment.submitterEmail.trim() || null,
                    projectCode: consignment.projectCode || null
                },
                defaults: {
                    foreignMaterial: defaults.foreignMaterial,
                    requiredAnalyses: defaults.requiredAnalyses,
                    samplingDetails: defaults.samplingDetails,
                    compositeRadiusM: defaults.compositeRadiusM ? parseFloat(defaults.compositeRadiusM) : null,
                    checklist: defaults.checklist
                },
                samples: samples.map(submittedRow),
                bulkApplications: bulkApplications.map(action => ({ ...action,
                    sampleIds: action.sampleIds.filter(id => samples.some(sample => sample.originalId === id))
                })).filter(action => action.sampleIds.length)
            };

            const res = await axios.post('/api/reception/consignments', payload);
            if (res.data.success) {
                playSuccessChime();
                setSubmissionResult(res.data);
                if (onSuccess) onSuccess(res.data);
            }
        } catch (err) {
            playErrorBuzz();
            console.error('Batch submission failed:', err);
            const { data, status } = err.response || {};
            const message = data?.message || data?.error || err.message;
            const takenId = status === 409 && data?.code === 'SAMPLE_ID_IN_USE';
            const rowErrors = status === 422 && Array.isArray(data?.errors) ? data.errors : takenId ? [data] : [];
            const details = rowErrors.map(row => t(row.originalId ? 'batchIntake.submissionRowError' : 'batchIntake.submissionRowErrorWithoutId', {
                row: row.row, id: row.originalId, message: row.message || row.error || message
            }));
            // Kobo records with a duplicated (or conflicting) Sample ID are held at sync and block the whole box.
            const heldRows = rowErrors.filter(row => ['AMBIGUOUS_PROVENANCE_HOLD', 'SAMPLE_HELD'].includes(row.code));
            const koboIds = heldRows.filter(row => row.sourceConflict).map(row => row.originalId).filter(Boolean);
            const heldIds = heldRows.filter(row => !row.sourceConflict).map(row => row.originalId).filter(Boolean);
            const guidance = [
                koboIds.length ? t('batchIntake.koboConflictIds', { count: koboIds.length, ids: koboIds.join(', ') }) : null,
                heldIds.length ? t('batchIntake.heldIds', { count: heldIds.length, ids: heldIds.join(', ') }) : null
            ].filter(Boolean);
            const otherDetails = details.filter((_, index) => !heldRows.includes(rowErrors[index]));
            const lines = guidance.length ? [...guidance, ...otherDetails] : (takenId ? details : [message, ...details]);
            alert(t('batchIntake.submissionFailed', { message: lines.join('\n') }));
        } finally {
            setSubmitting(false);
        }
    };

    const expectedNum = consignment.declaredExpectedCount.trim() ? Number(consignment.declaredExpectedCount) : null;
    const acceptedCount = samples.filter(s => s.status === 'ACCEPTED').length;
    // UX-016: nothing is accepted until the box is saved; scanned rows wait for the box checks.
    const pendingCheckKeys = Object.entries(intakeRules?.criteria || {})
        .filter(([key, rule]) => rule?.enabled && rule?.required && !defaults.checklist?.items?.[key]?.status).map(([key]) => key);
    const rejectedCount = samples.filter(s => s.status === 'REJECTED').length;

    // --- SUCCESS SCREEN ---
    if (submissionResult) {
        const csg = submissionResult.consignment;
        return (
            <div className="max-w-3xl mx-auto p-6 animate-in zoom-in-95 duration-300">
                <div className="bg-sf-surface rounded-3xl shadow-2xl border border-sf-divider overflow-hidden text-center p-8">
                    <div className="w-16 h-16 bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 rounded-full flex items-center justify-center mx-auto mb-4">
                        <Check size={36} />
                    </div>
                    
                    <h2 className="text-2xl font-bold text-sf-text mb-1">
                        {t('batchReception.success')}
                    </h2>
                    <p className="text-sf-muted text-sm mb-6">
                        {t('batchReception.successDetail')}
                    </p>

                    {/* Receipt Badge */}
                    <div className="bg-sf-canvas p-4 rounded-2xl border border-sf-divider inline-block mb-6 text-left">
                        <div className="text-xs text-sf-muted font-bold uppercase tracking-wider">{t('batchReception.identifier')}</div>
                        <div className="text-2xl font-mono font-bold text-blue-600 dark:text-blue-400">{csg.code}</div>
                        <div className="text-xs text-sf-muted mt-1">
                            {t('batchReception.receiptDelivery', { waybill: csg.deliveryNoteRef || t('batchReception.none'), courier: csg.deliveredBy || t('batchReception.none') })}
                        </div>
                    </div>

                    <p className="text-sm text-sf-muted mb-4">{t('reception.declaredCount')}: {csg.declaredExpectedCount ?? t('reception.notDeclared')}</p>

                    {/* Stats Grid */}
                    <div className="grid grid-cols-3 gap-4 max-w-lg mx-auto mb-8">
                        <div className="bg-blue-50 dark:bg-blue-950/30 p-3 rounded-xl border border-blue-100 dark:border-blue-900">
                            <div className="text-2xl font-bold text-blue-700 dark:text-blue-300">{csg.sampleCount}</div>
                            <div className="text-xs text-blue-600 dark:text-blue-400 font-medium">{t('batchReception.totalReceived')}</div>
                        </div>
                        <div className="bg-emerald-50 dark:bg-emerald-950/30 p-3 rounded-xl border border-emerald-100 dark:border-emerald-900">
                            <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-300">{csg.acceptedCount}</div>
                            <div className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">{t('status.ACCEPTED')}</div>
                        </div>
                        <div className="bg-red-50 dark:bg-red-950/30 p-3 rounded-xl border border-red-100 dark:border-red-900">
                            <div className="text-2xl font-bold text-red-700 dark:text-red-300">{csg.rejectedCount}</div>
                            <div className="text-xs text-red-600 dark:text-red-400 font-medium">{t('status.REJECTED')}</div>
                        </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="flex flex-wrap justify-center gap-3">
                        <button
                            type="button"
                            onClick={() => window.print()}
                            className="px-5 py-2.5 rounded-xl border border-sf-divider text-xs font-bold text-sf-text hover:bg-sf-canvas flex items-center gap-2"
                        >
                            <Printer size={16} /> {t('batchReception.printVoucher')}
                        </button>
                        <button
                            type="button"
                            onClick={() => setIsLabelModalOpen(true)}
                            className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-md flex items-center gap-2 transition-all active:scale-95"
                        >
                            <Printer size={16} /> {t('batchReception.printLabels', { count: csg.acceptedCount || samples.filter(s => s.status !== 'REJECTED').length })}
                        </button>
                        <button
                            type="button"
                            onClick={onBack}
                            className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition-all"
                        >
                            {t('batchReception.completeReturn')}
                        </button>
                    </div>

                    {/* Batch Label Print Dialog (RC-17) */}
                    <LabelPrintDialog
                        isOpen={isLabelModalOpen}
                        onClose={() => setIsLabelModalOpen(false)}
                        samples={(submissionResult.samples || samples).map(s => ({
                            ...s,
                            assignedLab: s.assignedLab || user?.labId || null,
                            projectCode: s.projectCode || consignment.projectCode || null
                        }))}
                    />
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6 animate-in fade-in duration-200">
            {/* Top Navigation Bar */}
            <div className="flex justify-between items-center bg-sf-raised border border-sf-divider text-sf-text p-4 rounded-2xl shadow-md">
                <div className="flex items-center gap-3">
                    <button onClick={onBack} className="bg-sf-surface hover:bg-sf-canvas border border-sf-divider p-2 rounded-xl transition-colors">
                        <ArrowLeft size={18} />
                    </button>
                    <div>
                        <div className="text-xs text-sf-muted font-bold uppercase tracking-wider">{t('batchReception.intakeType')}</div>
                        <h2 className="text-lg font-bold">{t('batchReception.title')}</h2>
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setIsManifestModalOpen(true)}
                        className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all"
                    >
                        <Upload size={14} /> {t('batchReception.importManifest')}
                    </button>
                </div>
            </div>

            {/* Consignment Delivery & Submitter Card */}
            <div className="bg-sf-surface rounded-2xl p-5 shadow-sm border border-sf-divider space-y-4">
                <div className="flex items-center gap-2 text-sm font-bold text-sf-text border-b border-sf-divider pb-2">
                    <Truck size={18} className="text-blue-600" />
                    {t('batchReception.delivery')}
                </div>

                {/* First row: the project the box belongs to, then the receiving laboratory. */}
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs" data-testid="box-first-row">
                    <div>
                        <label htmlFor="batch-project" className="block font-bold text-sf-muted mb-1">
                            {t('batchReception.project')}
                        </label>
                        <select id="batch-project"
                            value={consignment.projectCode}
                            onChange={(e) => setConsignment(prev => ({ ...prev, projectCode: e.target.value }))}
                            className="w-full p-2 rounded-lg border border-sf-divider bg-sf-surface text-sf-text"
                        >
                            <option value="">{t('batchReception.walkIn')}</option>
                            {availableProjects.map(p => (
                                <option key={p.id} value={p.code}>{p.name || p.code}</option>
                            ))}
                        </select>
                    </div>
                {needsReceivingLab && (
                    <div className="space-y-1 md:col-span-2">
                        <label htmlFor="batch-receiving-lab" className="block font-bold text-sf-muted">{t('batchIntake.receivingLab')}</label>
                        <select id="batch-receiving-lab" ref={labSelectRef} required value={selectedLab} disabled={submitting}
                            aria-invalid={labMissing} aria-describedby={labMissing ? 'batch-receiving-lab-missing' : undefined}
                            onChange={event => {
                                setSelectedLab(event.target.value);
                                setMassRequirements({});
                                setMassCheckFailed(false);
                                setSamples(previous => previous.map(sample => ({ ...sample, massWarningAcknowledged: false })));
                            }}
                            className={`w-full p-2 rounded-lg border bg-sf-surface text-sf-text ${labMissing ? 'border-[var(--sf-danger)] ring-2 ring-[var(--sf-danger)]' : 'border-sf-divider'}`}>
                            <option value="">{t('batchIntake.selectReceivingLab')}</option>
                            {receivingLabs.map(lab => <option key={lab.id} value={lab.id}>{lab.name} ({lab.code})</option>)}
                        </select>
                        {labMissing && <p id="batch-receiving-lab-missing" role="alert" className="text-[var(--sf-danger)] font-semibold">
                            {t('batchIntake.receivingLabMissing', 'Choose the laboratory that receives this box.')}</p>}
                        {labsFailed && <p role="alert" className="text-amber-700">{t('batchIntake.receivingLabsFailed')}</p>}
                    </div>
                )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
                    <div>
                        <label className="block font-bold text-sf-muted mb-1">
                            {t('batchReception.waybill')}
                        </label>
                        <input
                            type="text"
                            placeholder={t('batchReception.waybillExample')}
                            value={consignment.deliveryNoteRef}
                            onChange={(e) => setConsignment(prev => ({ ...prev, deliveryNoteRef: e.target.value }))}
                            className="w-full p-2 rounded-lg border border-sf-divider bg-sf-surface text-sf-text"
                        />
                    </div>

                    <div>
                        <label className="block font-bold text-sf-muted mb-1">
                            {t('batchReception.deliveredBy')}
                        </label>
                        <input
                            type="text"
                            placeholder={t('batchReception.deliveredBy')}
                            value={consignment.deliveredBy}
                            onChange={(e) => setConsignment(prev => ({ ...prev, deliveredBy: e.target.value }))}
                            className="w-full p-2 rounded-lg border border-sf-divider bg-sf-surface text-sf-text"
                        />
                    </div>

                    <div>
                        <label className="block font-bold text-sf-muted mb-1">
                            {t('batchReception.expectedBags')}
                        </label>
                        <input
                            type="number"
                            placeholder={t('reception.notDeclared')}
                            min="1"
                            step="1"
                            value={consignment.declaredExpectedCount}
                            onChange={(e) => setConsignment(prev => ({ ...prev, declaredExpectedCount: e.target.value }))}
                            className="w-full p-2 rounded-lg border border-sf-divider bg-sf-surface text-sf-text"
                        />
                    </div>
                </div>

                {/* Who sent the box: contact name first, then organisation, phone and email. */}
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs" data-testid="box-submitter-row">
                    <div>
                        <label className="block font-bold text-sf-muted mb-1">
                            {t('batchReception.submitterName')}
                        </label>
                        <input
                            type="text"
                            placeholder={t('batchReception.submitterName')}
                            value={consignment.submitterName}
                            onChange={(e) => setConsignment(prev => ({ ...prev, submitterName: e.target.value }))}
                            className="w-full p-2 rounded-lg border border-sf-divider bg-sf-surface text-sf-text"
                        />
                    </div>

                    <div>
                        <label className="block font-bold text-sf-muted mb-1">
                            {t('batchReception.submitterOrg')}
                        </label>
                        <input
                            type="text"
                            placeholder={t('batchReception.submitterOrg')}
                            value={consignment.submitterOrg}
                            onChange={(e) => setConsignment(prev => ({ ...prev, submitterOrg: e.target.value }))}
                            className="w-full p-2 rounded-lg border border-sf-divider bg-sf-surface text-sf-text"
                        />
                    </div>

                    <div>
                        <label className="block font-bold text-sf-muted mb-1">
                            {t('batchReception.submitterPhone')}
                        </label>
                        <input
                            type="text"
                            placeholder="+502 ..."
                            value={consignment.submitterPhone}
                            onChange={(e) => setConsignment(prev => ({ ...prev, submitterPhone: e.target.value }))}
                            className="w-full p-2 rounded-lg border border-sf-divider bg-sf-surface text-sf-text"
                        />
                    </div>

                    <div>
                        <label className="block font-bold text-sf-muted mb-1">
                            {t('batchReception.submitterEmail')}
                        </label>
                        <input
                            type="email"
                            placeholder="email@domain.com"
                            value={consignment.submitterEmail}
                            onChange={(e) => setConsignment(prev => ({ ...prev, submitterEmail: e.target.value }))}
                            className="w-full p-2 rounded-lg border border-sf-divider bg-sf-surface text-sf-text"
                        />
                    </div>
                </div>
            </div>

            {/* Batch Defaults Strip: the bundle sets the analyses of every sample in the box, so it stands out. */}
            <div className="bg-sf-surface p-5 rounded-2xl border-2 border-blue-200 dark:border-blue-900 shadow-sm flex flex-col items-center gap-4" data-testid="batch-defaults">
                <div className="flex items-center gap-2 text-sm text-sf-text font-bold">
                    <Layers size={18} className="text-blue-600" />
                    <span>{t('batchReception.defaults')}</span>
                </div>

                <div className="flex flex-wrap items-end justify-center gap-6">
                    <label className="flex flex-col items-center gap-1.5">
                        <span className="text-sm font-bold text-sf-text">{t('batchReception.bundle')}</span>
                        <select
                            value={defaults.analysisBundle}
                            onChange={(e) => handleBundleChange(e.target.value)}
                            className="min-w-[16rem] p-2.5 rounded-lg border-2 border-blue-500 bg-sf-surface text-sf-text text-sm font-bold"
                        >
                            {analysisGroups.map(g => (
                                <option key={g.id} value={g.id}>{g.name}</option>
                            ))}
                        </select>
                    </label>

                    <label className="flex flex-col items-center gap-1.5">
                        <span className="text-sm font-bold text-sf-text">{t('batchReception.standardMass')}</span>
                        <input
                            type="number"
                            min="0"
                            aria-label={t('batchIntake.massToApply')}
                            placeholder={t('batchIntake.notRecorded')}
                            value={defaults.receivedMass}
                            onChange={(e) => setDefaults(prev => ({ ...prev, receivedMass: e.target.value }))}
                            className="w-32 p-2.5 rounded-lg border border-sf-divider bg-sf-surface text-sf-text text-sm text-center font-bold"
                        />
                    </label>

                    <label className="flex flex-col items-center gap-1.5">
                        <span className="text-sm font-bold text-sf-text">{t('batchReception.moistureLabel')}</span>
                        <select
                            aria-label={t('batchIntake.moistureToApply')}
                            value={defaults.moistureOnArrival}
                            onChange={(e) => setDefaults(prev => ({ ...prev, moistureOnArrival: e.target.value }))}
                            className="min-w-[10rem] p-2.5 rounded-lg border border-sf-divider bg-sf-surface text-sf-text text-sm font-semibold"
                        >
                            <option value="">{t('batchIntake.notRecorded')}</option>
                            <option value="DRY">{t('batchReception.DRY')}</option>
                            <option value="MOIST">{t('batchReception.MOIST')}</option>
                            <option value="WET">{t('batchReception.WET')}</option>
                            <option value="SATURATED">{t('batchReception.SATURATED')}</option>
                        </select>
                    </label>

                    <button type="button" onClick={handleApplyObservations}
                        disabled={!samples.length || (defaults.receivedMass === '' && !defaults.moistureOnArrival)}
                        className="px-4 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:opacity-50">
                        {t('batchIntake.applyToAll')}
                    </button>
                </div>
            </div>

            {massCheckFailed && <p className="text-amber-700 text-sm" role="alert">{t('batchIntake.massCheckFailed')}</p>}

            <section ref={checklistRef} tabIndex={-1} data-testid="box-checks"
                className={`bg-sf-surface p-4 border rounded-xl space-y-4 ${checksMissing && pendingCheckKeys.length ? 'border-[var(--sf-danger)] border-2' : ''}`}>
                <h3 className="font-semibold">{t('intakeRules.batchObservations')}</h3>
                {checksMissing && pendingCheckKeys.length > 0 && <p className="text-[var(--sf-danger)] font-semibold text-sm" role="alert" data-testid="box-checks-missing">
                    {t('batchReception.answerChecks', { count: pendingCheckKeys.length })}</p>}
                <p>{t('intakeRules.batchHelp')}</p>
                {intakeRulesFailed && <p role="alert">{intakeRulesErrorText(intakeRulesFailed, t)}</p>}
                <ComplianceChecklist rules={intakeRules} value={defaults.checklist} onChange={checklist => setDefaults(previous => ({ ...previous, checklist }))} />
                <IntakeContextFields rules={intakeRules} sampling={defaults.samplingDetails} hidden={fieldsFromBags} setSampling={update => setDefaults(previous => ({ ...previous,
                    samplingDetails: typeof update === 'function' ? update(previous.samplingDetails) : update }))} />
                {fieldsFromBags.length > 0 && <p className="text-xs text-sf-muted" data-testid="box-fields-from-bags">
                    {t('batchReception.fieldsFromBags', { fields: fieldsFromBags.map(name => t(contextRule(name)?.label || name)).join(', ') },
                        `${fieldsFromBags.map(name => t(contextRule(name)?.label || name)).join(', ')}: each bag has its own value (from the imported file), so no box value is needed.`)}</p>}
                {((showBagDate && !fieldsFromBags.includes('samplingDate')) || (showBagLandUse && !fieldsFromBags.includes('landUse'))) &&
                    <p className="text-xs text-sf-muted" data-testid="per-bag-hint">{t('batchReception.perBagHint')}</p>}
            </section>

            {/* Fast Rapid-Scan Intake Bar & Running Counter */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {/* Rapid Scan Input */}
                <div className="md:col-span-2 bg-sf-surface p-4 rounded-2xl shadow-sm border border-sf-divider flex items-center gap-3">
                    <input
                        ref={scanInputRef}
                        type="text"
                        placeholder={t('batchReception.scanPlaceholder')}
                        value={scanInput}
                        onChange={(e) => setScanInput(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddSample();
                            }
                        }}
                        className="flex-1 p-3 rounded-xl border border-sf-divider bg-sf-canvas font-mono text-sm font-bold text-sf-text focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                    />
                    <button
                        type="button"
                        onClick={() => handleAddSample()}
                        disabled={isScanning || !scanInput.trim()}
                        className="px-5 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition-all flex items-center gap-1.5 disabled:opacity-50"
                    >
                        {isScanning ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
                        {t('samples.addSample')}
                    </button>
                    {consignment.projectCode && (
                        <button type="button" onClick={() => setIsPickerOpen(true)} data-testid="open-awaiting-picker"
                            className="px-4 py-3 rounded-xl border border-sf-divider text-xs font-bold text-sf-text hover:bg-sf-canvas flex items-center gap-1.5">
                            <ListChecks size={16} /> {t('batchReception.picker.open', 'Add samples awaiting arrival')}
                        </button>
                    )}
                </div>

                {alreadyReceivedRows.length > 0 && (
                    <div className="rounded-2xl border-2 border-[var(--sf-danger)] bg-red-50 dark:bg-red-950/30 p-4 space-y-2 text-sm text-sf-text" role="alert" data-testid="box-already-received">
                        <div className="font-bold flex items-center gap-1.5"><AlertTriangle size={16} className="text-[var(--sf-danger)]"/>
                            {t('notInKobo.alreadyReceivedTitle', { count: alreadyReceivedRows.length, total: samples.length },
                                `${alreadyReceivedRows.length} of ${samples.length} samples were already received`)}</div>
                        <p>{t('notInKobo.alreadyReceivedHelp', 'Their sample ID already exists in the LIMS, so they can\'t be received again. Remove them from this box, or check that the bag labels are right.')}</p>
                        <button type="button" data-testid="box-remove-already-received"
                            onClick={() => setSamples(previous => previous.filter(row => row.koboStatus !== 'ALREADY_RECEIVED'))}
                            className="px-3 py-1.5 rounded-lg border border-[var(--sf-danger)] text-[var(--sf-danger)] text-xs font-bold hover:bg-red-100 dark:hover:bg-red-900/40">
                            {t('notInKobo.alreadyReceivedRemove', { count: alreadyReceivedRows.length }, `Remove the ${alreadyReceivedRows.length} samples already received`)}
                        </button>
                    </div>
                )}

                {koboIdCheck.isKoboProject && (notInKoboRows.length > 0 || koboErrorRows.length > 0) && (
                    <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-900/20 p-4 space-y-2 text-sm text-sf-text" role="alert" data-testid="box-not-in-kobo">
                        <div className="font-bold flex items-center gap-1.5"><AlertTriangle size={16} className="text-amber-600"/>
                            {t('notInKobo.boxSummary', { inKobo: samples.filter(row => row.sampleId).length, notInKobo: notInKoboRows.length, errors: koboErrorRows.length },
                                `${samples.filter(row => row.sampleId).length} in Kobo · ${notInKoboRows.length} not in Kobo · ${koboErrorRows.length} with an error`)}</div>
                        {notInKoboRows.length > 0 && <p>{t('notInKobo.boxWarning', { project: consignment.projectCode, count: notInKoboRows.length },
                            `${notInKoboRows.length} sample(s) will be added to project ${consignment.projectCode} as "Not in Kobo". They keep that mark until their field data is added in Kobo and synced.`)}</p>}
                        {koboErrorRows.length > 0 && <p className="text-[var(--sf-danger)] font-semibold">{t('notInKobo.boxErrorHelp', 'Samples with an error are not saved: correct or remove them before saving the box.')}</p>}
                        <p className="text-xs text-sf-muted">{t('notInKobo.boxOtherProject', 'Samples that are not from this project: remove them here and receive them in a box without a project, or with another project.')}</p>
                        {notInKoboRows.length > 0 && (koboIdCheck.canRegister ? (
                            <label className="block font-semibold">
                                {t('notInKobo.boxReason', 'Why are these samples not in Kobo?')}
                                <span className="block text-xs font-normal text-sf-muted">{t('notInKobo.boxReasonHelp', 'One reason for the whole box. Choose one below or write your own.')}</span>
                                <span className="mt-1 flex flex-wrap gap-1.5">
                                    {[
                                        ['notInKobo.quickReason.profile', 'Soil profile samples: recorded in the Kobo profile form, not in the sample form'],
                                        ['notInKobo.quickReason.notSubmitted', 'Kobo form not submitted yet by the field team'],
                                        ['notInKobo.quickReason.otherForm', 'Samples collected outside the Kobo sampling form'],
                                    ].map(([key, fallback]) => (
                                        <button key={key} type="button" data-testid={`box-quick-reason-${key.split('.').pop()}`}
                                            onClick={() => { setNotInKoboReason(t(key, fallback)); setReasonMissing(false); }}
                                            className="px-2.5 py-1 rounded-full border border-amber-400 bg-sf-surface text-xs font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40">
                                            {t(key, fallback)}
                                        </button>
                                    ))}
                                </span>
                                <textarea ref={reasonRef} value={notInKoboReason} rows={2} data-testid="box-not-in-kobo-reason"
                                    onChange={event => { setNotInKoboReason(event.target.value); setReasonMissing(false); }}
                                    placeholder={t('notInKobo.reasonPlaceholder', 'e.g. Kobo form lost on the tablet; bag delivered by the field team on 10 Dec')}
                                    className={`mt-1.5 w-full rounded-lg border bg-sf-surface px-3 py-2 font-normal ${reasonMissing ? 'border-[var(--sf-danger)] ring-2 ring-[var(--sf-danger)]' : 'border-sf-divider'}`}/>
                                {reasonMissing && <span className="block text-xs text-[var(--sf-danger)]" data-testid="box-reason-missing">
                                    {t('notInKobo.boxReasonRequired', 'Give the reason these samples are not in Kobo (at least 5 characters).')}</span>}
                            </label>
                        ) : <p className="text-[var(--sf-danger)] font-semibold">{t('notInKobo.managerOnly', { project: consignment.projectCode }, `In project ${consignment.projectCode}, only a lab manager can add a sample not in Kobo.`)}</p>)}
                    </div>
                )}

                {/* Running Count Badge (RC-13) */}
                <div className="bg-sf-surface p-4 rounded-2xl shadow-sm border border-sf-divider flex items-center justify-between">
                    <div>
                        <div className="text-xs text-sf-muted font-bold uppercase tracking-wider">{t('batchReception.progress')}</div>
                        <div className="text-xl font-bold text-sf-text mt-0.5">
                            {samples.length} <span className="text-sm font-normal text-sf-muted">{expectedNum === null ? t('reception.notDeclared') : t('batchReception.expected', { count: expectedNum })}</span>
                        </div>
                        <div className="flex gap-2 text-[11px] mt-1 font-medium">
                            <span className="text-sf-text" data-testid="box-scanned-count">{t('batchReception.scannedCount', { count: acceptedCount })}</span>
                            {pendingCheckKeys.length > 0 && <span className="text-amber-700 dark:text-amber-300 font-bold">• {t('batchReception.checksPendingShort', { count: pendingCheckKeys.length })}</span>}
                            {rejectedCount > 0 && (
                                <span className="text-red-600 dark:text-red-400 font-bold">• {t('batchReception.rejectedCount', { count: rejectedCount })}</span>
                            )}
                        </div>
                    </div>

                    {expectedNum !== null && Number.isInteger(expectedNum) && expectedNum > 0 && (
                        <div className={`px-3 py-1.5 rounded-full text-xs font-bold ${
                            samples.length === expectedNum
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                                : samples.length < expectedNum
                                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                                    : 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                        }`}>
                            {samples.length === expectedNum ? t('batchReception.complete') : samples.length < expectedNum ? t('batchReception.missing', { count: expectedNum - samples.length }) : t('batchReception.extra', { count: samples.length - expectedNum })}
                        </div>
                    )}
                </div>
            </div>

            {/* High-Throughput Scanned Samples Table */}
            <div className="bg-sf-surface rounded-2xl shadow-sm border border-sf-divider overflow-hidden">
                <div className="p-4 border-b border-sf-divider flex justify-between items-center bg-sf-raised">
                    <h3 className="font-bold text-sm text-sf-text flex items-center gap-2">
                        <PackageCheck size={16} className="text-blue-600" />
                        {t('batchReception.scanned', { count: samples.length })}
                    </h3>

                    {samples.length > 0 && (
                        <button
                            type="button"
                            onClick={() => {
                                if (confirm(t('batchReception.clearConfirm'))) {
                                setSamples([]);
                                setBulkApplications([]);
                                }
                            }}
                            className="text-xs text-red-500 hover:text-red-700 font-bold"
                        >
                            {t('batchReception.clearAll')}
                        </button>
                    )}
                </div>

                {koboCheckRows.length > 0 && (
                    <div role="alert" data-testid="box-kobo-check" className="px-4 py-3 border-b border-sf-divider bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-200 text-xs flex flex-wrap items-center gap-3">
                        <AlertTriangle size={16} />
                        <span className="flex-1">{t('batchReception.koboCheckInBox', { count: koboCheckRows.length, ids: koboCheckRows.map(row => row.originalId).join(', ') },
                            `Kobo record to check, so these samples can't be received yet: ${koboCheckRows.map(row => row.originalId).join(', ')}`)}</span>
                        <a href="/reception/field-check" className="font-bold underline">{t('batchReception.openKoboCheck', 'Open Check Kobo records')}</a>
                        <button type="button" data-testid="remove-kobo-check-rows" onClick={() => {
                            const ids = new Set(koboCheckRows.map(row => row.originalId));
                            setSamples(prev => prev.filter(row => !ids.has(row.originalId)));
                            setBulkApplications(prev => prev.map(action => ({ ...action, sampleIds: action.sampleIds.filter(id => !ids.has(id)) })).filter(action => action.sampleIds.length));
                        }} className="font-bold underline">{t('batchReception.removeHeld', 'Take them out of the box')}</button>
                    </div>
                )}
                {heldRows.length > 0 && (
                    <div role="alert" className="px-4 py-3 border-b border-sf-divider bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-xs flex flex-wrap items-center gap-3">
                        <PauseCircle size={16} />
                        <span className="flex-1">{t('batchReception.heldInBox', { count: heldRows.length, ids: heldRows.map(row => row.originalId).join(', ') },
                            'On hold, so the box can\'t be completed with them: {ids}')}</span>
                        <button type="button" data-testid="remove-held-rows" onClick={() => {
                            const heldIds = new Set(heldRows.map(row => row.originalId));
                            setSamples(prev => prev.filter(row => !heldIds.has(row.originalId)));
                            setBulkApplications(prev => prev.map(action => ({ ...action, sampleIds: action.sampleIds.filter(id => !heldIds.has(id)) })).filter(action => action.sampleIds.length));
                        }} className="font-bold underline">{t('batchReception.removeHeld', 'Take them out of the box')}</button>
                    </div>
                )}
                <div className="max-h-[450px] overflow-y-auto">
                    {samples.length === 0 ? (
                        <div className="text-center py-16 text-sf-muted">
                            <PackageCheck size={40} className="mx-auto mb-2 opacity-30" />
                            <p className="font-medium text-sm">{t('batchReception.empty')}</p>
                            <p className="text-xs text-sf-muted mt-1">{t('batchReception.emptyHelp')}</p>
                        </div>
                    ) : (
                        <table className="w-full text-left text-xs">
                            <thead className="bg-sf-canvas text-sf-muted sticky top-0 font-bold">
                                <tr>
                                    <th className="p-3 w-12">#</th>
                                    <th className="p-3">{t('batchReception.sampleId')}</th>
                                    {showBagDate && <th className="p-3">{t('batchReception.samplingDate')}</th>}
                                    {showBagLandUse && <th className="p-3">{t('batchReception.landUse')}</th>}
                                    <th className="p-3">{t('adminSection.colStatus')}</th>
                                    <th className="p-3">{t('batchReception.mass')}</th>
                                    <th className="p-3">{t('batchReception.moisture')}</th>
                                    <th className="p-3">{t('batchReception.coordinates')}</th>
                                    <th className="p-3">{t('batchReception.depth', 'Depth')}</th>
                                    <th className="p-3">{t('batchReception.exceptions')}</th>
                                    <th className="p-3 text-right">{t('common.actions')}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-sf-divider">
                                {samples.map((s, idx) => (
                                    <tr key={idx} className={`hover:bg-sf-canvas transition-colors ${s.status === 'REJECTED' ? 'bg-red-50/40 dark:bg-red-950/20' : ''}`}>
                                        <td className="p-3 text-sf-muted font-mono">{idx + 1}</td>
                                        <td className="p-3 font-mono font-bold text-sf-text">{s.originalId}
                                            {s.koboStatus === 'CHECKING' && <div className="font-sans font-normal text-[10px] text-sf-muted">{t('notInKobo.checking', 'Checking the ID…')}</div>}
                                            {s.koboStatus === 'NOT_IN_KOBO' && <div className="mt-1 font-sans px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 w-max" data-testid="box-row-not-in-kobo">
                                                {t('notInKobo.rowBadge', 'Not in Kobo · will be added')}</div>}
                                            {s.koboStatus === 'ALREADY_RECEIVED' && <div className="mt-1 font-sans px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 w-max" data-testid="box-row-already-received"
                                                title={s.koboProblems?.[0]?.message}>{t('notInKobo.alreadyReceivedBadge', 'Already received')}</div>}
                                            {s.koboCheck && <div className="mt-1 font-sans px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 w-max" data-testid="box-row-kobo-check">
                                                {t('samples.attention.koboCheck', 'Kobo record to check')}</div>}
                                            {s.koboStatus === 'ERROR' && <ul className="mt-1 font-sans font-normal text-[10px] text-[var(--sf-danger)] max-w-[260px] space-y-0.5" data-testid="box-row-kobo-error">
                                                {(s.koboProblems || []).map((problem, index) => <li key={index}>{problem.message}</li>)}</ul>}
                                        </td>
                                        {showBagDate && (() => {
                                            const own = s.samplingDetails?.date, value = bagSampling(s, boxSampling).date || '';
                                            const missing = !value && contextRule('samplingDate')?.required && s.status !== 'REJECTED';
                                            return <td className="p-3" data-testid="box-row-date">
                                                <input type="date" value={value} aria-label={t('batchReception.bagSamplingDate', { id: s.originalId })}
                                                    onChange={event => handleBagSampling(s.originalId, 'date', event.target.value === boxSampling.date ? '' : event.target.value)}
                                                    className={`p-1 rounded border bg-sf-surface text-sf-text text-xs ${missing ? 'border-red-500' : 'border-sf-divider'}`} />
                                                {!own && value && <span className="ml-1 text-[10px] text-sf-muted">{t('batchReception.boxValue')}</span>}
                                                {own && boxSampling.date && <button type="button" className="ml-1 text-[10px] underline text-sf-muted"
                                                    onClick={() => handleBagSampling(s.originalId, 'date', '')}>{t('batchReception.useBoxValue')}</button>}
                                            </td>;
                                        })()}
                                        {showBagLandUse && (() => {
                                            const own = s.samplingDetails?.landUse, value = bagSampling(s, boxSampling).landUse || '';
                                            const missing = !value && contextRule('landUse')?.required && s.status !== 'REJECTED';
                                            const label = option => LAND_USE_VALUES.includes(option) ? t(landUseLabelKey(option)) : option;
                                            return <td className="p-3" data-testid="box-row-land-use">
                                                <select value={own || ''} aria-label={t('batchReception.bagLandUse', { id: s.originalId })}
                                                    onChange={event => handleBagSampling(s.originalId, 'landUse', event.target.value)}
                                                    className={`p-1 rounded border bg-sf-surface text-sf-text text-xs max-w-[160px] ${missing ? 'border-red-500' : 'border-sf-divider'}`}>
                                                    <option value="">{boxSampling.landUse ? t('batchReception.sameAsBox', { value: label(boxSampling.landUse) }) : t('reception.selectLandUse')}</option>
                                                    {own && !LAND_USE_VALUES.includes(own) && <option value={own}>{own}</option>}
                                                    {LAND_USE_VALUES.map(option => <option key={option} value={option}>{label(option)}</option>)}
                                                </select>
                                            </td>;
                                        })()}
                                        <td className="p-3">
                                            {s.status === 'REJECTED' ? (
                                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 flex items-center gap-1 w-max">
                                                    <AlertTriangle size={10} /> {t('status.REJECTED')}
                                                </span>
                                            ) : (
                                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sf-canvas text-sf-text border border-sf-divider flex items-center gap-1 w-max" data-testid="box-row-scanned">
                                                    <CheckCircle size={10} /> {t('batchReception.scanned')}
                                                </span>
                                            )}
                                        </td>
                                        <td className="p-3 text-sf-text">
                                            {s.receivedMass !== null && s.receivedMass !== undefined && s.receivedMass !== '' ? <span className="font-mono">{s.receivedMass}g</span> :
                                                <span className="text-amber-700">{t('batchIntake.massNotRecorded')}</span>}
                                            {hasMassDeficit(s) && <div className="text-amber-700 mt-1" role="alert">
                                                <p>{t('batchIntake.massDeficit')} ({s.receivedMass}g / {massRequirements[requirementKey(s.requiredAnalyses ?? defaults.requiredAnalyses)].totalRequiredMass}g)</p>
                                                <label className="flex items-center gap-1 mt-1">
                                                    <input type="checkbox" checked={s.massWarningAcknowledged === true}
                                                        onChange={event => setSamples(previous => previous.map(row => row.originalId === s.originalId ?
                                                            { ...row, massWarningAcknowledged: event.target.checked } : row))} />
                                                    {t('batchIntake.acknowledgeMass')}
                                                </label>
                                            </div>}
                                        </td>
                                        <td className="p-3 capitalize text-sf-muted">{s.moistureOnArrival ? t('batchReception.' + s.moistureOnArrival, s.moistureOnArrival) : t('batchIntake.notRecorded')}</td>
                                        <td className="p-3 text-sf-muted">
                                            {s.latitude && s.longitude ? (
                                                <span className="font-mono">{s.latitude.toFixed(4)}, {s.longitude.toFixed(4)}</span>
                                            ) : s.siteName ? (
                                                <span>{s.siteName}</span>
                                            ) : (
                                                <span className="text-sf-muted italic">{t('batchReception.none')}</span>
                                            )}
                                        </td>
                                        <td className="p-3 text-sf-muted" data-testid="box-row-depth">
                                            {formatDepthLabel(s.depthLayer, s.depthShown || (s.depthTopCm != null ? { top: s.depthTopCm, bottom: s.depthBottomCm ?? null } : {})) || <span className="italic">{t('batchReception.none')}</span>}
                                            {s.depthSource === 'PROJECT_LAYER_DEFAULT' && (
                                                <span className="ml-1 px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300 text-[10px] font-semibold">{t('batchReception.projectDefault', 'project default')}</span>
                                            )}
                                        </td>
                                        <td className="p-3">
                                            {s.status === 'REJECTED' ? (
                                                <div className="text-red-600 dark:text-red-400 font-medium text-[11px] truncate max-w-[200px]" title={s.rejectionReason}>
                                                    {s.rejectionReason || t('batchReception.nonConformance')}
                                                </div>
                                            ) : s.held ? (
                                                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 font-semibold"><PauseCircle size={12} /> {t('batchReception.onHold', 'On hold')}</span>
                                            ) : (
                                                <span className="text-sf-muted">—</span>
                                            )}
                                        </td>
                                        <td className="p-3 text-right">
                                            <div className="flex justify-end gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() => setEditingSampleIdx(idx)}
                                                    className="p-1.5 rounded-lg hover:bg-sf-canvas text-sf-muted hover:text-sf-text transition-colors"
                                                    title={t('batchReception.editException')}
                                                >
                                                    <Edit3 size={14} />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveSample(idx)}
                                                    className="p-1.5 rounded-lg hover:bg-red-100 dark:hover:bg-red-900/40 text-red-600 transition-colors"
                                                    title={t('batchReception.remove')}
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>

                {/* Submit Bar */}
                {samples.length > 0 && (
                    <div className="p-4 bg-sf-canvas border-t border-sf-divider flex justify-between items-center">
                        <div className="text-xs text-sf-muted">
                            {labMissing ? (
                                <span className="text-[var(--sf-danger)] font-semibold" role="alert" data-testid="box-missing-fields">
                                    {t('batchIntake.completeRequired', 'Complete the required fields marked in red: Receiving laboratory.')}
                                </span>
                            ) : pendingCheckKeys.length > 0 ? (
                                <span className="text-amber-800 dark:text-amber-200 font-semibold" data-testid="box-checks-pending">
                                    {t('batchReception.scannedChecksPending', { count: samples.length, checks: pendingCheckKeys.length })}
                                </span>
                            ) : t('batchReception.ready', { count: samples.length })}
                        </div>

                        <button
                            type="button"
                            onClick={handleSubmitBatch}
                            disabled={submitting}
                            aria-disabled={labRequired}
                            title={labRequired ? t('batchIntake.selectReceivingLab') : undefined}
                            className={`px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-lg transition-all flex items-center gap-2 disabled:opacity-50 ${labRequired ? 'opacity-50' : ''}`}
                        >
                            {submitting ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />}
                            {t('batchReception.submit', { count: samples.length })}
                        </button>
                    </div>
                )}
            </div>

            {/* Exception Override Modal (RC-14) */}
            {editingSampleIdx !== null && (
                <BatchExceptionModal
                    isOpen={true}
                    sample={samples[editingSampleIdx]}
                    index={editingSampleIdx}
                    defaults={defaults}
                    projectId={consignment.projectCode}
                    labId={receivingLabId}
                    onClose={() => setEditingSampleIdx(null)}
                    onSave={handleUpdateSample}
                />
            )}

            {isPickerOpen && (
                <AwaitingArrivalPicker
                    projectCode={consignment.projectCode}
                    existingIds={samples.map(row => row.originalId)}
                    onAdd={handleAddFromPicker}
                    onClose={() => setIsPickerOpen(false)}
                />
            )}

            {/* Manifest Import Modal (RC-15) */}
            <ManifestImportModal
                isOpen={isManifestModalOpen}
                onClose={() => setIsManifestModalOpen(false)}
                onImport={handleImportFromManifest}
            />
        </div>
    );
};

export default BatchIntake;
