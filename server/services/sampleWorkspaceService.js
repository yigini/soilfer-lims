const prisma = require('../prisma');
const scopeGuard = require('../utils/scopeGuard');
const { hasPermission } = require('../config/roles');
const sampleHolds = require('./sampleHoldService');
const { QC_RUN_INCLUDE } = require('./qcRunViewService');
const qcGateService = require('./qcGateService');

const TEXTURE_ALIASES = new Set([
    'TEXTURE',
    'SOIL_PSD_TEXTURE',
    'SOIL_TEXTURE',
    'PSA',
    'pSA',
    'Particle Size Analysis'
]);
const DERIVED_TEXTURE_FRACTIONS = ['SAND', 'SILT', 'CLAY'];
// #520: work items that no longer count as active laboratory tasks.
const CLOSED_TASK_STATUSES = new Set(['WAIVED', 'CANCELLED']);
const ASSIGNABLE_SAMPLE_STATES = ['ACCEPTED', 'PROCESSING', 'SUBMITTED_PARTIAL'];

/**
 * Sample Workspace Projection Service
 * Provides the unified read model for the 5-tab Sample Workspace:
 * 1. Work & results
 * 2. Review
 * 3. Sample & request
 * 4. Reports
 * 5. History
 * 
 * Complies with Section 4, 15, 16.1 of sample-page-redesign-plan.md
 */
class SampleWorkspaceService {
    /**
     * Build the complete sample workspace projection
     * @param {string} sampleId - Sample ID or originalId
     * @param {object} user - Authenticated user context
     * @returns {Promise<object>} Unified workspace view
     */
    static async getWorkspaceData(sampleId, user) {
        return this.getWorkspace(sampleId, user);
    }

    static async getSampleWorkspace(sampleId, user) {
        return this.getWorkspace(sampleId, user);
    }

    static async getWorkspace(sampleId, user) {
        // 1. Fetch sample with all relations (canonical id match takes precedence over labId/originalId aliases)
        const sampleInclude = {
            project: true,
            workItems: {
                include: {
                    assignee: { select: { id: true, username: true, name: true, role: true } },
                    manager: { select: { id: true, username: true, name: true } },
                    methodology: true,
                    batch: {
                        include: QC_RUN_INCLUDE
                    },
                    spectralScans: true,
                    draft: true,
                    workAttempts: {
                        select: { id: true, attemptNo: true, status: true, author: true, authorName: true,
                            materialAliquot: true, aliquotId: true, executedMethodRevision: true, createdAt: true },
                        orderBy: { attemptNo: 'asc' }
                    }
                }
            },
            results: {
                where: { isCurrent: true }
            },
            orderRevisions: {
                include: {
                    lines: true
                },
                orderBy: { version: 'desc' }
            },
            amendments: {
                orderBy: { createdAt: 'desc' }
            }
        };

        let sample = await prisma.sample.findUnique({
            where: { id: String(sampleId) },
            include: sampleInclude
        });

        if (!sample) {
            sample = await prisma.sample.findFirst({
                where: {
                    OR: [
                        { originalId: String(sampleId) },
                        { labId: String(sampleId) }
                    ]
                },
                include: sampleInclude
            });
        }

        if (!sample) {
            const err = new Error(`Sample ${sampleId} not found`);
            err.statusCode = 404;
            err.code = 'SAMPLE_NOT_FOUND';
            throw err;
        }

        // 2. Enforce scope guard
        if (user && user.role && !scopeGuard.canAccessEntity(user, sample, { labField: 'labId', altLabField: 'assignedLab' })) {
            const err = new Error('Access denied: Sample not in your authorized laboratory scope');
            err.statusCode = 403;
            err.code = 'FORBIDDEN_SCOPE';
            throw err;
        }

        // R1: External viewers may only view samples in their granted projects
        if (user?.role === 'EXTERNAL_VIEWER') {
            let userProjects = [];
            try {
                userProjects = typeof user.projects === 'string' ? JSON.parse(user.projects) : (user.projects || []);
            } catch {
                userProjects = [];
            }
            if (userProjects.length > 0 && (!sample.projectCode || !userProjects.includes(sample.projectCode))) {
                const err = new Error('Access denied: Sample does not belong to your authorized projects');
                err.statusCode = 403;
                err.code = 'FORBIDDEN_PROJECT';
                throw err;
            }
        }

        // #190 pin6058381799: Result.attemptId is a guarded scalar, so resolve
        // it by its exact id from this already-authorized sample's attempts.
        // No parameter matching, fabricated identity or evidence fields.
        const resultAttempts = new Map(sample.workItems.flatMap(item => (item.workAttempts || []).map(attempt =>
            [attempt.id, { id: attempt.id, attemptNo: attempt.attemptNo, status: attempt.status }])));

        // 3. Fetch submissions for this sample
        const submissions = user?.role === 'EXTERNAL_VIEWER' ? [] : await prisma.submission.findMany({
            where: { sampleId: sample.id },
            orderBy: { submittedAt: 'desc' }
        });

        // 4. Fetch reports for this sample
        const reports = await prisma.report.findMany({
            where: { sampleId: sample.id },
            include: {
                shareLinks: {
                    where: { isRevoked: false }
                }
            },
            orderBy: { version: 'desc' }
        });

        // 5. Fetch catalogue analyses for friendly names and category mappings
        const catalogueAnalyses = await prisma.analysis.findMany({
            include: { category: true }
        });
        const analysisMap = {};
        for (const a of catalogueAnalyses) {
            analysisMap[a.code] = {
                code: a.code,
                name: a.name,
                category: a.category ? a.category.name : 'Analytical',
                unit: a.unit,
                isGate: ['DRYING', 'PREPARATION', 'SIEVING'].includes(a.code)
            };
        }

        // 6. Identity projection
        const isExpected = sample.status === 'EXPECTED';
        const receivedDateDisplay = sample.receptionDate 
            ? sample.receptionDate.toISOString() 
            : (isExpected ? 'Not yet received' : null);

        let parsedReceptionData = {};
        try {
            if (sample.receptionData) parsedReceptionData = JSON.parse(sample.receptionData);
        } catch (e) {
            parsedReceptionData = { raw: sample.receptionData };
        }

        let parsedFieldMetadata = {};
        try {
            if (sample.fieldMetadata) parsedFieldMetadata = JSON.parse(sample.fieldMetadata);
        } catch (e) {
            parsedFieldMetadata = {};
        }

        let parsedHistory = [];
        try {
            if (sample.history) parsedHistory = JSON.parse(sample.history);
        } catch (e) {
            parsedHistory = [];
        }

        // 7. Process Work Items & Check Evidence / QC
        const enrichedWorkItems = [];
        let historicalGapCount = 0;
        let activeQcFailCount = 0;
        // #553 #558: the simple version records no drying or grinding. Passing the work
        // closes those steps, so they are never work to assign or a prerequisite to chase.
        const simpleLab = await require('./labModeService').isSimple(sample.assignedLab || sample.labId);

        for (const item of sample.workItems) {
            const analysisMeta = analysisMap[item.analysis] || {
                code: item.analysis,
                name: item.analysis,
                category: item.category || 'Analytical',
                unit: null,
                isGate: ['DRYING', 'PREPARATION'].includes(item.analysis)
            };

            // Check linked results
            const itemResults = sample.results.filter(r => r.param === item.analysis || r.param.startsWith(item.analysis + '_'))
                .map(result => ({ ...result, attempt: resultAttempts.get(result.attemptId) || null }));
            const linkedScans = item.spectralScans.filter(s => s.isCurrent && !s.isDeleted);
            
            // Batch QC status
            const qcRows = await qcGateService.forWorkItem({ ...item, sample }, prisma);
            const qcChecks = qcRows.map(row => qcGateService.decision(row.gate));
            const qcRefused = qcChecks.find(row => !row.allowed);
            const qcStatus = qcRefused ? qcRefused.gate.value : qcRows[0]?.gate.value || 'NOT_REQUIRED';
            const qcDetails = { batchId: item.batchId, batchStatus: item.batch?.status,
                gates: qcRows, notes: item.batch?.notes || null };
            if (qcChecks.some(row => ['QC_GATE_FAILED', 'QC_GATE_REPEAT_ORDERED'].includes(row.code))) activeQcFailCount++;

            // S003 Historical Evidence Gap check:
            // Accepted analytical item with 0 results, 0 valid spectral scans, and no waiveReason
            const hasEvidence = itemResults.length > 0 || linkedScans.length > 0;
            const isOmitted = Boolean(item.waiveReason || item.status === 'WAIVED' || item.status === 'CANCELLED');
            const isGate = analysisMeta.isGate;
            
            let isHistoricalGap = false;
            if (!isGate && item.status === 'ACCEPTED' && !hasEvidence && !isOmitted) {
                isHistoricalGap = true;
                historicalGapCount++;
            }

            // Blocker evaluation
            const blockers = [];
            if (sample.status === 'ON_HOLD') {
                blockers.push('Sample is on administrative hold');
            }
            if (!simpleLab && !isGate && sample.dryingStatus !== 'DONE' && ['PH_H2O', 'EC', 'TEXTURE'].includes(item.analysis)) {
                blockers.push('Prerequisite Drying has not been completed');
            }
            if (!simpleLab && !isGate && sample.preparationStatus !== 'DONE') {
                blockers.push('Prerequisite Sample Preparation has not been completed');
            }
            if (qcStatus === 'QC_FAIL') {
                blockers.push('Batch QC evaluation failed');
            }
            if (isHistoricalGap) {
                blockers.push('Historical approval — evidence needs verification');
            }

            // Check if current user has private draft
            const userDraft = (item.draft && user && item.draft.userId === user.username) ? {
                id: item.draft.id,
                updatedAt: item.draft.updatedAt
            } : null;

            const isDerived = DERIVED_TEXTURE_FRACTIONS.includes(item.analysis);

            enrichedWorkItems.push({
                id: item.id,
                sampleId: item.sampleId,
                analysis: item.analysis,
                analysisName: analysisMeta.name,
                category: analysisMeta.category,
                isGate,
                isDerived,
                derivedFrom: isDerived ? 'TEXTURE' : null,
                // #525: the latest self-review flag (simple-mode labs only), shown next to the status.
                selfReview: (() => { try { const h = typeof item.history === 'string' ? JSON.parse(item.history) : item.history;
                    return Array.isArray(h) ? [...h].reverse().find(e => e?.action === 'SELF_REVIEW') || null : null; } catch { return null; } })(),
                status: item.status,
                priority: item.priority || sample.priority || 'NORMAL',
                assignedTo: item.assignedTo,
                assigneeName: item.assignee ? (item.assignee.name || item.assignee.username) : null,
                assignedBy: item.assignedBy,
                assignedAt: item.assignedAt,
                completedAt: item.completedAt,
                methodology: item.methodology ? {
                    id: item.methodology.id,
                    name: item.methodology.name,
                    code: item.methodology.code
                } : null,
                equipmentId: item.equipmentId,
                result: item.result,
                results: itemResults,
                spectralScans: linkedScans.map(s => ({
                    id: s.id,
                    scanType: s.scanType,
                    rawSpectrumPath: s.rawSpectrumPath,
                    wavenumberStart: s.wavenumberStart,
                    wavenumberEnd: s.wavenumberEnd,
                    isCurrent: s.isCurrent,
                    isValid: s.isValid,
                    createdAt: s.createdAt
                })),
                qcStatus,
                qcDetails,
                qcCanAccept: !qcRefused,
                qcGateCode: qcRefused?.code || null,
                qcAcknowledgementRequired: qcChecks.some(row => row.acknowledgementRequired),
                isHistoricalGap,
                blockers,
                reanalysisReason: item.reanalysisReason,
                waiveReason: item.waiveReason,
                reviewedBy: item.reviewedBy,
                reviewedAt: item.reviewedAt,
                reviewDecision: item.reviewDecision,
                draft: userDraft,
                attempts: (item.workAttempts || []).map(att => ({
                    id: att.id,
                    attemptNo: att.attemptNo,
                    status: att.status,
                    author: att.author,
                    authorName: att.authorName,
                    materialAliquot: att.materialAliquot,
                    aliquotId: att.aliquotId,
                    executedMethodRevision: att.executedMethodRevision,
                    createdAt: att.createdAt
                }))
            });
        }

        // 8. Order Lines and Revisions
        // 8. Order Lines and Revisions
        const allRevisions = sample.orderRevisions || [];
        const activeRevisions = allRevisions.filter(r => r.status === 'ACTIVE');
        const activeRevision = activeRevisions.length > 0 ? activeRevisions[0] : null;

        let orderIntegrityWarning = null;
        if (activeRevisions.length > 1) {
            orderIntegrityWarning = {
                code: 'MULTIPLE_ACTIVE_REVISIONS',
                message: `Multiple active order revisions (${activeRevisions.map(r => 'v' + r.version).join(', ')}) detected. Manager review required.`
            };
        } else if (allRevisions.length > 0 && !activeRevision) {
            orderIntegrityWarning = {
                code: 'NO_ACTIVE_REVISION',
                message: `No active order revision found. Latest revision v${allRevisions[0].version} is ${allRevisions[0].status}.`
            };
        }

        let orderLines = [];
        if (activeRevision && activeRevision.lines && activeRevision.lines.length > 0) {
            orderLines = activeRevision.lines.map(line => {
                const meta = analysisMap[line.analysis] || { name: line.analysis, category: 'Analytical' };
                const linkedItem = enrichedWorkItems.find(w => w.analysis === line.analysis && !CLOSED_TASK_STATUSES.has(w.status))
                    || enrichedWorkItems.find(w => w.analysis === line.analysis);
                return {
                    id: line.id,
                    analysis: line.analysis,
                    name: meta.name,
                    category: meta.category,
                    isRequired: line.isRequired,
                    status: line.status,
                    omissionReason: line.omissionReason,
                    omissionAuthorizedBy: line.omissionAuthorizedBy,
                    workItemId: linkedItem ? linkedItem.id : null,
                    workItemStatus: linkedItem ? linkedItem.status : null
                };
            });

            // Detect mismatch between active order lines and active analytical work items
            // #520: removed analyses stay as WAIVED (or CANCELLED) work items for
            // traceability, and cancelled/omitted order lines are no longer asked
            // for. Neither side counts them, so a reduced order matches its tasks.
            const orderAnalyses = activeRevision.lines
                .filter(l => !['CANCELLED', 'OMITTED'].includes(l.status))
                .map(l => l.analysis).sort();
            const analyticalTasks = enrichedWorkItems
                .filter(w => !['DRYING', 'PREPARATION', 'ARCHIVING', 'ARCH', 'Archive', 'DISPOSAL', 'DISP', 'Dispose'].includes(w.analysis))
                .filter(w => !CLOSED_TASK_STATUSES.has(w.status))
                .map(w => w.analysis)
                .sort();

            // When comparing, account for bidirectional texture equivalence:
            // 1. Map any alias to 'TEXTURE'
            let normOrder = orderAnalyses.map(a => TEXTURE_ALIASES.has(a) ? 'TEXTURE' : a);
            let normTasks = analyticalTasks.map(a => TEXTURE_ALIASES.has(a) ? 'TEXTURE' : a);

            // 2. If order has 'TEXTURE' and tasks have all 3 fractions (SAND, SILT, CLAY), fold tasks fractions to 'TEXTURE'
            const orderHasTexture = normOrder.includes('TEXTURE');
            const tasksHaveAllFractions = DERIVED_TEXTURE_FRACTIONS.every(f => normTasks.includes(f));
            if (orderHasTexture && tasksHaveAllFractions) {
                normTasks = normTasks.filter(a => !DERIVED_TEXTURE_FRACTIONS.includes(a));
                if (!normTasks.includes('TEXTURE')) normTasks.push('TEXTURE');
            }

            // 3. If tasks have 'TEXTURE' and order has all 3 fractions (SAND, SILT, CLAY), fold order fractions to 'TEXTURE'
            const tasksHaveTexture = normTasks.includes('TEXTURE');
            const orderHasAllFractions = DERIVED_TEXTURE_FRACTIONS.every(f => normOrder.includes(f));
            if (tasksHaveTexture && orderHasAllFractions) {
                normOrder = normOrder.filter(a => !DERIVED_TEXTURE_FRACTIONS.includes(a));
                if (!normOrder.includes('TEXTURE')) normOrder.push('TEXTURE');
            }

            normOrder.sort();
            normTasks.sort();

            const hasMismatch = normOrder.length !== normTasks.length ||
                normOrder.some((a, i) => a !== normTasks[i]);

            // Work is generated when a sample is accepted: before that, having no tasks is expected.
            const beforeAcceptance = ['EXPECTED', 'DRAFT', 'COLLECTED', 'RECEIVED', 'RECEIVED_REJECTED'].includes(sample.status);
            if (hasMismatch && !orderIntegrityWarning && !beforeAcceptance) {
                orderIntegrityWarning = {
                    code: 'ORDER_TASK_MISMATCH',
                    message: `Active Order Revision v${activeRevision.version} specifies ${orderAnalyses.length} analyses (${orderAnalyses.slice(0, 3).join(', ')}...) but ${analyticalTasks.length} laboratory tasks are active (${analyticalTasks.slice(0, 3).join(', ')}...). Lab manager reconciliation required.`,
                    orderAnalyses,
                    analyticalTasks
                };
            }
        } else {
            // Synthesize order lines from sample.requiredAnalyses or workItems
            let requiredList = [];
            try {
                if (sample.requiredAnalyses) requiredList = JSON.parse(sample.requiredAnalyses);
            } catch (e) {
                requiredList = [];
            }
            if (!Array.isArray(requiredList) || requiredList.length === 0) {
                requiredList = sample.workItems.filter(w => !['DRYING', 'PREPARATION'].includes(w.analysis)).map(w => w.analysis);
            }

            orderLines = requiredList.map(code => {
                const meta = analysisMap[code] || { name: code, category: 'Analytical' };
                const linkedItem = enrichedWorkItems.find(w => w.analysis === code);
                return {
                    id: `syn-${code}`,
                    analysis: code,
                    name: meta.name,
                    category: meta.category,
                    isRequired: true,
                    status: linkedItem && linkedItem.status === 'CANCELLED' ? 'CANCELLED' : (linkedItem && linkedItem.status === 'WAIVED' ? 'OMITTED' : 'ACTIVE'),
                    omissionReason: linkedItem ? linkedItem.waiveReason : null,
                    workItemId: linkedItem ? linkedItem.id : null,
                    workItemStatus: linkedItem ? linkedItem.status : null
                };
            });
        }

        // 9. Derive Canonical Counters (Parallel Facts per Section 16.5)
        const activeOrderLines = orderLines.filter(l => l.status === 'ACTIVE');
        const analyticalItems = enrichedWorkItems.filter(w => !w.isGate);
        const derivedItems = enrichedWorkItems.filter(w => w.isDerived);
        const gateItems = enrichedWorkItems.filter(w => w.isGate);
        
        const orderedCount = activeOrderLines.length;
        const recordedCount = analyticalItems.filter(w => ['COMPLETED', 'SUBMITTED', 'ACCEPTED'].includes(w.status)).length;
        const submittedCount = analyticalItems.filter(w => w.status === 'SUBMITTED').length;
        const acceptedCount = analyticalItems.filter(w => w.status === 'ACCEPTED' && !w.isHistoricalGap).length;
        const omittedCount = orderLines.filter(l => l.status === 'OMITTED' || l.status === 'CANCELLED').length + analyticalItems.filter(w => w.status === 'WAIVED').length;
        const blockedCount = analyticalItems.filter(w => w.blockers.length > 0).length;
        const unassignedCount = enrichedWorkItems.filter(w => !w.assignedTo && ['NOT_ASSIGNED', 'PENDING', 'UNASSIGNED'].includes(w.status) &&
            !(simpleLab && w.isGate)).length;

        // 10. Operational Gates
        // #558: a step the simple version closed without a record says so, instead of
        // reading as a completed checklist or as missing evidence.
        const gateView = require('./gateRecordView');
        const gateReceipt = analysis => gateView.gateReceipt(sample.workItems, analysis);
        const notRecorded = analysis => gateView.gateNotRecorded(sample.workItems, analysis);
        const gates = {
            simpleVersion: simpleLab,
            drying: {
                code: 'DRYING',
                label: 'Air Drying (40°C)',
                status: sample.dryingStatus || 'PENDING',
                isDone: sample.dryingStatus === 'DONE',
                isFailed: sample.dryingStatus === 'FAILED',
                receipt: gateReceipt('DRYING'),
                notRecorded: notRecorded('DRYING')
            },
            preparation: {
                code: 'PREPARATION',
                label: 'Sieving / Milling',
                status: sample.preparationStatus || 'PENDING',
                isDone: sample.preparationStatus === 'DONE',
                receipt: gateReceipt('PREPARATION'),
                notRecorded: notRecorded('PREPARATION')
            },
            allGatesPassed: sample.dryingStatus === 'DONE' && sample.preparationStatus === 'DONE'
        };

        // 11. Reports projection
        const publishedReports = reports.filter(r => r.status === 'PUBLISHED');
        if (user?.role === 'EXTERNAL_VIEWER' && publishedReports.length === 0) {
            const err = new Error('Access denied: Sample does not have an approved released report');
            err.statusCode = 403;
            err.code = 'REPORT_UNPUBLISHED';
            throw err;
        }
        const currentReleasedReport = publishedReports.length > 0 ? publishedReports[0] : null;

        // 12. Material Custody
        const isDisposed = sample.status === 'DISPOSED';
        const isArchived = sample.status === 'ARCHIVED';
        let parsedMetadata = {};
        try {
            if (sample.metadata) parsedMetadata = JSON.parse(sample.metadata);
        } catch (e) {
            parsedMetadata = {};
        }

        const receipt = await require('./custodyService').receiptView(prisma, sample);
        const custodyEvents = await require('./custodyService').list(prisma, sample.id, user);
        const lastLocationEvent = [...custodyEvents].reverse().find(event => !event.containerId && ['RECEIVED', 'MOVED', 'RETURNED', 'ISSUED', 'SENT_OUT', 'DISPOSED'].includes(event.type));
        const storage = lastLocationEvent?.toLocationId ? await prisma.inventoryLocation.findUnique({ where: { id: lastLocationEvent.toLocationId } }) : null;
        const materialCustody = {
            status: isDisposed ? 'DISPOSED' : (isArchived ? 'ARCHIVED' : (sample.status === 'EXPECTED' ? 'NOT_RECEIVED' : 'ACTIVE')),
            isDisposed,
            isArchived,
            receivedMass: sample.receivedMass,
            massWarningAcknowledged: sample.massWarningAcknowledged,
            moistureOnArrival: sample.moistureOnArrival,
            storageLocation: storage?.name || (!lastLocationEvent || lastLocationEvent.type === 'RECEIVED' ? parsedMetadata.archiveLocation || null : null),
            storageLocationId: storage?.id || null,
            carrierName: receipt.custodyCarrierName || null,
            trackingNumber: receipt.custodyTrackingNumber || null,
            handoverAt: receipt.custodyHandoverAt,
            receivingOfficerName: receipt.receivingOfficerName || sample.receivedBy || null,
            acknowledgement: receipt.custodyAcknowledgement || null,
            retainUntil: sample.retainUntil,
            events: custodyEvents
        };

        // 13. Integrity issues summary
        const hasHistoricalGap = historicalGapCount > 0;
        const missingTasks = activeOrderLines.filter(l => !l.workItemId).length > 0;
        const integrityIssues = [];

        if (hasHistoricalGap) {
            integrityIssues.push({
                code: 'HISTORICAL_EVIDENCE_GAP',
                severity: 'HIGH',
                message: 'Historical approval — evidence needs verification (accepted results lack recorded raw/spectral data)',
                count: historicalGapCount
            });
        }
        if (missingTasks) {
            integrityIssues.push({
                code: 'MISSING_WORK_ITEMS',
                severity: 'CRITICAL',
                message: 'Active order lines exist without generated laboratory work items'
            });
        }
        if (activeQcFailCount > 0) {
            integrityIssues.push({
                code: 'QC_BATCH_FAIL',
                severity: 'CRITICAL',
                message: 'One or more work items are blocked by a failed QC batch'
            });
        }
        const holds = await prisma.sampleHold.findMany({ where: { sampleId: sample.id }, orderBy: [{ raisedAt: 'asc' }, { id: 'asc' }] });
        const held = sampleHolds.isHeldSnapshot({ ...sample, holds });
        const holdReason = holds.find(hold => !hold.resolvedAt)?.reason || sampleHolds.legacyHoldState(sample).reason;
        if (held) {
            integrityIssues.push({
                code: 'AMBIGUOUS_PROVENANCE_HOLD',
                severity: 'CRITICAL',
                message: 'Resolve all sample holds before acceptance or assignment.',
                count: 1
            });
        }

        // 14. Action Capabilities (RBAC + Resource State Evaluation)
        const userRole = user?.role || 'VIEWER';
        const isManagerOrAdmin = ['LAB_MANAGER', 'SUPER_ADMIN', 'MASTER_USER'].includes(userRole);
        const isTechnician = ['LAB_TECHNICIAN', 'LAB_MANAGER', 'SUPER_ADMIN', 'MASTER_USER'].includes(userRole);
        const isReception = ['SAMPLE_RECEPTION', 'LAB_MANAGER', 'SUPER_ADMIN', 'MASTER_USER'].includes(userRole);

        const { canFinalApprove: evaluateFinalApproval } = require('./workEligibility');
        const { linkedBatchIds, resolveReportingModes } = require('./reportResultGovernance');
        const batchIds = [...new Set([...sample.workItems.map(item => item.batchId),
            ...sample.results.flatMap(result => linkedBatchIds(result, sample.workItems))].filter(Boolean))];
        const linkedBatches = await prisma.batch.findMany({ where: { id: { in: batchIds } }, include: QC_RUN_INCLUDE });
        const qcModes = await resolveReportingModes(sample, linkedBatches, { db: prisma });
        const qcEvidence = await qcGateService.resolveForSample(sample, linkedBatches, prisma);
        const finalApprovalEval = evaluateFinalApproval(
            sample,
            sample.workItems,
            activeRevision?.lines || orderLines || [],
            user,
            { qcBatches: linkedBatches, hasHistoricalGap, ...qcModes, ...qcEvidence }
        );
        const reviewEval = require('./workEligibility').canReview({ status: 'PENDING_REVIEW' }, sample, user, {
            qcGates: enrichedWorkItems.filter(item => item.status === 'SUBMITTED').flatMap(item => item.qcDetails.gates) });

        let issuedLabelCode = null, labelCodeRefusal = null;
        try { issuedLabelCode = await require('./sampleCodeService').issuedCode(sample, prisma); }
        catch (error) {
            if (!['AMBIGUOUS_LAB_OR_CODE', 'SAMPLE_CODE_CONFLICT'].includes(error.code)) throw error;
            // Historical identity review must remain accessible even when the
            // numbering authority refuses that identifier for label printing.
            labelCodeRefusal = error.code;
        }
        // #559: on the simple version the auditor's yes for this approval comes before any report.
        let auditorGate = null;
        try { await require('./auditorReleaseService').assertReleased(prisma, sample); }
        catch (error) {
            if (!['AUDITOR_OK_REQUIRED', 'AUDITOR_SAID_NO'].includes(error.code)) throw error;
            auditorGate = { code: error.code, message: error.message };
        }
        const finallyApproved = ['APPROVED', 'PUBLISHED', 'ARCHIVED'].includes(sample.status);
        const auditorWaiting = Boolean(auditorGate) && !isDisposed && acceptedCount > 0 && acceptedCount >= orderedCount && submittedCount === 0 && !hasHistoricalGap;
        const capabilities = {
            canReceive: {
                allowed: isReception && sample.status === 'EXPECTED',
                reason: sample.status !== 'EXPECTED' ? 'Sample already received' : (isReception ? null : 'Requires reception authority')
            },
            canAcceptIntake: {
                allowed: hasPermission(user, 'RECEIVE_SAMPLE') && ['EXPECTED', 'RECEIVED'].includes(sample.status) && !held,
                reason: held
                    ? `Ambiguous specimen identity: ${holdReason || 'Resolve all sample holds'}`
                    : (isReception ? null : 'Requires reception or manager authority')
            },
            canManageAnalyses: {
                allowed: isManagerOrAdmin && !isDisposed,
                reason: isDisposed ? 'Material is disposed and immutable' : (isManagerOrAdmin ? null : 'Requires lab manager authority')
            },
            // Wave 1 #11: work still waiting on a partly submitted sample can be assigned.
            canAssign: {
                allowed: hasPermission(user, 'ASSIGN_WORK') && ASSIGNABLE_SAMPLE_STATES.includes(sample.status) && !held,
                reason: held ? holdReason : (!ASSIGNABLE_SAMPLE_STATES.includes(sample.status) ? 'Sample must be accepted or processing' : (hasPermission(user, 'ASSIGN_WORK') ? null : 'Requires assignment authority'))
            },
            canResolveHold: { allowed: held && hasPermission(user, 'APPROVE_RESULTS'), reason: held ? null : 'No open hold' },
            canSubmit: {
                allowed: isTechnician && !isDisposed && enrichedWorkItems.some(w => ['RECORDED', 'COMPLETED'].includes(w.status)),
                reason: isDisposed ? 'Material is disposed' : (!isTechnician ? 'Requires technician role' : 'No recorded work eligible for submission')
            },
            canReview: {
                allowed: isManagerOrAdmin && submittedCount > 0,
                canAccept: submittedCount > 0 && reviewEval.canAccept,
                gate: reviewEval.gate,
                acknowledgementRequired: reviewEval.acknowledgementRequired,
                blockers: reviewEval.blockers,
                reason: submittedCount === 0 ? 'No work items currently submitted for review' : (isManagerOrAdmin ? reviewEval.reason : 'Requires reviewer authority')
            },
            canFinalApprove: {
                allowed: isManagerOrAdmin && finalApprovalEval.allowed,
                blockers: finalApprovalEval.blockers,
                reason: finalApprovalEval.reason
            },
            canReleaseReport: {
                // UX-013: the server only publishes a finally approved sample, so release is never offered before that.
                allowed: isManagerOrAdmin && !isDisposed && acceptedCount > 0 && submittedCount === 0 && !hasHistoricalGap && !auditorGate && finallyApproved,
                reason: hasHistoricalGap ? 'Historical evidence verification gap blocks release' : (submittedCount > 0 ? 'Pending submitted reviews must be completed' : (acceptedCount === 0 ? 'No accepted results to release' : (!finallyApproved ? 'Final approval is needed before release' : auditorGate?.message || null))),
                ...(!finallyApproved && !isDisposed && acceptedCount > 0 && acceptedCount >= orderedCount && submittedCount === 0 && !hasHistoricalGap && { code: 'FINAL_APPROVAL_REQUIRED' }),
                // The auditor's answer is only named once it is the one thing left;
                // an unfinished sample keeps reading as unfinished.
                ...(auditorWaiting && { code: auditorGate.code })
            },
            canArchive: {
                allowed: isManagerOrAdmin && sample.status === 'APPROVED' && !isDisposed,
                reason: sample.status !== 'APPROVED' ? 'Sample must be APPROVED before archiving' : null
            },
            canDispose: {
                allowed: hasPermission(user, 'DISPOSE_SAMPLE') && ['APPROVED', 'ARCHIVED', 'RECEIVED_REJECTED'].includes(sample.status) && !held &&
                    !await require('./sampleRetentionService').hasOpenAmendment(prisma, sample.id) &&
                    (sample.status === 'RECEIVED_REJECTED' || Boolean(sample.retainUntil && sample.retainUntil < new Date())),
                reason: isDisposed ? 'Material already disposed' : 'Retention must expire and holds and amendments must be resolved'
            },
            canAmend: {
                allowed: isManagerOrAdmin && ['APPROVED', 'ARCHIVED', 'DISPOSED'].includes(sample.status),
                reason: isManagerOrAdmin ? null : 'Requires lab manager authority'
            },
            canEditProfileReference: {
                allowed: (hasPermission(user, 'RECEIVE_SAMPLE') || hasPermission(user, 'APPROVE_RESULTS')) && !sample.approvedAt && !['APPROVED', 'RELEASED', 'ARCHIVED', 'DISPOSED'].includes(sample.status),
                reason: null
            },
            canPrintLabel: labelCodeRefusal ? { allowed: false, code: labelCodeRefusal } : require('./labelPrintService').capability(sample, user, issuedLabelCode)
        };

        // Determine Primary Next Action
        let nextAction = { action: 'VIEW', label: 'View sample workspace', role: 'ALL' };
        if (held && ['RECEIVED', 'ACCEPTED', 'PROCESSING'].includes(sample.status)) {
            nextAction = { action: 'RECONCILE_HOLD', label: 'Resolve sample hold', role: 'LAB_MANAGER', disabled: !capabilities.canResolveHold.allowed, reason: holdReason };
        } else if (sample.status === 'EXPECTED') {
            nextAction = { action: 'RECEIVE', label: 'Receive physical sample', role: 'SAMPLE_RECEPTION' };
        } else if (sample.status === 'RECEIVED') {
            nextAction = { action: 'ACCEPT_INTAKE', label: 'Accept intake & generate work', role: 'SAMPLE_RECEPTION' };
        } else if (unassignedCount > 0 && isManagerOrAdmin) {
            nextAction = simpleLab
                ? { action: 'ASSIGN', label: `Pass ${unassignedCount} analysis(es) to the shared workbench`, role: 'LAB_MANAGER', simple: true }
                : { action: 'ASSIGN', label: `Assign ${unassignedCount} unassigned task(s) to technician`, role: 'LAB_MANAGER' };
        } else if (!simpleLab && !gates.allGatesPassed && analyticalItems.length > 0) {
            nextAction = { action: 'PREPARATION', label: 'Complete Drying and Preparation gates', role: 'LAB_TECHNICIAN' };
        } else if (submittedCount > 0) {
            nextAction = { action: 'REVIEW', label: `Review ${submittedCount} submitted result(s)`, role: 'LAB_MANAGER' };
        } else if (recordedCount > 0 && submittedCount === 0 && acceptedCount < orderedCount) {
            nextAction = { action: 'SUBMIT', label: 'Submit recorded results for review', role: 'LAB_TECHNICIAN' };
        } else if (finalApprovalEval.allowed && sample.status !== 'APPROVED') {
            nextAction = { action: 'APPROVE', label: 'Perform final managerial approval', role: 'LAB_MANAGER' };
        } else if (acceptedCount > 0 && acceptedCount >= orderedCount && !currentReleasedReport && auditorGate) {
            // #559: no release offer before the auditor's OK; the auditor acts on the Auditor OK page.
            nextAction = auditorGate.code === 'AUDITOR_SAID_NO'
                ? { action: 'AWAIT_AUDITOR', label: 'The auditor said no: follow it up, then ask again', role: 'LAB_MANAGER', code: auditorGate.code }
                : { action: 'AWAIT_AUDITOR', label: "Waiting for the auditor's OK", role: 'AUDIT_USER', code: auditorGate.code };
        } else if (acceptedCount > 0 && acceptedCount >= orderedCount && !currentReleasedReport) {
            nextAction = { action: 'RELEASE_REPORT', label: 'Authorize & release analytical report', role: 'LAB_MANAGER' };
        } else if (currentReleasedReport) {
            nextAction = { action: 'VIEW_REPORT', label: `View Report v${currentReleasedReport.version}`, role: 'ALL' };
        }

        let profileReference;
        try {
            const resolved = require('./sisAdapterService').extractProfileReference(sample, parsedFieldMetadata, parsedMetadata);
            const ref = parsedFieldMetadata.profileReference;
            profileReference = {code: resolved.profileCode, namespace: resolved.profileNamespace, key: resolved.profileKey, relation: resolved.profileRelation, state: resolved.state, revision: ref?.revision || 0, source: ref?.source || 'LEGACY', sourcePath: ref?.sourcePath || null};
        } catch (error) {
            if (!(error instanceof require('./profileIdentityService').ProfileReferenceConflictError)) throw error;
            profileReference = {state: 'CONFLICT', code: null, namespace: null, relation: 'UNSPECIFIED', revision: Number.isSafeInteger(parsedFieldMetadata.profileReference?.revision) ? parsedFieldMetadata.profileReference.revision : 0};
        }

        return {
            held,
            holds: holds.map(sampleHolds.presentHold),
            identity: {
                profileReference,
                id: sample.id,
                labSampleCode: issuedLabelCode || 'Not assigned',
                originalId: sample.originalId,
                fieldId: sample.originalId,
                displayId: sample.labId || sample.originalId,
                matrix: sample.matrix || 'SOIL',
                status: sample.status,
                priority: sample.priority || sample.project?.priority || 'NORMAL',
                project: sample.project ? {
                    id: sample.project.id,
                    code: sample.project.code,
                    name: sample.project.name,
                    client: sample.project.client,
                    priority: sample.project.priority
                } : null,
                projectCode: sample.projectCode,
                assignedLab: sample.assignedLab,
                country: sample.country || sample.countryName,
                dates: {
                    createdAt: sample.createdAt,
                    receptionDate: sample.receptionDate,
                    receivedDateDisplay,
                    collectionDate: parsedFieldMetadata.collectionDate || null,
                    acceptedAt: sample.acceptedAt,
                    approvedAt: sample.approvedAt
                },
                clientName: sample.clientName || sample.project?.client || 'Not recorded',
                receptionCondition: {
                    mass: sample.receivedMass,
                    moisture: sample.moistureOnArrival,
                    checklist: parsedReceptionData,
                    photos: sample.intakePhotos ? JSON.parse(sample.intakePhotos) : []
                }
            },
            materialCustody,
            operationalGates: gates,
            order: {
                revisionNumber: activeRevision ? activeRevision.version : 1,
                revisionStatus: activeRevision ? activeRevision.status : 'ACTIVE',
                warning: orderIntegrityWarning,
                lines: orderLines
            },
            workItems: enrichedWorkItems,
            submissions: submissions.map(sub => ({
                id: sub.id,
                type: sub.type,
                status: sub.status,
                submittedBy: sub.submittedBy,
                submittedAt: sub.submittedAt,
                reviewedBy: sub.reviewedBy,
                reviewedAt: sub.reviewedAt,
                note: sub.note,
                reviewNote: sub.reviewNote,
                itemCount: sub.workItemCount
            })),
            reports: reports.map(r => ({
                id: r.id,
                version: r.version,
                status: r.status,
                generatedBy: r.generatedBy,
                generatedAt: r.generatedAt,
                publishedAt: r.publishedAt,
                shareLinksCount: r.shareLinks.length
            })),
            currentReleasedReport: currentReleasedReport ? {
                id: currentReleasedReport.id,
                version: currentReleasedReport.version,
                publishedAt: currentReleasedReport.publishedAt,
                generatedBy: currentReleasedReport.generatedBy
            } : null,
            counters: {
                ordered: orderedCount,
                recorded: recordedCount,
                submitted: submittedCount,
                accepted: acceptedCount,
                omitted: omittedCount,
                blocked: blockedCount,
                unassigned: unassignedCount,
                derived: derivedItems.length,
                gates: gateItems.length,
                totalTasks: enrichedWorkItems.length
            },
            integrity: {
                hasHistoricalGap,
                historicalGapCount,
                orderIntegrityWarning,
                warning: hasHistoricalGap ? 'Historical approval — evidence needs verification' : (orderIntegrityWarning ? orderIntegrityWarning.message : null),
                issues: integrityIssues
            },
            orderIntegrityWarning,
            capabilities,
            nextAction,
            history: parsedHistory
        };
    }
}

module.exports = SampleWorkspaceService;
