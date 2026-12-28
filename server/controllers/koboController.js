/**
 * Kobo Integration Controller
 * Handles API endpoints for Kobo configuration and sync
 */
const prisma = require('../prisma');
const koboService = require('../services/koboService');
const projectPolicyService = require('../services/projectPolicyService');
const workflow = require('../workflowContract');
const crypto = require('crypto');
const profileIdentity = require('../services/profileIdentityService');
const koboProfile = require('../services/koboProfileService');
const { createSample } = require('../services/sampleStateService');

async function assertLabAccess(actor, targetLabId) {
    if (!actor) return false;
    if (['SUPER_ADMIN', 'ADMIN'].includes(actor.role)) return true;
    if (['MASTER_USER', 'COUNTRY_ADMIN'].includes(actor.role)) {
        const countries = Array.isArray(actor.countries)
            ? actor.countries
            : (typeof actor.countries === 'string' ? JSON.parse(actor.countries) : []);
        const lab = await prisma.lab.findFirst({
            where: { OR: [{ id: targetLabId }, { code: targetLabId }] }
        });
        return !!(lab && countries.includes(lab.country));
    }
    return actor.labId === targetLabId;
}


/**
 * GET /api/kobo/configs
 * Get all Kobo configurations (admin only)
 */
exports.getAllConfigs = async (req, res) => {
    try {
        const actor = req.user;
        let where = {};
        if (actor.role === 'SUPER_ADMIN') {
            where = {};
        } else if (actor.role === 'MASTER_USER') {
            const countries = Array.isArray(actor.countries)
                ? actor.countries
                : (typeof actor.countries === 'string' ? JSON.parse(actor.countries) : []);
            const labs = await prisma.lab.findMany({
                where: { country: { in: countries } },
                select: { id: true }
            });
            where = { labId: { in: labs.map(l => l.id) } };
        } else if (actor.labId) {
            where = { labId: actor.labId };
        } else {
            return res.status(403).json({ error: 'FORBIDDEN', message: 'Unauthorized to list Kobo configurations' });
        }

        const configs = await prisma.koboConfig.findMany({
            where,
            orderBy: { labId: 'asc' }
        });

        const maskedConfigs = configs.map(c => ({
            ...c,
            apiToken: c.apiToken ? '••••••••' + c.apiToken.slice(-4) : null
        }));

        res.json(maskedConfigs);
    } catch (error) {
        console.error('[KOBO] Error fetching configs:');
        res.status(500).json({ error: 'Failed to fetch Kobo configurations' });
    }
};

/**
 * GET /api/kobo/config/:labId
 * Get Kobo configuration for a specific lab
 */
exports.getConfig = async (req, res) => {
    try {
        const { labId } = req.params;
        const allowed = await assertLabAccess(req.user, labId);
        if (!allowed) {
            return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Target laboratory outside authorized scope' });
        }

        const config = await prisma.koboConfig.findFirst({
            where: { labId, isActive: true }
        });

        if (!config) {
            return res.json({ configured: false, labId });
        }

        res.json({
            ...config,
            apiToken: config.apiToken ? '••••••••' + config.apiToken.slice(-4) : null,
            configured: true
        });
    } catch (error) {
        console.error('[KOBO] Error fetching config:');
        res.status(500).json({ error: 'Failed to fetch configuration' });
    }
};

/**
 * PUT /api/kobo/config/:labId
 * Create or update Kobo configuration for a lab
 */
exports.upsertConfig = async (req, res) => {
    try {
        const { labId } = req.params;
        const allowed = await assertLabAccess(req.user, labId);
        if (!allowed) {
            return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Target laboratory outside authorized scope' });
        }
        const { koboServerUrl, formId, apiToken, labName, fieldMapping, syncIntervalMins, isActive, projectCode } = req.body;
        koboProfile.validateMapping(fieldMapping);

        if (!formId || !apiToken) {
            return res.status(400).json({ error: 'Form ID and API Token are required' });
        }

        if (!projectCode || !String(projectCode).trim()) {
            return res.status(400).json({
                error: 'PROJECT_CODE_REQUIRED',
                message: 'Explicit projectCode is required for Kobo configuration. Null-project mappings are retired.'
            });
        }

        const targetProjectCode = String(projectCode).trim();
        const linkedProject = await prisma.project.findFirst({
            where: { OR: [{ code: targetProjectCode }, { id: targetProjectCode }] },
        });
        if (!linkedProject) {
            return res.status(404).json({
                error: 'PROJECT_NOT_FOUND',
                message: `Project '${targetProjectCode}' not found.`
            });
        }
        const membership = await require('../services/projectMembershipService').resolveProjectLabs(linkedProject);
        if (!membership.isMember(labId)) {
            return res.status(403).json({error: 'PROJECT_LAB_NOT_AUTHORIZED', message: 'This laboratory is not a servicing laboratory for the selected project.'});
        }

        const existing = await prisma.koboConfig.findFirst({
            where: {
                labId,
            projectCode: linkedProject.code
            }
        });

        const data = {formId, apiToken, labName, ...(koboServerUrl !== undefined ? {koboServerUrl} : {}), ...(syncIntervalMins !== undefined ? {syncIntervalMins} : {}), ...(isActive !== undefined ? {isActive: isActive !== false} : {}), ...(fieldMapping !== undefined ? {fieldMapping: fieldMapping == null ? null : JSON.stringify(fieldMapping)} : {})};
        const config = await require('../services/koboConfigurationService').save({actor: req.user, projectId: linkedProject.id, configId: existing?.id, labId, data, expectedRevision: req.body.expectedRevision});

        res.json({
            success: true,
            message: `Kobo configuration saved for ${labId}`,
            config: { ...config, apiToken: '••••••••' + config.apiToken.slice(-4) }
        });
    } catch (error) {
        console.error('[KOBO] Error saving config:');
        const status = error instanceof profileIdentity.ProfileReferenceConflictError || error.code === 'P2025' ? 409 : (error.status || 500);
        res.status(status).json({ error: error.code === 'P2025' ? 'STALE_REVISION' : error.code || 'KOBO_CONFIG_FAILED', message: status < 500 ? error.message : 'Failed to save configuration' });
    }
};

/**
 * POST /api/kobo/test
 * Test Kobo connection with provided credentials
 */
exports.testConnection = async (req, res) => {
    try {
        const { koboServerUrl, formId, apiToken } = req.body;

        if (!formId || !apiToken) {
            return res.status(400).json({ error: 'Form ID and API Token are required' });
        }

        const result = await koboService.testConnection(
            koboServerUrl || 'https://kf.kobotoolbox.org',
            formId,
            apiToken
        );

        res.json(result);
    } catch (error) {
        console.error('[KOBO] Test connection error:');
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * GET /api/kobo/form-fields/:labId
 * Get form field structure for mapping configuration
 */
exports.getFormFields = async (req, res) => {
    try {
        const { labId } = req.params;
        const allowed = await assertLabAccess(req.user, labId);
        if (!allowed) {
            return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Target laboratory outside authorized scope' });
        }

        const config = await prisma.koboConfig.findFirst({
            where: { labId, isActive: true }
        });

        if (!config) {
            return res.status(404).json({ error: 'Kobo not configured for this lab' });
        }

        const fields = await koboService.getFormFields(
            config.koboServerUrl,
            config.formId,
            config.apiToken
        );

        res.json({ fields });
    } catch (error) {
        console.error('[KOBO] Error getting form fields:');
        res.status(500).json({ error: error.message });
    }
};

/**
 * POST /api/kobo/sync/:labId
 * Manually trigger sync for a specific lab
 */
exports.syncLab = async (req, res) => {
    try {
        const { labId } = req.params;
        const allowed = await assertLabAccess(req.user, labId);
        if (!allowed) {
            return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Target laboratory outside authorized scope' });
        }

        const lab = await prisma.lab.findFirst({
            where: { OR: [{ id: labId }, { code: labId }] }
        });
        if (!lab) {
            return res.status(404).json({ error: 'NOT_FOUND', message: 'Target laboratory does not exist' });
        }
        if (!lab.isActive) {
            return res.status(400).json({ error: 'LAB_INACTIVE', message: `Laboratory '${lab.name || labId}' is inactive. Sample intake is disallowed for inactive laboratories.` });
        }

        const configId = req.query?.configId || req.body?.configId;
        const projectCode = req.query?.projectCode || req.body?.projectCode;

        const whereClause = { labId: lab.id, isActive: true };
        if (configId) whereClause.id = configId;
        if (projectCode) whereClause.projectCode = projectCode;

        const configs = await prisma.koboConfig.findMany({
            where: whereClause
        });

        if (configs.length === 0) {
            return res.status(404).json({
                error: 'NOT_FOUND',
                message: 'No active Kobo configuration found for this laboratory matching the specified parameters'
            });
        }

        if (configs.length > 1) {
            return res.status(400).json({
                error: 'AMBIGUOUS_CONFIG_TARGET',
                message: 'Multiple active Kobo configurations exist for this laboratory. Explicit configId or projectCode is required.'
            });
        }

        const result = await syncLabSubmissions(configs[0], req.user?.username, { actor: req.user });
        if (!result.newSamples && result.skippedReasons?.length && result.skippedReasons.every(row => row.reason === 'HOLD_MARKER_INVALID')) {
            return res.status(409).json({ ...result, code: 'HOLD_MARKER_INVALID', message: 'Stored hold metadata needs repair. Skipped submissions remain retriable.' });
        }
        res.json(await publicSyncResult(result, req.user));
    } catch (error) {
        console.error('[KOBO] Sync error:');
        if (error instanceof profileIdentity.ProfileReferenceConflictError) return res.status(409).json({code: error.code, message: error.message, reason: error.reason});
        if (error.message?.includes('LAB_INACTIVE') || error.message?.includes('CONFIG_INACTIVE') || error.message?.includes('CONFIG_REVOKED')) {
            return res.status(400).json({ error: 'PRECONDITION_FAILED', message: error.message });
        }
        if (error.message?.includes('MEMBERSHIP_NOT_AUTHORIZED') || error.message?.includes('MEMBERSHIP_REVOKED')) {
            return res.status(403).json({ error: 'FORBIDDEN', message: error.message });
        }
        res.status(500).json({ error: error.message });
    }
};

/**
 * POST /api/kobo/sync-all
 * Sync all active Kobo configurations (used by scheduler)
 */
exports.syncAll = async (req, res) => {
    try {
        if (req.user && req.user.role !== 'SUPER_ADMIN') {
            return res.status(403).json({ error: 'FORBIDDEN', message: 'Global sync-all is restricted to Super Administrators' });
        }
        const configs = await prisma.koboConfig.findMany({
            where: { isActive: true }
        });

        const results = [];
        for (const config of configs) {
            try {
                const result = await syncLabSubmissions(config, req.user?.username || 'system:kobo-sync', { actor: req.user || 'system:kobo-sync' });
                results.push({ labId: config.labId, configId: config.id, projectCode: config.projectCode, ...result });
            } catch (error) {
                results.push({ labId: config.labId, configId: config.id, projectCode: config.projectCode, error: error.message });
            }
        }

        res.json({ synced: results.length, results });
    } catch (error) {
        console.error('[KOBO] Sync all error:');
        res.status(500).json({ error: error.message });
    }
};

/**
 * Strict positive source-identity verification (PR 147 / Review 919fdc6)
 * Missing source identity must never prove equality.
 */
function isSameSource(meta, currentConfig) {
    if (!meta || !currentConfig) return false;
    const metaServer = meta.sourceServerUrl || meta.koboServerUrl;
    const metaForm = meta.sourceFormId || meta.formId;
    const configServer = currentConfig.koboServerUrl;
    const configForm = currentConfig.formId;
    if (!metaServer || !metaForm || !configServer || !configForm) {
        return false;
    }
    return metaServer === configServer && metaForm === configForm;
}

/**
 * Compute deterministic evidence fingerprint over coordinates, depth, site, collection date, and attachments
 */
function computeEvidenceFingerprint(sampleData, processedAttachments, submission, existingMeta = null) {
    if (sampleData?.legacyFingerprintFacts) {
        sampleData = {...sampleData, ...sampleData.legacyFingerprintFacts,
            collected_at: sampleData.legacyFingerprintFacts.collected_at ?? existingMeta?.legacyEvidenceFacts?.collected_at ?? existingMeta?.collected_at ?? null};
    }
    const rawAttachments = Array.isArray(processedAttachments) ? processedAttachments : (
        Array.isArray(submission?._attachments) ? submission._attachments : []
    );
    const attachmentKeys = rawAttachments.map(a => {
        return a.download_url || a.filename || '';
    }).filter(Boolean).sort();

    const payload = {
        lat: sampleData?.lat != null ? Number(sampleData.lat) : null,
        lng: sampleData?.lng != null ? Number(sampleData.lng) : null,
        depth: sampleData?.depth ? String(sampleData.depth).trim() : null,
        site_id: sampleData?.site_id ? String(sampleData.site_id).trim() : null,
        collected_at: sampleData?.collected_at ? String(sampleData.collected_at).trim() : null,
        attachments: attachmentKeys
    };
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').substring(0, 16);
}

/**
 * Detect whether incoming survey evidence (coordinates, attachments, site) differs from existing recorded provenance
 */
function hasEvidenceChanged(existingMeta, existingEntry, incomingSampleData, incomingAttachments, submission) {
    if (!existingMeta) return false;
    if (existingMeta.profileFingerprint && existingMeta.profileFingerprint !== koboProfile.fingerprint(incomingSampleData)) return true;

    // 1. If existing record has a stored evidence fingerprint, strictly compare fingerprints
    if (existingMeta.evidenceFingerprint) {
        const incomingFp = computeEvidenceFingerprint(incomingSampleData, incomingAttachments, submission, existingMeta);
        return existingMeta.evidenceFingerprint !== incomingFp;
    }

    // 2. Field-by-field check for records without stored fingerprint
    // Check coordinates
    let existingLat = existingMeta.lat ?? existingMeta.latitude ?? null;
    let existingLng = existingMeta.lng ?? existingMeta.longitude ?? null;
    if (existingLat === null && existingEntry?.fieldMetadata) {
        try {
            const fm = typeof existingEntry.fieldMetadata === 'string' ? JSON.parse(existingEntry.fieldMetadata) : existingEntry.fieldMetadata;
            existingLat = fm?.latitude?.value ?? fm?.latitude ?? null;
            existingLng = fm?.longitude?.value ?? fm?.longitude ?? null;
        } catch (_) {}
    }
    if (existingLat === null && existingEntry?.latitude != null) {
        existingLat = existingEntry.latitude;
        existingLng = existingEntry.longitude;
    }
    const incomingLat = incomingSampleData?.lat != null ? Number(incomingSampleData.lat) : null;
    const incomingLng = incomingSampleData?.lng != null ? Number(incomingSampleData.lng) : null;

    if (existingLat != null && incomingLat != null && Number(existingLat) !== incomingLat) {
        return true;
    }
    if (existingLng != null && incomingLng != null && Number(existingLng) !== incomingLng) {
        return true;
    }

    // Check attachments / photos
    const existingAtts = (existingMeta.attachments || existingMeta.photos || []).map(a => a.download_url || a.filename).filter(Boolean);
    const incomingAtts = (incomingAttachments || []).map(a => a.download_url || a.filename).filter(Boolean);

    if (incomingAtts.length > 0) {
        if (existingAtts.length > 0) {
            const existingSorted = JSON.stringify([...existingAtts].sort());
            const incomingSorted = JSON.stringify([...incomingAtts].sort());
            if (existingSorted !== incomingSorted) {
                return true;
            }
        } else {
            return true;
        }
    }

    // Check site_id
    if (existingMeta.site_id && incomingSampleData?.site_id && String(existingMeta.site_id).trim() !== String(incomingSampleData.site_id).trim()) {
        return true;
    }

    // Check collected_at
    if (existingMeta.collected_at && incomingSampleData?.collected_at && String(existingMeta.collected_at).trim() !== String(incomingSampleData.collected_at).trim()) {
        return true;
    }

    return false;
}

/**
 * Detect whether an incoming occurrence's evidence fingerprint has already been recorded in revisions or conflicting submissions (da8b561 review)
 */
function isOccurrenceEvidenceRecorded(meta, currentConfig, submission, sampleData, incomingFp) {
    if (!meta || !incomingFp) return false;
    const occurrenceKey = `${currentConfig?.koboServerUrl || ''}:${currentConfig?.formId || ''}:${submission?._id}:${sampleData?.depth || 'D1'}`;

    // 1. Check in meta.revisions
    if (Array.isArray(meta.revisions)) {
        for (const rev of meta.revisions) {
            const matchesKey = rev.occurrenceKey ? rev.occurrenceKey === occurrenceKey : (
                String(rev.kobo_id) === String(submission?._id) &&
                String(rev.depth || '') === String(sampleData?.depth || '') &&
                (!rev.sourceServerUrl || rev.sourceServerUrl === currentConfig?.koboServerUrl) &&
                (!rev.sourceFormId || rev.sourceFormId === currentConfig?.formId)
            );
            if (matchesKey && rev.evidenceFingerprint && rev.evidenceFingerprint === incomingFp && (rev.profileFingerprint ? rev.profileFingerprint === koboProfile.fingerprint(sampleData) : !meta.profileFingerprint)) {
                return true;
            }
        }
    }

    // 2. Check in meta.conflictingSubmissions
    if (Array.isArray(meta.conflictingSubmissions)) {
        for (const conf of meta.conflictingSubmissions) {
            const matchesKey = conf.occurrenceKey ? conf.occurrenceKey === occurrenceKey : (
                String(conf.kobo_id) === String(submission?._id) &&
                String(conf.depth || '') === String(sampleData?.depth || '') &&
                (!conf.sourceServerUrl || conf.sourceServerUrl === currentConfig?.koboServerUrl) &&
                (!conf.sourceFormId || conf.sourceFormId === currentConfig?.formId)
            );
            if (matchesKey && conf.evidenceFingerprint && conf.evidenceFingerprint === incomingFp && (conf.profileFingerprint ? conf.profileFingerprint === koboProfile.fingerprint(sampleData) : !meta.profileFingerprint)) {
                return true;
            }
        }
    }

    return false;
}

/**
 * Internal: Sync submissions for a specific lab config
 */
async function syncLabSubmissions(config, performedBy, options = {}) {
    console.log(`[KOBO] Starting sync for ${config.labId}...`);

    // 1. Pre-fetch verification of active configuration
    const currentConfig = await prisma.koboConfig.findUnique({
        where: { id: config.id }
    });
    if (!currentConfig || !currentConfig.isActive) {
        throw new Error(`CONFIG_INACTIVE: Kobo configuration '${config.id}' is inactive or has been revoked.`);
    }

    // 2. Pre-fetch verification of active laboratory
    const lab = await prisma.lab.findFirst({
        where: { OR: [{ id: currentConfig.labId }, { code: currentConfig.labId }] },
        include: { projectLabs: { include: { project: true } } }
    });
    if (!lab) {
        throw new Error(`LAB_NOT_FOUND: Laboratory '${currentConfig.labId}' not found.`);
    }
    if (!lab.isActive) {
        throw new Error(`LAB_INACTIVE: Laboratory '${lab.name || currentConfig.labId}' is inactive. Intake disallowed.`);
    }

    const labInfo = {
        iso: lab.code?.split('-')[0] || lab.country || 'GEN',
        name: lab.name || currentConfig.labName || 'Unknown'
    };

    // PM-15 / A17: First-project fallback is disallowed. Explicit config.projectCode is required.
    if (!currentConfig.projectCode) {
        throw new Error(`[KOBO] Configuration '${currentConfig.id || currentConfig.formId}' for laboratory '${currentConfig.labId}' lacks an explicit project mapping (projectCode). First-project fallback is disallowed.`);
    }
    const projectCode = currentConfig.projectCode;

    // 3. Pre-fetch verification of project existence and admissions status
    const project = await prisma.project.findUnique({ where: { code: projectCode } });
    if (!project) {
        throw new Error(`[KOBO] Configured project '${projectCode}' does not exist in the database.`);
    }

    // 4. Pre-fetch verification of servicing laboratory authorization
    const projectMembershipService = require('../services/projectMembershipService');
    const { allMemberLabIds } = await projectMembershipService.resolveProjectLabs(project);
    if (!allMemberLabIds.includes(currentConfig.labId)) {
        throw new Error(`MEMBERSHIP_NOT_AUTHORIZED: Laboratory '${currentConfig.labId}' is not an authorized servicing laboratory for project '${projectCode}'.`);
    }

    // Admissions policy check: skip intake if admissions are paused, closed, or project inactive
    const preAdmission = projectPolicyService.canAdmitSample({
        project,
        channel: 'KOBO',
        labId: currentConfig.labId
    });
    if (!preAdmission.allowed) {
        console.warn(`[KOBO] Admission blocked for project '${projectCode}': ${preAdmission.reason}`);
        return {
            newSamples: 0,
            skipped: 0,
            message: preAdmission.reason,
            lastSubmissionId: currentConfig.lastSubmissionId
        };
    }

    // Fetch submissions from Kobo (or use verified snapshot override)
    let submissions = options.submissionsOverride || await koboService.fetchSubmissions(
        currentConfig.koboServerUrl,
        currentConfig.formId,
        currentConfig.apiToken,
        currentConfig.lastSubmissionId
    );

    // If maxSubmissionId is specified via options or config, bound the ingestion
    const maxSubId = options.maxSubmissionId || currentConfig.maxSubmissionId;
    if (maxSubId && Array.isArray(submissions)) {
        submissions = submissions.filter(s => Number(s._id) <= Number(maxSubId));
    }

    // Kobo "Validation" column: only "-" and "Approved" submissions go into the Expected list.
    // Held ones are remembered and imported by a later sync once approved; Expected samples whose
    // submission becomes "On hold" / "Not approved" are withheld (see koboValidationSync).
    const koboValidation = require('../services/koboValidationSync');
    const originalCursor = Number(currentConfig.lastSubmissionId || 0);
    const validationActor = (options.actor || performedBy)?.username || (typeof performedBy === 'string' ? performedBy : undefined);
    let recoveredIds = [];
    let maxExcludedId = 0;
    let validationSummary;
    if (Array.isArray(submissions)) {
        const prepared = await koboValidation.prepareBatch(prisma, koboService, currentConfig, submissions, { actor: validationActor });
        submissions = prepared.submissions;
        recoveredIds = prepared.recoveredIds;
        maxExcludedId = prepared.maxExcludedId || 0;
        const v = prepared.summary;
        validationSummary = (v.onHold || v.notApproved || v.notSampled || v.recovered || v.withheld || v.released || v.edited || v.editedReview) ? v : undefined;
    }

    if (!submissions || submissions.length === 0) {
        if (validationSummary) {
            // Every new submission was left out and remembered: the cursor moves past them.
            const cursor = maxExcludedId > originalCursor ? String(maxExcludedId) : currentConfig.lastSubmissionId;
            await prisma.koboConfig.update({ where: { id: currentConfig.id }, data: { lastSyncAt: new Date(), ...(cursor !== currentConfig.lastSubmissionId && { lastSubmissionId: cursor }) } });
            require('../services/fieldRecordCheckService').markNeedsCheckStale();
            return { newSamples: 0, skipped: 0, message: 'No new submissions', fetched: 0, lastSubmissionId: cursor, excludedByValidation: validationSummary };
        }
        await prisma.koboConfig.update({
            where: { id: currentConfig.id },
            data: { lastSyncAt: new Date() }
        });
        return { newSamples: 0, skipped: 0, message: 'No new submissions', lastSubmissionId: currentConfig.lastSubmissionId };
    }

    // Parse field mapping
    const fieldMapping = currentConfig.fieldMapping ? JSON.parse(currentConfig.fieldMapping) : null;

    // Get existing sample records to avoid duplicates and map accurately.
    // The duplicate index holds identity and scope only. metadata/fieldMetadata
    // are read per matched specimen (hydrateExistingEntry): loading them for
    // every Sample exhausted the production heap on each sync.
    const existingSamples = await prisma.sample.findMany({
        select: {
            id: true,
            originalId: true,
            assignedLab: true,
            projectCode: true,
            status: true,
            rejectionReason: true
        }
    });
    const existingSamplesByNormId = new Map();
    for (const s of existingSamples) {
        const norm = s.originalId?.trim().toUpperCase();
        if (!norm) continue;
        if (existingSamplesByNormId.has(norm)) {
            const current = existingSamplesByNormId.get(norm);
            if (!current.ambiguous) {
                existingSamplesByNormId.set(norm, {
                    ambiguous: true,
                    samples: [current, s]
                });
            } else {
                current.samples.push(s);
            }
        } else {
            existingSamplesByNormId.set(norm, s);
        }
    }

    // Reads the matched specimen's stored metadata once, unchanged, so every
    // provenance and hold check sees the same columns it did before.
    async function hydrateExistingEntry(entry) {
        if (Object.hasOwn(entry, 'metadata')) return;
        // Coordinates are read here too: on a table where they sit after the large JSON columns,
        // reading them for every sample in the index above meant reading the whole table each sync.
        const stored = await prisma.sample.findUnique({ where: { id: entry.id }, select: { metadata: true, fieldMetadata: true, latitude: true, longitude: true } });
        if (!stored) throw new Error(`EXISTING_SAMPLE_NOT_FOUND: Specimen '${entry.originalId}' not found while reading stored metadata`);
        entry.metadata = stored.metadata;
        entry.fieldMetadata = stored.fieldMetadata;
        entry.latitude = stored.latitude;
        entry.longitude = stored.longitude;
    }

    let newCount = 0;
    let notInKoboLinked = 0;
    let skippedCount = 0;
    const skippedReasons = [];
    const collisionOwners = new Map();
    const unrecognized = [];
    let unrecognizedFieldNames = null;
    let lastCommittedSubmissionId = currentConfig.lastSubmissionId;
    let hasRetriableSkip = false;
    // A malformed hold is isolated to its submission. Later submissions may
    // commit, but keep the cursor before the gap so repair can be retried.
    let hasHoldRepairSkip = false;

    // Helper for commit-time verification gates inside transactions (Finding 1)
    async function verifyCommitGates(tx) {
        const commitLab = await tx.lab.findFirst({
            where: { OR: [{ id: currentConfig.labId }, { code: currentConfig.labId }] }
        });
        if (!commitLab || !commitLab.isActive) {
            throw new Error(`LAB_INACTIVE: Laboratory '${currentConfig.labId}' is inactive`);
        }

        const commitConfig = await tx.koboConfig.findUnique({
            where: { id: currentConfig.id }
        });
        if (
            !commitConfig ||
            !commitConfig.isActive ||
            commitConfig.projectCode !== projectCode ||
            commitConfig.labId !== currentConfig.labId ||
            commitConfig.formId !== currentConfig.formId ||
            commitConfig.koboServerUrl !== currentConfig.koboServerUrl ||
            commitConfig.fieldMapping !== currentConfig.fieldMapping ||
            commitConfig.apiToken !== currentConfig.apiToken
        ) {
            throw new Error(`CONFIG_REVOKED: Kobo configuration '${currentConfig.id}' is inactive, remapped, or modified`);
        }

        const currentProject = await tx.project.findUnique({
            where: { code: projectCode },
            include: { projectLabs: true }
        });
        if (!currentProject) {
            throw new Error(`PROJECT_NOT_FOUND: Project '${projectCode}' does not exist`);
        }
        const admission = projectPolicyService.canAdmitSample({
            project: currentProject,
            channel: 'KOBO',
            labId: currentConfig.labId
        });
        if (!admission.allowed) {
            throw new Error(`ADMISSION_POLICY_BLOCKED: Project '${projectCode}' admissions are ${currentProject?.status || 'BLOCKED'}: ${admission.reason}`);
        }
        const currentMembers = [currentProject.labId, ...(currentProject.projectLabs || []).map(pl => pl.labId)].filter(Boolean);
        if (!currentMembers.includes(currentConfig.labId)) {
            throw new Error(`MEMBERSHIP_REVOKED: Laboratory '${currentConfig.labId}' is not an authorized servicing laboratory for project '${projectCode}'`);
        }

        return { commitLab, commitConfig, currentProject };
    }

    // #580 step 3: field records already resolved in the LIMS (ID corrected, duplicate,
    // cancelled) keep that resolution; a repeated sync of the same submission adds nothing.
    const resolvedFieldRecords = await require('../services/fieldRecordResolutionService').resolvedOccurrenceKeys(prisma);
    // Audit 7517922774: a record still held hidden on a sample (same ID twice in a submission, or a
    // conflicting submission) is already known. A re-read must not create a second copy of it as a
    // new sample once the ID it clashed with is corrected; reception resolves it from the check view.
    const heldHiddenFieldRecords = await require('../services/fieldRecordResolutionService').hiddenOccurrenceKeys(prisma, projectCode);

    submissionsLoop: for (const submission of submissions) {
        // Transform submission to samples (could be 1 or 2 per submission)
        const rawSamples = koboService.transformSubmission(submission, fieldMapping, currentConfig.labId);
        const samples = Array.isArray(rawSamples) ? rawSamples : (rawSamples ? [rawSamples] : []);

        // A submission with no recognisable site ID or barcode produces no samples.
        // Report it instead of silently moving the cursor past it, so the form can
        // be fixed (field names or mapping) and the same submissions read again.
        const mappedSitePath = fieldMapping?.profileReference?.sitePath;
        const hasIdentity = (mappedSitePath && koboProfile.exactValue(submission, mappedSitePath) != null) ||
            koboService.findValue(submission, ['site_id', 'codigo_sitio', 'barcode_d1', 'codigo_barras_p1', 'barcode_d1_scan', 'barcode_d2', 'codigo_barras_p2', 'barcode_d2_scan']) !== undefined;
        // A submission that has a site but no sample (for example sampling did not
        // succeed) is a normal empty record and keeps the old behaviour below.
        if (samples.length === 0 && !hasIdentity) {
            unrecognized.push(submission._id);
            if (!unrecognizedFieldNames) {
                unrecognizedFieldNames = Object.keys(submission || {}).filter(key => !key.startsWith('_')).slice(0, 40);
            }
            continue submissionsLoop;
        }

        const candidateSamples = [];
        const seenInSub = new Map();
        const intraSubDuplicates = [];
        const crossSubDuplicates = [];
        const foreignCollisions = [];
        const notInKoboLinks = [];   // received "Not in Kobo" samples this record now documents

        // Rich processed attachments preserving complete download URLs, questions, photo categories, and linkages (Finding 4)
        const processedAttachments = (submission._attachments || []).map(a => ({
            filename: a.filename?.split('/').pop() || a.filename,
            category: categorizePhoto(a.question_xpath),
            categoryLabel: photoLabel(categorizePhoto(a.question_xpath)),
            question: a.question_xpath,
            download_url: a.download_url,
            download_small: a.download_small_url,
            download_medium: a.download_medium_url,
            download_large: a.download_large_url,
            mimetype: a.mimetype
        }));

        for (const sampleData of samples) {
            const normalizedId = sampleData.original_id?.trim().toUpperCase();

            if (!normalizedId) {
                skippedCount++;
                continue;
            }

            if (resolvedFieldRecords.has(`${currentConfig.koboServerUrl || ''}:${currentConfig.formId || ''}:${submission._id}:${sampleData.depth || 'D1'}`)) {
                skippedCount++;
                continue;
            }

            // 1. Detect intra-submission duplicate barcode (e.g. surveyor entered same barcode for D1 and D2)
            if (seenInSub.has(normalizedId)) {
                skippedCount++;
                intraSubDuplicates.push({
                    primarySample: seenInSub.get(normalizedId),
                    duplicateSample: sampleData
                });
                continue;
            }

            // 2. Detect collision with existing specimens in database or prior committed batches
            if (existingSamplesByNormId.has(normalizedId)) {
                const existingEntry = existingSamplesByNormId.get(normalizedId);

                // If multiple existing samples in DB normalize to this key, ambiguous DB match (Finding 3)
                if (existingEntry.ambiguous) {
                    skippedCount++;
                    foreignCollisions.push({
                        sampleData,
                        existingEntry: { assignedLab: 'AMBIGUOUS', projectCode: 'AMBIGUOUS' },
                        reason: `AMBIGUOUS_DB_MATCH: Multiple existing specimens in database normalize to '${normalizedId}'; mutation disallowed`
                    });
                    continue;
                }

                // Positive agreement requirement: both assignedLab and projectCode must be non-null and match (Finding 1 & 3)
                const hasPositiveAgreement = Boolean(
                    existingEntry.assignedLab &&
                    existingEntry.projectCode &&
                    existingEntry.assignedLab === currentConfig.labId &&
                    existingEntry.projectCode === projectCode
                );

                if (!hasPositiveAgreement) {
                    // Foreign lab, foreign project, or unknown/unassigned ownership: mutation strictly disallowed (Finding 1 & 3)
                    skippedCount++;
                    foreignCollisions.push({
                        sampleData,
                        existingEntry,
                        reason: `FOREIGN_SCOPE_COLLISION: Specimen ID '${sampleData.original_id}' has unassigned or foreign scope (lab '${existingEntry.assignedLab}', project '${existingEntry.projectCode}'); required lab '${currentConfig.labId}', project '${projectCode}'; foreign mutation disallowed`
                    });
                    continue;
                }

                // Historical sample check: if existing sample is already past EXPECTED, mutation disallowed (Finding 3)
                if (existingEntry.status && existingEntry.status !== workflow.SAMPLE_STATES.EXPECTED) {
                    // A sample received as "Not in Kobo" whose record has now reached Kobo: link the record
                    // to it and close the flag, instead of a collision that would stop the cursor here.
                    await hydrateExistingEntry(existingEntry);
                    if (require('../services/notInKoboService').isOpen(existingEntry.metadata)) {
                        skippedCount++;
                        notInKoboLinks.push({ sampleData, existingEntry });
                        continue;
                    }
                    skippedCount++;
                    foreignCollisions.push({
                        sampleData,
                        existingEntry,
                        reason: `HISTORICAL_SAMPLE_COLLISION: Specimen ID '${sampleData.original_id}' is in status '${existingEntry.status}'; historical record mutation disallowed`
                    });
                    continue;
                }

                // Parse existing metadata to check for primary occurrence replay (Finding 1)
                await hydrateExistingEntry(existingEntry);
                if (require('../services/sampleHoldService').legacyHoldState(existingEntry).invalid) {
                    skippedCount += samples.length;
                    for (const specimen of samples) skippedReasons.push({ originalId: specimen.original_id, reason: 'HOLD_MARKER_INVALID' });
                    hasHoldRepairSkip = true;
                    continue submissionsLoop;
                }
                const meta = require('../services/intakeProfileService').parseFieldMetadata(existingEntry.metadata);
                require('../services/intakeProfileService').parseFieldMetadata(existingEntry.fieldMetadata);

                // Check if this incoming occurrence is from the SAME source server and form (Finding 1)
                const isSameServerAndForm = isSameSource(meta, currentConfig);
                const isPrimarySubmission = isSameServerAndForm && String(meta.kobo_id) === String(submission._id);

                if (isPrimarySubmission) {
                    let existingDepth = meta.depth;
                    if (!existingDepth && existingEntry.fieldMetadata) {
                        try {
                            const fm = typeof existingEntry.fieldMetadata === 'string' ? JSON.parse(existingEntry.fieldMetadata) : existingEntry.fieldMetadata;
                            existingDepth = fm?.depth?.value || fm?.depth || null;
                        } catch (_) {}
                    }
                    // Check if this occurrence matches the primary depth or one of intraSubDuplicates
                    const isPrimaryDepth = (!existingDepth && !sampleData.depth) ||
                                          (existingDepth && String(existingDepth) === String(sampleData.depth || '')) ||
                                          (!existingDepth && String(sampleData.depth || '') === 'D1') ||
                                          (Array.isArray(meta.intraSubDuplicates) && meta.intraSubDuplicates.some(d => String(d.depth || '') === String(sampleData.depth || '')));

                    if (isPrimaryDepth) {
                        const incomingFp = computeEvidenceFingerprint(sampleData, processedAttachments, submission);
                        const evidenceChanged = hasEvidenceChanged(meta, existingEntry, sampleData, processedAttachments, submission);
                        if (!evidenceChanged) {
                            // Unchanged primary replay: completely idempotent! Zero metadata/audit/hold changes (Finding 1)
                            skippedCount++;
                            continue;
                        }
                        if (isOccurrenceEvidenceRecorded(meta, currentConfig, submission, sampleData, incomingFp)) {
                            // Revised primary replay with identical revised evidence: idempotent! Zero metadata/audit/hold changes (da8b561 review)
                            skippedCount++;
                            continue;
                        }
                        // Primary occurrence revised with changed evidence! Record revision & apply hold (Finding 2)
                        skippedCount++;
                        crossSubDuplicates.push({ sampleData, existingEntry, isPrimaryRevision: true });
                        continue;
                    }
                }

                // Same lab & project, EXPECTED status: cross-submission duplicate
                skippedCount++;
                crossSubDuplicates.push({ sampleData, existingEntry });
                continue;
            }

            if (heldHiddenFieldRecords.has(`${currentConfig.koboServerUrl || ''}:${currentConfig.formId || ''}:${submission._id}:${sampleData.depth || 'D1'}`)) {
                skippedCount++;
                skippedReasons.push({ originalId: sampleData.original_id, reason: 'FIELD_RECORD_HELD_FOR_CHECK' });
                continue;
            }

            seenInSub.set(normalizedId, sampleData);
            candidateSamples.push(sampleData);
        }

        // Attach intra-submission duplicate occurrences to primary candidate sample and place on durable hold (Finding 4)
        for (const dup of intraSubDuplicates) {
            if (!dup.primarySample.intraSubDuplicates) {
                dup.primarySample.intraSubDuplicates = [];
            }
            dup.primarySample.intraSubDuplicates.push({
                sourceServerUrl: currentConfig.koboServerUrl,
                sourceFormId: currentConfig.formId,
                depth: dup.duplicateSample.depth,
                site_id: dup.duplicateSample.site_id,
                lat: dup.duplicateSample.lat,
                lng: dup.duplicateSample.lng,
                collected_at: dup.duplicateSample.collected_at,
                depthEvidence: dup.duplicateSample.depthEvidence || undefined,
                kobo_submission_id: submission._id,
                kobo_uuid: submission._uuid,
                attachments: processedAttachments,
                reason: 'INTRA_SUBMISSION_DUPLICATE_BARCODE'
            });
            dup.primarySample.hasProvenanceHold = true;
            dup.primarySample.provenanceHoldReason = 'INTRA_SUBMISSION_DUPLICATE_DEPTH: Field surveyor assigned identical barcode to D1 and D2';
        }

        // If foreign collisions were detected, halt cursor progression so foreign collisions are not skipped without resolution
        if (foreignCollisions.length > 0) {
            for (const fc of foreignCollisions) {
                if (fc.reason?.startsWith('FOREIGN_SCOPE_COLLISION:')) {
                    const { assignedLab: labId, projectCode } = fc.existingEntry;
                    const key = JSON.stringify([projectCode, labId]);
                    if (!collisionOwners.has(key)) collisionOwners.set(key, { projectCode, labId, count: 0, examples: [] });
                    const owner = collisionOwners.get(key);
                    owner.count++;
                    const id = fc.sampleData.original_id;
                    if (id && owner.examples.length < 3 && !owner.examples.includes(id)) owner.examples.push(id);
                }
                skippedReasons.push({
                    originalId: fc.sampleData.original_id,
                    reason: fc.reason || `FOREIGN_SCOPE_COLLISION: Specimen ID '${fc.sampleData.original_id}' belongs to lab '${fc.existingEntry.assignedLab}', project '${fc.existingEntry.projectCode}'; foreign mutation disallowed`
                });
            }
            hasRetriableSkip = true;
        }

        // Received "Not in Kobo" samples documented by this record: field data from Kobo, flag closed.
        if (notInKoboLinks.length > 0) {
            const keptReleased = [];
            try {
                await prisma.$transaction(async (tx) => {
                    await verifyCommitGates(tx);
                    for (const { sampleData, existingEntry } of notInKoboLinks) {
                        const linked = await require('../services/notInKoboService').linkFromKoboSync(tx, {
                            sampleId: existingEntry.id, projectCode, actor: 'system:kobo-sync',
                            koboMeta: {
                                kobo_id: submission._id, kobo_uuid: submission._uuid,
                                sourceServerUrl: currentConfig.koboServerUrl, sourceFormId: currentConfig.formId,
                                depth: sampleData.depth, lat: sampleData.lat, lng: sampleData.lng, collected_at: sampleData.collected_at,
                                site_id: sampleData.site_id, submission_time: submission._submission_time,
                                surveyor: koboService.findValue(submission, ['surveyor_name', 'username']),
                                province: koboService.findValue(submission, ['selected_province', 'provincia']),
                                attachments: processedAttachments, depthEvidence: sampleData.depthEvidence || undefined
                            }
                        });
                        if (linked === 'LINKED') notInKoboLinked++;
                        else if (linked === 'KEPT_RELEASED') keptReleased.push(sampleData.original_id);
                    }
                });
                // Not retriable: the cursor moves on; the record is noted on the sample's flag.
                for (const originalId of keptReleased) skippedReasons.push({ originalId, reason: 'NOT_IN_KOBO_SAMPLE_RELEASED' });
            } catch (linkErr) {
                console.error('[KOBO] Could not link a Not-in-Kobo sample:', linkErr.message);
                for (const { sampleData } of notInKoboLinks) skippedReasons.push({ originalId: sampleData.original_id, reason: 'NOT_IN_KOBO_LINK_FAILED: ' + linkErr.message });
                hasRetriableSkip = true;
            }
        }

        // Helper to record cross-submission duplicate conflicting provenance inside a transaction
        async function recordCrossSubDuplicates(tx) {
            for (const { sampleData, existingEntry } of crossSubDuplicates) {
                // Find existing sample using preserved casing from existingEntry (Finding 2)
                const existingSample = await tx.sample.findFirst({
                    where: { originalId: existingEntry.originalId }
                });
                if (!existingSample) {
                    throw new Error(`EXISTING_SAMPLE_NOT_FOUND: Specimen '${existingEntry.originalId}' not found during duplicate provenance preservation`);
                }

                // Positive agreement re-verification inside transaction (Finding 1 & 3)
                const hasPositiveAgreement = Boolean(
                    existingSample.assignedLab &&
                    existingSample.projectCode &&
                    existingSample.assignedLab === currentConfig.labId &&
                    existingSample.projectCode === projectCode
                );

                if (!hasPositiveAgreement) {
                    throw new Error(`FOREIGN_SCOPE_COLLISION: Specimen '${existingSample.originalId}' has lab '${existingSample.assignedLab}', project '${existingSample.projectCode}'; required lab '${currentConfig.labId}', project '${projectCode}'; mutation disallowed`);
                }

                // Historical sample check inside transaction (Finding 3)
                if (existingSample.status && existingSample.status !== workflow.SAMPLE_STATES.EXPECTED) {
                    throw new Error(`HISTORICAL_SAMPLE_COLLISION: Specimen '${existingSample.originalId}' is in status '${existingSample.status}'; historical record mutation disallowed`);
                }

                let meta = {};
                try {
                    meta = JSON.parse(existingSample.metadata || '{}');
                } catch (e) {
                    meta = { _rawMetadataBackup: existingSample.metadata };
                }

                // Check again if this is the primary occurrence (Finding 1)
                const isSameServerAndForm = isSameSource(meta, currentConfig);
                const isPrimarySubmission = isSameServerAndForm && String(meta.kobo_id) === String(submission._id);

                if (isPrimarySubmission) {
                    const isPrimaryDepth = String(meta.depth || '') === String(sampleData.depth || '') ||
                                          (Array.isArray(meta.intraSubDuplicates) && meta.intraSubDuplicates.some(d => String(d.depth || '') === String(sampleData.depth || '')));
                    if (isPrimaryDepth) {
                        const incomingFp = computeEvidenceFingerprint(sampleData, processedAttachments, submission);
                        const evidenceChanged = hasEvidenceChanged(meta, existingSample, sampleData, processedAttachments, submission);
                        if (!evidenceChanged) {
                            // Unchanged primary replay - do not treat as conflict
                            continue;
                        }
                        if (isOccurrenceEvidenceRecorded(meta, currentConfig, submission, sampleData, incomingFp)) {
                            // Already recorded this exact revised evidence - skip idempotently (da8b561 review)
                            continue;
                        }

                        // Primary occurrence revised with changed evidence! Record revision append-only & apply hold (Finding 2)
                        if (!Array.isArray(meta.revisions)) {
                            meta.revisions = [];
                        }
                        const occurrenceKey = `${currentConfig.koboServerUrl || ''}:${currentConfig.formId || ''}:${submission._id}:${sampleData.depth || 'D1'}`;
                        const revisionRecord = {
                            profileEvidence: sampleData.profileEvidence,
                            profileFingerprint: koboProfile.fingerprint(sampleData),
                            occurrenceKey,
                            evidenceFingerprint: incomingFp,
                            sourceServerUrl: currentConfig.koboServerUrl,
                            sourceFormId: currentConfig.formId,
                            kobo_id: submission._id,
                            kobo_uuid: submission._uuid,
                            submission_time: submission._submission_time,
                            surveyor: koboService.findValue(submission, ['surveyor_name', 'username']),
                            site_id: sampleData.site_id,
                            depth: sampleData.depth,
                            lat: sampleData.lat,
                            lng: sampleData.lng,
                            collected_at: sampleData.collected_at,
                            attachments: processedAttachments,
                            reason: 'PRIMARY_OCCURRENCE_REVISED_EVIDENCE',
                            recordedAt: new Date().toISOString()
                        };
                        meta.revisions.push(revisionRecord);

                        if (!Array.isArray(meta.conflictingSubmissions)) {
                            meta.conflictingSubmissions = [];
                        }
                        meta.conflictingSubmissions.push(revisionRecord);

                        const holdMarker = {
                            status: 'AMBIGUOUS_PROVENANCE_HOLD',
                            reason: 'REVISED_FIELD_EVIDENCE: Primary occurrence re-submitted with conflicting survey coordinates or attachments',
                            primaryOccurrence: {
                                kobo_id: meta.kobo_id,
                                kobo_uuid: meta.kobo_uuid,
                                submission_time: meta.submission_time,
                                surveyor: meta.surveyor,
                                site_id: meta.site_id,
                                evidenceFingerprint: meta.evidenceFingerprint
                            },
                            revisionCount: meta.revisions.length,
                            conflictingCount: meta.conflictingSubmissions.length,
                            updatedAt: new Date().toISOString()
                        };

                        const updateData = {
                            metadata: JSON.stringify(meta)
                        };
                        if (existingSample.status === workflow.SAMPLE_STATES.EXPECTED && !existingSample.rejectionReason) {
                            updateData.rejectionReason = 'PROVENANCE_HOLD: Conflicting field submissions claimed this barcode';
                        }

                        await tx.sample.update({
                            where: { id: existingSample.id },
                            data: updateData
                        });

                        await require('../services/sampleHoldService').raiseKoboHold(tx, {
                            sampleId: existingSample.id, marker: holdMarker, actor: 'system:kobo-sync'
                        });

                        await tx.auditLog.create({
                            data: {
                                id: crypto.randomUUID(),
                                entity: 'SAMPLE',
                                entityId: existingSample.id,
                                action: 'KOBO_CONFLICTING_PROVENANCE',
                                performedBy: performedBy,
                                timestamp: new Date()
                            }
                        });
                        continue;
                    }
                }

                // Match occurrence key strictly by source server, source form, submission ID, and depth (Finding 2 & 3)
                const sourceServerUrl = currentConfig.koboServerUrl;
                const sourceFormId = currentConfig.formId;
                const occurrenceKey = `${sourceServerUrl || ''}:${sourceFormId || ''}:${submission._id}:${sampleData.depth || 'D1'}`;

                const conflicting = Array.isArray(meta.conflictingSubmissions) ? meta.conflictingSubmissions : [];
                const existingConflict = conflicting.find(c => (
                    c.occurrenceKey ? c.occurrenceKey === occurrenceKey : (
                        String(c.sourceServerUrl || '') === String(sourceServerUrl || '') &&
                        String(c.sourceFormId || '') === String(sourceFormId || '') &&
                        String(c.kobo_id) === String(submission._id) &&
                        String(c.depth || '') === String(sampleData.depth || '')
                    )
                ));

                if (existingConflict) {
                    const conflictEvidenceChanged = hasEvidenceChanged(existingConflict, {}, sampleData, processedAttachments, submission);
                    if (!conflictEvidenceChanged) {
                        // Idempotent repeat: already recorded with identical evidence, skip (Finding 3)
                        continue;
                    }

                    // Append revision to existing conflicting occurrence
                    if (!Array.isArray(existingConflict.revisions)) {
                        existingConflict.revisions = [];
                    }
                    existingConflict.revisions.push({
                        evidenceFingerprint: existingConflict.evidenceFingerprint,
                        profileFingerprint: existingConflict.profileFingerprint,
                        profileEvidence: existingConflict.profileEvidence,
                        lat: existingConflict.lat,
                        lng: existingConflict.lng,
                        collected_at: existingConflict.collected_at,
                        attachments: existingConflict.attachments,
                        recordedAt: existingConflict.recordedAt || existingConflict.recorded_at
                    });
                    existingConflict.evidenceFingerprint = computeEvidenceFingerprint(sampleData, processedAttachments, submission);
                    existingConflict.profileFingerprint = koboProfile.fingerprint(sampleData);
                    existingConflict.profileEvidence = sampleData.profileEvidence;
                    existingConflict.lat = sampleData.lat;
                    existingConflict.lng = sampleData.lng;
                    existingConflict.collected_at = sampleData.collected_at;
                    existingConflict.attachments = processedAttachments;
                    existingConflict.recordedAt = new Date().toISOString();
                } else {
                    conflicting.push({
                        profileEvidence: sampleData.profileEvidence,
                        profileFingerprint: koboProfile.fingerprint(sampleData),
                        occurrenceKey,
                        evidenceFingerprint: computeEvidenceFingerprint(sampleData, processedAttachments, submission),
                        sourceServerUrl,
                        sourceFormId,
                        kobo_id: submission._id,
                        kobo_uuid: submission._uuid,
                        submission_time: submission._submission_time,
                        surveyor: koboService.findValue(submission, ['surveyor_name', 'username']),
                        site_id: sampleData.site_id,
                        depth: sampleData.depth,
                        lat: sampleData.lat,
                        lng: sampleData.lng,
                        collected_at: sampleData.collected_at,
                        depthEvidence: sampleData.depthEvidence || undefined,
                        attachments: processedAttachments,
                        recordedAt: new Date().toISOString()
                    });
                }

                meta.conflictingSubmissions = conflicting;

                // Surface durable review/hold disposition (Finding 4)
                const holdMarker = {
                    status: 'AMBIGUOUS_PROVENANCE_HOLD',
                    reason: 'CONFLICTING_FIELD_SUBMISSIONS: Multiple field submissions claimed this barcode with conflicting survey evidence',
                    primaryOccurrence: {
                        kobo_id: meta.kobo_id,
                        kobo_uuid: meta.kobo_uuid,
                        submission_time: meta.submission_time,
                        surveyor: meta.surveyor,
                        site_id: meta.site_id
                    },
                    conflictingCount: conflicting.length,
                    updatedAt: new Date().toISOString()
                };

                // IMPORTANT (Finding 3): Never overwrite existing rejectionReason on historical or pre-rejected records
                const updateData = {
                    metadata: JSON.stringify(meta)
                };
                if (existingSample.status === workflow.SAMPLE_STATES.EXPECTED && !existingSample.rejectionReason) {
                    updateData.rejectionReason = 'PROVENANCE_HOLD: Conflicting field submissions claimed this barcode';
                }

                await tx.sample.update({
                    where: { id: existingSample.id },
                    data: updateData
                });

                await require('../services/sampleHoldService').raiseKoboHold(tx, {
                    sampleId: existingSample.id, marker: holdMarker, actor: 'system:kobo-sync'
                });

                await tx.auditLog.create({
                    data: {
                        id: crypto.randomUUID(),
                        entity: 'SAMPLE',
                        entityId: existingSample.id,
                        action: 'KOBO_CONFLICTING_PROVENANCE',
                        performedBy: performedBy,
                        timestamp: new Date()
                    }
                });
            }
        }

        // If all candidate samples were duplicates
        if (candidateSamples.length === 0) {
            if (crossSubDuplicates.length > 0 && !hasRetriableSkip) {
                try {
                    await prisma.$transaction(async (tx) => {
                        await verifyCommitGates(tx);
                        await recordCrossSubDuplicates(tx);
                    });
                } catch (dupAuditErr) {
                    console.error('[KOBO] Failed to preserve conflicting duplicate provenance:', dupAuditErr.message);
                    skippedCount += crossSubDuplicates.length;
                    for (const { sampleData } of crossSubDuplicates) {
                        skippedReasons.push({
                            originalId: sampleData.original_id,
                            reason: dupAuditErr.code === 'HOLD_MARKER_INVALID' ? 'HOLD_MARKER_INVALID' : 'PROVENANCE_PRESERVATION_FAILED: ' + dupAuditErr.message
                        });
                    }
                    if (dupAuditErr.code === 'HOLD_MARKER_INVALID') hasHoldRepairSkip = true;
                    else hasRetriableSkip = true;
                    continue;
                }
            }

            if (!hasRetriableSkip && !hasHoldRepairSkip) {
                const subIdNum = Number(submission._id);
                const lastIdNum = Number(lastCommittedSubmissionId || 0);
                if (!isNaN(subIdNum) && !isNaN(lastIdNum)) {
                    if (subIdNum > lastIdNum) lastCommittedSubmissionId = String(submission._id);
                } else {
                    lastCommittedSubmissionId = String(submission._id);
                }
            }
            continue;
        }

        // If an earlier submission in this batch suffered a retriable skip, halt cursor progression
        if (hasRetriableSkip) {
            skippedCount += candidateSamples.length;
            for (const sampleData of candidateSamples) {
                skippedReasons.push({
                    originalId: sampleData.original_id,
                    reason: 'RETRIABLE_SKIP_CASCADE: Cursor halted due to earlier uncommitted specimens'
                });
            }
            continue;
        }

        try {
            await prisma.$transaction(async (tx) => {
                const { currentProject } = await verifyCommitGates(tx);

                for (const sampleData of candidateSamples) {
                    const sampleId = crypto.randomUUID();

                    const now = new Date().toISOString();
                    const fm = (value) => ({ value, source: 'KOBO', lastUpdatedAt: now, lastUpdatedBy: 'SYNC' });

                    const fieldMetadata = {
                        profileReference: koboProfile.capture(sampleData.profileEvidence, {sample: {country: labInfo.iso, projectCode}, actor: performedBy, site: sampleData.site_id, recordedAt: now}),
                        site_id: fm(sampleData.site_id),
                        depth: fm(sampleData.depth),
                        latitude: fm(sampleData.lat),
                        longitude: fm(sampleData.lng),
                        collectionDate: fm(sampleData.collected_at),
                        kobo_submission_id: fm(sampleData.kobo_submission_id),
                        surveyor: fm(koboService.findValue(submission, ['surveyor_name', 'username'])),
                        province: fm(koboService.findValue(submission, ['selected_province', 'provincia'])),
                        land_cover: fm(koboService.findValue(submission, ['land_cover_types', 'landcover', 'cobertura_terreno'])),
                        attachments: fm(processedAttachments)
                    };
                    const capturedDepth = sampleData.profileEvidence;
                    if (capturedDepth?.depthTopCm !== null && capturedDepth?.depthTopCm !== undefined) fieldMetadata.depthTopCm = fm(capturedDepth.depthTopCm);
                    if (capturedDepth?.depthBottomCm !== null && capturedDepth?.depthBottomCm !== undefined) fieldMetadata.depthBottomCm = fm(capturedDepth.depthBottomCm);

                    const compactMeta = {
                        kobo_id: submission._id,
                        kobo_uuid: submission._uuid,
                        sourceServerUrl: currentConfig.koboServerUrl,
                        sourceFormId: currentConfig.formId,
                        depth: sampleData.depth,
                        lat: sampleData.lat,
                        lng: sampleData.lng,
                        collected_at: sampleData.collected_at,
                        surveyor: koboService.findValue(submission, ['surveyor_name', 'username']),
                        site_id: sampleData.site_id,
                        province: koboService.findValue(submission, ['selected_province', 'provincia']),
                        land_cover: koboService.findValue(submission, ['land_cover_types', 'landcover', 'cobertura_terreno']),
                        accessibility: koboService.findValue(submission, ['accessibility_status']),
                        sampling_succeeded: koboService.findValue(submission, ['sampling_succeeded', 'muestreo_exitoso']),
                        submission_time: submission._submission_time,
                        attachments: processedAttachments,
                        evidenceFingerprint: computeEvidenceFingerprint(sampleData, processedAttachments, submission),
                        profileFingerprint: koboProfile.fingerprint(sampleData),
                        profileEvidence: sampleData.profileEvidence,
                        depthEvidence: sampleData.depthEvidence || undefined,
                        legacyEvidenceFacts: sampleData.legacyFingerprintFacts,
                        intraSubDuplicates: sampleData.intraSubDuplicates || undefined
                    };

                    let rejectionReason = null;
                    if (sampleData.hasProvenanceHold) {
                        compactMeta.provenanceHold = {
                            status: 'AMBIGUOUS_PROVENANCE_HOLD',
                            reason: sampleData.provenanceHoldReason,
                            duplicates: sampleData.intraSubDuplicates,
                            updatedAt: now
                        };
                        fieldMetadata.provenanceHold = fm('AMBIGUOUS_PROVENANCE_HOLD');
                        rejectionReason = 'PROVENANCE_HOLD: Ambiguous depth identity (D1/D2 duplicate barcode)';
                    }

                    sampleData.persistedCompactMeta = compactMeta;

                    await createSample({
                            id: sampleId,
                            originalId: sampleData.original_id,
                            projectCode: projectCode,
                            projectId: currentProject.id,
                            country: labInfo.iso,
                            countryName: labInfo.name,
                            labId: null,
                            assignedLab: currentConfig.labId,
                            status: workflow.SAMPLE_STATES.EXPECTED,
                            metadata: JSON.stringify(compactMeta),
                            fieldMetadata: JSON.stringify(fieldMetadata),
                            latitude: sampleData.lat != null ? Number(sampleData.lat) : null,
                            longitude: sampleData.lng != null ? Number(sampleData.lng) : null,
                            depthTopCm: capturedDepth?.depthTopCm ?? null,
                            depthBottomCm: capturedDepth?.depthBottomCm ?? null,
                            receptionDate: null,
                            rejectionReason: rejectionReason
                        }, options.actor || performedBy, { tx, audit: { action: 'CREATE_KOBO_SYNC' } });

                    if (sampleData.hasProvenanceHold) {
                        await require('../services/sampleHoldService').raiseKoboHold(tx, {
                            sampleId, marker: compactMeta.provenanceHold, actor: 'system:kobo-sync'
                        });
                    }

                    if (sampleData.intraSubDuplicates && sampleData.intraSubDuplicates.length > 0) {
                        await tx.auditLog.create({
                            data: {
                                id: crypto.randomUUID(),
                                entity: 'SAMPLE',
                                entityId: sampleId,
                                action: 'KOBO_INTRA_SUBMISSION_DUPLICATE',
                                performedBy: performedBy,
                                timestamp: new Date()
                            }
                        });
                    }
                }

                // If this submission also had crossSubDuplicates, record them inside the same transaction
                if (crossSubDuplicates.length > 0) {
                    await recordCrossSubDuplicates(tx);
                }
            });

            newCount += candidateSamples.length;
            for (const sampleData of candidateSamples) {
                const norm = sampleData.original_id.trim().toUpperCase();
                existingSamplesByNormId.set(norm, {
                    id: sampleData.original_id,
                    originalId: sampleData.original_id,
                    assignedLab: currentConfig.labId,
                    projectCode: projectCode,
                    status: workflow.SAMPLE_STATES.EXPECTED,
                    metadata: JSON.stringify(sampleData.persistedCompactMeta || {
                        kobo_id: submission._id,
                        sourceServerUrl: currentConfig.koboServerUrl,
                        sourceFormId: currentConfig.formId,
                        depth: sampleData.depth
                    }),
                    fieldMetadata: JSON.stringify({ depth: { value: sampleData.depth } })
                });
            }

            if (!hasHoldRepairSkip) {
                const subIdNum = Number(submission._id);
                const lastIdNum = Number(lastCommittedSubmissionId || 0);
                if (!isNaN(subIdNum) && !isNaN(lastIdNum)) {
                    if (subIdNum > lastIdNum) lastCommittedSubmissionId = String(submission._id);
                } else {
                    lastCommittedSubmissionId = String(submission._id);
                }
            }
        } catch (err) {
            if (err.code === 'HOLD_MARKER_INVALID') {
                const skipped = [...candidateSamples, ...crossSubDuplicates.map(entry => entry.sampleData)];
                skippedCount += skipped.length;
                for (const sampleData of skipped) skippedReasons.push({ originalId: sampleData.original_id, reason: 'HOLD_MARKER_INVALID' });
                hasHoldRepairSkip = true;
                continue;
            }
            if (
                err.message?.includes('ADMISSION_POLICY_BLOCKED') ||
                err.message?.includes('MEMBERSHIP_REVOKED') ||
                err.message?.includes('LAB_INACTIVE') ||
                err.message?.includes('CONFIG_REVOKED') ||
                err.message?.includes('FOREIGN_SCOPE_COLLISION') ||
                err.message?.includes('HISTORICAL_SAMPLE_COLLISION')
            ) {
                skippedCount += candidateSamples.length;
                for (const sampleData of candidateSamples) {
                    skippedReasons.push({ originalId: sampleData.original_id, reason: err.message });
                }
                hasRetriableSkip = true;
                continue;
            }
            throw err;
        }
    }

    // Never move the cursor past an unrecognised submission, even when a later
    // submission in the same batch committed: cap it just below the lowest one so
    // it is read again (already-imported later submissions are matched as existing).
    // Recovered (re-approved) submissions sit below the cursor and never move it.
    const unrecognizedAhead = unrecognized.map(Number).filter(n => !isNaN(n) && n > originalCursor);
    if (unrecognizedAhead.length > 0 && lastCommittedSubmissionId) {
        const lowest = Math.min(...unrecognizedAhead);
        const cursorNum = Number(lastCommittedSubmissionId);
        if (Number.isFinite(lowest) && !isNaN(cursorNum) && cursorNum >= lowest) {
            const floor = Number(currentConfig.lastSubmissionId || 0);
            lastCommittedSubmissionId = lowest - 1 > floor ? String(lowest - 1) : (currentConfig.lastSubmissionId || null);
        }
    }

    // Submissions left out by the Validation column or "sampling succeeded" are remembered, so the cursor
    // may pass them, unless something in this batch has to be read again.
    if (maxExcludedId > Number(lastCommittedSubmissionId || 0) && maxExcludedId > originalCursor
        && !hasRetriableSkip && !hasHoldRepairSkip && !unrecognizedAhead.length) {
        lastCommittedSubmissionId = String(maxExcludedId);
    }

    if (recoveredIds.length && !hasRetriableSkip && !hasHoldRepairSkip) {
        await koboValidation.markRecovered(prisma, currentConfig, recoveredIds, validationActor);
    }

    // Update last sync info: only advance lastSubmissionId if it successfully progressed
    const configUpdate = { lastSyncAt: new Date() };
    if (lastCommittedSubmissionId && lastCommittedSubmissionId !== currentConfig.lastSubmissionId) {
        configUpdate.lastSubmissionId = lastCommittedSubmissionId;
    }
    await prisma.koboConfig.update({
        where: { id: currentConfig.id },
        data: configUpdate
    });

    // Send notification to lab managers if new samples were synced
    if (newCount > 0) {
        const managers = await prisma.user.findMany({
            where: { labId: currentConfig.labId, role: 'LAB_MANAGER', isActive: true }
        });

        if (managers.length > 0) {
            const notifications = managers.map(m => ({
                id: crypto.randomUUID(),
                userId: m.id,
                title: '🌾 New Field Samples Collected',
                message: `${newCount} new sample${newCount > 1 ? 's' : ''} synced from Kobo (${labInfo.name})`,
                type: 'SUCCESS',
                link: `/samples?view=expected&projects=${encodeURIComponent(projectCode)}&labs=${encodeURIComponent(currentConfig.labId)}`,
                createdAt: new Date()
            }));
            await prisma.notification.createMany({ data: notifications });
        }
    }

    console.log(`[KOBO] Sync complete for ${currentConfig.labId}: ${newCount} new, ${skippedCount} skipped`);

    // #580: count the field records that need checking before reception, by kind, for the person
    // who ran the sync. The scheduled sync only logs its result, and this check reads every Kobo record
    // of the project (about 16 s of CPU on the live server, 27 Dec 2026), so it is not run there.
    // A failure here must never fail the sync itself.
    let fieldCheck;
    try {
        if (projectCode && performedBy !== 'KOBO_SCHEDULER') fieldCheck = (await require('../services/fieldRecordCheckService').checkProject(prisma, { projectCode, labId: currentConfig.labId })).summary;
    } catch (error) {
        console.warn('[KOBO] Field record check skipped:', error.message);
    }

    // New or changed Kobo records: the Samples list's "needs checking" flags are refreshed.
    if (newCount || notInKoboLinked || validationSummary) require('../services/fieldRecordCheckService').markNeedsCheckStale();

    return {
        newSamples: newCount,
        notInKoboLinked: notInKoboLinked || undefined,
        skipped: skippedCount,
        fetched: submissions.length,
        unrecognized: unrecognized.length,
        unrecognizedFieldNames: unrecognized.length > 0 ? unrecognizedFieldNames : undefined,
        lastSubmissionId: lastCommittedSubmissionId || currentConfig.lastSubmissionId,
        skippedReasons: skippedReasons.length > 0 ? skippedReasons : undefined,
        collisionOwners: collisionOwners.size ? [...collisionOwners.values()].sort((a, b) => b.count - a.count) : undefined,
        excludedByValidation: validationSummary,
        fieldCheck
    };
}

async function publicSyncResult(result, actor, reasonLimit) {
    const isAdmin = ['SUPER_ADMIN', 'ADMIN'].includes(actor?.role);
    const reasons = reasonLimit === undefined ? result.skippedReasons : result.skippedReasons?.slice(0, reasonLimit);
    const response = { ...result, skippedReasons: reasons };
    if (isAdmin) return response;

    response.skippedReasons = reasons?.map(row => row.reason.startsWith('FOREIGN_SCOPE_COLLISION:')
        ? { originalId: row.originalId, reason: 'FOREIGN_SCOPE_COLLISION' }
        : row);
    if (!result.collisionOwners?.length) return response;

    const localCodes = result.collisionOwners
        .filter(owner => actor?.labId && owner.labId === actor.labId && owner.projectCode)
        .map(owner => owner.projectCode);
    const projects = localCodes.length ? await prisma.project.findMany({
        where: { OR: [{ code: { in: localCodes } }, { id: { in: localCodes } }] },
        select: { id: true, code: true, labId: true, assignedLabIds: true, countries: true }
    }) : [];
    const visibleProjects = new Set(projects
        .filter(project => projectPolicyService.canReadProject(actor, project))
        .flatMap(project => [project.id, project.code]));
    response.collisionOwners = result.collisionOwners.filter(owner => owner.labId === actor?.labId && visibleProjects.has(owner.projectCode));
    const hiddenCount = result.collisionOwners.reduce((sum, owner) => sum + owner.count, 0)
        - response.collisionOwners.reduce((sum, owner) => sum + owner.count, 0);
    if (hiddenCount) {
        response.collisionOwners.push({ projectCode: null, labId: null, count: hiddenCount, examples: [] });
    }
    return response;
}

// Helper: categorize photo by Kobo question_xpath (shared with Check Kobo records)
const { categorizePhoto } = require('../services/koboPhotoCategory');

function photoLabel(cat) {
    const labels = {
        north: '📷 North View', south: '📷 South View', east: '📷 East View', west: '📷 West View',
        soil: '🌍 Soil Sample', sample: '🧪 Sample Photo', site_photo: '📷 Site Photo',
        participant_signature: '✍️ Participant Signature', surveyor_signature: '✍️ Surveyor Signature',
        signature: '✍️ Signature', other: '📎 Other'
    };
    return labels[cat] || cat;
}

exports.categorizePhoto = categorizePhoto;
exports.photoLabel = photoLabel;

/**
 * POST /api/kobo/sync-sample/:sampleId
 * Force-sync a specific sample from Kobo data
 * Finds the matching submission and backfills metadata
 */
exports.syncSample = async (req, res) => {
    try {
        const { sampleId } = req.params;

        // 1. Get the sample
        const sample = await prisma.sample.findUnique({ where: { id: sampleId } });
        if (!sample) return res.status(404).json({ error: 'Sample not found' });

        // Actor authorization check (F09)
        const scopeGuard = require('../utils/scopeGuard');
        try {
            scopeGuard.ensureScope(req.user, sample, { altLabField: 'assignedLab' });
        } catch (authErr) {
            return res.status(403).json({ error: 'FORBIDDEN_SCOPE', message: authErr.message });
        }

        // Protected / released record check (F09)
        if (sample.approvedAt || ['RELEASED', 'APPROVED', 'ARCHIVED', 'DISPOSED'].includes(sample.status)) {
            return res.status(409).json({
                error: 'SAMPLE_RELEASED',
                message: `Sample ${sample.id} is in status '${sample.status}'. Field metadata cannot be overwritten without an authorized amendment.`
            });
        }

        // 2. Find the Kobo config scoped strictly to project and lab (F09 & Finding 2)
        const labId = sample.assignedLab || sample.labId || req.user?.labId;
        if (!labId) return res.status(400).json({ error: 'Cannot determine lab for this sample' });

        const projectIdentifier = sample.projectCode || sample.projectId;
        if (!projectIdentifier) {
            return res.status(400).json({
                error: 'UNASSIGNED_PROJECT',
                message: `Sample ${sample.originalId || sampleId} has no assigned project. Kobo resync requires an explicit project connection.`
            });
        }

        const config = await prisma.koboConfig.findFirst({
            where: {
                labId,
                isActive: true,
                OR: [
                    { projectCode: projectIdentifier },
                    { projectCode: sample.projectCode || '' },
                    { projectCode: sample.projectId || '' }
                ]
            }
        });

        if (!config) {
            return res.status(404).json({
                error: 'NO_CONFIG_MATCH',
                message: `No active Kobo configuration matches laboratory '${labId}' and project '${projectIdentifier}'. Arbitrary laboratory form fallback is prohibited.`
            });
        }

        // 3. Fetch ALL submissions from Kobo
        console.log(`[KOBO] Force sync sample ${sample.originalId} from ${config.labId}...`);
        const submissions = await koboService.fetchSubmissions(
            config.koboServerUrl, config.formId, config.apiToken, null
        );

        if (submissions.length === 0) {
            return res.json({ success: false, message: 'No submissions found in Kobo form' });
        }

        // 4. Depth-Aware ID matching (Fix SCI-02: Do NOT strip depth suffixes!)
        const normalizeId = (id) => {
            if (!id) return '';
            return id.trim().toUpperCase().replace(/[_\s-]/g, ''); // normalize separators without stripping depth
        };

        const targetOriginal = sample.originalId?.trim().toUpperCase();
        const targetNormalized = normalizeId(sample.originalId);

        const fieldMapping = config.fieldMapping ? JSON.parse(config.fieldMapping) : null;
        let matchedSubmission = null;
        let matchedSampleData = null;

        for (const submission of submissions) {
            const samples = koboService.transformSubmission(submission, fieldMapping, config.labId);

            for (const sampleData of samples) {
                const koboId = sampleData.original_id?.trim().toUpperCase();
                const koboSiteId = sampleData.site_id?.trim().toUpperCase();

                // Tier 1: Exact match
                if (koboId === targetOriginal) {
                    matchedSubmission = submission;
                    matchedSampleData = sampleData;
                    break;
                }

                // Tier 2: Normalized separator match (depth intact)
                if (normalizeId(koboId) === targetNormalized) {
                    matchedSubmission = submission;
                    matchedSampleData = sampleData;
                    break;
                }

                // Tier 3: Site ID match with explicit depth verification
                if (koboSiteId && (normalizeId(koboSiteId) === targetNormalized || koboSiteId === targetOriginal)) {
                    // Check if sample depth matches kobo depth (e.g. D1/T vs D2/S)
                    const sampleDepth = (sample.horizon || sample.depthTop === 0 ? 'D1' : 'D2');
                    if (!sampleData.depth || sampleData.depth === sampleDepth || sampleData.depth === sample.horizon) {
                        matchedSubmission = submission;
                        matchedSampleData = sampleData;
                        break;
                    }
                }
            }
            if (matchedSubmission) break;
        }

        // Tier 4: Raw site_id fallback (for submissions where transformSubmission returns 0 samples)
        if (!matchedSubmission) {
            const targetUnderscore = targetOriginal?.replace(/-/g, '_');
            for (const submission of submissions) {
                const rawSiteId = koboService.findValue(submission, ['site_id', 'codigo_sitio'])?.trim().toUpperCase();
                if (rawSiteId === targetOriginal || rawSiteId === targetUnderscore || normalizeId(rawSiteId) === targetNormalized) {
                    matchedSubmission = submission;
                    // Create minimal sampleData from raw submission
                    let lat = null, lng = null;
                    if (submission._geolocation && Array.isArray(submission._geolocation)) {
                        lat = koboProfile.optionalNumber(submission._geolocation[0], -90, 90);
                        lng = koboProfile.optionalNumber(submission._geolocation[1], -180, 180);
                    }
                    matchedSampleData = {
                        site_id: rawSiteId,
                        original_id: sample.originalId,
                        depth: null,
                        lat, lng,
                        collected_at: koboProfile.extractEvidence(submission, fieldMapping, rawSiteId).collectedAt,
                        profileEvidence: koboProfile.extractEvidence(submission, fieldMapping, rawSiteId),
                        kobo_submission_id: submission._id
                    };
                    break;
                }
            }
        }

        if (!matchedSubmission) {
            return res.json({
                success: false,
                message: `Sample ${sample.originalId} not found in ${submissions.length} Kobo submissions for ${config.labId}`
            });
        }

        // 5. Build rich metadata from matched submission
        const attachments = (matchedSubmission._attachments || []).map(a => ({
            filename: a.filename?.split('/').pop() || a.filename,
            category: categorizePhoto(a.question_xpath),
            categoryLabel: photoLabel(categorizePhoto(a.question_xpath)),
            question: a.question_xpath,
            download_url: a.download_url,
            download_small: a.download_small_url,
            download_medium: a.download_medium_url,
            download_large: a.download_large_url,
            mimetype: a.mimetype
        }));

        const compactMeta = {
            profileEvidence: matchedSampleData.profileEvidence,
            profileFingerprint: koboProfile.fingerprint(matchedSampleData),
            kobo_id: matchedSubmission._id,
            kobo_uuid: matchedSubmission._uuid,
            surveyor: koboService.findValue(matchedSubmission, ['surveyor_name', 'username']),
            site_id: matchedSampleData.site_id,
            province: koboService.findValue(matchedSubmission, ['selected_province', 'provincia']),
            land_cover: koboService.findValue(matchedSubmission, ['land_cover_types', 'landcover', 'cobertura_terreno']),
            accessibility: koboService.findValue(matchedSubmission, ['accessibility_status']),
            sampling_succeeded: koboService.findValue(matchedSubmission, ['sampling_succeeded', 'muestreo_exitoso']),
            submission_time: matchedSubmission._submission_time,
            attachments
        };

        const now = new Date().toISOString();
        const fm = (value) => ({ value, source: 'KOBO', lastUpdatedAt: now, lastUpdatedBy: req.user?.username || 'FORCE_SYNC' });
        const freshFieldMetadata = {
            site_id: fm(matchedSampleData.site_id),
            depth: fm(matchedSampleData.depth),
            latitude: fm(matchedSampleData.lat),
            longitude: fm(matchedSampleData.lng),
            collectionDate: fm(matchedSampleData.collected_at),
            kobo_submission_id: fm(matchedSampleData.kobo_submission_id),
            surveyor: fm(compactMeta.surveyor),
            province: fm(compactMeta.province),
            land_cover: fm(compactMeta.land_cover),
            attachments: fm(attachments)
        };

        const parseJson = (val, fallback = {}) => {
            if (!val) return fallback;
            if (typeof val === 'object') return val;
            try { return JSON.parse(val); } catch { return fallback; }
        };

        // Atomic transaction: commit sample update and audit log together (Finding 2)
        await prisma.$transaction(async (tx) => {
            const currentConfig = await tx.koboConfig.findUnique({where: {id: config.id}});
            if (!currentConfig?.isActive || ['labId', 'projectCode', 'formId', 'koboServerUrl', 'fieldMapping', 'apiToken'].some(key => currentConfig[key] !== config[key])) throw new profileIdentity.ProfileReferenceConflictError('SOURCE_CONFIGURATION_CHANGED');
            const currentSample = await tx.sample.findUnique({ where: { id: sampleId } });
            if (!currentSample) {
                throw new Error(`SAMPLE_NOT_FOUND: Sample '${sampleId}' was removed.`);
            }
            // Recheck authority and release protection at the mutation boundary, after the network fetch.
            scopeGuard.ensureScope(req.user, currentSample, {altLabField: 'assignedLab'});
            if (currentSample.updatedAt.getTime() !== sample.updatedAt.getTime() || currentSample.approvedAt || ['RELEASED', 'APPROVED', 'ARCHIVED', 'DISPOSED'].includes(currentSample.status)) {
                throw new profileIdentity.ProfileReferenceConflictError('SOURCE_CHANGED');
            }
            const existingFieldMeta = parseJson(currentSample.fieldMetadata, {});
            const existingCompactMeta = parseJson(currentSample.metadata, {});
            if (!existingFieldMeta || typeof existingFieldMeta !== 'object' || Array.isArray(existingFieldMeta) || (currentSample.fieldMetadata && typeof currentSample.fieldMetadata === 'string' && !isValidJson(currentSample.fieldMetadata))) throw new profileIdentity.ProfileReferenceConflictError('INVALID_STORED_METADATA');
            if (!existingCompactMeta || typeof existingCompactMeta !== 'object' || Array.isArray(existingCompactMeta) || (currentSample.metadata && typeof currentSample.metadata === 'string' && !isValidJson(currentSample.metadata))) throw new profileIdentity.ProfileReferenceConflictError('INVALID_STORED_METADATA');
            const mergedFieldMeta = profileIdentity.preserveLegacyBeforeContextChange(currentSample, existingFieldMeta, existingCompactMeta, require('../services/sisAdapterService').extractLegacyProfileReference, {actor: req.user.id || req.user.username, recordedAt: now});
            for (const [key, freshEntry] of Object.entries(freshFieldMetadata)) {
                const previous = existingFieldMeta[key];
                if (previous && (['MANUAL', 'MANUAL_EDIT', 'CLERICAL_AMENDMENT', 'INTAKE', 'DRAFT'].includes(previous.source) || previous.isManualOverride || previous.manuallyOverridden)) continue;
                mergedFieldMeta[key] = freshEntry;
            }
            const oldRef = Object.hasOwn(existingFieldMeta, 'profileReference') ? profileIdentity.validateReference(existingFieldMeta.profileReference) : null;
            const freshRef = koboProfile.capture(matchedSampleData.profileEvidence, {sample: currentSample, actor: req.user.id || req.user.username, site: matchedSampleData.site_id, recordedAt: now, revision: (oldRef?.revision || 0) + 1});
            if (oldRef?.source === 'KOBO' && (oldRef.code !== freshRef.code || oldRef.namespace !== freshRef.namespace || oldRef.relation !== freshRef.relation)) {
                throw new profileIdentity.ProfileReferenceConflictError('SOURCE_EVIDENCE_CHANGED');
            }
            // A metadata refresh must not acknowledge an interval that it does not apply.
            // Keep the original fingerprint so normal sync can retain the revision for review.
            if (oldRef?.source === 'KOBO' && ['depthTopCm', 'depthBottomCm'].some(key =>
                (existingCompactMeta.profileEvidence?.[key] ?? currentSample[key] ?? null) !==
                (matchedSampleData.profileEvidence?.[key] ?? null))) {
                throw new profileIdentity.ProfileReferenceConflictError('SOURCE_DEPTH_CHANGED');
            }
            // Verified manual identities, compatibility references and existing holds survive refresh.
            const mergedMeta = {...existingCompactMeta, ...compactMeta};
            if (!oldRef || oldRef.source !== 'KOBO') {
                mergedMeta.profileFingerprint = existingCompactMeta.profileFingerprint;
                mergedMeta.profileEvidence = existingCompactMeta.profileEvidence;
            }

            if (currentSample.projectId || currentSample.projectCode) {
                const curProject = await tx.project.findFirst({
                    where: { OR: [{ id: currentSample.projectId || '' }, { code: currentSample.projectCode || '' }] }
                });
                if (curProject && ['PAUSED', 'CLOSED', 'ARCHIVED', 'DELETED'].includes(curProject.status)) {
                    throw new Error(`PROJECT_${curProject.status}: Cannot resync sample; project admissions are ${curProject.status.toLowerCase()}.`);
                }
            }

            // A sample registered "not in Kobo" now has its field data: close the flag, with an audit entry.
            const closedNotInKobo = require('../services/notInKoboService').resolvedAfterKoboSync(mergedMeta, req.user);
            if (closedNotInKobo) {
                Object.assign(mergedMeta, closedNotInKobo);
                await tx.auditLog.create({ data: { id: crypto.randomUUID(), entity: 'SAMPLE', entityId: sample.id,
                    action: 'SAMPLE_NOT_IN_KOBO_RESOLVED', details: `Field data synced from Kobo form ${config.formId}; "Not in Kobo" closed for ${sample.originalId}`,
                    performedBy: req.user?.username || 'SYSTEM', timestamp: new Date() } });
            }
            await tx.sample.update({
                where: { id: sampleId },
                data: {
                    metadata: JSON.stringify(mergedMeta),
                    fieldMetadata: JSON.stringify(mergedFieldMeta)
                }
            });

            await tx.auditLog.create({
                data: {
                    id: crypto.randomUUID(),
                    entity: 'SAMPLE',
                    entityId: sample.id,
                    action: 'KOBO_SAMPLE_RESYNC',
                    details: `Resynced field metadata from Kobo form ${config.formId} for sample ${sample.originalId}`,
                    performedBy: req.user?.username || 'SYSTEM',
                    timestamp: new Date()
                }
            });
        });

        console.log(`[KOBO] ✅ Force synced ${sample.originalId} (matched ${matchedSampleData.original_id}): ${attachments.length} attachments`);
        res.json({ success: true, message: `Successfully synced ${sample.originalId} from Kobo` });
    } catch (error) {
        console.error('[KOBO] Force sync sample error:');
        res.status(error instanceof profileIdentity.ProfileReferenceConflictError ? 409 : 500).json({ error: error.code || 'KOBO_SYNC_FAILED', message: error instanceof profileIdentity.ProfileReferenceConflictError ? error.message : 'Could not refresh the field record.' });
    }
};

/**
 * Authenticated issuance for the owning sample; image requests use a short-lived
 * sealed reference and recheck the current principal and sample scope.
 */
function setKoboMediaHeaders(res) {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
}
function sendKoboMediaError(res, error) {
    setKoboMediaHeaders(res);
    const known = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 600;
    if (!known) console.error('[KOBO] Media request failed.');
    return res.status(known ? error.statusCode : 500).json({
        code: known ? error.code : 'MEDIA_REQUEST_FAILED',
        error: known ? error.message : 'The image request could not be completed.'
    });
}
exports.getMediaUrls = async (req, res) => {
    try {
        if (Object.keys(req.query).length) throw Object.assign(new Error('Unsupported media request.'),
            { statusCode: 400, code: 'MEDIA_REQUEST_INVALID' });
        const encoded = req.headers.authorization?.split(' ')[1];
        const session = encoded ? require('jsonwebtoken').decode(encoded) : null;
        const result = await require('../services/koboMediaService').issueUrls({ user: req.user,
            actor: req.actor, sampleId: req.params.sampleId, sessionExpiresAt: session?.exp });
        setKoboMediaHeaders(res);
        return res.json(result);
    } catch (error) { return sendKoboMediaError(res, error); }
};
exports.proxyMedia = async (req, res) => {
    try {
        if (typeof req.query.token !== 'string') throw Object.assign(new Error('Media access is missing or expired.'),
            { statusCode: 401, code: 'MEDIA_ACCESS_INVALID' });
        if (Object.keys(req.query).some(key => key !== 'token')) {
            throw Object.assign(new Error('Unsupported media request.'), { statusCode: 400, code: 'MEDIA_REQUEST_INVALID' });
        }
        const image = await require('../services/koboMediaService').readImage(req.query.token);
        setKoboMediaHeaders(res);
        res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; sandbox");
        res.set('Content-Disposition', 'inline');
        return res.type(image.contentType).send(image.bytes);
    } catch (error) { return sendKoboMediaError(res, error); }
};

// Expose internal functions for cross-controller use (auto-sync on project creation)
/**
 * GET /api/kobo/field-check?projectCode=&labId=&needsChecking=true
 * #580: every Kobo field record of a project as its own row, with ID flags.
 */
exports.getFieldCheck = async (req, res) => {
    try {
        const projectCode = String(req.query?.projectCode || '').trim();
        if (!projectCode) return res.status(400).json({ error: 'PROJECT_REQUIRED', message: 'Choose a project.' });
        const project = await prisma.project.findFirst({ where: { code: projectCode }, include: { projectLabs: true } });
        const memberLabIds = (project?.projectLabs || []).map(link => link.labId);
        if (!project || !projectPolicyService.canReadProject(req.user, project, { memberLabIds })) {
            return res.status(404).json({ error: 'NOT_FOUND', message: 'Project not found' });
        }
        const isGlobal = ['SUPER_ADMIN', 'ADMIN'].includes(req.user?.role);
        let labId = String(req.query?.labId || '').trim() || null;
        if (!isGlobal && !['MASTER_USER', 'COUNTRY_ADMIN'].includes(req.user?.role)) labId = req.user?.labId || null;
        if (!isGlobal && !labId) return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Choose a laboratory.' });
        if (labId && !(await assertLabAccess(req.user, labId))) {
            return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Target laboratory outside authorized scope' });
        }
        const result = await require('../services/fieldRecordCheckService').checkProject(prisma, { projectCode: project.code, labId, project });
        const onlyNeedsChecking = ['1', 'true', 'yes'].includes(String(req.query?.needsChecking || '').toLowerCase());
        const rows = onlyNeedsChecking ? result.rows.filter(row => row.needsChecking) : result.rows;
        res.json({ ...result, rows });
    } catch (error) {
        console.error('[KOBO] Field check error:', error.message);
        res.status(error.statusCode || 500).json({ error: error.code || 'FIELD_CHECK_FAILED', message: error.statusCode ? error.message : 'Field check failed' });
    }
};

/**
 * POST /api/kobo/field-check/resolve  { projectCode, recordId, action, newId?, reason, photo?, duplicateOf? }
 * #580 step 3: correct the ID, mark a duplicate submission, cancel, or confirm a flagged record.
 * #585: action SWAP_IDS corrects a swapped topsoil/subsoil pair together.
 */
exports.resolveFieldRecord = async (req, res) => {
    try {
        const result = await require('../services/fieldRecordResolutionService').resolveRecord(prisma, req.user, req.body || {});
        res.json(result);
    } catch (error) {
        const status = error.statusCode || error.status || 500;
        if (status >= 500) console.error('[KOBO] Field record resolve error:', error.message);
        res.status(status).json({ error: error.code || 'FIELD_RECORD_RESOLVE_FAILED', code: error.code, message: status >= 500 ? 'The record could not be resolved.' : error.message });
    }
};

/**
 * GET /api/kobo/field-check/corrections.csv?projectCode=
 * #580 step 3: the corrections made in the LIMS, to send back to the field team.
 */
exports.getFieldCorrectionsCsv = async (req, res) => {
    try {
        const projectCode = String(req.query?.projectCode || '').trim();
        const project = projectCode && await prisma.project.findFirst({ where: { code: projectCode }, include: { projectLabs: true } });
        if (!project || !projectPolicyService.canReadProject(req.user, project, { memberLabIds: project.projectLabs.map(l => l.labId) })) {
            return res.status(404).json({ error: 'NOT_FOUND', message: 'Project not found' });
        }
        const isGlobal = ['SUPER_ADMIN', 'ADMIN'].includes(req.user?.role);
        const labId = isGlobal ? null : (req.user?.labId || String(req.query?.labId || '').trim() || null);
        if (!isGlobal && !labId) return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Choose a laboratory.' });
        if (labId && !(await assertLabAccess(req.user, labId))) return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Target laboratory outside authorized scope' });
        const csv = await require('../services/fieldRecordResolutionService').correctionsCsv(prisma, { projectCode: project.code, labId });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="kobo-corrections-${project.code.replace(/[^A-Za-z0-9_-]/g, '_')}.csv"`);
        res.send(csv);
    } catch (error) {
        console.error('[KOBO] Corrections export error:', error.message);
        res.status(500).json({ error: 'EXPORT_FAILED', message: 'The corrections could not be exported.' });
    }
};

/**
 * GET /api/kobo/field-check/summary
 * Per project with a Kobo connection: how many Kobo records still need checking, for the Reception screen.
 */
exports.getFieldCheckSummary = async (req, res) => {
    try {
        const isGlobal = ['SUPER_ADMIN', 'ADMIN'].includes(req.user?.role);
        const labId = isGlobal ? null : (req.user?.labId || null);
        if (!isGlobal && !labId) return res.json({ projects: [] });
        const configs = await prisma.koboConfig.findMany({ where: { projectCode: { not: null }, ...(labId && { labId }) }, select: { projectCode: true } });
        const codes = [...new Set(configs.map(c => c.projectCode).filter(Boolean))];
        const check = require('../services/fieldRecordCheckService');
        const projects = [];
        for (const code of codes) {
            const project = await prisma.project.findFirst({ where: { code }, include: { projectLabs: true } });
            if (!project || !projectPolicyService.canReadProject(req.user, project, { memberLabIds: project.projectLabs.map(l => l.labId) })) continue;
            const { summary } = await check.checkProject(prisma, { projectCode: code, labId, project });
            projects.push({ projectCode: code, needsChecking: summary.needsChecking, idErrorRecords: summary.idErrorRecords ?? 0, totalRecords: summary.totalRecords });
        }
        res.json({ projects });
    } catch (error) {
        console.error('[KOBO] Field check summary error:', error.message);
        res.status(500).json({ error: 'FIELD_CHECK_FAILED', message: 'Field check failed' });
    }
};

/**
 * POST /api/kobo/not-in-kobo/check-ids { projectCode, sampleIds: [...] }
 * Before reception adds samples not in Kobo to a Kobo project (project session or delivery box): is
 * each ID free in the LIMS and in the project's Kobo records, and does it follow the project's ID
 * rules? Also says whether this user may add them. The intake checks everything again.
 */
exports.checkNotInKoboIds = async (req, res) => {
    try {
        const notInKobo = require('../services/notInKoboService');
        const projectCode = String(req.body?.projectCode || '').trim();
        // No project (walk-in box): only the "already received" check applies.
        const project = projectCode ? await prisma.project.findFirst({ where: { OR: [{ code: projectCode }, { id: projectCode }] }, include: { projectLabs: true } }) : null;
        if (projectCode && (!project || !projectPolicyService.canReadProject(req.user, project, { memberLabIds: project.projectLabs.map(l => l.labId) }))) {
            return res.status(404).json({ error: 'PROJECT_NOT_FOUND', message: 'Project not found.' });
        }
        const sampleIds = Array.isArray(req.body?.sampleIds) ? req.body.sampleIds.map(id => String(id ?? '')) : [];
        if (!sampleIds.length || sampleIds.length > 500) return res.status(422).json({ error: 'NOT_IN_KOBO_IDS_INVALID', message: 'Send 1 to 500 sample IDs.' });
        const isKoboProject = project ? await notInKobo.isKoboProject(prisma, project) : false;
        // One read of the Sample table for all the IDs, shared by both checks.
        const lookup = await notInKobo.samplesByIds(prisma, sampleIds.map(id => id.trim()));
        const results = isKoboProject ? await notInKobo.checkSampleIds(prisma, { project, sampleIds, lookup }) : [];
        res.json({
            projectCode: project?.code || null, isKoboProject,
            canRegister: notInKobo.canRegister(req.user, project), needsManager: notInKobo.needsManager(project),
            alreadyReceived: await notInKobo.alreadyReceived(prisma, { project, sampleIds, lookup }),
            results: results.map(({ id, problems, expectedSampleId }) => expectedSampleId
                ? { sampleId: id, expected: true, expectedSampleId, available: false, problems: [] }
                : { sampleId: id, available: problems.length === 0, problems })
        });
    } catch (error) {
        console.error('[KOBO] Not-in-Kobo ID check error:', error.message);
        res.status(500).json({ error: 'NOT_IN_KOBO_CHECK_FAILED', message: 'The ID check failed.' });
    }
};

/**
 * POST /api/kobo/field-check/reread-kobo { projectCode }
 * Re-read from Kobo which depths each submission collected (D1 topsoil, D2 subsoil), for the
 * project's samples not accepted yet, so records for a depth never collected are flagged.
 */
exports.rereadFieldEvidence = async (req, res) => {
    try {
        const projectCode = String(req.body?.projectCode || '').trim();
        const project = projectCode && await prisma.project.findFirst({ where: { code: projectCode }, include: { projectLabs: true } });
        if (!project || !projectPolicyService.canReadProject(req.user, project, { memberLabIds: project.projectLabs.map(l => l.labId) })) {
            return res.status(404).json({ error: 'NOT_FOUND', message: 'Project not found' });
        }
        const isGlobal = ['SUPER_ADMIN', 'ADMIN'].includes(req.user?.role);
        const labId = isGlobal ? null : (req.user?.labId || null);
        if (!isGlobal && !labId) return res.status(403).json({ error: 'TARGET_OUTSIDE_SCOPE', message: 'Choose a laboratory.' });
        const result = await require('../services/fieldRecordEvidenceService').refreshDepthEvidence(prisma, req.user, { projectCode: project.code, labId });
        res.json(result);
    } catch (error) {
        const status = error.statusCode || 500;
        console.error('[KOBO] Re-read field evidence error:', error.message);
        res.status(status).json({ error: error.code || 'KOBO_REREAD_FAILED', message: status >= 500 ? 'Kobo could not be read. Check the Kobo connection and try again.' : error.message });
    }
};

exports._syncLabSubmissions = syncLabSubmissions;
exports.publicSyncResult = publicSyncResult;
function isValidJson(value) { try { const parsed = JSON.parse(value); return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed); } catch { return false; } }
exports._profileEvidence = {computeEvidenceFingerprint, hasEvidenceChanged, isOccurrenceEvidenceRecorded};

module.exports = exports;

