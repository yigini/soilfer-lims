const prisma = require('../prisma');
const { validateSpectra, evaluateReplicateAgreement } = require('../services/spectralValidation');
const { parseSpectralFile } = require('../services/spectralParser');
const { screenScanAgainstLibrary } = require('../services/spectralOutlier');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { broadcastToLab } = require('../wsServer');
const scopeGuard = require('../utils/scopeGuard');
const spectralState = require('../services/spectralWorkItemStateService');
const spectralRequest = require('../services/spectralRequestService');
const { REVIEWABLE_SCAN_STATES } = require('../services/spectralReviewQueueService');
const stateRules = require('../services/workflowStateRules');

const UPLOADS_SPECTRA_DIR = path.join(require('../utils/uploadFiles').uploadsRoot(), 'spectra');
if (!fs.existsSync(UPLOADS_SPECTRA_DIR)) {
    try { fs.mkdirSync(UPLOADS_SPECTRA_DIR, { recursive: true }); } catch (e) {}
}

const UPLOADS_STAGING_DIR = path.join(require('../utils/uploadFiles').uploadsRoot(), 'staging');

// Wave 1 #6: a staged manifest folder is a plain folder directly inside the staging area.
function stagedManifestDir(manifestId) {
    if (typeof manifestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(manifestId)) return null;
    const root = path.resolve(UPLOADS_STAGING_DIR);
    const dir = path.resolve(root, manifestId);
    if (path.dirname(dir) !== root) return null;
    try {
        const stat = fs.lstatSync(dir);
        if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
        if (path.dirname(fs.realpathSync(dir)) !== fs.realpathSync(root)) return null;
    } catch {
        return dir; // Missing folders are reported as MANIFEST_NOT_FOUND below.
    }
    return dir;
}
if (!fs.existsSync(UPLOADS_STAGING_DIR)) {
    try { fs.mkdirSync(UPLOADS_STAGING_DIR, { recursive: true }); } catch (e) {}
}

const idempotencyReceipts = new Map();

const parseJson = (str) => {
    if (!str) return null;
    try { return JSON.parse(str); } catch (e) { return null; }
};

// Helper: Calculate Checksum
const calculateChecksum = (dataString) => {
    return crypto.createHash('sha256').update(dataString).digest('hex');
};

async function canReadScan(user, scan) {
    if (scopeGuard.hasGlobalAccess(user)) return true;
    const sample = scan.sampleId ? await prisma.sample.findUnique({ where: { id: scan.sampleId } }) : null;
    const owner = scan.labId || sample?.assignedLab || sample?.labId;
    const lab = await require('../services/policyService').resolveLab(owner, prisma);
    return scopeGuard.canAccessEntity(user, { labId: lab?.id || owner, country: lab?.country }, { labField: 'labId', altLabField: null }) &&
        (!sample || scopeGuard.canAccessEntity(user, sample, { altLabField: 'assignedLab' }));
}
async function assertScanBatchScope(user, ids) {
    const scans = await prisma.spectralData.findMany({ where: { id: { in: ids } } });
    for (const scan of scans) if (!await canReadScan(user, scan)) {
        throw new stateRules.TransitionError('Spectrum is outside your laboratory scope.', 403, 'SPECTRAL_SCOPE_DENIED');
    }
}

async function canReadLegacyManifest(user, manifest, decisions) {
    if (scopeGuard.hasGlobalAccess(user)) return true;
    let hasOwner = false;
    if (manifest.equipmentId) {
        const equipment = await prisma.equipmentAsset.findUnique({ where: { id: manifest.equipmentId } });
        if (!equipment || !await canReadScan(user, { labId: equipment.labId })) return false;
        hasOwner = true;
    }
    const samples = new Set();
    for (const item of [...manifest.items, ...Object.values(manifest.committedEntries || {})]) {
        const decision = decisions[item.id] || decisions[item.filename] || {};
        for (const id of [item.sampleId, item.matchedSample?.id, decision.sampleId]) if (id) samples.add(id);
        for (const id of [item.targetWorkItemId, item.matchedWorkItem?.id, decision.targetWorkItemId].filter(Boolean)) {
            const work = await prisma.workItem.findUnique({ where: { id } });
            if (!work) return false;
            samples.add(work.sampleId);
        }
        if (item.duplicateScanId) {
            const scan = await prisma.spectralData.findUnique({ where: { id: item.duplicateScanId } });
            if (!scan || !await canReadScan(user, scan)) return false;
            hasOwner = true;
        }
    }
    for (const id of samples) {
        const sample = await prisma.sample.findUnique({ where: { id } });
        if (!sample || !scopeGuard.canAccessEntity(user, sample, { altLabField: 'assignedLab' })) return false;
        hasOwner = true;
    }
    return hasOwner;
}

exports.getLibrary = async (req, res) => {
    try {
        const { status, modality, qcStatus, search, sampleId, page, limit, includeSuperseded, unlinked } = req.query;
        const user = req.user;

        // Build the query conditions
        let where = {};
        let andConditions = [];

        // Status filter: exclude DELETED by default, include when explicitly requested
        if (status === 'TO_REVIEW') {
            andConditions.push({ status: { in: REVIEWABLE_SCAN_STATES } });
        } else if (status) {
            andConditions.push({ status: status });
        } else {
            andConditions.push({ status: { not: 'DELETED' } });
        }

        // SL-12: Filter to current non-superseded scans by default
        if (includeSuperseded !== 'true') {
            andConditions.push({ isCurrent: true });
        }

        // Add modality filter
        if (modality) {
            andConditions.push({ modality: modality.toUpperCase() });
        }

        // #542: sample scans not linked to any analysis (old data included).
        if (unlinked === 'true') {
            andConditions.push({ workItemId: null }, { sampleId: { not: null } }, { OR: [{ scanType: null }, { scanType: { not: 'CONTROL' } }] });
        }

        // Add QC status filter
        if (qcStatus) {
            andConditions.push({ qcStatus: qcStatus });
        }

        // Direct sampleId filter (handles sample UUID, labId, or originalId)
        if (sampleId) {
            const matchedSamples = await prisma.sample.findMany({
                where: {
                    OR: [
                        { id: sampleId },
                        { labId: sampleId },
                        { originalId: sampleId }
                    ]
                },
                select: { id: true }
            });
            const sIds = matchedSamples.map(s => s.id);
            if (!sIds.includes(sampleId)) sIds.push(sampleId);
            andConditions.push({ sampleId: { in: sIds } });
        }

        // Add search filter (resolves sample labId / originalId to sampleId, in addition to direct field matches)
        if (search) {
            const searchTrimmed = String(search).trim();
            const searchUpper = searchTrimmed.toUpperCase();
            const searchLower = searchTrimmed.toLowerCase();
            const matchedSamples = await prisma.sample.findMany({
                where: {
                    OR: [
                        { id: searchTrimmed },
                        { labId: searchTrimmed },
                        { labId: searchUpper },
                        { labId: searchLower },
                        { labId: { contains: searchTrimmed } },
                        { originalId: searchTrimmed },
                        { originalId: searchUpper },
                        { originalId: searchLower },
                        { originalId: { contains: searchTrimmed } }
                    ]
                },
                select: { id: true }
            });
            const matchedSampleIds = matchedSamples.map(s => s.id);

            const searchConditions = [
                { sampleId: searchTrimmed },
                { labId: searchTrimmed },
                { filename: { contains: searchTrimmed } }
            ];
            if (matchedSampleIds.length > 0) {
                searchConditions.push({ sampleId: { in: matchedSampleIds } });
            }
            andConditions.push({ OR: searchConditions });
        }

        if (andConditions.length > 0) {
            where.AND = andConditions;
        }

        // Apply Scope Guard for Lab Isolation
        where = scopeGuard.buildScopedWhere(user, where, { entityType: 'Spectral', labField: 'labId' });

        console.log('[getLibrary] Query:', JSON.stringify(where, null, 2));

        const total = await prisma.spectralData.count({ where });

        let findQuery = {
            where,
            orderBy: { timestamp: 'desc' },
            select: {
                id: true,
                sampleId: true,
                labId: true,
                modality: true,
                filename: true,
                scanIp: true,
                uploadedBy: true,
                timestamp: true,
                metadata: true,
                qcStatus: true,
                qcFlags: true,
                status: true,
                reviewedBy: true,
                reviewedAt: true,
                reviewNotes: true,
                sourceFile: true,
                sourceFormat: true,
                sha256: true,
                quantity: true,
                axisUnit: true,
                axisDirection: true,
                region: true,
                isRaw: true,
                equipmentId: true,
                resolution: true,
                coAddedScans: true,
                accessory: true,
                backgroundRef: true,
                detector: true,
                beamsplitter: true,
                preparation: true,
                moistureState: true,
                windowMaterial: true,
                replicateNo: true,
                isCurrent: true,
                supersedes: true,
                supersededBy: true,
                workItemId: true,
                scanType: true
            }
        };

        let pageNum = null;
        let limitNum = null;
        let totalPages = 1;

        if (limit !== 'all') {
            pageNum = parseInt(page) || 1;
            limitNum = parseInt(limit) || 50;
            findQuery.skip = (pageNum - 1) * limitNum;
            findQuery.take = limitNum;
            totalPages = Math.ceil(total / limitNum) || 1;
        }

        // Return summary (exclude huge data arrays), ordered by most recent first
        const scans = await prisma.spectralData.findMany(findQuery);

        // Fetch sample labIds for display
        const sampleIds = [...new Set(scans.map(s => s.sampleId).filter(Boolean))];
        const samples = await prisma.sample.findMany({
            where: { id: { in: sampleIds } },
            select: { id: true, labId: true, originalId: true }
        });
        const sampleMap = new Map(samples.map(s => [s.id, s]));

        const summary = scans.map(s => {
            const sample = sampleMap.get(s.sampleId);
            return {
                ...s,
                // Use sample's labId for display, fallback to spectral record's labId
                labId: sample?.labId || sample?.originalId || s.labId || s.sampleId,
                metadata: parseJson(s.metadata),
                qcFlags: parseJson(s.qcFlags)
            };
        });

        res.json({
            success: true,
            count: summary.length,
            total,
            page: pageNum || 1,
            totalPages,
            data: summary
        });
    } catch (e) {
        console.error("Spectral Library Error:", e);
        res.status(500).json({ error: e.message });
    }
};

exports.getLibraryStats = async (req, res) => {
    try {
        const user = req.user;
        let baseWhere = { status: { not: 'DELETED' } };
        baseWhere = scopeGuard.buildScopedWhere(user, baseWhere, { entityType: 'Spectral', labField: 'labId' });

        const [total, nir, mir, pending, validated, approved, rejected] = await Promise.all([
            prisma.spectralData.count({ where: baseWhere }),
            prisma.spectralData.count({ where: { ...baseWhere, modality: 'NIR' } }),
            prisma.spectralData.count({ where: { ...baseWhere, modality: 'MIR' } }),
            prisma.spectralData.count({ where: { ...baseWhere, status: 'PENDING' } }),
            prisma.spectralData.count({ where: { ...baseWhere, status: 'VALIDATED' } }),
            prisma.spectralData.count({ where: { ...baseWhere, status: 'APPROVED' } }),
            prisma.spectralData.count({ where: { ...baseWhere, status: 'REJECTED' } })
        ]);

        res.json({
            success: true,
            data: { total, nir, mir, pending, validated, approved, rejected }
        });
    } catch (e) {
        console.error("Spectral Stats Error:", e);
        res.status(500).json({ error: e.message });
    }
};

exports.getScan = async (req, res) => {
    try {
        const user = req.user;
        const scan = await prisma.spectralData.findUnique({ where: { id: req.params.id } });
        if (!scan) return res.status(404).json({ error: 'Scan not found' });

        // Lab Isolation Check (Phase 1 - Scope Guard)
        if (!await canReadScan(user, scan)) {
            return res.status(403).json({ error: 'Security Violation: Access denied to spectral data outside of your lab context.' });
        }

        const wavelengths = parseJson(scan.wavelengths);
        const values = parseJson(scan.values);

        // Safety Checks
        if (!Array.isArray(wavelengths) || !Array.isArray(values)) {
            console.error(`[ERROR] Corrupt Scan Data for ${req.params.id}: Missing arrays`);
            return res.status(500).json({ error: 'Corrupt spectral data' });
        }

        const meta = parseJson(scan.metadata) || {};
        const isDescending = wavelengths.length > 1 ? wavelengths[0] > wavelengths[wavelengths.length - 1] : false;
        const axisDirection = scan.axisDirection || meta.axisDirection || (isDescending ? 'DESCENDING' : 'ASCENDING');
        const quantity = scan.quantity || meta.quantity || 'UNVERIFIED';
        const axisUnit = scan.axisUnit || meta.axisUnit || (scan.modality === 'MIR' ? 'WAVENUMBER_CM1' : 'WAVELENGTH_NM');

        // Transform for UI Chart
        const chartData = wavelengths.map((w, i) => ({
            wavelength: w,
            absorbance: values ? values[i] : 0,
            value: values ? values[i] : 0
        }));

        res.json({
            ...scan,
            metadata: meta,
            qcFlags: parseJson(scan.qcFlags),
            wavelengths,
            values,
            chartData,
            axisDirection,
            quantity,
            axisUnit
        });
    } catch (e) {
        console.error("[ERROR] getScan failed:", e);
        res.status(500).json({ error: e.message });
    }
};

/**
 * Pre-upload check: verify which lab IDs match existing samples
 */
exports.checkMatches = async (req, res) => {
    try {
        const { labIds } = req.body;
        if (!labIds || !Array.isArray(labIds)) {
            return res.status(400).json({ error: 'labIds array required' });
        }

        // Helper: Normalize ID for loose matching
        const uniqueIds = [...new Set(labIds.map(id => id?.trim()).filter(Boolean))];
        const matched = [];
        const unmatched = [];

        const user = req.user; // Ensure you have authMiddleware in route

        // Build base scope (e.g. { labId: 'GTM-LAB1' })
        // We use 'labId' as the primary field for the sample.
        // We do NOT use altLabField here because we want to check OWNERSHIP or ASSIGNMENT.
        // Actually, samples have 'labId' (owner) and 'assignedLab' (current holder).
        // Let's use buildScopedWhere with our standard logic.
        // But wait, the query below uses OR for id/labId. 
        // We need to merge the scope into the query carefully.

        let where = {
            OR: [
                { labId: { in: uniqueIds } }, // removed mode: 'insensitive' (not supported with in)
                { id: { in: uniqueIds } }
            ]
        };

        // Apply Scope
        const candidates = await prisma.sample.findMany({ where,
            select: { id: true, labId: true, assignedLab: true, country: true } });
        if (candidates.some(sample => !scopeGuard.canAccessEntity(user, sample, { altLabField: 'assignedLab' }))) {
            return res.status(403).json({ error: 'Sample matching is outside your laboratory scope.' });
        }
        where = scopeGuard.buildScopedWhere(user, where, { labField: 'labId', altLabField: 'assignedLab' });

        // Bulk fetch all matching samples
        const existingSamples = await prisma.sample.findMany({
            where,
            select: { id: true, labId: true, originalId: true }
        });

        // Map for fast lookup (normalize keys to uppercase)
        const sampleMap = new Map();
        existingSamples.forEach(s => {
            if (s.labId) sampleMap.set(s.labId.toUpperCase(), s);
            if (s.id) sampleMap.set(s.id.toUpperCase(), s);
            if (s.originalId) sampleMap.set(s.originalId.toUpperCase(), s);
        });

        for (const labId of uniqueIds) {
            const normalizedId = labId.toUpperCase().trim();
            const sample = sampleMap.get(normalizedId);

            if (sample) {
                matched.push({ labId, sampleId: sample.id, sampleLabId: sample.labId });
            } else {
                unmatched.push(labId);
            }
        }

        res.json({
            success: true,
            total: uniqueIds.length,
            matchedCount: matched.length,
            unmatchedCount: unmatched.length,
            matched,
            unmatched
        });
    } catch (e) {
        console.error("Check Matches Error:", e);
        res.status(500).json({ error: e.message });
    }
};

/**
 * Staged Ingestion Preview (Amendment 5)
 * POST /api/spectral/preview
 * Parses uploaded files into temporary staging, runs QC, checks sample/work item matching,
 * identifies duplicate scans, and returns an immutable StagedManifest with TTL.
 */
exports.previewBatch = async (req, res) => {
    try {
        const user = req.user;
        const { contextSampleId, targetWorkItemId, modality, targetModality, equipmentId } = req.body || {};
        const effectiveModality = (modality || targetModality || '').toUpperCase();

        let files = [];
        if (req.files && Array.isArray(req.files) && req.files.length > 0) {
            files = req.files;
        } else if (req.body && req.body.scans) {
            let parsedScans = req.body.scans;
            if (typeof parsedScans === 'string') {
                try { parsedScans = JSON.parse(parsedScans); } catch (e) { parsedScans = []; }
            }
            if (Array.isArray(parsedScans) && parsedScans.length > 0) {
                files = parsedScans.map((s, idx) => {
                    const lines = ['wavelength,value'];
                    const w = s.wavelengths || [];
                    const v = s.values || [];
                    for (let i = 0; i < w.length; i++) {
                        lines.push(`${w[i]},${v[i] !== undefined ? v[i] : ''}`);
                    }
                    return {
                        originalname: s.filename || `scan_${idx}.csv`,
                        buffer: Buffer.from(lines.join('\n'), 'utf8'),
                        providedLabId: s.labId,
                        providedSampleId: s.sampleId,
                        providedModality: s.modality
                    };
                });
            }
        }

        if (files.length === 0) {
            return res.status(400).json({ error: 'NO_FILES_PROVIDED', message: 'No spectral files or scans provided for preview.' });
        }

        const manifestId = `manif-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
        const manifestDir = path.join(UPLOADS_STAGING_DIR, manifestId);

        // Pre-fetch context sample and work item if provided
        let contextSample = null;
        if (contextSampleId) {
            contextSample = await prisma.sample.findUnique({
                where: { id: contextSampleId },
                include: { workItems: true }
            });
        }

        let contextWorkItem = null;
        if (targetWorkItemId) {
            contextWorkItem = await prisma.workItem.findUnique({
                where: { id: targetWorkItemId },
                include: { sample: true }
            });
            if (contextWorkItem && !contextSample) {
                contextSample = contextWorkItem.sample;
            }
        }
        if (contextSample && !scopeGuard.canAccessEntity(user, contextSample, { altLabField: 'assignedLab' }) ||
            contextWorkItem && !scopeGuard.canAccessEntity(user, contextWorkItem.sample || contextWorkItem, { altLabField: 'assignedLab' })) {
            return res.status(403).json({ error: 'Spectrum context is outside your laboratory scope.' });
        }
        fs.mkdirSync(manifestDir, { recursive: true });

        // Pre-fetch equipment limits if equipmentId given
        let equipmentLimits = null;
        if (equipmentId) {
            const eqAsset = await prisma.equipmentAsset.findUnique({
                where: { id: equipmentId },
                select: { id: true, status: true, qcLimits: true }
            });
            if (eqAsset && eqAsset.qcLimits) {
                try { equipmentLimits = JSON.parse(eqAsset.qcLimits); } catch (e) {}
            }
        }

        const refusesUnrequested = spectralRequest.refusalChecker(prisma);
        const items = [];
        for (let i = 0; i < files.length; i++) {
            const f = files[i];
            const buffer = f.buffer;
            const originalname = f.originalname;
            const sha256Hash = crypto.createHash('sha256').update(buffer).digest('hex');
            const safeName = originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
            const stagedFilename = `${sha256Hash}_${safeName}`;
            const stagedPath = path.join(manifestDir, stagedFilename);
            fs.writeFileSync(stagedPath, buffer);

            let parsed;
            let parseError = null;
            try {
                parsed = parseSpectralFile(buffer, originalname, {
                    targetModality: effectiveModality || f.providedModality
                });
            } catch (pErr) {
                parseError = pErr.message;
            }

            if (parseError) {
                items.push({
                    id: `item-${i}`,
                    filename: originalname,
                    stagedFilename,
                    sha256: sha256Hash,
                    parseError,
                    qcStatus: 'FAIL',
                    qcFlags: ['PARSE_ERROR'],
                    suggestedAction: 'SKIP'
                });
                continue;
            }

            // Spectroscopist-Grade QC
            const validation = validateSpectra(parsed.wavelengths, parsed.values, parsed.modality || effectiveModality, {
                quantity: parsed.quantity,
                resolution: parsed.resolution,
                equipmentLimits
            });

            // Match Sample
            let matchedSample = null;
            if (contextSample) {
                matchedSample = contextSample;
            } else {
                const ext = path.extname(originalname);
                const baseName = path.basename(originalname, ext);
                const candidateId = f.providedLabId || f.providedSampleId || baseName;

                const userLabScope = user && user.role !== 'SUPER_ADMIN' && user.labId
                    ? { OR: [{ assignedLab: user.labId }, { labId: user.labId }] }
                    : {};

                matchedSample = await prisma.sample.findFirst({
                    where: {
                        AND: [
                            {
                                OR: [
                                    { labId: candidateId },
                                    { originalId: candidateId },
                                    { id: candidateId }
                                ]
                            },
                            userLabScope
                        ]
                    },
                    include: { workItems: true }
                });
            }

            // Match WorkItem
            let matchedWorkItem = null;
            if (contextWorkItem) {
                matchedWorkItem = contextWorkItem;
            }
            // #542: a sample scan needs a requested spectroscopy analysis of its modality.
            let notRequested = false;
            if (!contextWorkItem && matchedSample) {
                const request = spectralRequest.findRequest(matchedSample.workItems, parsed.modality || effectiveModality);
                matchedWorkItem = request.openItem;
                notRequested = !request.requested && await refusesUnrequested(matchedSample);
            }

            // Check duplicates
            const effectiveLabId = matchedSample?.assignedLab || matchedSample?.labId || user?.labId;
            const duplicateByHash = await prisma.spectralData.findFirst({
                where: {
                    labId: effectiveLabId,
                    sha256: sha256Hash,
                    status: { not: 'DELETED' }
                }
            });

            let duplicateByReplicate = null;
            if (matchedSample) {
                duplicateByReplicate = await prisma.spectralData.findFirst({
                    where: {
                        sampleId: matchedSample.id,
                        modality: parsed.modality,
                        replicateNo: 1,
                        isCurrent: true,
                        status: { not: 'DELETED' }
                    }
                });
            }

            let suggestedAction = 'PROCEED';
            let duplicateReason = null;
            let duplicateScanId = null;

            if (duplicateByHash) {
                suggestedAction = 'SKIP';
                duplicateReason = `Identical content hash already exists (Scan: ${duplicateByHash.id})`;
                duplicateScanId = duplicateByHash.id;
            } else if (duplicateByReplicate) {
                suggestedAction = 'REPLACE';
                duplicateReason = `Replicate 1 already exists for this sample (Scan: ${duplicateByReplicate.id})`;
                duplicateScanId = duplicateByReplicate.id;
            }
            // A manager can still choose to keep an unrequested scan with a reason.
            if (notRequested) suggestedAction = 'SKIP';

            // Operational prerequisites check
            let operationalBlocked = false;
            let operationalReason = null;
            if (matchedSample && matchedSample.workItems) {
                const drying = matchedSample.workItems.find(w => w.analysis === 'DRYING');
                const prep = matchedSample.workItems.find(w => w.analysis === 'PREPARATION');
                const isDone = g => g && ['COMPLETED', 'ACCEPTED', 'SUBMITTED'].includes(g.status);
                if (drying && !isDone(drying)) {
                    operationalBlocked = true;
                    operationalReason = 'Drying prerequisite pending';
                } else if (prep && !isDone(prep)) {
                    operationalBlocked = true;
                    operationalReason = 'Preparation prerequisite pending';
                }
            }

            items.push({
                id: `item-${i}`,
                filename: originalname,
                stagedFilename,
                sha256: sha256Hash,
                format: parsed.format,
                instrument: parsed.instrument,
                resolution: parsed.resolution,
                coAddedScans: parsed.coAddedScans,
                wavelengths: parsed.wavelengths,
                values: parsed.values,
                modality: parsed.modality,
                axisUnit: parsed.axisUnit,
                axisDirection: parsed.axisDirection || 'UNORDERED',
                quantity: parsed.quantity,
                qcStatus: validation.qcStatus,
                qcFlags: validation.flags,
                matchedSample: matchedSample ? {
                    id: matchedSample.id,
                    labId: matchedSample.labId,
                    originalId: matchedSample.originalId,
                    sampleDisplayId: matchedSample.labId || matchedSample.originalId || matchedSample.id
                } : null,
                matchedWorkItem: matchedWorkItem ? {
                    id: matchedWorkItem.id,
                    analysis: matchedWorkItem.analysis,
                    status: matchedWorkItem.status,
                    assignedTo: matchedWorkItem.assignedTo
                } : null,
                duplicate: !!(duplicateByHash || duplicateByReplicate),
                duplicateType: duplicateByHash ? 'EXACT_HASH' : (duplicateByReplicate ? 'REPLICATE_EXISTS' : null),
                duplicateReason,
                duplicateScanId,
                operationalBlocked,
                operationalReason,
                notRequested,
                notRequestedReason: notRequested ? spectralRequest.notRequestedMessage(parsed.modality || effectiveModality) : null,
                canKeepUnrequested: notRequested ? spectralRequest.canKeepUnrequested(user) : undefined,
                suggestedAction
            });
        }

        const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
        const manifest = {
            manifestId,
            createdAt: new Date().toISOString(),
            expiresAt,
            userId: user?.id,
            username: user?.username,
            labId: user?.labId,
            equipmentId: equipmentId || null,
            items
        };

        fs.writeFileSync(path.join(manifestDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

        res.json({
            success: true,
            manifestId,
            expiresAt,
            count: items.length,
            items
        });
    } catch (e) {
        console.error('[SPECTRAL PREVIEW] Error:', e);
        res.status(500).json({ error: e.message });
    }
};

/**
 * Staged Ingestion Atomic Commit (Amendment 5)
 * POST /api/spectral/batch/commit
 * Executes atomic Prisma transaction for staged manifest, verifies operator permissions,
 * checks equipment qualification, evaluates replicate completeness, moves staged files to permanent storage.
 */
exports.commitBatch = async (req, res) => {
    try {
        const user = req.user;
        const { manifestId, idempotencyKey, decisions = {}, equipmentId: bodyEquipmentId, autoApprove } = req.body || {};

        // Idempotency check
        const receiptKey = JSON.stringify([user.username, user.labId, manifestId, idempotencyKey]);
        if (idempotencyKey && idempotencyReceipts.has(receiptKey)) {
            return res.json(idempotencyReceipts.get(receiptKey));
        }

        if (!manifestId) {
            return res.status(400).json({ error: 'MANIFEST_ID_REQUIRED', message: 'manifestId is required for batch commit.' });
        }

        // Wave 1 #6: the manifest id names one folder directly inside the staging
        // area. Anything else (a path, '..', a link) could point the clean-up
        // delete at a folder outside the upload area.
        if (!stagedManifestDir(manifestId)) {
            return res.status(400).json({ error: 'MANIFEST_ID_INVALID', message: 'manifestId is not a staged upload.' });
        }
        const manifestPath = path.join(UPLOADS_STAGING_DIR, manifestId, 'manifest.json');
        if (!fs.existsSync(manifestPath)) {
            return res.status(404).json({ error: 'MANIFEST_NOT_FOUND', message: 'Staged manifest not found or expired.' });
        }

        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (manifest.labId && !await canReadScan(user, { labId: manifest.labId })) {
            return res.status(403).json({ error: 'Staged manifest is outside your laboratory scope.' });
        }
        const effectiveEquipmentId = bodyEquipmentId || manifest.equipmentId;
        // Older manifests lack previewBatch's lab envelope. Resolve their stored
        // owners before expiry/equipment diagnostics or any staged-file writes.
        // An empty unbound request can only reach the required-equipment refusal.
        if (!manifest.labId && (effectiveEquipmentId || manifest.items.length) &&
            !await canReadLegacyManifest(user, manifest, decisions)) {
            return res.status(403).json({ error: 'Staged manifest is outside your laboratory scope.' });
        }
        if (new Date() > new Date(manifest.expiresAt)) {
            return res.status(410).json({ error: 'MANIFEST_EXPIRED', message: 'Staged manifest has expired. Please re-upload.' });
        }

        // Equipment qualification (Amendment 8: No silent guessing)
        if (!effectiveEquipmentId) {
            return res.status(400).json({
                error: 'EQUIPMENT_SELECTION_REQUIRED',
                message: 'An active spectrometer must be explicitly selected from the equipment register.'
            });
        }

        const eqAsset = await prisma.equipmentAsset.findUnique({
            where: { id: effectiveEquipmentId },
            select: { id: true, status: true, labId: true, name: true, qcLimits: true, assetType: true }
        });
        if (!eqAsset || eqAsset.status !== 'IN_SERVICE') {
            return res.status(400).json({
                error: 'EQUIPMENT_NOT_IN_SERVICE',
                message: `The selected spectrometer (${effectiveEquipmentId}) is not in service.`
            });
        }
        // UX-002: in service is not enough. The instrument must belong to the lab and be able to take a scan.
        {
            const { equipmentUnsuitableReason } = require('../services/equipmentSuitabilityService');
            const scanLab = manifest.labId || null;
            const codes = [...new Set((manifest.items || []).map(item => item.modality).filter(Boolean).map(mod => `SPEC_${String(mod).toUpperCase()}`))];
            let reason = scanLab && eqAsset.labId !== scanLab ? 'INSTRUMENT_LAB_MISMATCH' : null;
            for (const analysisCode of (codes.length ? codes : ['SPEC_NIR'])) {
                if (reason) break;
                reason = await equipmentUnsuitableReason(prisma, { labId: scanLab || eqAsset.labId, analysisCode, asset: eqAsset });
            }
            if (reason) {
                return res.status(400).json({
                    error: 'EQUIPMENT_NOT_SUITABLE', reason,
                    message: `${eqAsset.name || 'The selected instrument'} cannot be used for a spectral scan. Choose a spectrometer.`
                });
            }
        }

        const canAutoApprove = autoApprove && user && ['SUPER_ADMIN', 'LAB_MANAGER'].includes(user.role);
        const results = {
            success: 0,
            failed: 0,
            skipped: 0,
            committedScans: [],
            errors: []
        };

        const manifestDir = stagedManifestDir(manifestId);
        const committedEntries = { ...manifest.committedEntries };
        const settledEntries = { ...manifest.settledEntries };
        const entryKey = item => String(item.id || item.filename);
        const saveReceipt = () => {
            const pendingPath = `${manifestPath}.pending`;
            try {
                fs.writeFileSync(pendingPath, JSON.stringify({ ...manifest, committedEntries, settledEntries }));
                fs.renameSync(pendingPath, manifestPath);
            } catch (receiptError) {
                // Committed scan identities can recover an interrupted receipt.
                console.warn('[COMMIT] Receipt save interrupted:', receiptError.message);
            }
        };
        const receiptFor = (scan, item, sample) => ({ id: scan.id, filename: item.filename, sampleId: scan.sampleId,
            labId: sample?.labId || null, qcStatus: scan.qcStatus, workItemId: scan.workItemId || null });

        // Recover a committed receipt even if saving the manifest was interrupted
        // after the transaction committed. The entry identity travels with the scan.
        for (const item of manifest.items) {
            const key = entryKey(item);
            if (Object.hasOwn(committedEntries, key) || Object.hasOwn(settledEntries, key)) continue;
            const scan = await prisma.spectralData.findFirst({ where: { AND: [
                { metadata: { contains: `"manifestId":${JSON.stringify(manifestId)}` } },
                { metadata: { contains: `"manifestEntryId":${JSON.stringify(key)}` } }
            ] } });
            if (scan) {
                await spectralState.assertParent(prisma, scan.sampleId, user);
                stateRules.assertScope(user, { assignedLab: scan.labId });
                const sample = await prisma.sample.findUnique({ where: { id: scan.sampleId } });
                committedEntries[key] = receiptFor(scan, item, sample);
            }
        }

        // #542: a manager keeping a scan nobody requested must give a reason first.
        const refusesUnrequested = spectralRequest.refusalChecker(prisma);
        const unrequestedNeedingReason = [];
        if (spectralRequest.canKeepUnrequested(user)) {
            for (const item of manifest.items) {
                const key = entryKey(item);
                if (item.parseError || Object.hasOwn(committedEntries, key) || Object.hasOwn(settledEntries, key)) continue;
                const decisionObj = decisions[item.id] || decisions[item.filename] || {};
                if ((decisionObj.decision || item.suggestedAction || 'PROCEED') === 'SKIP') continue;
                if (decisionObj.targetWorkItemId || item.targetWorkItemId || item.matchedWorkItem?.id) continue;
                const sampleId = decisionObj.sampleId || item.sampleId || item.matchedSample?.id;
                if (!sampleId) continue;
                const sample = await prisma.sample.findUnique({ where: { id: sampleId }, include: { workItems: true } });
                if (!sample || spectralRequest.findRequest(sample.workItems, item.modality).requested || !await refusesUnrequested(sample)) continue;
                if (!spectralRequest.suppliedReason(req.body.unrequestedReason, decisionObj.unrequestedReason)) {
                    unrequestedNeedingReason.push({ id: item.id, filename: item.filename, sampleId: sample.id,
                        sampleDisplayId: sample.labId || sample.originalId || sample.id, modality: item.modality });
                }
            }
        }
        if (unrequestedNeedingReason.length) {
            return res.status(409).json({ error: 'Spectroscopy is not requested for some samples. Give a reason to add the analysis and keep the scan.',
                code: 'SPECTRA_UNREQUESTED_REASON_REQUIRED', details: { affected: unrequestedNeedingReason } });
        }

        await spectralState.preflightBatch(manifest.items.filter(item => !item.parseError &&
            !Object.hasOwn(committedEntries, entryKey(item)) && !Object.hasOwn(settledEntries, entryKey(item))).map(item => ({ id: item.id, filename: item.filename,
            check: async () => {
                const decisionObj = decisions[item.id] || decisions[item.filename] || {};
                const decision = decisionObj.decision || item.suggestedAction || 'PROCEED';
                if (decision === 'SKIP') return;
                const sampleId = decisionObj.sampleId || item.sampleId || item.matchedSample?.id;
                if (!sampleId) return;
                const sample = await prisma.sample.findUnique({ where: { id: sampleId }, include: { workItems: true } });
                if (!sample) return;
                const targetId = decisionObj.targetWorkItemId || item.targetWorkItemId || item.matchedWorkItem?.id;
                const target = targetId ? sample.workItems.find(w => w.id === targetId) ||
                    await prisma.workItem.findUnique({ where: { id: targetId } }) : null;
                if (target && user.role === 'LAB_TECHNICIAN' && target.assignedTo && target.assignedTo !== user.username) return;
                const reason = spectralState.suppliedReopenReason(req.body.reopenReason, decisionObj.reopenReason);
                const executableItem = await spectralState.prepareItem(prisma, target, sample.id, user,
                    { reopenReason: reason, preflight: true });
                if (decision === 'REPLACE' || item.duplicateScanId) {
                    let replicateNo = decisionObj.replicateNo ? parseInt(decisionObj.replicateNo, 10) : 1;
                    if (decision === 'ADD_REPLICATE') replicateNo = 1 + await prisma.spectralData.count({
                        where: { sampleId: sample.id, modality: item.modality, status: { not: 'DELETED' } }
                    });
                    const priorScan = await prisma.spectralData.findFirst({ where: { sampleId: sample.id,
                        modality: item.modality, replicateNo, isCurrent: true, status: { not: 'DELETED' } } });
                    if (priorScan) {
                        const prior = await spectralState.freshScan(prisma, priorScan, user);
                        await spectralState.preparePriorItem(prisma, prior, user, executableItem?.id, reason, { preflight: true });
                    }
                }
            } })));

        const refusedUnrequested = [];
        for (const item of manifest.items) {
            const key = entryKey(item);
            if (Object.hasOwn(committedEntries, key)) {
                results.success++;
                results.committedScans.push(committedEntries[key]);
                continue;
            }
            if (Object.hasOwn(settledEntries, key)) {
                const receipt = settledEntries[key];
                if (receipt.status === 'SKIPPED') results.skipped++;
                else {
                    results.failed++;
                    results.errors.push({ filename: receipt.filename, error: receipt.error, terminal: true });
                }
                continue;
            }
            if (item.parseError) {
                results.failed++;
                results.errors.push({ filename: item.filename, error: item.parseError, terminal: true });
                settledEntries[key] = { id: key, filename: item.filename, status: 'PARSE_ERROR', error: item.parseError };
                saveReceipt();
                continue;
            }

            const decisionObj = decisions[item.id] || decisions[item.filename] || {};
            const decision = decisionObj.decision || item.suggestedAction || 'PROCEED';

            if (decision === 'SKIP') {
                results.skipped++;
                settledEntries[key] = { id: key, filename: item.filename, status: 'SKIPPED' };
                saveReceipt();
                continue;
            }

            // Resolve sample
            const targetSampleId = decisionObj.sampleId || item.sampleId || item.matchedSample?.id;
            if (!targetSampleId) {
                results.failed++;
                results.errors.push({ filename: item.filename, error: 'NO_MATCHING_SAMPLE: Spectrum must be bound to a sample.' });
                continue;
            }

            const sample = await prisma.sample.findUnique({
                where: { id: targetSampleId },
                include: { workItems: true }
            });
            if (!sample) {
                results.failed++;
                results.errors.push({ filename: item.filename, error: 'SAMPLE_NOT_FOUND' });
                continue;
            }

            // Target WorkItem
            const targetWorkItemId = decisionObj.targetWorkItemId || item.targetWorkItemId || item.matchedWorkItem?.id;
            let targetWorkItem = null;
            if (targetWorkItemId) {
                targetWorkItem = sample.workItems.find(w => w.id === targetWorkItemId) ||
                    await prisma.workItem.findUnique({ where: { id: targetWorkItemId } });
            }

            if (targetWorkItem && user.role === 'LAB_TECHNICIAN' && targetWorkItem.assignedTo && targetWorkItem.assignedTo !== user.username) {
                results.failed++;
                results.errors.push({
                    filename: item.filename,
                    error: `UNAUTHORIZED_TASK: WorkItem ${targetWorkItem.id} is assigned to ${targetWorkItem.assignedTo}.`
                });
                continue;
            }

            // #542: no scan for an analysis nobody requested.
            const unrequested = !targetWorkItem && !spectralRequest.findRequest(sample.workItems, item.modality).requested
                && await refusesUnrequested(sample);
            const unrequestedReason = unrequested ? spectralRequest.suppliedReason(req.body.unrequestedReason, decisionObj.unrequestedReason) : null;
            if (unrequested && (!spectralRequest.canKeepUnrequested(user) || !unrequestedReason)) {
                results.failed++;
                results.errors.push({ filename: item.filename, code: 'SPECTRA_NOT_REQUESTED',
                    error: `${spectralRequest.notRequestedMessage(item.modality)} Ask the lab manager to add the analysis.` });
                refusedUnrequested.push({ sampleId: sample.id, sampleDisplayId: sample.labId || sample.originalId || sample.id });
                continue;
            }

            // Determine Replicate and Supersession
            let replicateNo = decisionObj.replicateNo ? parseInt(decisionObj.replicateNo, 10) : 1;
            if (decision === 'ADD_REPLICATE') {
                const existingRepCount = await prisma.spectralData.count({
                    where: { sampleId: sample.id, modality: item.modality, status: { not: 'DELETED' } }
                });
                replicateNo = existingRepCount + 1;
            }

            const newScanId = `spec-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
            const safeName = item.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
            const permanentFilename = `${newScanId}_${safeName}`;
            const permanentFullPath = path.join(UPLOADS_SPECTRA_DIR, permanentFilename);
            const permanentRelativePath = `uploads/spectra/${permanentFilename}`;

            const stagedFilePath = path.join(manifestDir, item.stagedFilename || item.filename);

            try {
                const committedScan = await prisma.$transaction(async (tx) => {
                    const executableItem = await spectralState.prepareItem(tx, targetWorkItem, sample.id, user,
                        { reopenReason: spectralState.suppliedReopenReason(req.body.reopenReason, decisionObj.reopenReason) });
                    let supersedesId = null;
                    if (decision === 'REPLACE' || item.duplicateScanId) {
                        const priorScan = await tx.spectralData.findFirst({
                            where: {
                                sampleId: sample.id,
                                modality: item.modality,
                                replicateNo: replicateNo,
                                isCurrent: true,
                                status: { not: 'DELETED' }
                            }
                        });
                        if (priorScan) {
                            supersedesId = priorScan.id;
                            const currentPrior = await spectralState.freshScan(tx, priorScan, user);
                            const priorItem = await spectralState.preparePriorItem(tx, currentPrior, user,
                                executableItem?.id, spectralState.suppliedReopenReason(req.body.reopenReason, decisionObj.reopenReason));
                            await spectralState.updateScan(tx, currentPrior, {
                                isCurrent: false, supersededBy: newScanId, supersededAt: new Date(),
                                supersedeReason: decisionObj.rescanReason || 'Replaced by authorized rescan'
                            });
                            await spectralState.recomputePriorItem(tx, priorItem, user);
                        }
                    }

                    // Move file staging -> permanent storage
                    if (fs.existsSync(stagedFilePath)) {
                        fs.copyFileSync(stagedFilePath, permanentFullPath);
                    }

                    const analysisAdded = unrequested
                        ? await spectralRequest.addRequestedAnalysis(tx, sample, item.modality, user, unrequestedReason) : null;
                    // #542: a scan outside any analysis is never validated evidence.
                    const approved = canAutoApprove && targetWorkItem && item.qcStatus !== 'FAIL';
                    const workflowStatus = item.qcStatus === 'FAIL' || !targetWorkItem ? 'PENDING' : (approved ? 'APPROVED' : 'VALIDATED');
                    const attemptNo = decisionObj.attemptNo || (supersedesId ? 2 : 1);

                    const created = await tx.spectralData.create({
                        data: {
                            id: newScanId,
                            sampleId: sample.id,
                            labId: sample.assignedLab || sample.labId || user.labId,
                            workItemId: targetWorkItem ? targetWorkItem.id : null,
                            attemptNo: attemptNo,
                            modality: item.modality,
                            filename: item.filename,
                            wavelengths: JSON.stringify(item.wavelengths),
                            values: JSON.stringify(item.values),
                            sourceFile: permanentRelativePath,
                            sourceFormat: item.format || 'CSV',
                            sha256: item.sha256,
                            quantity: item.quantity,
                            axisUnit: item.axisUnit,
                            axisDirection: item.axisDirection || 'UNORDERED',
                            region: item.modality,
                            isRaw: true,
                            equipmentId: effectiveEquipmentId,
                            resolution: item.resolution ? parseFloat(item.resolution) : null,
                            coAddedScans: item.coAddedScans ? parseInt(item.coAddedScans, 10) : null,
                            replicateNo: replicateNo,
                            isCurrent: true,
                            supersedes: supersedesId,
                            metadata: JSON.stringify({
                                filename: item.filename,
                                instrument: eqAsset.name || item.instrument || 'Spectrometer',
                                operator: user.username,
                                scanDate: new Date().toISOString(),
                                manifestId: manifestId,
                                manifestEntryId: key,
                                replicateNo: replicateNo,
                                attemptNo: attemptNo,
                                ...(unrequested && { notRequested: { reason: unrequestedReason, by: user.username,
                                    at: new Date().toISOString(), analysisAdded } })
                            }),
                            qcStatus: item.qcStatus,
                            qcFlags: JSON.stringify(item.qcFlags || []),
                            scanType: 'SAMPLE',
                            status: workflowStatus,
                            uploadedBy: user.username,
                            ...(approved ? { reviewedBy: user.username, reviewedAt: new Date() } : {})
                        }
                    });
                    if (unrequested) {
                        await spectralState.auditScan(tx, created, user, 'SPECTRA_UNREQUESTED_KEPT',
                            { reason: unrequestedReason, analysisAdded, modality: item.modality });
                    }

                    if (executableItem && item.qcStatus !== 'FAIL') {
                        await spectralState.completeItem(tx, executableItem, user, {
                            result: `Spectrum Acquired (${item.modality} · QC ${item.qcStatus})`,
                            equipmentId: effectiveEquipmentId,
                            note: `Spectrum acquired (${item.modality} · QC ${item.qcStatus}) by ${user.username}`
                        });
                    }

                    await spectralState.auditScan(tx, created, user,
                        approved ? 'SPECTRA_AUTO_APPROVED' : 'SPECTRA_COMMIT',
                        `Committed ${item.modality} scan for sample ${sample.labId || sample.id} (QC: ${item.qcStatus})`);

                    return created;
                });

                results.success++;
                const receipt = receiptFor(committedScan, item, sample);
                results.committedScans.push(receipt);
                committedEntries[key] = receipt;
                saveReceipt();
            } catch (caughtError) {
                const itemErr = stateRules.mapStateError(caughtError, 'WORKITEM_STATE_CHANGED');
                console.error(`[COMMIT] Error on item ${item.filename}:`, itemErr.message);
                results.failed++;
                results.errors.push({ filename: item.filename, error: itemErr.message, ...(itemErr.code && { code: itemErr.code }) });
            }
        }

        await spectralRequest.notifyRefused(prisma, user, refusedUnrequested)
            .catch(notifyError => console.warn('[COMMIT] Manager notice failed:', notifyError.message));

        // A partial receipt remains retryable; successful entries are never replayed.
        const complete = manifest.items.every(item => Object.hasOwn(committedEntries, entryKey(item)) || Object.hasOwn(settledEntries, entryKey(item)));
        try {
            if (complete && fs.existsSync(manifestDir)) {
                fs.rmSync(manifestDir, { recursive: true, force: true });
            }
        } catch (cleanupErr) {
            console.warn('[COMMIT] Warning cleaning up manifest staging dir:', cleanupErr.message);
        }

        const responsePayload = {
            success: true,
            manifestId,
            complete,
            settledEntries: Object.values(settledEntries),
            ...results
        };

        if (idempotencyKey && complete) {
            idempotencyReceipts.set(receiptKey, responsePayload);
        }

        res.json(responsePayload);
    } catch (e) {
        console.error('[SPECTRAL COMMIT] Error:', e);
        const error = stateRules.mapStateError(e);
        res.status(error.statusCode || 500).json({ error: error.message, ...(error.code && { code: error.code }),
            ...(error.details && { details: error.details }) });
    }
};

/**
 * Link Existing Spectrum to WorkItem (Amendment 4)
 * POST /api/spectral/link-task
 * Validates assignment, lab scope, drying & preparation gates, and scan eligibility.
 */
exports.linkTask = async (req, res) => {
    try {
        const user = req.user;
        const { scanId, managerOverrideReason } = req.body || {};
        let { workItemId } = req.body || {};

        if (!scanId) {
            return res.status(400).json({ error: 'MISSING_PARAMETERS', message: 'scanId and workItemId are required.' });
        }

        const scan = await prisma.spectralData.findUnique({ where: { id: scanId } });
        if (!scan || scan.status === 'DELETED') {
            return res.status(404).json({ error: 'SCAN_NOT_FOUND', message: 'Spectral scan not found.' });
        }
        // #542: without an explicit target, take the sample's open analysis for this modality.
        if (!workItemId && scan.sampleId) {
            if (!await canReadScan(user, scan)) return res.status(404).json({ error: 'SCAN_NOT_FOUND', message: 'Spectral scan not found.' });
            const items = await prisma.workItem.findMany({ where: { sampleId: scan.sampleId } });
            workItemId = spectralRequest.findRequest(items, scan.modality).openItem?.id;
            if (!workItemId) {
                return res.status(409).json({ error: 'NO_OPEN_SPECTRAL_ANALYSIS', code: 'NO_OPEN_SPECTRAL_ANALYSIS',
                    message: 'This sample has no open spectroscopy analysis for this scan. Add the analysis, or assign it, then link again.' });
            }
        }
        if (!workItemId) {
            return res.status(400).json({ error: 'MISSING_PARAMETERS', message: 'scanId and workItemId are required.' });
        }

        // Historical Scan Eligibility (Amendment 4)
        if (!scan.isCurrent || ['REJECTED', 'SUPERSEDED', 'ARCHIVED'].includes(scan.status)) {
            return res.status(400).json({
                error: 'INELIGIBLE_SCAN_STATUS',
                message: `Cannot link a scan with status ${scan.status} or isCurrent=false.`
            });
        }
        if (scan.qcStatus === 'FAIL') {
            return res.status(400).json({
                error: 'CANNOT_LINK_FAILED_SCAN',
                message: 'Cannot link a scan that has failed QC checks.'
            });
        }
        if (scan.qcStatus === 'WARN' && !managerOverrideReason) {
            if (!['LAB_MANAGER', 'SUPER_ADMIN'].includes(user.role)) {
                return res.status(400).json({
                    error: 'MANAGER_OVERRIDE_REQUIRED',
                    message: 'Linking a scan with QC warnings requires a manager override reason.'
                });
            }
        }

        const workItem = await prisma.workItem.findUnique({
            where: { id: workItemId },
            include: { sample: true }
        });
        if (!workItem) {
            return res.status(404).json({ error: 'WORK_ITEM_NOT_FOUND', message: 'WorkItem not found.' });
        }

        if (scan.sampleId && scan.sampleId !== workItem.sampleId) {
            return res.status(409).json({ error: 'SPECTRAL_PARENT_MISMATCH',
                message: 'The spectrum and the analysis belong to different samples.' });
        }

        // Operator authorization
        if (user.role === 'LAB_TECHNICIAN' && workItem.assignedTo && workItem.assignedTo !== user.username) {
            return res.status(403).json({
                error: 'UNAUTHORIZED',
                message: `Task is assigned to ${workItem.assignedTo}.`
            });
        }

        // Modality matching
        const wAnalysis = (workItem.analysis || '').toUpperCase();
        if ((wAnalysis === 'SPEC_MIR' || wAnalysis === 'SPEC_FTIR') && scan.modality !== 'MIR') {
            return res.status(400).json({
                error: 'INCOMPATIBLE_MODALITY',
                message: `Task ${workItem.analysis} requires Mid-Infrared (MIR), but scan is ${scan.modality}.`
            });
        }
        if ((wAnalysis === 'SPEC_VIS_NIR' || wAnalysis === 'SPEC_NIR') && scan.modality !== 'NIR') {
            return res.status(400).json({
                error: 'INCOMPATIBLE_MODALITY',
                message: `Task ${workItem.analysis} requires Vis-NIR, but scan is ${scan.modality}.`
            });
        }

        const updated = await prisma.$transaction(async tx => {
            const currentScan = await spectralState.freshScan(tx, scan, user);
            const item = await spectralState.prepareItem(tx, workItem, workItem.sampleId, user,
                { reopenReason: req.body.reopenReason });
            const priorItem = await spectralState.preparePriorItem(tx, currentScan, user, item.id, req.body.reopenReason);
            // #542: a scan kept waiting outside any analysis becomes validated evidence once linked.
            const validates = !currentScan.workItemId && currentScan.status === 'PENDING' && currentScan.qcStatus !== 'FAIL';
            const updatedScan = await spectralState.updateScan(tx, currentScan, {
                workItemId: item.id, sampleId: item.sampleId, ...(validates && { status: 'VALIDATED' })
            });
            await spectralState.recomputePriorItem(tx, priorItem, user);
            const updatedWI = await spectralState.completeItem(tx, item, user, {
                result: `Spectrum Linked (${currentScan.modality} · QC ${currentScan.qcStatus})`,
                equipmentId: currentScan.equipmentId || item.equipmentId,
                note: `Linked existing spectrum (${currentScan.id}) by ${user.username}${managerOverrideReason ? ` [Override: ${managerOverrideReason}]` : ''}`
            });
            await tx.auditLog.create({ data: {
                id: crypto.randomUUID(), entity: 'WORK_ITEM', entityId: item.id,
                action: 'LINK_SPECTRUM', performedBy: user.username, timestamp: new Date(), sampleId: item.sampleId,
                details: `Linked scan ${currentScan.id} to workItem ${item.id} (${item.analysis})${validates ? '; scan now VALIDATED' : ''}`
            } });
            return { updatedScan, updatedWI };
        });

        res.json({
            success: true,
            scanId: updated.updatedScan.id,
            workItemId: updated.updatedWI.id,
            workItemStatus: updated.updatedWI.status
        });
    } catch (error) {
        const mapped = stateRules.mapStateError(error);
        res.status(mapped.statusCode || 500).json({ error: mapped.message, ...(mapped.code && { code: mapped.code }) });
    }
};

/**
 * Handle Single or Multipart Upload
 */
exports.uploadBatch = async (req, res) => {
    try {
        if (req.body && req.body.manifestId) {
            return exports.commitBatch(req, res);
        }
        let { batchId, scans, contextSampleId, autoApprove } = req.body || {};
        const user = req.user; // From auth middleware
        const canAutoApprove = autoApprove && user && ['SUPER_ADMIN', 'LAB_MANAGER'].includes(user.role);
        if (contextSampleId) {
            const sample = await prisma.sample.findUnique({ where: { id: contextSampleId } });
            if (sample && !scopeGuard.canAccessEntity(user, sample, { altLabField: 'assignedLab' })) {
                return res.status(403).json({ error: 'Spectrum context is outside your laboratory scope.' });
            }
        }

        // Parse stringified scans if sent via FormData
        if (typeof scans === 'string') {
            try {
                scans = JSON.parse(scans);
            } catch (e) {}
        }

        // One table can hold many samples, so its rows share one file and one file checksum.
        const tableRows = new Set();
        let tableFilePath = null;

        // SL-06 & SL-13: True Multipart Binary Raw File Support
        if (req.files && Array.isArray(req.files) && req.files.length > 0) {
            if (Array.isArray(scans) && scans.length > 0) {
                // Wide-format or long-format table parsed into scans array, attach raw file blob
                const firstFile = req.files[0];
                scans.forEach(s => {
                    if (!s.rawBuffer && !s.rawContent) {
                        s.rawBuffer = firstFile.buffer;
                        s.rawContent = firstFile.buffer;
                        tableRows.add(s);
                    }
                });
            } else {
                // Direct instrument files upload
                scans = req.files.map(file => {
                    const ext = path.extname(file.originalname).toLowerCase();
                    let sourceFormat = 'CSV';
                    if (ext === '.dx' || ext === '.jdx' || ext === '.jcamp') sourceFormat = 'JCAMP';
                    else if (ext === '.opus' || /\.[0-9]+$/.test(ext)) sourceFormat = 'OPUS';
                    else if (ext === '.spc') sourceFormat = 'SPC';
                    else if (ext === '.asd') sourceFormat = 'ASD';

                    const nameWithoutExt = path.basename(file.originalname, ext);
                    const fileLabId = (req.body && (req.body.labId || req.body.sampleId)) || nameWithoutExt;

                    return {
                        filename: file.originalname,
                        rawBuffer: file.buffer, // Preserve exact binary bytes
                        rawContent: file.buffer,
                        sourceFormat,
                        labId: fileLabId,
                        modality: req.body?.modality,
                        quantity: req.body?.quantity,
                        equipmentId: req.body?.equipmentId,
                        replicateNo: req.body?.replicateNo ? parseInt(req.body.replicateNo) : 1
                    };
                });
            }
        }

        if (!scans || !Array.isArray(scans) || scans.length === 0) {
            return res.status(400).json({ error: 'Invalid payload: scans array or multipart files required' });
        }

        // If we have a context sample ID (from sample details page), pre-fetch it
        let contextSample = null;
        if (contextSampleId) {
            contextSample = await prisma.sample.findUnique({ where: { id: contextSampleId } });
            console.log(`[SPECTRAL] Context sample: ${contextSample?.id} (labId=${contextSample?.labId}, originalId=${contextSample?.originalId})`);
        }

        const unrequestedNeedingReason = [];
        const refusedUnrequested = [];
        const refusesUnrequested = spectralRequest.refusalChecker(prisma);
        async function processScans(preflight) {
        const checks = [];
        const savedNow = new Set();
        const results = {
            success: 0,
            failed: 0,
            skipped: 0,  // Spectra skipped because no matching sample found
            skippedLabIds: [],
            errors: [],
            linkedToSample: null
        };

        // We process in loop to handle complex dependency logic per scan
        for (const scanItem of scans) {
            const report = entry => results.errors.push({ filename: scanItem.filename,
                ...(tableRows.has(scanItem) && { labId: scanItem.labId }), ...entry });
            console.log(`[DEBUG] Processing Scan: Name=${scanItem.filename}, LabID=${scanItem.labId}, Modality=${scanItem.modality}`);

            // SL-13 & SL-14: Server-Side Parsing of Raw Files (JCAMP-DX / CSV)
            if (scanItem.rawContent && (!scanItem.wavelengths || scanItem.wavelengths.length === 0)) {
                try {
                    const parsed = parseSpectralFile(scanItem.rawContent, scanItem.filename || '');
                    scanItem.wavelengths = parsed.wavelengths;
                    scanItem.values = parsed.values;
                    if (!scanItem.modality) scanItem.modality = parsed.modality;
                    if (!scanItem.axisUnit) scanItem.axisUnit = parsed.axisUnit;
                    if (!scanItem.quantity) scanItem.quantity = parsed.quantity;
                    if (!scanItem.resolution && parsed.resolution) scanItem.resolution = parsed.resolution;
                    if (!scanItem.instrument && parsed.instrument) scanItem.instrument = parsed.instrument;
                    if (!scanItem.coAddedScans && parsed.coAddedScans) scanItem.coAddedScans = parsed.coAddedScans;
                    if (!scanItem.backgroundRef && parsed.backgroundRef) scanItem.backgroundRef = parsed.backgroundRef;
                    scanItem.sourceFormat = parsed.format;
                    scanItem.sha256 = parsed.sha256;
                } catch (parseErr) {
                    results.failed++;
                    report({ error: `Parse failure: ${parseErr.message}` });
                    continue;
                }
            }

            // 1. Link to Sample
            let sample = null;
            if (contextSample) {
                sample = contextSample;
                console.log(`[SPECTRAL] Using context sample ${sample.id} (originalId=${sample.originalId}) for upload`);
            } else if (scanItem.labId) {
                const inputLabId = scanItem.labId.trim();
                const userLabScope = user && user.role !== 'SUPER_ADMIN' && user.labId
                    ? { OR: [{ assignedLab: user.labId }, { labId: user.labId }] }
                    : {};

                // SL-15: Indexed lab-scoped lookup without take: 500 memory cap
                sample = await prisma.sample.findFirst({
                    where: {
                        AND: [
                            {
                                OR: [
                                    { labId: inputLabId },
                                    { id: inputLabId },
                                    { originalId: inputLabId }
                                ]
                            },
                            userLabScope
                        ]
                    }
                });
            }
            if (!sample && scanItem.sampleId) {
                sample = await prisma.sample.findUnique({ where: { id: scanItem.sampleId } });
            }

            // --- RBAC ISOLATION CHECK ---
            if (sample && user && user.role !== 'SUPER_ADMIN' && user.labId) {
                const sampleLab = sample.assignedLab || sample.labId || null;

                if (sampleLab && sampleLab !== user.labId) {
                    console.warn(`[SECURITY] User ${user.username} tried to upload scan for Sample ${sample.labId} in Lab ${sampleLab}`);
                    results.failed++;
                    report({ code: 'SPECTRUM_OTHER_LAB', error: `Permission Denied: Sample ${scanItem.labId} belongs to another laboratory.` });
                    continue;
                }


            }

            // --- STRICT MATCH: Reject unmatched spectra (unless CONTROL scan) ---
            const isControlScan = scanItem.scanType === 'CONTROL';
            if (!sample && !isControlScan) {
                console.log(`[SPECTRAL] No matching sample for LabID=${scanItem.labId}. Skipping upload.`);
                results.skipped++;
                if (scanItem.labId && !results.skippedLabIds.includes(scanItem.labId)) {
                    results.skippedLabIds.push(scanItem.labId);
                }
                report({
                    code: 'SPECTRUM_NO_SAMPLE',
                    error: `No matching sample found for Lab ID "${scanItem.labId || '(empty)'}". Spectrum was NOT uploaded.`
                });
                continue;
            }

            // SL-15: Refuse Lab ID mismatch instead of warning and linking anyway
            if (sample && scanItem.labId && sample.labId) {
                const normInput = scanItem.labId.trim().toUpperCase();
                const normSampleLab = (sample.labId || '').trim().toUpperCase();
                const normSampleOrig = (sample.originalId || '').trim().toUpperCase();
                const normSampleId = (sample.id || '').trim().toUpperCase();
                if (normInput !== normSampleLab && normInput !== normSampleOrig && normInput !== normSampleId) {
                    results.failed++;
                    report({
                        code: 'SPECTRUM_OTHER_SAMPLE',
                        error: `Laboratory ID mismatch: File specifies "${scanItem.labId}" but matched sample has "${sample.labId}". Upload refused.`
                    });
                    continue;
                }
            }

            let scanVersion = 1;
            if (sample) {
                const existingCount = await prisma.spectralData.count({
                    where: {
                        sampleId: sample.id,
                        modality: scanItem.modality || 'NIR',
                        status: { not: 'DELETED' }
                    }
                });
                scanVersion = existingCount + 1;
            }

            // Native Axis Ingest & Direction Detection
            const wavelengths = scanItem.wavelengths || [];
            const values = scanItem.values || [];
            let increasing = true;
            let decreasing = true;
            for (let i = 1; i < wavelengths.length; i++) {
                if (wavelengths[i] <= wavelengths[i - 1]) increasing = false;
                if (wavelengths[i] >= wavelengths[i - 1]) decreasing = false;
            }
            const axisDirection = increasing ? 'ASCENDING' : (decreasing ? 'DESCENDING' : 'UNORDERED');

            // SL-12: Find prior active scan for supersession.
            const replicateNo = scanItem.replicateNo ? parseInt(scanItem.replicateNo) : 1;
            const priorScan = sample ? await prisma.spectralData.findFirst({
                where: {
                    sampleId: sample.id,
                    modality: scanItem.modality || 'NIR',
                    replicateNo,
                    isCurrent: true,
                    status: { not: 'DELETED' }
                }
            }) : null;
            const supersedesId = priorScan?.id || null;
            const quantity = scanItem.quantity || 'UNVERIFIED';

            // SL-11: Checksum Deduplication
            const effectiveLabId = sample ? (sample.assignedLab || sample.labId || (user ? user.labId : null)) : (user ? user.labId : null);
            let sha256Hash = scanItem.sha256;
            if (!sha256Hash) {
                if (scanItem.rawBuffer) {
                    sha256Hash = crypto.createHash('sha256').update(scanItem.rawBuffer).digest('hex');
                } else if (scanItem.rawContent) {
                    const buf = Buffer.isBuffer(scanItem.rawContent) ? scanItem.rawContent : Buffer.from(scanItem.rawContent, 'utf8');
                    sha256Hash = crypto.createHash('sha256').update(buf).digest('hex');
                } else {
                    const arrayString = JSON.stringify(wavelengths) + JSON.stringify(values);
                    sha256Hash = calculateChecksum(arrayString);
                }
            }

            // A manager-rejected scan can be superseded by the same file with its quantity confirmed.
            const replacesUnconfirmedScan = priorScan?.status === 'REJECTED' && priorScan.sha256 === sha256Hash
                && (!priorScan.quantity || priorScan.quantity === 'UNVERIFIED') && quantity !== 'UNVERIFIED';
            const duplicate = await prisma.spectralData.findFirst({
                where: {
                    labId: effectiveLabId,
                    sha256: sha256Hash,
                    status: { not: 'DELETED' },
                    // Another sample of the same table is not a duplicate.
                    ...(tableRows.has(scanItem) && { sampleId: sample?.id ?? null }),
                    ...(replacesUnconfirmedScan && { id: { not: priorScan.id } })
                }
            });
            if (duplicate) {
                console.log(`[SPECTRAL] Duplicate detected with sha256=${sha256Hash}. Skipping.`);
                results.skipped++;
                report({
                    ...(savedNow.has(duplicate.id)
                        ? { code: 'SPECTRUM_REPEATED_IN_FILE', error: `Duplicate spectrum rejected: the file has more than one row for "${scanItem.labId}". Only the first row was saved.` }
                        : { code: 'SPECTRUM_ALREADY_SAVED', error: `Duplicate spectrum rejected: identical content hash already exists in this lab (Scan ID: ${duplicate.id}).` })
                });
                continue;
            }

            // SL-06: Raw File Storage (Byte-identical binary preservation)
            const newScanId = `spec-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
            let sourceFilePath = null;
            const persistRawFile = () => {
                // The rows of one table share one stored copy of the file.
                if (tableRows.has(scanItem) && tableFilePath) {
                    sourceFilePath = tableFilePath;
                    return;
                }
                try {
                    let rawBuffer = scanItem.rawBuffer;
                    if (!rawBuffer) {
                        if (scanItem.rawContent) {
                            rawBuffer = Buffer.isBuffer(scanItem.rawContent)
                                ? scanItem.rawContent
                                : Buffer.from(scanItem.rawContent, 'utf8');
                        } else {
                            const lines = ['wavelength,value'];
                            for (let i = 0; i < wavelengths.length; i++) {
                                lines.push(`${wavelengths[i]},${values[i] !== undefined ? values[i] : ''}`);
                            }
                            rawBuffer = Buffer.from(lines.join('\n'), 'utf8');
                        }
                    }
                    const safeName = (scanItem.filename || 'scan.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
                    const fullFilePath = path.join(UPLOADS_SPECTRA_DIR, `${newScanId}_${safeName}`);
                    fs.writeFileSync(fullFilePath, rawBuffer);
                    sourceFilePath = path.relative(path.join(__dirname, '..'), fullFilePath).replace(/\\/g, '/');
                    if (tableRows.has(scanItem)) tableFilePath = sourceFilePath;
                } catch (fsErr) {
                    console.warn('[SPECTRAL] Warning: Failed to persist raw file blob:', fsErr.message);
                }
            };
            let equipmentId = scanItem.equipmentId || req.body?.equipmentId || null;
            if (!equipmentId && effectiveLabId) {
                const activeEqs = await prisma.equipmentAsset.findMany({
                    where: { labId: effectiveLabId, assetType: 'SPECTROMETER', status: 'IN_SERVICE' }
                });
                if (activeEqs.length > 0) {
                    equipmentId = activeEqs[0].id;
                }
            }

            // SL-17: Load instrument-specific QC tolerances if available
            let equipmentLimits = null;
            if (equipmentId) {
                const eqAsset = await prisma.equipmentAsset.findUnique({
                    where: { id: equipmentId },
                    select: { id: true, qcLimits: true }
                });
                if (eqAsset && eqAsset.qcLimits) {
                    try { equipmentLimits = JSON.parse(eqAsset.qcLimits); } catch (e) {}
                }
            }

            // SL-07 & SL-17: Typed signal metadata.
            const axisUnit = scanItem.axisUnit || (scanItem.modality === 'MIR' ? 'WAVENUMBER_CM1' : 'WAVELENGTH_NM');
            const region = scanItem.region || scanItem.modality || 'NIR';

            // SL-17 & SL-18: Spectroscopist-Grade Validation with Artefact Checks
            const validation = validateSpectra(wavelengths, values, scanItem.modality, {
                quantity,
                equipmentLimits,
                instrumentRange: scanItem.instrumentRange,
                resolution: scanItem.resolution
            });

            // SL-19: Replicate Agreement Evaluation
            if (sample && replicateNo > 1) {
                const priorReplicate = await prisma.spectralData.findFirst({
                    where: {
                        sampleId: sample.id,
                        modality: scanItem.modality || 'NIR',
                        replicateNo: { not: replicateNo },
                        isCurrent: true,
                        status: { not: 'DELETED' }
                    }
                });
                if (priorReplicate && priorReplicate.wavelengths && priorReplicate.values) {
                    try {
                        const repW = JSON.parse(priorReplicate.wavelengths);
                        const repV = JSON.parse(priorReplicate.values);
                        const repCheck = evaluateReplicateAgreement(wavelengths, values, repW, repV, {
                            quantity,
                            maxRmsd: equipmentLimits ? equipmentLimits.maxRmsd : undefined
                        });
                        if (!repCheck.pass) {
                            validation.flags.push(`REPLICATE_DISAGREEMENT:${priorReplicate.id}:RMSD=${repCheck.rmsd}`);
                            if (validation.qcStatus !== 'FAIL') validation.qcStatus = 'WARN';
                        }
                    } catch (repErr) {
                        console.warn('[SPECTRAL] Replicate agreement error:', repErr.message);
                    }
                }
            }

            // SL-20: Library Outlier Screening
            if (!isControlScan && validation.qcStatus !== 'FAIL' && effectiveLabId) {
                try {
                    const approvedLibraryScans = await prisma.spectralData.findMany({
                        where: {
                            labId: effectiveLabId,
                            modality: scanItem.modality || 'NIR',
                            status: 'APPROVED',
                            isCurrent: true
                        },
                        select: { values: true },
                        take: 20
                    });
                    const outlierCheck = screenScanAgainstLibrary(wavelengths, values, approvedLibraryScans);
                    if (outlierCheck.isOutlier) {
                        validation.flags.push(`SPECTRAL_OUTLIER:${outlierCheck.reason || 'ANOMALY'}`);
                        if (validation.qcStatus !== 'FAIL') validation.qcStatus = 'WARN';
                    }
                } catch (outlierErr) {
                    console.warn('[SPECTRAL] Outlier check error:', outlierErr.message);
                }
            }

            let workflowStatus;
            if (validation.qcStatus === 'FAIL') {
                workflowStatus = 'PENDING';
            } else if (canAutoApprove) {
                workflowStatus = 'APPROVED';
            } else {
                workflowStatus = 'VALIDATED';
            }

            // Resolve related WorkItem before transaction
            let targetWorkItem = null;
            const explicitWId = scanItem.targetWorkItemId || scanItem.workItemId || req.body?.targetWorkItemId;
            if (explicitWId) {
                targetWorkItem = await prisma.workItem.findUnique({ where: { id: explicitWId } });
            } else if (sample && validation.qcStatus !== 'FAIL') {
                const sModality = (scanItem.modality || 'NIR').toUpperCase();
                const openWorkItems = await prisma.workItem.findMany({
                    where: {
                        sampleId: sample.id,
                        duplicateOf: null,
                        status: { notIn: ['COMPLETED', 'ACCEPTED', 'SUBMITTED', 'WAIVED'] }
                    }
                });

                targetWorkItem = openWorkItems.find(w => {
                    const wAnalysis = (w.analysis || '').toUpperCase();
                    if (sModality === 'NIR') {
                        return wAnalysis === 'SPEC_VIS_NIR' || wAnalysis === 'SPEC_NIR' ||
                            wAnalysis.includes('NIR') || wAnalysis.includes('VIS-NIR') || wAnalysis.includes('SPECTRA');
                    }
                    if (sModality === 'MIR') {
                        return wAnalysis === 'SPEC_MIR' || wAnalysis === 'SPEC_FTIR' ||
                            wAnalysis.includes('MIR') || wAnalysis.includes('FTIR');
                    }
                    return false;
                }) || null;
            }

            // #542: a sample scan needs a requested spectroscopy analysis of its modality.
            let unrequested = false;
            let unrequestedReason = null;
            if (sample && !isControlScan && !targetWorkItem) {
                const sampleItems = await prisma.workItem.findMany({ where: { sampleId: sample.id } });
                unrequested = !spectralRequest.findRequest(sampleItems, scanItem.modality).requested && await refusesUnrequested(sample);
                unrequestedReason = unrequested ? spectralRequest.suppliedReason(req.body?.unrequestedReason, scanItem.unrequestedReason) : null;
                if (unrequested && (!spectralRequest.canKeepUnrequested(user) || !unrequestedReason)) {
                    if (preflight && spectralRequest.canKeepUnrequested(user)) {
                        unrequestedNeedingReason.push({ filename: scanItem.filename, sampleId: sample.id,
                            sampleDisplayId: sample.labId || sample.originalId || sample.id, modality: scanItem.modality || 'NIR' });
                        continue;
                    }
                    results.failed++;
                    report({ code: 'SPECTRA_NOT_REQUESTED',
                        error: `${spectralRequest.notRequestedMessage(scanItem.modality)} Ask the lab manager to add the analysis. Spectrum was NOT uploaded.` });
                    if (!preflight) refusedUnrequested.push({ sampleId: sample.id, sampleDisplayId: sample.labId || sample.originalId || sample.id });
                    continue;
                }
            }
            // A sample scan outside any analysis is never validated evidence.
            if (sample && !isControlScan && !targetWorkItem) workflowStatus = 'PENDING';

            if (preflight) {
                checks.push({ filename: scanItem.filename, sampleId: sample?.id, check: async () => {
                    const executableItem = await spectralState.prepareItem(prisma, targetWorkItem, sample?.id, user,
                        { reopenReason: spectralState.suppliedReopenReason(req.body.reopenReason, scanItem.reopenReason), preflight: true });
                    if (priorScan) {
                        const currentPrior = await spectralState.freshScan(prisma, priorScan, user);
                        await spectralState.preparePriorItem(prisma, currentPrior, user, executableItem?.id,
                            spectralState.suppliedReopenReason(req.body.reopenReason, scanItem.reopenReason), { preflight: true });
                    }
                } });
                continue;
            }

            // SL-15 & SL-16: Atomic Database Transaction
            let newScan;
            let updatedWorkItemId = null;
            try {
                newScan = await prisma.$transaction(async (tx) => {
                    if (sample && !sample.assignedLab && user?.labId && user.role !== 'SUPER_ADMIN') {
                        await tx.sample.update({ where: { id: sample.id }, data: { assignedLab: user.labId } });
                    }
                    const executableItem = await spectralState.prepareItem(tx, targetWorkItem, sample?.id, user,
                        { reopenReason: spectralState.suppliedReopenReason(req.body.reopenReason, scanItem.reopenReason) });
                    // Update prior scan supersession
                    if (priorScan) {
                        const currentPrior = await spectralState.freshScan(tx, priorScan, user);
                        const priorItem = await spectralState.preparePriorItem(tx, currentPrior, user,
                            executableItem?.id, spectralState.suppliedReopenReason(req.body.reopenReason, scanItem.reopenReason));
                        await spectralState.updateScan(tx, currentPrior, {
                            isCurrent: false, supersededBy: newScanId, supersededAt: new Date(),
                            supersedeReason: scanItem.rescanReason || (replacesUnconfirmedScan
                                ? 'Physical quantity confirmed on re-upload' : 'New determination/rescan uploaded')
                        });
                        await spectralState.recomputePriorItem(tx, priorItem, user);
                    }

                    const analysisAdded = unrequested
                        ? await spectralRequest.addRequestedAnalysis(tx, sample, scanItem.modality, user, unrequestedReason) : null;
                    persistRawFile();

                    // Create new spectral record with workItemId and attemptNo (Amendment 3)
                    const attemptNo = scanItem.attemptNo || (supersedesId ? 2 : 1);
                    const createdScan = await tx.spectralData.create({
                        data: {
                            id: newScanId,
                            sampleId: sample ? sample.id : null,
                            labId: effectiveLabId,
                            workItemId: targetWorkItem ? targetWorkItem.id : null,
                            attemptNo: attemptNo,
                            modality: scanItem.modality || 'NIR',
                            filename: scanItem.filename,
                            wavelengths: JSON.stringify(wavelengths),
                            values: JSON.stringify(values),
                            sourceFile: sourceFilePath,
                            sourceFormat: scanItem.sourceFormat || 'CSV',
                            sha256: sha256Hash,
                            parserVersion: '1.0.0',
                            quantity: quantity,
                            axisUnit: axisUnit,
                            axisDirection: axisDirection,
                            region: region,
                            isRaw: scanItem.isRaw !== undefined ? Boolean(scanItem.isRaw) : true,
                            equipmentId: equipmentId,
                            resolution: scanItem.resolution ? parseFloat(scanItem.resolution) : null,
                            coAddedScans: scanItem.coAddedScans ? parseInt(scanItem.coAddedScans) : null,
                            accessory: scanItem.accessory || null,
                            backgroundRef: scanItem.backgroundRef || null,
                            backgroundAt: scanItem.backgroundAt ? new Date(scanItem.backgroundAt) : null,
                            detector: scanItem.detector || null,
                            beamsplitter: scanItem.beamsplitter || null,
                            preparation: scanItem.preparation || null,
                            moistureState: scanItem.moistureState || 'AIR_DRY',
                            windowMaterial: scanItem.windowMaterial || null,
                            replicateNo: replicateNo,
                            ambientTemp: scanItem.ambientTemp ? parseFloat(scanItem.ambientTemp) : null,
                            ambientRh: scanItem.ambientRh ? parseFloat(scanItem.ambientRh) : null,
                            isCurrent: true,
                            supersedes: supersedesId,
                            metadata: JSON.stringify({
                                filename: scanItem.filename,
                                instrument: scanItem.instrument || 'Unknown',
                                operator: user ? user.username : 'system',
                                scanDate: scanItem.scanDate || new Date().toISOString(),
                                importBatchId: batchId,
                                scanVersion: scanVersion,
                                csvLabId: scanItem.labId,
                                linkedSampleId: sample ? sample.id : null,
                                autoApproved: workflowStatus === 'APPROVED' ? true : undefined,
                                ...(unrequested && { notRequested: { reason: unrequestedReason, by: user.username,
                                    at: new Date().toISOString(), analysisAdded } }),
                                axisDirection: axisDirection,
                                axisUnit: axisUnit,
                                quantity: quantity,
                                sha256: sha256Hash
                            }),
                            qcStatus: validation.qcStatus,
                            qcFlags: JSON.stringify(validation.flags),
                            scanType: isControlScan ? 'CONTROL' : 'SAMPLE',
                            status: workflowStatus,
                            uploadedBy: user ? user.id : null,
                            ...(workflowStatus === 'APPROVED' ? {
                                reviewedBy: user.username || user.id,
                                reviewedAt: new Date()
                            } : {})
                        }
                    });

                    if (unrequested) {
                        await spectralState.auditScan(tx, createdScan, user, 'SPECTRA_UNREQUESTED_KEPT',
                            { reason: unrequestedReason, analysisAdded, modality: createdScan.modality });
                    }
                    await spectralState.auditScan(tx, createdScan, user,
                        workflowStatus === 'APPROVED' ? 'SPECTRA_AUTO_APPROVED' : 'SPECTRA_UPLOAD',
                        `Uploaded ${createdScan.modality} scan${sample ? ` for Sample ${sample.labId}` : ` (CSV ID: ${scanItem.labId})`}. Status: ${workflowStatus}`);

                    if (executableItem && validation.qcStatus !== 'FAIL') {
                        const completed = await spectralState.completeItem(tx, executableItem, user, {
                            result: `Spectrum Uploaded (${validation.qcStatus})${canAutoApprove ? ' - Auto-Approved' : ''}`,
                            equipmentId,
                            note: `Spectrum uploaded by ${user.username}. QC: ${validation.qcStatus}${canAutoApprove ? ' (Auto-Approved)' : ''}`
                        });
                        if (completed.status === 'COMPLETED') updatedWorkItemId = completed.id;
                    }

                    return createdScan;
                });
            } catch (caughtError) {
                const txErr = stateRules.mapStateError(caughtError, 'WORKITEM_STATE_CHANGED');
                console.error('[SPECTRAL] Transaction error:', txErr.message);
                results.failed++;
                report({
                    error: `Database transaction error: ${txErr.message}`,
                    ...(txErr.code && { code: txErr.code })
                });
                continue;
            }

            savedNow.add(newScan.id);
            if (validation.qcStatus === 'FAIL') {
                results.success++;
                report({
                    saved: true,
                    code: 'SPECTRUM_SAVED_QC_FAIL',
                    flags: validation.flags,
                    error: `Saved with QC Failure: ${validation.flags.join(', ')}. Requires manager review.`
                });
            } else {
                results.success++;
            }

            if (sample && !results.linkedToSample) {
                results.linkedToSample = {
                    id: sample.id,
                    labId: sample.labId,
                    originalId: sample.originalId
                };
            }

            if (updatedWorkItemId && user) {
                broadcastToLab(user.labId, 'WORKITEM_CHANGED', {
                    sampleId: sample.id,
                    workItemId: updatedWorkItemId,
                    status: 'COMPLETED',
                    source: 'spectral_upload'
                });
            }
        }

        if (preflight && unrequestedNeedingReason.length) {
            throw new stateRules.TransitionError('Spectroscopy is not requested for some samples. Give a reason to add the analysis and keep the scan.',
                409, 'SPECTRA_UNREQUESTED_REASON_REQUIRED', { affected: unrequestedNeedingReason });
        }
        if (preflight) await spectralState.preflightBatch(checks);
        return results;
        }

        // The same planning and authority checks run before any database/file write.
        await processScans(true);
        const results = await processScans(false);
        await spectralRequest.notifyRefused(prisma, user, refusedUnrequested)
            .catch(notifyError => console.warn('[SPECTRAL] Manager notice failed:', notifyError.message));
        const skippedMsg = results.skipped > 0
            ? ` ${results.skipped} skipped.`
            : '';

        // Broadcast spectral update for all affected samples
        if (results.success > 0) {
            broadcastToLab(user.labId,'SPECTRAL_UPDATE', { action: 'UPLOAD', count: results.success });
        }

        res.json({
            message: `Batch processing complete: ${results.success} uploaded, ${results.failed} failed.${skippedMsg}`,
            results
        });

    } catch (e) {
        console.error("Upload Error:", e);
        const error = stateRules.mapStateError(e);
        res.status(error.statusCode || 500).json({ error: error.message, ...(error.code && { code: error.code }),
            ...(error.details && { details: error.details }) });
    }
};

// Batch review — approve/reject multiple spectra at once
exports.batchReview = async (req, res) => {
    try {
        const { ids, action } = req.body;
        const user = req.user;
        if (!['SUPER_ADMIN', 'LAB_MANAGER'].includes(user.role)) return res.status(403).json({ error: 'Only managers can batch review spectra.' });
        if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'No spectrum IDs provided.' });
        if (!['APPROVE', 'REJECT'].includes(action)) return res.status(400).json({ error: 'Action must be APPROVE or REJECT.' });
        await assertScanBatchScope(user, ids);
        await spectralState.preflightBatch(ids.map(id => ({ id, check: async () => {
            const scan = await prisma.spectralData.findUnique({ where: { id } });
            if (scan) await spectralState.prepareReview(prisma, scan, user,
                { action, reopenReason: req.body.reopenReason, preflight: true });
        } })));
        const results = { succeeded: 0, failed: 0, errors: [] };
        for (const id of ids) {
            try {
                const scan = await prisma.spectralData.findUnique({ where: { id } });
                if (!scan) throw new stateRules.TransitionError('Not found', 404, 'SPECTRAL_NOT_FOUND');
                const changed = await prisma.$transaction(tx => spectralState.reviewScan(tx, scan, user,
                    { action, batch: true, notes: `Batch ${action.toLowerCase()}d`, reopenReason: req.body.reopenReason }));
                results.succeeded++;
                if (changed.item) broadcastToLab(user.labId, 'WORKITEM_CHANGED', { sampleId: scan.sampleId,
                    workItemId: changed.item.id, status: changed.item.status, source: 'spectral_batch_review' });
            } catch (caughtError) {
                const error = stateRules.mapStateError(caughtError, 'WORKITEM_STATE_CHANGED');
                results.failed++;
                results.errors.push({ id, error: error.message, ...(error.code && { code: error.code }) });
            }
        }
        if (results.succeeded) broadcastToLab(user.labId, 'SPECTRAL_UPDATE', { action: `BATCH_${action}`, count: results.succeeded });
        res.json({ success: true, message: `Batch ${action.toLowerCase()} complete: ${results.succeeded}/${ids.length} succeeded.`, results });
    } catch (error) {
        res.status(error.statusCode || 500).json({ error: error.message, ...(error.code && { code: error.code }), ...(error.details && { details: error.details }) });
    }
};

// Batch trash keeps the existing independent per-scan success/refusal contract.
exports.batchDelete = async (req, res) => {
    try {
        const { ids, reason } = req.body;
        const user = req.user;
        if (!['SUPER_ADMIN', 'LAB_MANAGER'].includes(user.role)) return res.status(403).json({ error: 'Only managers can batch delete spectra.' });
        if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'No spectrum IDs provided.' });
        if (typeof reason !== 'string' || !reason.trim()) return res.status(422).json({ error: 'A reason is required to move spectral evidence to trash.', code: 'SPECTRAL_TRASH_REASON_REQUIRED' });
        await assertScanBatchScope(user, ids);
        const results = { succeeded: 0, failed: 0, errors: [] };
        for (const id of ids) {
            try {
                const scan = await prisma.spectralData.findUnique({ where: { id } });
                if (!scan) throw new stateRules.TransitionError('Not found', 404, 'SPECTRAL_NOT_FOUND');
                const changed = await prisma.$transaction(tx => spectralState.trashScan(tx, scan, user, reason, 'SPECTRA_BATCH_TRASH'));
                results.succeeded++;
                if (changed.item) broadcastToLab(user.labId, 'WORKITEM_CHANGED', { sampleId: changed.scan.sampleId,
                    workItemId: changed.item.id, status: changed.item.status, source: 'spectral_batch_trash' });
            } catch (caughtError) {
                const error = stateRules.mapStateError(caughtError, 'WORKITEM_STATE_CHANGED');
                results.failed++;
                results.errors.push({ id, error: error.message, ...(error.code && { code: error.code }) });
            }
        }
        if (results.succeeded) broadcastToLab(user.labId, 'SPECTRAL_UPDATE', { action: 'BATCH_TRASH', count: results.succeeded });
        res.json({ success: true, message: `${results.succeeded}/${ids.length} spectra moved to trash.`, results });
    } catch (error) {
        res.status(error.statusCode || 500).json({ error: error.message, ...(error.code && { code: error.code }) });
    }
};

exports.deleteScan = async (req, res) => {
    try {
        const user = req.user;
        const scan = await prisma.spectralData.findUnique({ where: { id: req.params.id } });
        if (!scan) return res.status(404).json({ error: 'Scan not found' });
        if (!['SUPER_ADMIN', 'LAB_MANAGER'].includes(user.role)) return res.status(403).json({ error: 'Permission Denied: Only Admins or Lab Managers can delete spectral records.' });
        const changed = await prisma.$transaction(tx => spectralState.trashScan(tx, scan, user, req.body?.reason));
        if (changed.item) broadcastToLab(user.labId, 'WORKITEM_CHANGED', { sampleId: scan.sampleId,
            workItemId: changed.item.id, status: changed.item.status, source: 'spectral_trash' });
        broadcastToLab(user.labId, 'SPECTRAL_UPDATE', { sampleId: scan.sampleId, action: 'TRASH' });
        res.json({ success: true, message: 'Spectrum moved to trash.' });
    } catch (error) {
        const mapped = stateRules.mapStateError(error);
        res.status(mapped.statusCode || 500).json({ error: mapped.message, ...(mapped.code && { code: mapped.code }) });
    }
};

// Restore a trashed spectrum back to its previous status
exports.restoreScan = async (req, res) => {
    try {
        const { id } = req.params;
        const user = req.user;

        if (!['SUPER_ADMIN', 'LAB_MANAGER'].includes(user.role)) {
            return res.status(403).json({ error: 'Only managers can restore spectra.' });
        }

        const scan = await prisma.spectralData.findUnique({ where: { id } });
        if (!scan) return res.status(404).json({ error: 'Scan not found' });
        if (!await canReadScan(user, scan)) return res.status(403).json({ error: 'Spectrum is outside your laboratory scope.' });
        if (scan.status !== 'DELETED') return res.status(400).json({ error: 'Scan is not in trash.' });

        const meta = parseJson(scan.metadata) || {};
        const restoreTo = meta._deletedPreviousStatus || 'VALIDATED';
        delete meta._deletedPreviousStatus;
        delete meta._deletedBy;
        delete meta._deletedAt;

        await prisma.spectralData.update({
            where: { id },
            data: { status: restoreTo, metadata: JSON.stringify(meta) }
        });

        await prisma.auditLog.create({
            data: {
                id: crypto.randomUUID(),
                entity: 'SPECTRA', entityId: id, action: 'SPECTRA_RESTORED',
                performedBy: user.username, timestamp: new Date(), labId: scan.labId,
                details: `Restored ${scan.modality} spectrum from trash to ${restoreTo}.`
            }
        });

        broadcastToLab(user.labId,'SPECTRAL_UPDATE', { sampleId: scan.sampleId, action: 'RESTORE' });
        res.json({ success: true, message: `Spectrum restored to ${restoreTo}.` });
    } catch (e) {
        console.error("Restore Scan Error:", e);
        res.status(500).json({ error: e.message });
    }
};

// Permanently delete a spectrum (only from trash)
exports.permanentlyDeleteScan = async (req, res) => {
    try {
        const { id } = req.params;
        const user = req.user;

        if (!['SUPER_ADMIN', 'LAB_MANAGER'].includes(user.role)) {
            return res.status(403).json({ error: 'Only managers can permanently delete spectra.' });
        }

        const scan = await prisma.spectralData.findUnique({ where: { id } });
        if (!scan) return res.status(404).json({ error: 'Scan not found' });
        if (!await canReadScan(user, scan)) return res.status(403).json({ error: 'Spectrum is outside your laboratory scope.' });
        if (scan.status !== 'DELETED') return res.status(400).json({ error: 'Only trashed spectra can be permanently deleted. Move to trash first.' });

        await prisma.spectralData.delete({ where: { id } });

        await prisma.auditLog.create({
            data: {
                id: crypto.randomUUID(),
                entity: 'SPECTRA', entityId: id, action: 'SPECTRA_PERMANENT_DELETE',
                performedBy: user.username, timestamp: new Date(), labId: scan.labId,
                details: `Permanently deleted ${scan.modality} spectrum. Sample: ${scan.sampleId || 'unlinked'}`
            }
        });

        res.json({ success: true, message: 'Spectrum permanently deleted.' });
    } catch (e) {
        console.error("Permanent Delete Error:", e);
        res.status(500).json({ error: e.message });
    }
};

/**
 * Manager review endpoint - approve or reject pending spectra
 */
exports.reviewSpectrum = async (req, res) => {
    try {
        const user = req.user;
        if (!['SUPER_ADMIN', 'LAB_MANAGER'].includes(user.role)) return res.status(403).json({ error: 'Only Lab Managers can review spectral data.' });
        const scan = await prisma.spectralData.findUnique({ where: { id: req.params.id } });
        if (!scan) return res.status(404).json({ error: 'Spectrum not found' });
        const changed = await prisma.$transaction(tx => spectralState.reviewScan(tx, scan, user, req.body));
        if (changed.item) broadcastToLab(user.labId, 'WORKITEM_CHANGED', { sampleId: scan.sampleId,
            workItemId: changed.item.id, status: changed.item.status, source: 'spectral_review' });
        broadcastToLab(user.labId, 'SPECTRAL_UPDATE', { sampleId: scan.sampleId, action: changed.scan.status });
        res.json({ success: true, message: req.body.action === 'UNDO' ? 'Rejection undone. Spectrum returned to Awaiting Review.'
            : `Spectrum ${changed.scan.status.toLowerCase()}.`, status: changed.scan.status });
    } catch (error) {
        const mapped = stateRules.mapStateError(error);
        res.status(mapped.statusCode || 500).json({ error: mapped.message, ...(mapped.code && { code: mapped.code }) });
    }
};

/**
 * SL-06: Download raw instrument file with byte identity and SHA-256 ETag
 */
exports.downloadRawScan = async (req, res) => {
    try {
        const { id } = req.params;
        const user = req.user;

        const scan = await prisma.spectralData.findUnique({ where: { id } });
        if (!scan) return res.status(404).json({ error: 'Spectrum not found' });

        if (!await canReadScan(user, scan)) {
            return res.status(403).json({ error: 'Access denied: spectrum outside your laboratory scope.' });
        }

        const filename = scan.filename || `scan_${scan.id}.csv`;

        if (scan.sourceFile) {
            const absolutePath = path.isAbsolute(scan.sourceFile)
                ? scan.sourceFile
                : path.join(__dirname, '..', scan.sourceFile);

            if (fs.existsSync(absolutePath)) {
                if (scan.sha256) res.setHeader('ETag', scan.sha256);
                return res.download(absolutePath, filename);
            }
        }

        // Fallback: Reconstruct from stored JSON arrays
        const wavelengths = parseJson(scan.wavelengths) || [];
        const values = parseJson(scan.values) || [];
        const lines = ['wavelength,value'];
        for (let i = 0; i < wavelengths.length; i++) {
            lines.push(`${wavelengths[i]},${values[i] !== undefined ? values[i] : ''}`);
        }
        const csvContent = lines.join('\n');
        const hash = scan.sha256 || calculateChecksum(csvContent);

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('ETag', hash);
        return res.send(csvContent);
    } catch (e) {
        console.error("Download Raw Scan Error:", e);
        res.status(500).json({ error: e.message });
    }
};

// SL-21: Instrument Control Scans & Drift Tracking (ASTM E1421)
exports.getControlDrifts = async (req, res) => {
    try {
        const user = req.user;
        const { equipmentId, days = 30 } = req.query;
        const sinceDate = new Date(Date.now() - parseInt(days) * 24 * 60 * 60 * 1000);

        let where = {
            scanType: 'CONTROL',
            status: { not: 'DELETED' },
            timestamp: { gte: sinceDate }
        };

        if (equipmentId) where.equipmentId = equipmentId;
        where = scopeGuard.buildScopedWhere(user, where, { entityType: 'Spectral', labField: 'labId' });

        const controlScans = await prisma.spectralData.findMany({
            where,
            orderBy: { timestamp: 'asc' },
            select: {
                id: true,
                equipmentId: true,
                labId: true,
                timestamp: true,
                modality: true,
                quantity: true,
                resolution: true,
                qcStatus: true,
                qcFlags: true,
                sha256: true,
                metadata: true
            }
        });

        res.json({
            success: true,
            count: controlScans.length,
            scans: controlScans
        });
    } catch (e) {
        console.error('getControlDrifts error:', e);
        res.status(500).json({ error: e.message });
    }
};

// SL-06 & SL-13: Dedicated multipart upload handler alias
exports.uploadRawFiles = exports.uploadBatch;

