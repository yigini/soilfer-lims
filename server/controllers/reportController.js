/**
 * Report Controller
 * Handles report generation, retrieval, search, sharing, and public access.
 */
const crypto = require('crypto');
const prisma = require('../prisma');
const { assembleReport } = require('../services/reportAssembly');
const { generateReportPdfBuffer } = require('../services/pdfGenerator');
const { allocateReportIdentity, storedNumber, displayNumber } = require('../services/reportNumberService');
const {readReportWithdrawal}=require('../services/reportWithdrawalService');

async function pdfPublication(report) {
    if (!report) return { status: 'DRAFT', publishedAt: null };
    const replacement = report.status === 'SUPERSEDED' ? await prisma.report.findFirst({ where: {
        sampleId: report.sampleId, version: { gt: report.version }, status: { in: ['PUBLISHED', 'SUPERSEDED', 'WITHDRAWN'] }, publishedAt: { not: null }
    }, orderBy: { version: 'asc' } }) : null;
    const number = row => row?.reportNumberBase ? displayNumber(row.reportNumberBase, row.revision) : row ? storedNumber(row) : null;
    return { status: report.status, publishedAt: report.publishedAt, reportNumber: number(report), replacementNumber: number(replacement),
        withdrawal:await readReportWithdrawal(prisma,report) };
}
const policyService = require('../services/policyService');
const { linkedBatchIds, resolveReportingModes } = require('../services/reportResultGovernance');

// ─── HELPERS ─────────────────────────────────────────────

// Wave 1 #2: share and revoke records use the real audit log columns.
function shareAudit(user, action, report, sample, details) {
    return { id: crypto.randomUUID(), entity: 'REPORT', entityId: report?.id || details.reportId, action,
        details: JSON.stringify(details), performedBy: user?.username || 'system', performedByName: user?.name || user?.fullName || null,
        sampleId: report?.sampleId || null, labId: sample?.assignedLab || sample?.labId || null };
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function generateToken() {
    return crypto.randomBytes(32).toString('hex');
}

async function logPublicAccess(link, req) {
    try {
        await prisma.reportAccessLog.create({ data: {
            linkId: link.id,
            ipAddress: req.ip || req.connection?.remoteAddress,
            userAgent: req.get('User-Agent') || null
        } });
    } catch (e) { /* best-effort, including refused visits to known links */ }
}

function publicLinkConflict(link) {
    if (link.report.status === 'WITHDRAWN') {
        return { error: 'This report is withdrawn pending amendment.', code: 'REPORT_WITHDRAWN' };
    }
    if (link.report.status === 'SUPERSEDED') {
        return { error: 'A newer version replaced this report. Request a link to the current report.', code: 'REPORT_SUPERSEDED' };
    }
    if (link.isRevoked) return { error: 'This link has been revoked', code: 'LINK_REVOKED' };
    if (link.expiresAt && new Date() > new Date(link.expiresAt)) {
        return { error: 'This link has expired', code: 'LINK_EXPIRED' };
    }
    return null;
}

// #211 pin6097077343: anonymous refusals carry text-only identity, never a
// replacement link, analytical value or amendment reason.
async function publicTombstone(conflict, report) {
    if (!['REPORT_WITHDRAWN', 'REPORT_SUPERSEDED'].includes(conflict.code)) return conflict;
    const number = row => row?.reportNumberBase ? displayNumber(row.reportNumberBase, row.revision) : row ? storedNumber(row) : null;
    let replacement = null;
    if (report.status === 'SUPERSEDED') replacement = await prisma.report.findFirst({ where: { sampleId: report.sampleId,
        version: { gt: report.version }, status: { in: ['PUBLISHED', 'SUPERSEDED', 'WITHDRAWN'] }, publishedAt: { not: null } },
    orderBy: { version: 'asc' }, select: { reportNumberBase: true, revision: true, content: true } });
    let reportNumber = null, replacementNumber = null;
    try { reportNumber = number(report); replacementNumber = number(replacement); } catch { /* Unreadable history stays unnamed. */ }
    return { ...conflict, tombstone: { status: report.status, reportNumber, ...(report.status === 'SUPERSEDED' && { replacementNumber }) } };
}

/**
 * Shared Report Authorization Validator
 * Enforces shared precedence across list, detail, and counts:
 * 1. Global access (SUPER_ADMIN) is always allowed.
 * 2. Inactive / unauthenticated users are always denied.
 * 3. If a linked sample exists, the sample's scope is STRICTLY AUTHORITATIVE.
 *    Stale/contradictory report metadata (labId, projectCode) never overrides linked sample scope.
 * 4. If no linked sample exists (orphaned report), falls back to report metadata.
 * 5. Avoids treating sampleLabId (human sample identifier) as a laboratory authority.
 */
function isReportAuthorized(user, report, sample) {
    if (!user || user.isActive === false || user.status === 'INACTIVE') return false;
    const scopeGuard = require('../utils/scopeGuard');
    if (scopeGuard.hasGlobalAccess(user)) return true;

    if (sample) {
        return scopeGuard.canAccessEntity(user, sample, { labField: 'labId', altLabField: 'assignedLab' });
    }

    // Orphaned report fallback: evaluate against report metadata
    return scopeGuard.canAccessEntity(user, report, { labField: 'labId', altLabField: 'assignedLab' });
}

const reportSelectFields = {
    id: true,
    sampleId: true,
    sampleLabId: true,
    labId: true,
    version: true,
    status: true,
    firstName: true,
    surname: true,
    phone: true,
    projectCode: true,
    projectName: true,
    generatedBy: true,
    generatedAt: true,
    publishedAt: true,
    amendmentWithdrawals:{select:{amendmentId:true,createdAt:true}},
    shareLinks: {
        where: { isRevoked: false },
        select: { id: true, expiresAt: true }
    }
};

// ─── INTERNAL ENDPOINTS ──────────────────────────────────

/**
 * POST /api/reports/generate/:sampleId
 * Generate a report for a sample. Creates a PUBLISHED report.
 */
async function generateReport(req, res) {
    try {
        const { sampleId } = req.params;

        // Check if sample exists
        const sample = await prisma.sample.findUnique({ where: { id: sampleId } });
        if (!sample) {
            return res.status(404).json({ error: 'Sample not found' });
        }

        // S06: Lab Scope Check
        const scopeGuard = require('../utils/scopeGuard');
        if (!scopeGuard.canAccessEntity(req.user, sample, { labField: 'labId', altLabField: 'assignedLab' })) {
            return res.status(403).json({ error: 'Access denied: Sample not in your Lab scope' });
        }

        // Freeze eligibility, reviewed values, QC caveats and the report together.
        const report = await prisma.$transaction(async tx => {
            const currentSample = await tx.sample.findUnique({ where: { id: sampleId },
                include: { workItems: true, results: { where: { isCurrent: true } } } });
            if (!scopeGuard.canAccessEntity(req.user, currentSample, { labField: 'labId', altLabField: 'assignedLab' })) {
                throw Object.assign(new Error('Access denied: Sample not in your Lab scope'), { statusCode: 403 });
            }
            await require('../services/resultEvidenceService').assertNoPreparationRevert(tx, sampleId);
            const batchIds = [...new Set(currentSample.results.flatMap(result => linkedBatchIds(result, currentSample.workItems)))];
            const qcBatches = batchIds.length ? await tx.batch.findMany({ where: { id: { in: batchIds } },
                include: require('../services/qcRunViewService').QC_RUN_INCLUDE }) : [];
            const { qcModes, qcModeEvidence } = await resolveReportingModes(currentSample, qcBatches, { db: tx });
            const { qcGates, qcAcknowledgements } = await require('../services/qcGateService').resolveForSample(currentSample, qcBatches, tx);
            const { canPublish } = require('../services/workEligibility');
            const { SPECTRAL_ACQUISITION_CODES } = require('../config/spectralAcquisition');
            const spectralItemIds = currentSample.workItems.filter(item => SPECTRAL_ACQUISITION_CODES.includes(item.analysis)).map(item => item.id);
            const spectralScans = spectralItemIds.length ? await tx.spectralData.findMany({ where: {
                sampleId, workItemId: { in: spectralItemIds }, isCurrent: true, status: 'APPROVED'
            } }) : [];
            const originalCheck=canPublish(currentSample,null,req.user,{qcBatches,qcModes,qcGates,qcAcknowledgements,spectralScans});
            if(!originalCheck.allowed && originalCheck.code!=='ACCEPTED_ITEM_WITHOUT_VALID_RESULT') {
                throw Object.assign(new Error(originalCheck.reason),{statusCode:originalCheck.code==='PERMISSION_DENIED'?403:409,
                    publishCheck:originalCheck,qcModeEvidence});
            }
            const reportedSelectionProof = await require('../services/reportedValueReadService').readSampleReportedValues(tx,currentSample);
            Object.assign(qcGates,reportedSelectionProof.qcGates); Object.assign(qcAcknowledgements,reportedSelectionProof.qcAcknowledgements);
            for(const [id,gate] of Object.entries(reportedSelectionProof.qcGates)) qcModes[id]=gate.mode;
            const publishCheck = canPublish(currentSample, null, req.user, { qcBatches, qcModes, qcGates, qcAcknowledgements, spectralScans, reportedSelectionProof });
            if (!publishCheck.allowed) {
                const statusCode = publishCheck.code === 'PERMISSION_DENIED' ? 403 : 409;
                throw Object.assign(new Error(publishCheck.reason), { statusCode, publishCheck, qcModeEvidence });
            }
            require('../services/reportContentEvidence').assertApprovalEvidence(currentSample);
            // Simple version: no report before the auditor's yes for this approval. The full version is not asked.
            const auditorRelease = await require('../services/auditorReleaseService').assertReleased(tx, currentSample);
            const revisionService = require('../services/reportRevisionService');
            const revisionEvidence = await revisionService.resolveRevisionAmendment(tx, { sample: currentSample, amendmentId: req.body?.amendmentId });
            const maxReport = await tx.report.findFirst({ where: { sampleId }, orderBy: { version: 'desc' } });
            const version = (maxReport?.version || 0) + 1;
            const publishedAt = new Date();
            const retention = await require('../services/sampleRetentionService').retainAtPublication(tx, currentSample, publishedAt);
            const lab = await tx.lab.findFirst({ where: { OR: [{ id: currentSample.assignedLab || currentSample.labId },
                { code: currentSample.assignedLab || currentSample.labId }] } });
            const identity = await allocateReportIdentity(tx, { sampleId, lab, publishedAt,
                resolveFormat: () => policyService.get(lab.id, 'report.numberFormat', { db: tx }) });
            const policySnapshot = await policyService.snapshot(lab.id, { db: tx });
            const { content, searchKeys, approvalPassEvidence } = await assembleReport(sampleId, req.user, { db: tx, qcBatches, qcModes, qcModeEvidence, qcGates, qcAcknowledgements, reportedSelectionProof,
                basis: req.body?.basis });
            content.policy = { version: policySnapshot.version, presetCode: policySnapshot.presetCode,
                reportNumberFormat: policySnapshot.values['report.numberFormat'], qcModes, qcModeEvidence };
            content.reportNumber = displayNumber(identity.reportNumberBase, identity.revision);
            content.publication = { ...identity, publishedAt: publishedAt.toISOString(), status: 'PUBLISHED',
                issuer: { username: req.user.username, name: req.user.name || req.user.username, role: req.user.role || null } };
            content.publication.retention = { days: retention.days, retainUntil: retention.retainUntil.toISOString() };
            if (revisionEvidence) revisionService.applyRevision(content, { ...revisionEvidence, locale: content.meta?.locale,
                statementPolicy: await policyService.get(lab.id, 'report.amendedStatement', { db: tx }) });
            // Freeze client-facing wording only for this newly issued version.
            const presentation = require('../services/certificatePresentation').freezeCertificatePresentation(content, { approvalPassEvidence, auditorRelease });
            // #478: the laboratory's missing-method rule can stop the issue (the default).
            const [blocking] = presentation.blocking || [];
            if (blocking) throw Object.assign(new Error(blocking.message), { statusCode: 409, code: blocking.code,
                details: { parameters: blocking.parameters } });
            await tx.reportShareLink.updateMany({
                where: { isRevoked: false, report: { sampleId, status: 'PUBLISHED' } },
                data: { isRevoked: true, revokedAt: publishedAt, revokedBy: req.user.username }
            });
            await tx.report.updateMany({
                where: { sampleId, status: 'PUBLISHED' },
                data: { status: 'SUPERSEDED' }
            });
            return tx.report.create({
                data: {
                    sampleId,
                    labId: currentSample.assignedLab || currentSample.labId || null,
                    version,
                    reportNumberBase: identity.reportNumberBase,
                    revision: identity.revision,
                    policyVersion: policySnapshot.version,
                    supersedesReportId: revisionEvidence?.predecessor.id || null,
                    amendmentId: revisionEvidence?.amendment.id || null,
                    amendmentReason: revisionEvidence?.amendment.reason || null,
                    amendmentAuthorizedBy: revisionEvidence?.amendment.authorizedBy || null,
                    issuedBy: req.user?.username || 'system',
                    approvedBy: currentSample.approvedBy || null,
                    status: 'PUBLISHED',
                    content: JSON.stringify(content),
                    generatedBy: req.user?.username || 'system',
                    publishedAt,
                    ...searchKeys
                }
            });
        });

        // Audit log
        try {
            await prisma.auditLog.create({
                data: {
                    id: crypto.randomUUID(),
                    entity: 'REPORT',
                    entityId: report.id,
                    sampleId,
                    action: 'REPORT_GENERATED',
                    performedBy: req.user?.id || 'system',
                    performedByName: req.user?.name || req.user?.username || 'System',
                    details: `Official Certificate of Analysis report version ${report.version} generated.`
                }
            });
        } catch (e) { /* audit is best-effort */ }

        res.json({
            id: report.id,
            version: report.version,
            status: report.status,
            sampleId: report.sampleId,
            sampleLabId: report.sampleLabId,
            generatedAt: report.generatedAt,
            generatedBy: report.generatedBy,
            warnings: JSON.parse(report.content).presentation.warnings
        });
    } catch (err) {
        if (err.code === 'P2002' && String(err.meta?.target || err.message).includes('amendmentId')) {
            return res.status(409).json({ error: 'This amendment has already issued a revision.', code: 'AMENDMENT_ALREADY_CONSUMED' });
        }
        if (err.code === 'P2002') {
            return res.status(409).json({ error: 'The report number was already issued.', code: 'REPORT_NUMBER_CONFLICT' });
        }
        if (err.statusCode) {
            const { code, workItemIds, params, gate, acknowledgementRequired } = err.publishCheck || {};
            return res.status(err.statusCode).json({ error: err.message, ...err.details, code: code || err.code, workItemIds, params, gate, acknowledgementRequired,
                ...(err.qcModeEvidence && { qcModeEvidence: err.qcModeEvidence }) });
        }
        console.error('[Report] Generate error:', err);
        res.status(500).json({ error: err.message || 'Failed to generate report' });
    }
}

/**
 * GET /api/reports/:reportId
 * Fetch a report with its full content.
 */
async function getReport(req, res) {
    try {
        const { reportId } = req.params;
        const report = await prisma.report.findUnique({
            where: { id: reportId },
            include: {
                shareLinks: {
                    where: { isRevoked: false },
                    select: { id: true, expiresAt: true, createdAt: true, createdBy: true }
                }
            }
        });

        if (!report) {
            return res.status(404).json({ error: 'Report not found' });
        }

        // Shared authoritative Report Scope Check
        const sample = report.sampleId ? await prisma.sample.findUnique({ where: { id: report.sampleId } }) : null;
        if (!isReportAuthorized(req.user, report, sample)) {
            return res.status(403).json({ error: 'Access denied: Report not in your Lab scope' });
        }

        // R1: External and general viewers can only view PUBLISHED reports
        if (['EXTERNAL_VIEWER', 'VIEWER'].includes(req.user?.role) && report.status !== 'PUBLISHED') {
            return res.status(403).json({ error: 'Access denied: Only published reports are viewable by external viewers' });
        }

        res.json({
            ...report,
            withdrawal:await readReportWithdrawal(prisma,report),
            content: report.content ? (typeof report.content === 'string' ? JSON.parse(report.content) : report.content) : null
        });
    } catch (err) {
        console.error('[Report] Get error:', err);
        if(err.statusCode)return res.status(err.statusCode).json({error:err.message,code:err.code});
        res.status(500).json({ error: 'Failed to fetch report' });
    }
}

/**
 * GET /api/reports/sample/:sampleId
 * Get latest published report for a sample.
 */
async function getReportBySample(req, res) {
    try {
        const { sampleId } = req.params;

        const sample = await prisma.sample.findUnique({ where: { id: sampleId } });
        if (!sample) {
            return res.status(404).json({ error: 'Sample not found' });
        }

        // S24: Lab Scope Check
        const scopeGuard = require('../utils/scopeGuard');
        if (!scopeGuard.canAccessEntity(req.user, sample, { labField: 'labId', altLabField: 'assignedLab' })) {
            return res.status(403).json({ error: 'Access denied: Sample not in your Lab scope' });
        }

        let report = await prisma.report.findFirst({
            where: { sampleId, status: { in: ['PUBLISHED', 'APPROVED'] } },
            orderBy: { version: 'desc' }
        });

        // Non-external users can fall back to latest draft report
        if (!report && !['EXTERNAL_VIEWER', 'VIEWER'].includes(req.user?.role)) {
            report = await prisma.report.findFirst({
                where: { sampleId },
                orderBy: { version: 'desc' }
            });
        }

        if (!report) {
            return res.json(null);
        }

        res.json({
            ...report,
            withdrawal:await readReportWithdrawal(prisma,report),
            content: report.content ? (typeof report.content === 'string' ? JSON.parse(report.content) : report.content) : null
        });
    } catch (err) {
        console.error('[Report] Get by sample error:', err);
        if(err.statusCode)return res.status(err.statusCode).json({error:err.message,code:err.code});
        res.status(500).json({ error: 'Failed to fetch report' });
    }
}

/**
 * GET /api/reports/search
 * Search reports by name, phone, project, labId, sampleId.
 */
async function searchReports(req, res) {
    try {
        const { q, status, page = 1, limit = 25, projectId, sampleId, client } = req.query;
        const skip = (parseInt(page) - 1) * parseInt(limit);

        const where = {};

        const scopeGuard = require('../utils/scopeGuard');
        const projectPolicyService = require('../services/projectPolicyService');
        const isGlobal = scopeGuard.hasGlobalAccess(req.user);

        // Fail-closed for inactive or missing user
        if (!req.user || req.user.isActive === false || req.user.status === 'INACTIVE') {
            return res.json({ reports: [], pagination: { total: 0, page: parseInt(page), limit: parseInt(limit), pages: 0 } });
        }

        const userRole = req.user.role;
        const userLab = req.user.labId;
        const userProjects = req.user.projects ? (typeof req.user.projects === 'string' ? JSON.parse(req.user.projects) : req.user.projects) : [];
        const userCountries = req.user.countries ? (typeof req.user.countries === 'string' ? JSON.parse(req.user.countries) : req.user.countries) : [];

        // Status filter: External viewers are locked to PUBLISHED reports
        if (['EXTERNAL_VIEWER', 'VIEWER'].includes(userRole)) {
            where.status = 'PUBLISHED';
        } else if (status) {
            if (status === 'ALL' || status === '*') {
                // Discover all report versions (PUBLISHED, SUPERSEDED, DRAFT, etc.)
                delete where.status;
            } else {
                where.status = status;
            }
        } else {
            where.status = 'PUBLISHED'; // Default to published
        }

        const andClauses = [];

        if (projectId) {
            const childCodes = projectPolicyService.getProgrammeChildProjectCodes(projectId);
            const candidateCodes = childCodes.length > 0 ? [String(projectId), ...childCodes] : [String(projectId)];

            // Resolve matching project codes/IDs without invalid relation references on Report
            const matchingProjects = await prisma.project.findMany({
                where: {
                    OR: [
                        { id: { in: candidateCodes } },
                        { code: { in: candidateCodes } }
                    ]
                },
                select: { id: true, code: true }
            });

            const allCodes = new Set(candidateCodes);
            matchingProjects.forEach(p => {
                if (p.code) allCodes.add(p.code);
                if (p.id) allCodes.add(p.id);
            });
            const codesList = Array.from(allCodes);

            const matchingSamples = await prisma.sample.findMany({
                where: {
                    OR: [
                        { projectCode: { in: codesList } },
                        { projectId: { in: codesList } }
                    ]
                },
                select: { id: true }
            });
            const matchingSampleIds = matchingSamples.map(s => s.id);

            andClauses.push({
                OR: [
                    { projectCode: { in: codesList } },
                    ...(matchingSampleIds.length > 0 ? [{ sampleId: { in: matchingSampleIds } }] : [])
                ]
            });
        }

        if (sampleId) {
            const sid = String(sampleId).trim();
            const matchingSamples = await prisma.sample.findMany({
                where: {
                    OR: [
                        { id: sid },
                        { labId: sid },
                        { originalId: sid }
                    ]
                },
                select: { id: true, labId: true }
            });
            const sids = [sid, ...matchingSamples.map(s => s.id)];
            const labIds = [sid, ...matchingSamples.map(s => s.labId).filter(Boolean)];
            andClauses.push({
                OR: [
                    { sampleId: { in: sids } },
                    { sampleLabId: { in: labIds } }
                ]
            });
        }

        if (client && client.trim()) {
            const cTerm = client.trim();
            andClauses.push({
                OR: [
                    { firstName: { contains: cTerm } },
                    { surname: { contains: cTerm } }
                ]
            });
        }

        // Full-text search across denormalized keys and sample originalId
        if (q && q.trim()) {
            const term = q.trim();
            const isPhone = /^\d+$/.test(term.replace(/[+\-\s()]/g, ''));

            // Check if term matches any original field ID on sample
            const origSamples = await prisma.sample.findMany({
                where: { originalId: { contains: term } },
                select: { id: true }
            });
            const origSampleIds = origSamples.map(s => s.id);

            const qOr = [
                { firstName: { contains: term } },
                { surname: { contains: term } },
                { projectCode: { contains: term } },
                { projectName: { contains: term } },
                { sampleLabId: { contains: term } },
                { sampleId: { contains: term } },
                ...(origSampleIds.length > 0 ? [{ sampleId: { in: origSampleIds } }] : [])
            ];

            if (isPhone) {
                qOr.push({ phoneNorm: { contains: term.replace(/\D/g, '') } });
            } else {
                qOr.push({ phone: { contains: term } });
            }
            andClauses.push({ OR: qOr });
        }

        if (andClauses.length > 0) {
            where.AND = andClauses;
        }

        // Global administrators query database directly
        if (isGlobal) {
            const [reports, total] = await Promise.all([
                prisma.report.findMany({
                    where,
                    select: reportSelectFields,
                    orderBy: { generatedAt: 'desc' },
                    skip,
                    take: parseInt(limit)
                }),
                prisma.report.count({ where })
            ]);

            return res.json({
                reports,
                pagination: {
                    total,
                    page: parseInt(page),
                    limit: parseInt(limit),
                    pages: Math.ceil(total / parseInt(limit))
                }
            });
        }

        // Non-global users: Validate role scope presence (fail-closed if no scope assigned)
        const isNationalRole = userRole === 'MASTER_USER' || userRole === 'COUNTRY_ADMIN';
        const isProjectRole = userRole === 'PROJECT_MANAGER' || userRole === 'EXTERNAL_VIEWER' || userRole === 'VIEWER';
        const hasScope = (isNationalRole && Array.isArray(userCountries) && userCountries.length > 0) ||
                         (isProjectRole && Array.isArray(userProjects) && userProjects.length > 0) ||
                         Boolean(userLab);

        if (!hasScope) {
            return res.json({
                reports: [],
                pagination: { total: 0, page: parseInt(page), limit: parseInt(limit), pages: 0 }
            });
        }

        // Fetch candidate reports matching user filters
        const candidateReports = await prisma.report.findMany({
            where,
            select: {
                id: true,
                sampleId: true,
                labId: true,
                projectCode: true,
                generatedAt: true
            },
            orderBy: { generatedAt: 'desc' }
        });

        const candidateSampleIds = [...new Set(candidateReports.map(r => r.sampleId).filter(Boolean))];

        // Authoritative linked sample resolution: sample scope determines report access
        const candidateSamples = candidateSampleIds.length > 0
            ? await prisma.sample.findMany({
                where: { id: { in: candidateSampleIds } }
            })
            : [];
        const sampleMap = new Map(candidateSamples.map(s => [s.id, s]));

        // Filter: every report is authorized via the exact same authoritative helper isReportAuthorized(req.user, r, sample)
        const authorizedReports = candidateReports.filter(r => {
            const sample = r.sampleId ? sampleMap.get(r.sampleId) || null : null;
            return isReportAuthorized(req.user, r, sample);
        });

        const total = authorizedReports.length;
        const pagedIds = authorizedReports.slice(skip, skip + parseInt(limit)).map(r => r.id);

        const reports = pagedIds.length > 0
            ? await prisma.report.findMany({
                where: { id: { in: pagedIds } },
                select: reportSelectFields,
                orderBy: { generatedAt: 'desc' }
            })
            : [];

        res.json({
            reports,
            pagination: {
                total,
                page: parseInt(page),
                limit: parseInt(limit),
                pages: Math.ceil(total / parseInt(limit))
            }
        });
    } catch (err) {
        console.error('[Report] Search error:', err);
        res.status(500).json({ error: 'Search failed' });
    }
}

// ─── SHARING ENDPOINTS ───────────────────────────────────

/**
 * POST /api/reports/:reportId/share
 * Create a share link for a report.
 */
async function createShareLink(req, res) {
    try {
        const { reportId } = req.params;
        const { expiresInDays = 30 } = req.body;

        if (!['LAB_MANAGER', 'MASTER_USER', 'SUPER_ADMIN'].includes(req.user?.role)) {
            return res.status(403).json({ error: 'Access denied: Only managers can create report share links' });
        }

        const report = await prisma.report.findUnique({ where: { id: reportId } });
        if (!report) {
            return res.status(404).json({ error: 'Report not found' });
        }

        const sample = report.sampleId ? await prisma.sample.findUnique({ where: { id: report.sampleId } }) : null;
        if (!isReportAuthorized(req.user, report, sample)) {
            return res.status(403).json({ error: 'Access denied: Report not in your Lab scope' });
        }

        if (report.status !== 'PUBLISHED') {
            return res.status(400).json({ error: 'Only published reports can be shared' });
        }

        // Generate strong random token
        const token = generateToken();
        const tokenHashed = hashToken(token);

        const expiresAt = expiresInDays
            ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
            : null;

        // Wave 1 #2: the link and its audit record are written together, or not at all.
        const link = await prisma.$transaction(async tx => {
            const created = await tx.reportShareLink.create({
                data: {
                    reportId,
                    tokenHash: tokenHashed,
                    expiresAt,
                    createdBy: req.user?.username || 'system'
                }
            });
            await tx.auditLog.create({ data: shareAudit(req.user, 'REPORT_SHARED', report, sample, {
                reportId, linkId: created.id, expiresAt: created.expiresAt }) });
            return created;
        });

        // Build public URL
        const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
        const publicUrl = `${baseUrl}/report/${token}`;

        res.json({
            linkId: link.id,
            token, // Only returned once, never stored
            publicUrl,
            expiresAt: link.expiresAt,
            createdAt: link.createdAt
        });
    } catch (err) {
        console.error('[Report] Share error:', err);
        res.status(500).json({ error: 'Failed to create share link' });
    }
}

/**
 * GET /api/reports/:reportId/links
 * List all share links for a report.
 */
async function listShareLinks(req, res) {
    try {
        const { reportId } = req.params;
        const report = await prisma.report.findUnique({ where: { id: reportId } });
        if (!report) {
            return res.status(404).json({ error: 'Report not found' });
        }

        const sample = report.sampleId ? await prisma.sample.findUnique({ where: { id: report.sampleId } }) : null;
        if (!isReportAuthorized(req.user, report, sample)) {
            return res.status(403).json({ error: 'Access denied: Report not in your Lab scope' });
        }

        const links = await prisma.reportShareLink.findMany({
            where: { reportId },
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                expiresAt: true,
                isRevoked: true,
                createdBy: true,
                createdAt: true,
                revokedAt: true,
                revokedBy: true,
                _count: { select: { accessLogs: true } }
            }
        });

        res.json(links);
    } catch (err) {
        console.error('[Report] List links error:', err);
        res.status(500).json({ error: 'Failed to list share links' });
    }
}

/**
 * POST /api/reports/links/:linkId/revoke
 * Revoke a share link.
 */
async function revokeShareLink(req, res) {
    try {
        const { linkId } = req.params;
        const link = await prisma.reportShareLink.findUnique({ where: { id: linkId } });

        if (!link) {
            return res.status(404).json({ error: 'Link not found' });
        }
        if (link.isRevoked) {
            return res.status(400).json({ error: 'Link already revoked' });
        }

        const report = await prisma.report.findUnique({ where: { id: link.reportId } });
        if (report) {
            const sample = report.sampleId ? await prisma.sample.findUnique({ where: { id: report.sampleId } }) : null;
            if (!isReportAuthorized(req.user, report, sample)) {
                return res.status(403).json({ error: 'Access denied: Report not in your Lab scope' });
            }
        }

        const sample = report?.sampleId ? await prisma.sample.findUnique({ where: { id: report.sampleId } }) : null;
        // Wave 1 #2: revoking and its audit record are written together, or not at all.
        await prisma.$transaction(async tx => {
            await tx.reportShareLink.update({
                where: { id: linkId },
                data: {
                    isRevoked: true,
                    revokedAt: new Date(),
                    revokedBy: req.user?.username || 'system'
                }
            });
            await tx.auditLog.create({ data: shareAudit(req.user, 'REPORT_LINK_REVOKED', report, sample,
                { linkId, reportId: link.reportId }) });
        });

        res.json({ success: true });
    } catch (err) {
        console.error('[Report] Revoke error:', err);
        res.status(500).json({ error: 'Failed to revoke link' });
    }
}

// ─── PUBLIC ENDPOINTS ────────────────────────────────────

/**
 * GET /api/reports/public/:token
 * Public HTML report access via token.
 */
async function getPublicReport(req, res) {
    try {
        const { token } = req.params;
        const tokenHashed = hashToken(token);

        const link = await prisma.reportShareLink.findUnique({
            where: { tokenHash: tokenHashed },
            include: { report: true }
        });

        if (!link) {
            return res.status(404).json({ error: 'Report not found or link invalid' });
        }

        await logPublicAccess(link, req);
        const conflict = publicLinkConflict(link);
        if (conflict) return res.status(conflict.code==='REPORT_WITHDRAWN'?409:410).json(await publicTombstone(conflict, link.report));

        const report = link.report;
        res.json({
            id: report.id,
            sampleId: report.sampleId,
            sampleLabId: report.sampleLabId,
            version: report.version,
            status: report.status,
            generatedAt: report.generatedAt,
            content: report.content ? JSON.parse(report.content) : null
        });
    } catch (err) {
        console.error('[Report] Public access error:', err);
        res.status(500).json({ error: 'Failed to load report' });
    }
}

/**
 * GET /api/reports/public/:token/pdf
 * Public PDF report download using PDFKit.
 */
async function getPublicReportPdf(req, res) {
    try {
        const { token } = req.params;
        const tokenHashed = hashToken(token);

        const link = await prisma.reportShareLink.findUnique({
            where: { tokenHash: tokenHashed },
            include: { report: true }
        });

        if (!link) {
            return res.status(404).json({ error: 'Report not found or link invalid' });
        }
        await logPublicAccess(link, req);
        const conflict = publicLinkConflict(link);
        if (conflict) return res.status(conflict.code==='REPORT_WITHDRAWN'?409:410).json(await publicTombstone(conflict, link.report));

        const report = link.report;
        const content = report.content ? (typeof report.content === 'string' ? JSON.parse(report.content) : report.content) : null;

        if (!content) {
            return res.status(404).json({ error: 'Report content not available' });
        }

        const sampleId = content.sample?.labId || content.sample?.originalId || report.sampleId || 'Report';
        const pdfBuffer = await generateReportPdfBuffer(content, await pdfPublication(report));

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="SoilFER_Report_${sampleId}_v${report.version}.pdf"`,
            'Content-Length': pdfBuffer.length
        });
        return res.send(pdfBuffer);
    } catch (err) {
        console.error('[Report] PDF generation error:', err);
        return res.status(500).json({ error: 'Failed to generate PDF' });
    }
}

/**
 * GET /api/reports/:reportId/pdf
 * Authenticated PDF download for a specific report ID.
 */
async function getReportPdf(req, res) {
    try {
        const { reportId } = req.params;
        const report = await prisma.report.findUnique({ where: { id: reportId } });
        if (!report) {
            return res.status(404).json({ error: 'Report not found' });
        }

        // Scope and published check
        const sample = report.sampleId ? await prisma.sample.findUnique({ where: { id: report.sampleId } }) : null;
        if (!isReportAuthorized(req.user, report, sample)) {
            return res.status(403).json({ error: 'Access denied: Report not in your scope' });
        }

        if (['EXTERNAL_VIEWER', 'VIEWER'].includes(req.user?.role) && report.status !== 'PUBLISHED') {
            return res.status(403).json({ error: 'Access denied: Only published reports are downloadable' });
        }

        const content = report.content ? (typeof report.content === 'string' ? JSON.parse(report.content) : report.content) : null;
        if (!content) {
            return res.status(404).json({ error: 'Report content not available' });
        }

        const sampleId = content.sample?.labId || content.sample?.originalId || report.sampleId || 'Report';
        const pdfBuffer = await generateReportPdfBuffer(content, await pdfPublication(report));

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `inline; filename="SoilFER_Report_${sampleId}_v${report.version}.pdf"`,
            'Content-Length': pdfBuffer.length
        });
        return res.send(pdfBuffer);
    } catch (err) {
        console.error('[Report] PDF get error:', err);
        if(err.statusCode)return res.status(err.statusCode).json({error:err.message,code:err.code});
        return res.status(500).json({ error: 'Failed to generate PDF' });
    }
}

/**
 * GET /api/reports/sample/:sampleId/pdf
 * Authenticated PDF generation for a sample (uses published report or assembles on-the-fly).
 */
async function getSampleReportPdf(req, res) {
    try {
        const { sampleId } = req.params;
        const sample = await prisma.sample.findUnique({ where: { id: sampleId } });
        if (!sample) return res.status(404).json({ error: 'Sample not found' });
        if (!isReportAuthorized(req.user, null, sample)) {
            return res.status(403).json({ error: 'Access denied: Sample not in your Lab scope' });
        }
        let report = await prisma.report.findFirst({
            where: { sampleId, status: 'PUBLISHED' },
            orderBy: { version: 'desc' }
        });

        // Wave 1 #2: a certificate exists only as a published report. Never build a
        // fresh one here: the sample may be unapproved, refused or withdrawn.
        const content = report?.content ? (typeof report.content === 'string' ? JSON.parse(report.content) : report.content) : null;
        if (!content) {
            return res.status(404).json({ error: 'No published report available for this sample', code: 'NO_PUBLISHED_REPORT' });
        }

        const sId = content.sample?.labId || content.sample?.originalId || sampleId;
        const pdfBuffer = await generateReportPdfBuffer(content, await pdfPublication(report));

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `inline; filename="SoilFER_Certificate_${sId}.pdf"`,
            'Content-Length': pdfBuffer.length
        });
        return res.send(pdfBuffer);
    } catch (err) {
        console.error('[Report] Sample PDF error:', err);
        if(err.statusCode) return res.status(err.statusCode).json({error:err.message,code:err.code,...err.details});
        return res.status(500).json({ error: err.message || 'Failed to generate PDF' });
    }
}

module.exports = {
    generateReport,
    getReport,
    getReportPdf,
    getReportBySample,
    getSampleReportPdf,
    searchReports,
    createShareLink,
    listShareLinks,
    revokeShareLink,
    getPublicReport,
    getPublicReportPdf
};
