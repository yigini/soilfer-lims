const { notWithheldWhere } = require('./koboValidationSync');
/**
 * Dashboard Query and Aggregation Service
 * 
 * Provides honest metrics, set-based database aggregations, 40-sample method grouping,
 * lean preview projections, and queue-specific row pagination for all 10 canonical roles.
 * Complies with Section 2 of implementation-plan.md, contracts.md, and Review R1-R6.
 */
'use strict';

const prisma = require('../prisma');
const {
    scopedWhere,
    resolveActorScope,
    buildSampleScopeWhere,
    buildWorkItemScopeWhere
} = require('./dashboardScope');
const { canFinalApprove, GATE_ANALYSES, NON_ANALYTICAL } = require('./workEligibility');
const { unresolvedQcWhere } = require('./qcRunGateService');
const { samplesWithSpectraToReview, uploaderNames } = require('./spectralReviewQueueService');
const { QC_RUN_INCLUDE, batchApiView } = require('./qcRunViewService');

const ALLOWED_ROLE_QUEUES = {
    SAMPLE_RECEPTION: ['reception.attention', 'reception.drafts', 'reception.expected', 'reception.receivedToday'],
    LAB_TECHNICIAN: ['bench.returned', 'bench.continue', 'bench.ready', 'bench.toSubmit', 'bench.waiting', 'bench.submittedToday'],
    LAB_MANAGER: ['manager.exceptions', 'manager.review', 'manager.spectra', 'manager.finalApproval', 'manager.amendments', 'manager.assign', 'manager.intake', 'audit.exceptions', 'audit.qc', 'audit.history'],
    MASTER_USER: ['master.exceptions', 'master.active', 'master.released', 'audit.exceptions', 'audit.qc', 'audit.history'],
    PROJECT_MANAGER: ['project.attention', 'project.active', 'project.expected', 'project.released'],
    AUDIT_USER: ['audit.auditorOk', 'audit.references', 'audit.exceptions', 'audit.qc', 'audit.history'],
    SURVEYOR: ['surveyor.incomplete', 'surveyor.expected', 'surveyor.received'],
    EXTERNAL_VIEWER: ['external.released'],
    VIEWER: ['viewer.active', 'viewer.expected', 'viewer.released'],
    SUPER_ADMIN: ['admin.configuration', 'admin.labs', 'admin.activity', 'manager.exceptions', 'manager.review', 'manager.spectra', 'manager.finalApproval', 'manager.amendments', 'manager.assign', 'manager.intake', 'audit.exceptions', 'audit.qc', 'audit.history']
};

/**
 * Catalogue lookup cache for friendly analysis names
 */
let catalogueCache = null;
let catalogueCacheTime = 0;

async function getAnalysisCatalogueMap() {
    const now = Date.now();
    if (catalogueCache && now - catalogueCacheTime < 60000) {
        return catalogueCache;
    }
    try {
        const analyses = await prisma.analysis.findMany({
            include: { category: true }
        });
        const map = {};
        for (const a of analyses) {
            map[a.code] = {
                code: a.code,
                name: a.name,
                category: a.category?.name || 'Analytical',
                unit: a.unit || ''
            };
        }
        catalogueCache = map;
        catalogueCacheTime = now;
        return map;
    } catch {
        return catalogueCache || {};
    }
}

/**
 * Check if drying operational gate applies to the current lab scope
 */
async function checkDryingApplicable(labId) {
    if (!labId) return true;
    try {
        const dryingGate = await prisma.operationalGate.findFirst({
            where: {
                code: 'DRYING',
                isActive: true,
                OR: [{ labId }, { labId: null }]
            }
        });
        const totalGates = await prisma.operationalGate.count({
            where: { OR: [{ labId }, { labId: null }] }
        });
        if (totalGates > 0 && !dryingGate) {
            return false;
        }
        return true;
    } catch {
        return true;
    }
}

/**
 * #561: what the auditor of a simple-version laboratory has to do. Null on the full
 * version, when the auditor step is switched off, or without one active laboratory.
 */
// Amendments this person can authorise: their own are left out when the
// laboratory needs a second person (always, across several laboratories).
async function pendingAmendmentWhere(actorScope, search = '') {
    const second = !actorScope.activeLabId ||
        await require('./policyService').get(actorScope.activeLabId, 'report.amendmentRequiresSecondPerson', { db: prisma }) !== false;
    const text = String(search || '').trim();
    return { status: 'PENDING', version: { not: null }, sample: scopedWhere(buildSampleScopeWhere(actorScope), {}),
        ...(second && { createdBy: { not: actorScope.username } }),
        ...(text && { OR: [{ reason: { contains: text } }, { createdBy: { contains: text } },
            { sample: { labId: { contains: text } } }, { sample: { originalId: { contains: text } } }] }) };
}

async function simpleAuditorWork(actorScope) {
    const labId = actorScope.activeLabId;
    if (!labId || !await require('./labModeService').isSimple(labId)) return null;
    const auditor = { role: 'AUDIT_USER', username: actorScope.username, id: actorScope.userId, labId };
    const release = await require('./auditorReleaseService').view(auditor);
    if (release.stepOff) return null;
    let references = [], today = null;
    try {
        const reference = await require('./simpleReferenceService').view(auditor);
        today = reference.today;
        if (reference.setting !== 'OFF') references = reference.analyses.filter(row => row.open && (!row.today || row.today.verdict === 'FAIL' || row.today.blankVerdict === 'FAIL'));
    } catch (error) { if (!error.statusCode) throw error; }
    return { waiting: release.waiting, references, today };
}

/**
 * Main Home Dashboard Aggregator
 */
async function getDashboardHome(user, options = {}) {
    const actorScope = await resolveActorScope(user, options);
    const role = actorScope.role;

    if (!ALLOWED_ROLE_QUEUES[role]) {
        const err = new Error(`Access denied: Unrecognized or legacy role '${role}' cannot access dashboard home`);
        err.statusCode = 403;
        err.code = 'UNRECOGNIZED_ROLE';
        throw err;
    }

    const catMap = await getAnalysisCatalogueMap();
    const isDryingApplicable = await checkDryingApplicable(actorScope.activeLabId);

    const asOf = new Date().toISOString();
    const sampleWhere = buildSampleScopeWhere(actorScope);
    const workWhere = buildWorkItemScopeWhere(actorScope);

    let metrics = [];
    let priorityQueues = [];
    let preview = { queueKey: '', unit: '', rows: [], total: 0, page: 1, pageSize: 10, hasMore: false };
    let recommendedQueue = '';
    let capabilities = {};
    let progressOverview = null;

    // ── 1. SAMPLE_RECEPTION ──
    if (role === 'SAMPLE_RECEPTION') {
        priorityQueues = ['reception.attention', 'reception.drafts', 'reception.expected', 'reception.receivedToday'];
        capabilities = { openIntake: true, receiveSample: true, assignLabId: true };

        const [attentionCount, draftsCount, expectedCount, receivedTodayCount] = await Promise.all([
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    OR: [
                        { status: 'RECEIVED_REJECTED' },
                        { status: 'RECEIVED', receptionDate: { lt: actorScope.dayStart } }
                    ]
                })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, { status: 'DRAFT' })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, { status: 'EXPECTED', ...notWithheldWhere() })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    receptionDate: { gte: actorScope.dayStart, lt: actorScope.dayEnd },
                    status: { notIn: ['EXPECTED', 'DRAFT'] }
                })
            })
        ]);

        metrics = [
            { key: 'reception.attention', label: 'Needs attention', labelKey: 'dashboard.metrics.receptionAttention', value: attentionCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'reception.attention', tone: attentionCount > 0 ? 'problem' : '' },
            { key: 'reception.drafts', label: 'My drafts', labelKey: 'dashboard.metrics.receptionDrafts', value: draftsCount, unit: 'drafts', unitKey: 'dashboard.units.drafts', availability: 'available', queueKey: 'reception.drafts' },
            { key: 'reception.expected', label: 'Expected samples', labelKey: 'dashboard.metrics.receptionExpected', value: expectedCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'reception.expected', hint: 'Field records awaiting receipt; not a processing backlog' },
            { key: 'reception.receivedToday', label: 'Received today', labelKey: 'dashboard.metrics.receptionReceivedToday', value: receivedTodayCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'reception.receivedToday', hint: 'Physical receipts in lab local day' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || priorityQueues[0];

        const queueData = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap, isDryingApplicable });
        preview = queueData;
    }

    // ── 2. LAB_TECHNICIAN ──
    else if (role === 'LAB_TECHNICIAN') {
        priorityQueues = ['bench.returned', 'bench.continue', 'bench.ready', 'bench.toSubmit', 'bench.waiting'];
        capabilities = { openWorkbench: true, enterResults: true, submitResults: true };

        // 1. Returned determinations
        const returnedCount = await prisma.workItem.count({
            where: scopedWhere(workWhere, { status: { in: ['REPEAT_REQUIRED', 'REANALYSIS_REQUIRED'] } })
        });

        // 2. Open runs / in-progress work
        const continueCount = await prisma.workItem.count({
            where: scopedWhere(workWhere, {
                status: 'IN_PROGRESS',
                sample: {
                    receptionDate: { not: null },
                    status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING'] }
                }
            })
        });

        // 3. Ready analytical work & checklists
        // Physical receipt verified, gates satisfied, status in ASSIGNED or PENDING
        const readyAnalyticalCount = await prisma.workItem.count({
            where: scopedWhere(workWhere, {
                status: { in: ['ASSIGNED', 'PENDING'] },
                analysis: { notIn: GATE_ANALYSES },
                sample: {
                    receptionDate: { not: null },
                    status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING'] },
                    preparationStatus: 'DONE',
                    ...(isDryingApplicable ? { dryingStatus: 'DONE' } : {})
                }
            })
        });

        const readyOperationalCount = await prisma.workItem.count({
            where: scopedWhere(workWhere, {
                status: { in: ['ASSIGNED', 'PENDING'] },
                analysis: { in: GATE_ANALYSES },
                sample: {
                    receptionDate: { not: null },
                    status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING', 'PREPARATION'] }
                }
            })
        });

        const readyTotal = readyAnalyticalCount + readyOperationalCount;

        // 4. Completed / recorded work to submit
        const toSubmitCount = await prisma.workItem.count({
            where: scopedWhere(workWhere, { status: { in: ['RECORDED', 'COMPLETED'] } })
        });

        // 5. Work waiting for prerequisites (drying/prep)
        const waitingCount = await prisma.workItem.count({
            where: scopedWhere(workWhere, {
                status: { in: ['ASSIGNED', 'PENDING'] },
                analysis: { notIn: GATE_ANALYSES },
                sample: {
                    receptionDate: { not: null },
                    status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING', 'PREPARATION'] },
                    OR: [
                        { preparationStatus: { not: 'DONE' } },
                        ...(isDryingApplicable ? [{ dryingStatus: { not: 'DONE' } }] : [])
                    ]
                }
            })
        });

        metrics = [
            { key: 'bench.returned', label: 'Returned', labelKey: 'dashboard.metrics.benchReturned', value: returnedCount, unit: 'determinations', unitKey: 'dashboard.units.determinations', availability: 'available', queueKey: 'bench.returned', tone: returnedCount > 0 ? 'problem' : '' },
            { key: 'bench.continue', label: 'Continue', labelKey: 'dashboard.metrics.benchContinue', value: continueCount > 0 ? 1 : 0, unit: 'runs', unitKey: 'dashboard.units.runs', availability: 'available', queueKey: 'bench.continue' },
            { key: 'bench.ready', label: 'Ready work', labelKey: 'dashboard.metrics.benchReady', value: readyTotal, unit: 'tasks', unitKey: 'dashboard.units.tasks', availability: 'available', queueKey: 'bench.ready', hint: `${readyAnalyticalCount} determinations, ${readyOperationalCount} checklists` },
            { key: 'bench.toSubmit', label: 'To submit', labelKey: 'dashboard.metrics.benchToSubmit', value: toSubmitCount, unit: 'determinations', unitKey: 'dashboard.units.determinations', availability: 'available', queueKey: 'bench.toSubmit' },
            { key: 'bench.waiting', label: 'Waiting', labelKey: 'dashboard.metrics.benchWaiting', value: waitingCount, unit: 'tasks', unitKey: 'dashboard.units.tasks', availability: 'available', queueKey: 'bench.waiting', hint: 'Prerequisites (drying/preparation) pending' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || 'bench.ready';

        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap, isDryingApplicable });
    }

    // ── 3. LAB_MANAGER / SUPER_ADMIN ──
    else if (role === 'LAB_MANAGER' || (role === 'SUPER_ADMIN' && actorScope.activeLabId)) {
        priorityQueues = ['manager.exceptions', 'manager.review', 'manager.spectra', 'manager.finalApproval', 'manager.amendments', 'manager.assign', 'manager.intake'];
        capabilities = { openManagerQueue: true, approveResults: true, assignWork: true, manageAnalyses: true };

        // 1. Exceptions (QC batches failed/pending in lab without disposition)
        const exceptionBatchCount = await prisma.batch.count({
            where: {
                AND: [unresolvedQcWhere()],
                ...(actorScope.activeLabId ? {
                    OR: [
                        { labId: actorScope.activeLabId },
                        { workItems: { some: { labId: actorScope.activeLabId } } }
                    ]
                } : {})
            }
        });

        // 2. Submissions awaiting review (grouped by sample)
        const reviewSamples = await prisma.submission.findMany({
            where: {
                status: 'PENDING_REVIEW',
                ...(actorScope.activeLabId ? {
                    OR: [
                        { assignedLab: actorScope.activeLabId },
                        { labId: actorScope.activeLabId }
                    ]
                } : {})
            },
            select: { sampleId: true },
            distinct: ['sampleId']
        });
        const reviewSampleIds = new Set(reviewSamples.map(r => r.sampleId));
        const reviewCount = reviewSampleIds.size;

        // Spectra are reviewed in the spectral library and never become a submission
        const spectraToReview = await samplesWithSpectraToReview(sampleWhere, actorScope.activeLabId);
        const spectraSampleIds = new Set(spectraToReview.map(group => group.sample.id));

        // 3. Final approval eligible samples and stage partition
        // Strictly evaluates: physically received, accepted/processing, non-zero analytical items, all accepted
        const candidates = await prisma.sample.findMany({
            where: scopedWhere(sampleWhere, {
                status: { in: ['ACCEPTED', 'PROCESSING', 'SUBMITTED_PARTIAL', 'SUBMITTED_FULL'] },
                receptionDate: { not: null }
            }),
            include: {
                workItems: true,
                orderRevisions: {
                    include: { lines: true },
                    orderBy: { version: 'desc' },
                    take: 1
                }
            }
        });

        // Stage partition with strict lifecycle precedence (Refs #120 / Point 3):
        // 1. FINAL_APPROVAL: eligible for final approval (all ordered analytical work accepted, gates completed)
        // 2. AWAITING_REVIEW: has submitted work or spectra awaiting manager review
        // 3. IN_PROGRESS: active specimens undergoing bench determinations
        let approvalEligibleCount = 0;
        let stageAwaitingReviewCount = 0;
        let stageInProgressCount = 0;
        const candidateEvals = new Map();

        for (const s of candidates) {
            const orderLines = s.orderRevisions?.[0]?.lines || [];
            const evalResult = canFinalApprove(s, s.workItems, orderLines, user);
            candidateEvals.set(s.id, evalResult);
            const isApprovalEligible = evalResult.allowed;
            const hasSubmittedWork = reviewSampleIds.has(s.id) || spectraSampleIds.has(s.id) || (s.workItems || []).some(w => w.status === 'SUBMITTED');

            if (isApprovalEligible) {
                approvalEligibleCount++;
            } else if (hasSubmittedWork) {
                stageAwaitingReviewCount++;
            } else if (['ACCEPTED', 'PROCESSING', 'SUBMITTED_PARTIAL'].includes(s.status)) {
                stageInProgressCount++;
            }
        }

        // 4. Unassigned tasks
        const unassignedTasksCount = await prisma.workItem.count({
            where: scopedWhere(workWhere, {
                assignedTo: null,
                status: { in: ['NOT_ASSIGNED', 'PENDING'] }
            })
        });

        const pendingAmendmentCount = await prisma.sampleAmendment.count({ where: await pendingAmendmentWhere(actorScope) });

        // 5. Intake acceptance
        const pendingIntakeCount = await prisma.sample.count({
            where: scopedWhere(sampleWhere, {
                status: 'RECEIVED'
            })
        });

        metrics = [
            { key: 'manager.exceptions', label: 'Needs a decision', labelKey: 'dashboard.metrics.managerExceptions', value: exceptionBatchCount, unit: 'exceptions', unitKey: 'dashboard.units.exceptions', availability: 'available', queueKey: 'manager.exceptions', tone: exceptionBatchCount > 0 ? 'problem' : '' },
            { key: 'manager.review', label: 'Submitted work', labelKey: 'dashboard.metrics.managerReview', value: reviewCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'manager.review' },
            { key: 'manager.spectra', label: 'Spectra to review', labelKey: 'dashboard.metrics.managerSpectra', value: spectraToReview.length, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'manager.spectra' },
            { key: 'manager.finalApproval', label: 'Final approval', labelKey: 'dashboard.metrics.managerFinalApproval', value: approvalEligibleCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'manager.finalApproval' },
            { key: 'manager.amendments', label: 'Amendments to authorise', labelKey: 'dashboard.metrics.managerAmendments', value: pendingAmendmentCount, unit: 'amendments', unitKey: 'dashboard.units.amendments', availability: 'available', queueKey: 'manager.amendments', tone: pendingAmendmentCount > 0 ? 'problem' : '' },
            { key: 'manager.assign', label: 'Assign work', labelKey: 'dashboard.metrics.managerAssign', value: unassignedTasksCount, unit: 'tasks', unitKey: 'dashboard.units.tasks', availability: 'available', queueKey: 'manager.assign' },
            { key: 'manager.intake', label: 'Intake acceptance', labelKey: 'dashboard.metrics.managerIntake', value: pendingIntakeCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'manager.intake' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || 'manager.review';

        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap, isDryingApplicable, candidates });

        // 6. Build Progress & Bottleneck Overview for Manager Dashboard (Issue #120)
        const oversight = candidates
            .map(s => {
                const orderLines = s.orderRevisions?.[0]?.lines || [];
                let requiredAnalysesToCheck = [];
                if (Array.isArray(orderLines) && orderLines.length > 0) {
                    requiredAnalysesToCheck = orderLines.filter(l => l.status === 'ACTIVE' && l.isRequired !== false).map(l => l.analysis);
                } else if (s.requiredAnalyses) {
                    try {
                        const parsed = typeof s.requiredAnalyses === 'string' ? JSON.parse(s.requiredAnalyses) : s.requiredAnalyses;
                        if (Array.isArray(parsed)) {
                            requiredAnalysesToCheck = parsed;
                        }
                    } catch (e) {}
                }
                requiredAnalysesToCheck = requiredAnalysesToCheck.filter(code => !NON_ANALYTICAL.includes(code) && !GATE_ANALYSES.includes(code));

                // Denominator excludes all NON_ANALYTICAL methods and gate analyses
                const analyticalWork = (s.workItems || []).filter(w => !NON_ANALYTICAL.includes(w.analysis) && !GATE_ANALYSES.includes(w.analysis));
                const allAnalyticalCodes = new Set([...requiredAnalysesToCheck, ...analyticalWork.map(w => w.analysis)]);
                const total = Math.max(analyticalWork.length, allAnalyticalCodes.size);

                // Determination is complete at the bench if SUBMITTED, COMPLETED, ACCEPTED, or WAIVED
                const completed = analyticalWork.filter(w => ['SUBMITTED', 'COMPLETED', 'ACCEPTED', 'WAIVED'].includes(w.status)).length;
                const accepted = analyticalWork.filter(w => ['ACCEPTED', 'WAIVED'].includes(w.status)).length;
                const progress = total > 0 ? Math.round((completed / total) * 100) : 0;

                const evalResult = candidateEvals.get(s.id) || canFinalApprove(s, s.workItems, orderLines, user);
                const isApprovalEligible = evalResult.allowed;
                const hasPendingWork = (s.workItems || []).some(w => ['SUBMITTED', 'COMPLETED'].includes(w.status));

                // Determine lifecycle readiness state reusing canonical eligibility:
                // - APPROVED: sample already authorized/approved
                // - READY_FOR_APPROVAL: canonical final approval eligibility satisfied (all required work accepted/waived, gates passed)
                // - READY_FOR_REVIEW: all determinations submitted/done at bench, awaiting manager review
                // - IN_ANALYSIS: determinations actively underway or blocked by pending gates/missing required work
                let readiness = 'IN_ANALYSIS';
                if (['COMPLETED', 'APPROVED'].includes(s.status)) {
                    readiness = 'APPROVED';
                } else if (isApprovalEligible) {
                    readiness = 'READY_FOR_APPROVAL';
                } else if (total > 0 && completed === total && hasPendingWork) {
                    readiness = 'READY_FOR_REVIEW';
                }

                return {
                    sampleId: s.id,
                    labId: s.labId || s.originalId || s.id,
                    originalId: s.originalId || null,
                    projectCode: s.projectCode || null,
                    status: s.status,
                    total,
                    completed,
                    accepted,
                    progress,
                    readiness,
                    isReady: isApprovalEligible || readiness === 'READY_FOR_REVIEW' || readiness === 'APPROVED'
                };
            })
            .filter(s => s.total > 0)
            .sort((a, b) => {
                const aActive = a.progress > 0 && a.progress < 100 ? 1 : 0;
                const bActive = b.progress > 0 && b.progress < 100 ? 1 : 0;
                if (aActive !== bActive) return bActive - aActive;
                return b.progress - a.progress;
            })
            .slice(0, 15);

        const labTechs = await prisma.user.findMany({
            where: {
                role: 'LAB_TECHNICIAN',
                isActive: true,
                ...(actorScope.activeLabId ? { labId: actorScope.activeLabId } : {})
            },
            select: { id: true, username: true, name: true }
        });

        const allScopedWork = await prisma.workItem.findMany({
            where: scopedWhere(workWhere, {}),
            select: { id: true, status: true, assignedTo: true }
        });

        const techWorkload = labTechs.map(t => {
            const assignedItems = allScopedWork.filter(w => w.assignedTo === t.username);
            const completed = assignedItems.filter(w => ['COMPLETED', 'ACCEPTED'].includes(w.status)).length;
            const pending = assignedItems.filter(w => ['PENDING', 'ASSIGNED', 'IN_PROGRESS', 'NOT_ASSIGNED'].includes(w.status)).length;
            return {
                id: t.id,
                username: t.username,
                name: t.name || t.username,
                assigned: assignedItems.length,
                completed,
                pending
            };
        });

        const [completedCount, approvedTodayCount, totalSamplesCount] = await Promise.all([
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    status: 'APPROVED'
                })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    status: 'APPROVED',
                    approvedAt: { gte: actorScope.dayStart, lt: actorScope.dayEnd }
                })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {})
            })
        ]);

        progressOverview = {
            oversight,
            techWorkload,
            stageCounts: {
                pendingIntake: pendingIntakeCount,
                inProgress: stageInProgressCount,
                awaitingReview: stageAwaitingReviewCount,
                finalApproval: approvalEligibleCount,
                completed: completedCount,
                approved: completedCount,
                approvedToday: approvedTodayCount,
                unassignedTasks: unassignedTasksCount,
                totalSamples: totalSamplesCount
            }
        };
    }

    // ── 4. MASTER_USER ──
    else if (role === 'MASTER_USER') {
        priorityQueues = ['master.exceptions', 'master.active', 'master.released'];
        capabilities = { viewLaboratories: true, viewReports: true, chooseLaboratory: true };

        const [exceptionsCount, activeSamplesCount, releasedReportsCount] = await Promise.all([
            prisma.batch.count({ where: unresolvedQcWhere() }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING', 'PREPARATION'] },
                    receptionDate: { not: null }
                })
            }),
            prisma.report.count({
                where: { status: 'PUBLISHED' }
            })
        ]);

        metrics = [
            { key: 'master.exceptions', label: 'Needs attention', labelKey: 'dashboard.metrics.masterExceptions', value: exceptionsCount, unit: 'laboratories', unitKey: 'dashboard.units.laboratories', availability: 'available', queueKey: 'master.exceptions', tone: exceptionsCount > 0 ? 'problem' : '' },
            { key: 'master.active', label: 'Active work', labelKey: 'dashboard.metrics.masterActive', value: activeSamplesCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'master.active' },
            { key: 'master.released', label: 'Released reports', labelKey: 'dashboard.metrics.masterReleased', value: releasedReportsCount, unit: 'reports', unitKey: 'dashboard.units.reports', availability: 'available', queueKey: 'master.released' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || 'master.active';

        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap });
    }

    // ── 5. PROJECT_MANAGER ──
    else if (role === 'PROJECT_MANAGER') {
        priorityQueues = ['project.attention', 'project.active', 'project.expected', 'project.released'];
        capabilities = { viewProject: true, viewSamples: true, viewReports: true };

        const [attentionCount, activeCount, expectedCount, releasedCount] = await Promise.all([
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    OR: [
                        { status: 'RECEIVED_REJECTED' },
                        { latitude: null, longitude: null, status: { not: 'DRAFT' } }
                    ]
                })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING', 'PREPARATION'] },
                    receptionDate: { not: null }
                })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, { status: 'EXPECTED', ...notWithheldWhere() })
            }),
            prisma.report.count({
                where: {
                    status: 'PUBLISHED',
                    ...(actorScope.projects.length > 0 ? { projectCode: { in: actorScope.projects } } : {})
                }
            })
        ]);

        metrics = [
            { key: 'project.attention', label: 'Needs follow-up', labelKey: 'dashboard.metrics.projectAttention', value: attentionCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'project.attention', tone: attentionCount > 0 ? 'problem' : '' },
            { key: 'project.active', label: 'At the laboratory', labelKey: 'dashboard.metrics.projectActive', value: activeCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'project.active' },
            { key: 'project.expected', label: 'Not received', labelKey: 'dashboard.metrics.projectExpected', value: expectedCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'project.expected' },
            { key: 'project.released', label: 'Published reports', labelKey: 'dashboard.metrics.projectReleased', value: releasedCount, unit: 'reports', unitKey: 'dashboard.units.reports', availability: 'available', queueKey: 'project.released' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || 'project.active';

        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap });
    }

    // ── 6. AUDIT_USER ──
    else if (role === 'AUDIT_USER') {
        priorityQueues = ['audit.exceptions', 'audit.qc', 'audit.history'];
        capabilities = { viewAudit: true, viewQuality: true, viewReports: true, readOnly: true };

        const [exceptionsCount, qcFailedCount, amendmentsCount] = await Promise.all([
            prisma.sample.count({
                where: scopedWhere(sampleWhere, { status: 'APPROVED', results: { none: {} } })
            }),
            prisma.batch.count({
                where: unresolvedQcWhere(['QC_FAIL', 'FAILED', 'PENDING'])
            }),
            prisma.sampleAmendment.count()
        ]);

        // #561: on the simple version the auditor's own work comes first: the approvals
        // waiting for their OK and today's reference readings that failed or are missing.
        const simple = await simpleAuditorWork(actorScope);
        if (simple) priorityQueues = ['audit.auditorOk', 'audit.references', ...priorityQueues];

        metrics = [
            ...(simple ? [
                { key: 'audit.auditorOk', label: 'Waiting for your OK', labelKey: 'dashboard.metrics.auditAuditorOk', value: simple.waiting.length, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'audit.auditorOk', tone: simple.waiting.length > 0 ? 'problem' : '' },
                { key: 'audit.references', label: 'Reference checks to look at', labelKey: 'dashboard.metrics.auditReferences', value: simple.references.length, unit: 'analyses', unitKey: 'dashboard.units.analyses', availability: 'available', queueKey: 'audit.references', tone: simple.references.length > 0 ? 'problem' : '' }
            ] : []),
            { key: 'audit.exceptions', label: 'Evidence exceptions', labelKey: 'dashboard.metrics.auditExceptions', value: exceptionsCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'audit.exceptions', tone: exceptionsCount > 0 ? 'problem' : '' },
            { key: 'audit.qc', label: 'QC requiring attention', labelKey: 'dashboard.metrics.auditQc', value: qcFailedCount, unit: 'batches', unitKey: 'dashboard.units.batches', availability: 'available', queueKey: 'audit.qc', tone: qcFailedCount > 0 ? 'problem' : '' },
            { key: 'audit.history', label: 'Recent amendments', labelKey: 'dashboard.metrics.auditHistory', value: amendmentsCount, unit: 'amendments', unitKey: 'dashboard.units.amendments', availability: 'available', queueKey: 'audit.history' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || (simple ? 'audit.auditorOk' : 'audit.qc');

        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap });
    }

    // ── 7. SURVEYOR ──
    else if (role === 'SURVEYOR') {
        priorityQueues = ['surveyor.incomplete', 'surveyor.expected', 'surveyor.received'];
        capabilities = { createSample: true, viewMaps: true, viewCustody: true };

        const [incompleteCount, expectedCount, receivedCount] = await Promise.all([
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    OR: [
                        { depthTopCm: null },
                        { latitude: null, longitude: null }
                    ],
                    status: { in: ['EXPECTED', 'COLLECTED'] }
                })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    status: 'EXPECTED',
                    ...notWithheldWhere()
                })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    receptionDate: { not: null },
                    status: { notIn: ['EXPECTED', 'DRAFT'] }
                })
            })
        ]);

        metrics = [
            { key: 'surveyor.incomplete', label: 'Details to complete', labelKey: 'dashboard.metrics.surveyorIncomplete', value: incompleteCount, unit: 'records', unitKey: 'dashboard.units.records', availability: 'available', queueKey: 'surveyor.incomplete', tone: incompleteCount > 0 ? 'problem' : '' },
            { key: 'surveyor.expected', label: 'Awaiting receipt', labelKey: 'dashboard.metrics.surveyorExpected', value: expectedCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'surveyor.expected' },
            { key: 'surveyor.received', label: 'Receipt confirmed', labelKey: 'dashboard.metrics.surveyorReceived', value: receivedCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'surveyor.received' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || 'surveyor.incomplete';

        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap });
    }

    // ── 8. EXTERNAL_VIEWER ──
    else if (role === 'EXTERNAL_VIEWER') {
        priorityQueues = ['external.released'];
        capabilities = { viewReports: true, downloadPdf: true };

        const releasedCount = await prisma.report.count({
            where: {
                status: 'PUBLISHED',
                ...(actorScope.projects.length > 0 ? { projectCode: { in: actorScope.projects } } : {})
            }
        });

        metrics = [
            { key: 'external.released', label: 'Available reports', labelKey: 'dashboard.metrics.externalReleased', value: releasedCount, unit: 'reports', unitKey: 'dashboard.units.reports', availability: 'available', queueKey: 'external.released' }
        ];

        recommendedQueue = 'external.released';
        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap });
    }

    // ── 9. VIEWER ──
    else if (role === 'VIEWER') {
        priorityQueues = ['viewer.active', 'viewer.expected', 'viewer.released'];
        capabilities = { viewSamples: true, viewReports: true };

        const [activeCount, expectedCount, releasedCount] = await Promise.all([
            prisma.sample.count({
                where: scopedWhere(sampleWhere, {
                    status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING', 'PREPARATION'] },
                    receptionDate: { not: null }
                })
            }),
            prisma.sample.count({
                where: scopedWhere(sampleWhere, { status: 'EXPECTED', ...notWithheldWhere() })
            }),
            prisma.report.count({
                where: {
                    status: 'PUBLISHED',
                    ...(actorScope.projects.length > 0 ? { projectCode: { in: actorScope.projects } } : {})
                }
            })
        ]);

        metrics = [
            { key: 'viewer.active', label: 'In laboratory work', labelKey: 'dashboard.metrics.viewerActive', value: activeCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'viewer.active' },
            { key: 'viewer.expected', label: 'Not received', labelKey: 'dashboard.metrics.viewerExpected', value: expectedCount, unit: 'samples', unitKey: 'dashboard.units.samples', availability: 'available', queueKey: 'viewer.expected' },
            { key: 'viewer.released', label: 'Published reports', labelKey: 'dashboard.metrics.viewerReleased', value: releasedCount, unit: 'reports', unitKey: 'dashboard.units.reports', availability: 'available', queueKey: 'viewer.released' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || 'viewer.active';

        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap });
    }

    // ── 10. SUPER_ADMIN (Global View) ──
    else if (role === 'SUPER_ADMIN' && !actorScope.activeLabId) {
        const pendingAmendmentCount = await prisma.sampleAmendment.count({ where: await pendingAmendmentWhere(actorScope) });
        priorityQueues = [...(pendingAmendmentCount ? ['manager.amendments'] : []), 'admin.configuration', 'admin.labs', 'admin.activity'];
        capabilities = { superAdmin: true, manageLabs: true, manageUsers: true, viewAudit: true };

        const labs = await prisma.lab.findMany({ select: { id: true, name: true, country: true, timezone: true } });
        const invalidTzCount = labs.filter(l => !l.timezone || l.timezone === 'null' || l.timezone.trim() === '').length;
        const totalLabs = labs.length;
        const totalAudit = await prisma.auditLog.count();

        metrics = [
            ...(pendingAmendmentCount ? [{ key: 'manager.amendments', label: 'Amendments to authorise', labelKey: 'dashboard.metrics.managerAmendments', value: pendingAmendmentCount, unit: 'amendments', unitKey: 'dashboard.units.amendments', availability: 'available', queueKey: 'manager.amendments', tone: 'problem' }] : []),
            { key: 'admin.configuration', label: 'Configuration issues', labelKey: 'dashboard.metrics.adminConfiguration', value: invalidTzCount, unit: 'issues', unitKey: 'dashboard.units.issues', availability: 'available', queueKey: 'admin.configuration', tone: invalidTzCount > 0 ? 'problem' : '' },
            { key: 'admin.labs', label: 'Laboratories', labelKey: 'dashboard.metrics.adminLabs', value: totalLabs, unit: 'laboratories', unitKey: 'dashboard.units.laboratories', availability: 'available', queueKey: 'admin.labs' },
            { key: 'admin.activity', label: 'Configuration changes', labelKey: 'dashboard.metrics.adminActivity', value: totalAudit, unit: 'events', unitKey: 'dashboard.units.events', availability: 'available', queueKey: 'admin.activity' }
        ];

        recommendedQueue = priorityQueues.find(q => {
            const m = metrics.find(x => x.queueKey === q);
            return m && m.value > 0;
        }) || 'admin.labs';

        preview = await getQueueRowsInternal(actorScope, recommendedQueue, { page: 1, pageSize: 10, catMap });
    }

    return {
        schemaVersion: 1,
        asOf,
        role,
        scope: {
            key: actorScope.activeLabId || 'global',
            label: actorScope.displayLabel,
            timezone: actorScope.timezone,
            isUtcFallback: actorScope.isUtcFallback,
            localDate: actorScope.localDate
        },
        view: role.toLowerCase(),
        capabilities,
        recommendedQueue,
        metrics,
        preview,
        ...(progressOverview ? { progressOverview } : {}),
        sections: {
            queue: 'available',
            activity: 'available',
            ...(progressOverview ? { progressOverview: 'available' } : {})
        }
    };
}

/**
 * Internal Queue Rows Fetcher supporting 40-sample method grouping,
 * lean entity projection, and proper pagination.
 */
async function getQueueRowsInternal(actorScope, queueKey, options = {}) {
    const { page = 1, pageSize = 25, catMap = {}, isDryingApplicable = true, search = '' } = options;
    const skip = (page - 1) * pageSize;
    const sampleWhere = buildSampleScopeWhere(actorScope);
    const workWhere = buildWorkItemScopeWhere(actorScope);

    // ─── RECEPTION QUEUES ───
    if (queueKey === 'reception.attention') {
        const where = scopedWhere(sampleWhere, {
            OR: [
                { status: 'RECEIVED_REJECTED' },
                { status: 'RECEIVED', receptionDate: { lt: actorScope.dayStart } }
            ]
        });
        const [total, samples] = await Promise.all([
            prisma.sample.count({ where }),
            prisma.sample.findMany({
                where,
                orderBy: { receptionDate: 'desc' },
                skip,
                take: pageSize,
                select: { id: true, originalId: true, labId: true, projectCode: true, receptionDate: true, status: true, rejectionReason: true }
            })
        ]);
        return {
            queueKey,
            unit: 'samples',
            rows: samples.map(s => ({
                key: s.id,
                title: s.labId || s.originalId,
                context: `${s.projectCode || 'Project'} · Received ${s.receptionDate ? new Date(s.receptionDate).toLocaleTimeString() : 'N/A'}`,
                status: s.status === 'RECEIVED_REJECTED' ? 'Rejected' : 'Awaiting disposition',
                count: 1,
                unit: 'sample',
                action: 'Inspect',
                route: `/samples/${s.id}?tab=request`,
                note: s.rejectionReason || 'Record authorized disposition before proceeding.',
                tone: 'problem'
            })),
            total,
            page,
            pageSize,
            hasMore: skip + samples.length < total
        };
    }

    if (queueKey === 'reception.drafts') {
        const where = scopedWhere(sampleWhere, { status: 'DRAFT' });
        const [total, drafts] = await Promise.all([
            prisma.sample.count({ where }),
            prisma.sample.findMany({
                where,
                orderBy: { updatedAt: 'desc' },
                skip,
                take: pageSize,
                select: { id: true, originalId: true, projectCode: true, updatedAt: true }
            })
        ]);
        return {
            queueKey,
            unit: 'drafts',
            rows: drafts.map(d => ({
                key: d.id,
                title: d.originalId,
                context: `${d.projectCode || 'Project'} · Draft`,
                status: 'Draft saved',
                count: 1,
                unit: 'draft',
                action: 'Resume',
                route: `/reception?sampleId=${d.id}`,
                note: 'Resume draft with project, location and analyses intact.',
                tone: ''
            })),
            total,
            page,
            pageSize,
            hasMore: skip + drafts.length < total
        };
    }

    if (queueKey === 'reception.expected') {
        const where = scopedWhere(sampleWhere, { status: 'EXPECTED', ...notWithheldWhere() });
        const [total, samples] = await Promise.all([
            prisma.sample.count({ where }),
            prisma.sample.findMany({
                where,
                orderBy: { createdAt: 'desc' },
                skip,
                take: pageSize,
                select: { id: true, originalId: true, projectCode: true, createdAt: true, latitude: true, longitude: true }
            })
        ]);
        return {
            queueKey,
            unit: 'samples',
            rows: samples.map(s => ({
                key: s.id,
                title: s.originalId,
                context: `${s.projectCode || 'Project'} · Manifest entry`,
                status: 'Not received',
                count: 1,
                unit: 'sample',
                action: 'Open intake',
                route: `/reception?sampleId=${s.id}`,
                note: 'Field record awaiting physical receipt.',
                tone: 'waiting'
            })),
            total,
            page,
            pageSize,
            hasMore: skip + samples.length < total
        };
    }

    if (queueKey === 'reception.receivedToday') {
        const where = scopedWhere(sampleWhere, {
            receptionDate: { gte: actorScope.dayStart, lt: actorScope.dayEnd },
            status: { notIn: ['EXPECTED', 'DRAFT'] }
        });
        const [total, samples] = await Promise.all([
            prisma.sample.count({ where }),
            prisma.sample.findMany({
                where,
                orderBy: { receptionDate: 'desc' },
                skip,
                take: pageSize,
                select: { id: true, originalId: true, labId: true, projectCode: true, receptionDate: true, status: true }
            })
        ]);
        return {
            queueKey,
            unit: 'samples',
            rows: samples.map(s => ({
                key: s.id,
                title: s.labId || s.originalId,
                context: `${s.originalId} · ${s.projectCode || 'Project'}`,
                status: s.status,
                count: 1,
                unit: 'sample',
                action: 'View receipt',
                route: `/samples/${s.id}?tab=request`,
                note: 'Sample physically received today.',
                tone: ''
            })),
            total,
            page,
            pageSize,
            hasMore: skip + samples.length < total
        };
    }

    // ─── TECHNICIAN QUEUES (Method-first grouping, 40 samples per run) ───
    if (queueKey === 'bench.returned') {
        const where = scopedWhere(workWhere, { status: { in: ['REPEAT_REQUIRED', 'REANALYSIS_REQUIRED'] } });
        const [total, items] = await Promise.all([
            prisma.workItem.count({ where }),
            prisma.workItem.findMany({
                where,
                include: { sample: { select: { id: true, labId: true, originalId: true } } },
                orderBy: { updatedAt: 'desc' },
                skip,
                take: pageSize
            })
        ]);
        return {
            queueKey,
            unit: 'determinations',
            rows: items.map(item => {
                const meta = catMap[item.analysis] || { name: item.analysis };
                return {
                    key: item.id,
                    title: meta.name,
                    context: `${item.sample?.labId || item.sample?.originalId} · SOP revision ${item.methodRevision || 1}`,
                    status: 'Repeat requested',
                    count: 1,
                    unit: 'determination',
                    action: 'Review reason',
                    route: `/workbench?sampleId=${item.sampleId}&analysis=${item.analysis}&workItemId=${item.id}`,
                    note: item.reanalysisReason || 'Duplication tolerance exceeded; repeat analysis requested.',
                    tone: 'problem'
                };
            }),
            total,
            page,
            pageSize,
            hasMore: skip + items.length < total
        };
    }

    if (queueKey === 'bench.continue') {
        // Group open saved runs
        const where = scopedWhere(workWhere, {
            status: 'IN_PROGRESS',
            sample: {
                receptionDate: { not: null },
                status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING'] }
            }
        });
        const items = await prisma.workItem.findMany({
            where,
            include: { sample: { select: { id: true, labId: true, originalId: true } } },
            orderBy: { updatedAt: 'desc' }
        });

        // Group by analysis + runId/batchId
        const runGroups = new Map();
        for (const item of items) {
            const runKey = item.batchId || item.analysis;
            if (!runGroups.has(runKey)) {
                runGroups.set(runKey, {
                    runKey,
                    analysis: item.analysis,
                    batchId: item.batchId,
                    items: []
                });
            }
            runGroups.get(runKey).items.push(item);
        }

        const totalGroups = runGroups.size;
        const pagedGroups = Array.from(runGroups.values()).slice(skip, skip + pageSize);

        return {
            queueKey,
            unit: 'runs',
            rows: pagedGroups.map(g => {
                const meta = catMap[g.analysis] || { name: g.analysis };
                const determinationCount = g.items.length;
                return {
                    key: g.runKey,
                    title: meta.name,
                    context: `Run ${g.batchId || g.runKey} · ${determinationCount} samples`,
                    status: 'Draft saved',
                    count: 1,
                    unit: 'run',
                    action: 'Continue run',
                    route: `/workbench?analysis=${g.analysis}${g.batchId ? `&runId=${g.batchId}` : ''}`,
                    note: `Saved run retains sample positions, instrument and QC context.`,
                    tone: ''
                };
            }),
            total: totalGroups,
            page,
            pageSize,
            hasMore: skip + pagedGroups.length < totalGroups
        };
    }

    if (queueKey === 'bench.ready') {
        // Ready work grouped by method/revision/run: e.g. 40 pH determinations in 1 group
        const where = scopedWhere(workWhere, {
            status: { in: ['ASSIGNED', 'PENDING'] },
            sample: {
                receptionDate: { not: null },
                status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING', 'PREPARATION'] }
            }
        });

        const allItems = await prisma.workItem.findMany({
            where,
            include: { sample: { select: { id: true, labId: true, originalId: true, dryingStatus: true, preparationStatus: true } } },
            orderBy: { createdAt: 'asc' }
        });

        // Filter eligible items
        const eligibleItems = allItems.filter(w => {
            const isGate = GATE_ANALYSES.includes(w.analysis);
            if (isGate) return true;
            if (isDryingApplicable && w.sample?.dryingStatus !== 'DONE') return false;
            if (w.sample?.preparationStatus !== 'DONE') return false;
            return true;
        });

        // Group by analysis + methodologyId + methodRevision + inputMode
        const methodGroups = new Map();
        for (const item of eligibleItems) {
            const isGate = GATE_ANALYSES.includes(item.analysis);
            const groupKey = isGate ? item.analysis : `${item.analysis}:${item.methodologyId || 'default'}:${item.methodRevision || 1}`;
            if (!methodGroups.has(groupKey)) {
                methodGroups.set(groupKey, {
                    groupKey,
                    analysis: item.analysis,
                    methodologyId: item.methodologyId,
                    methodRevision: item.methodRevision || 1,
                    isGate,
                    items: []
                });
            }
            methodGroups.get(groupKey).items.push(item);
        }

        const totalGroups = methodGroups.size;
        const pagedGroups = Array.from(methodGroups.values()).slice(skip, skip + pageSize);

        return {
            queueKey,
            unit: 'tasks',
            rows: pagedGroups.map(g => {
                const meta = catMap[g.analysis] || { name: g.analysis };
                const count = g.items.length;
                const unit = g.isGate ? 'checklists' : 'determinations';
                const action = g.isGate ? 'Open checklist' : (g.analysis === 'TEXTURE' ? 'Open group' : (g.analysis.includes('SPEC') ? 'Open spectral work' : 'Open worksheet'));
                return {
                    key: g.groupKey,
                    title: meta.name,
                    context: g.isGate ? 'Operational checklist' : `SOP revision ${g.methodRevision}`,
                    status: 'Ready to record',
                    count,
                    unit,
                    action,
                    route: `/workbench?analysis=${g.analysis}&queue=bench.ready`,
                    note: `${count} assigned, received and prepared samples ready for entry.`,
                    tone: ''
                };
            }),
            total: totalGroups,
            page,
            pageSize,
            hasMore: skip + pagedGroups.length < totalGroups
        };
    }

    if (queueKey === 'bench.toSubmit') {
        const where = scopedWhere(workWhere, { status: { in: ['RECORDED', 'COMPLETED'] } });
        const [total, items] = await Promise.all([
            prisma.workItem.count({ where }),
            prisma.workItem.findMany({
                where,
                include: { sample: { select: { id: true, labId: true, originalId: true } } },
                orderBy: { updatedAt: 'desc' },
                skip,
                take: pageSize
            })
        ]);
        return {
            queueKey,
            unit: 'determinations',
            rows: items.map(item => {
                const meta = catMap[item.analysis] || { name: item.analysis };
                return {
                    key: item.id,
                    title: meta.name,
                    context: `${item.sample?.labId || item.sample?.originalId} · Recorded`,
                    status: 'Ready for review',
                    count: 1,
                    unit: 'determination',
                    action: 'Review and submit',
                    route: `/workbench?analysis=${item.analysis}&queue=bench.toSubmit`,
                    note: 'Review recorded evidence and QC before submitting to manager.',
                    tone: ''
                };
            }),
            total,
            page,
            pageSize,
            hasMore: skip + items.length < total
        };
    }

    if (queueKey === 'bench.waiting') {
        const where = scopedWhere(workWhere, {
            status: { in: ['ASSIGNED', 'PENDING'] },
            analysis: { notIn: GATE_ANALYSES },
            sample: {
                receptionDate: { not: null },
                status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING', 'PREPARATION'] },
                OR: [
                    { preparationStatus: { not: 'DONE' } },
                    ...(isDryingApplicable ? [{ dryingStatus: { not: 'DONE' } }] : [])
                ]
            }
        });
        const [total, items] = await Promise.all([
            prisma.workItem.count({ where }),
            prisma.workItem.findMany({
                where,
                include: { sample: { select: { id: true, labId: true, originalId: true, dryingStatus: true, preparationStatus: true } } },
                orderBy: { createdAt: 'asc' },
                skip,
                take: pageSize
            })
        ]);
        return {
            queueKey,
            unit: 'tasks',
            rows: items.map(item => {
                const meta = catMap[item.analysis] || { name: item.analysis };
                const isDrying = item.sample?.dryingStatus !== 'DONE' && isDryingApplicable;
                const reason = isDrying ? 'Waiting for drying' : 'Waiting for preparation';
                const reasonKey = isDrying ? 'dashboard.workQueue.status.waitingForDrying' : 'dashboard.workQueue.status.waitingForPrep';
                const sampleDisplay = item.sample?.labId || item.sample?.originalId;
                return {
                    key: item.id,
                    title: meta.name,
                    context: `${sampleDisplay} · SOP revision ${item.methodRevision || 1}`,
                    contextKey: 'dashboard.workQueue.context.sopRevisionWithSample',
                    contextParams: { sampleId: sampleDisplay, revision: item.methodRevision || 1 },
                    status: reason,
                    statusKey: reasonKey,
                    count: 1,
                    unit: 'determination',
                    unitKey: 'dashboard.units.determination',
                    action: 'See dependency',
                    actionKey: 'dashboard.workQueue.action.seeDependency',
                    route: `/workbench?analysis=${item.analysis}&queue=bench.waiting`,
                    note: 'Worksheet locked until operational preparation gate completes.',
                    noteKey: 'dashboard.workQueue.notes.worksheetLockedPrep',
                    tone: 'waiting'
                };
            }),
            total,
            page,
            pageSize,
            hasMore: skip + items.length < total
        };
    }

    // ─── MANAGER QUEUES ───
    if (queueKey === 'manager.exceptions') {
        const batchWhere = {
            AND: [unresolvedQcWhere()],
            ...(actorScope.activeLabId ? {
                OR: [
                    { labId: actorScope.activeLabId },
                    { workItems: { some: { labId: actorScope.activeLabId } } }
                ]
            } : {})
        };
        const batches = await prisma.batch.findMany({
            where: batchWhere,
            include: QC_RUN_INCLUDE,
            skip,
            take: pageSize
        });
        const total = await prisma.batch.count({
            where: batchWhere
        });
        return {
            queueKey,
            unit: 'exceptions',
            unitKey: 'dashboard.units.exceptions',
            rows: batches.map(b => ({
                key: b.id,
                title: `Batch ${b.id}`,
                context: `${b.workItems.length} affected work items`,
                contextKey: 'dashboard.workQueue.context.affectedWorkItems',
                contextParams: { count: b.workItems.length },
                status: 'QC failed',
                statusKey: 'dashboard.workQueue.status.qcFailed',
                count: 1,
                unit: 'exception',
                unitKey: 'dashboard.units.exception',
                action: 'Inspect QC',
                actionKey: 'dashboard.workQueue.action.inspectQc',
                route: `/manager-queue?lane=review&batchId=${b.id}`,
                note: 'Review actual QC control values and disposition before accepting work.',
                noteKey: 'dashboard.workQueue.notes.reviewQcDisposition',
                tone: 'problem'
            })),
            total,
            page,
            pageSize,
            hasMore: skip + batches.length < total
        };
    }

    if (queueKey === 'manager.review') {
        // Group submissions by sample before pagination
        const subWhere = {
            status: 'PENDING_REVIEW',
            ...(actorScope.activeLabId ? {
                OR: [
                    { assignedLab: actorScope.activeLabId },
                    { labId: actorScope.activeLabId }
                ]
            } : {})
        };

        const distinctSamples = await prisma.submission.findMany({
            where: subWhere,
            select: { sampleId: true },
            distinct: ['sampleId']
        });

        const total = distinctSamples.length;
        const pagedSampleIds = distinctSamples.slice(skip, skip + pageSize).map(s => s.sampleId);

        const submissions = await prisma.submission.findMany({
            where: { ...subWhere, sampleId: { in: pagedSampleIds } },
            orderBy: { submittedAt: 'desc' }
        });

        // Query corresponding samples for accurate sample labId and originalId
        const samples = await prisma.sample.findMany({
            where: { id: { in: pagedSampleIds } },
            select: { id: true, labId: true, originalId: true, projectCode: true }
        });
        const sampleMap = new Map(samples.map(s => [s.id, s]));

        // Group by sampleId
        const groups = new Map();
        for (const sub of submissions) {
            const sample = sampleMap.get(sub.sampleId);
            if (!groups.has(sub.sampleId)) {
                groups.set(sub.sampleId, {
                    sampleId: sub.sampleId,
                    labId: sample?.labId || null,
                    originalId: sample?.originalId || null,
                    projectCode: sample?.projectCode || null,
                    submittedLabId: sub.labId,
                    submittedBy: sub.submittedBy,
                    submittedAt: sub.submittedAt,
                    types: [sub.type],
                    submissions: [sub]
                });
            } else {
                const g = groups.get(sub.sampleId);
                g.types.push(sub.type);
                g.submissions.push(sub);
            }
        }

        return {
            queueKey,
            unit: 'samples',
            unitKey: 'dashboard.units.samples',
            rows: Array.from(groups.values()).map(g => {
                const displayTitle = g.labId || g.originalId || g.sampleId;
                return {
                    key: g.sampleId,
                    sampleId: g.sampleId,
                    labId: g.labId,
                    originalId: g.originalId,
                    sampleDisplayId: displayTitle,
                    projectCode: g.projectCode,
                    title: displayTitle,
                    context: `${g.projectCode ? g.projectCode + ' · ' : ''}${g.types.join(', ')} · Submitted by ${g.submittedBy}`,
                    contextKey: g.projectCode ? 'dashboard.workQueue.context.projectSubmissionBy' : 'dashboard.workQueue.context.submissionBy',
                    contextParams: { project: g.projectCode, types: g.types.join(', '), submittedBy: g.submittedBy },
                    status: 'Ready for review',
                    statusKey: 'dashboard.workQueue.status.readyForReview',
                    count: 1,
                    unit: 'sample',
                    unitKey: 'dashboard.units.sample',
                    action: 'Review',
                    actionKey: 'dashboard.workQueue.action.review',
                    route: `/samples/${g.sampleId}?tab=review&submissionId=${g.submissions[0]?.id}&returnTo=${encodeURIComponent('/manager-queue?lane=review')}`,
                    note: 'Inspect submitted determination results and linked QC evidence.',
                    noteKey: 'dashboard.workQueue.notes.inspectSubmittedEvidence',
                    tone: ''
                };
            }),
            total,
            page,
            pageSize,
            hasMore: skip + groups.size < total
        };
    }

    if (queueKey === 'manager.spectra') {
        const groups = await samplesWithSpectraToReview(sampleWhere, actorScope.activeLabId);
        const shown = groups.slice(skip, skip + pageSize);
        const names = await uploaderNames(shown);
        return {
            queueKey,
            unit: 'samples',
            unitKey: 'dashboard.units.samples',
            rows: shown.map(({ sample, count, uploadedBy, uploadedAt }) => {
                const title = sample.labId || sample.originalId || sample.id;
                const uploader = names.get(uploadedBy) || uploadedBy || '—';
                return {
                    key: sample.id,
                    sampleId: sample.id,
                    labId: sample.labId,
                    originalId: sample.originalId,
                    projectCode: sample.projectCode,
                    title,
                    uploadedBy: uploader,
                    createdAt: uploadedAt,
                    context: `${sample.projectCode ? sample.projectCode + ' · ' : ''}Uploaded by ${uploader}`,
                    contextKey: sample.projectCode ? 'dashboard.workQueue.context.projectSpectraBy' : 'dashboard.workQueue.context.spectraBy',
                    contextParams: { project: sample.projectCode, uploadedBy: uploader },
                    status: 'Ready for review',
                    statusKey: 'dashboard.workQueue.status.readyForReview',
                    count,
                    unit: 'spectra',
                    unitKey: 'dashboard.units.spectra',
                    action: 'Review',
                    actionKey: 'dashboard.workQueue.action.review',
                    route: `/spectral-library?status=TO_REVIEW&search=${encodeURIComponent(title)}`,
                    note: 'Approve or reject the uploaded spectra in the spectral library.',
                    noteKey: 'dashboard.workQueue.notes.reviewSpectra',
                    tone: ''
                };
            }),
            total: groups.length,
            page,
            pageSize,
            hasMore: skip + shown.length < groups.length
        };
    }

    if (queueKey === 'manager.finalApproval') {
        const candidates = options.candidates || await prisma.sample.findMany({
            where: scopedWhere(sampleWhere, {
                status: { in: ['RECEIVED', 'ACCEPTED', 'PROCESSING', 'SUBMITTED_PARTIAL', 'SUBMITTED_FULL'] },
                receptionDate: { not: null }
            }),
            include: {
                workItems: true,
                orderRevisions: {
                    include: { lines: true },
                    orderBy: { version: 'desc' },
                    take: 1
                }
            }
        });

        const eligible = [];
        for (const s of candidates) {
            const orderLines = s.orderRevisions?.[0]?.lines || [];
            const evalResult = canFinalApprove(s, s.workItems, orderLines, null);
            if (evalResult.allowed) eligible.push(s);
        }

        const total = eligible.length;
        const pagedSamples = eligible.slice(skip, skip + pageSize);

        return {
            queueKey,
            unit: 'samples',
            unitKey: 'dashboard.units.samples',
            rows: pagedSamples.map(s => {
                const displayTitle = s.labId || s.originalId || s.id;
                return {
                    key: s.id,
                    sampleId: s.id,
                    labId: s.labId,
                    originalId: s.originalId,
                    sampleDisplayId: displayTitle,
                    projectCode: s.projectCode,
                    title: displayTitle,
                    context: `${s.projectCode || 'Project'} · All ordered analyses accepted`,
                    contextKey: 'dashboard.workQueue.context.allAnalysesAccepted',
                    contextParams: { project: s.projectCode || 'Project' },
                    status: 'Ready for final check',
                    statusKey: 'dashboard.workQueue.status.readyForFinalCheck',
                    count: 1,
                    unit: 'sample',
                    unitKey: 'dashboard.units.sample',
                    action: 'Open final review',
                    actionKey: 'dashboard.workQueue.action.openFinalReview',
                    route: `/samples/${s.id}?tab=review&returnTo=${encodeURIComponent('/manager-queue?lane=approve')}`,
                    note: 'Final approval authorizes completion. Report release is a distinct subsequent action.',
                    noteKey: 'dashboard.workQueue.notes.finalApprovalAuthorize',
                    tone: ''
                };
            }),
            total,
            page,
            pageSize,
            hasMore: skip + pagedSamples.length < total
        };
    }

    if (queueKey === 'manager.amendments') {
        const where = await pendingAmendmentWhere(actorScope, search);
        const [total, rows] = await Promise.all([
            prisma.sampleAmendment.count({ where }),
            prisma.sampleAmendment.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip, take: pageSize,
                include: { sample: { select: { id: true, labId: true, originalId: true } } } })
        ]);
        return {
            queueKey, unit: 'amendments', unitKey: 'dashboard.units.amendments',
            rows: rows.map(row => {
                // An order amendment that names no analyses changes nothing when authorised.
                const recordOnly = row.type === 'ORDER' && !require('./orderAmendmentService').addsAnalyses(row);
                return ({
                key: row.id, title: row.sample.labId || row.sample.originalId || row.sample.id, context: `${row.reason} · ${row.createdBy}`,
                status: recordOnly ? 'Recorded only, adds no analyses' : 'Pending authorisation',
                statusKey: recordOnly ? 'amendment.recordOnlyStatus' : 'amendment.status.PENDING', count: 1, unit: 'amendment', unitKey: 'dashboard.units.amendment',
                action: 'Review', actionKey: 'dashboard.workQueue.action.review', route: `/samples/${row.sampleId}?amendments=1`, tone: recordOnly ? '' : 'waiting'
                });
            }),
            total, page, pageSize, hasMore: skip + rows.length < total
        };
    }

    if (queueKey === 'manager.assign') {
        const where = scopedWhere(workWhere, {
            assignedTo: null,
            status: { in: ['NOT_ASSIGNED', 'PENDING'] }
        });

        const items = await prisma.workItem.findMany({
            where,
            orderBy: { createdAt: 'asc' }
        });

        // Group by analysis
        const groups = new Map();
        for (const item of items) {
            if (!groups.has(item.analysis)) {
                groups.set(item.analysis, {
                    analysis: item.analysis,
                    isGate: GATE_ANALYSES.includes(item.analysis),
                    count: 0
                });
            }
            groups.get(item.analysis).count++;
        }

        const total = groups.size;
        const paged = Array.from(groups.values()).slice(skip, skip + pageSize);

        return {
            queueKey,
            unit: 'tasks',
            unitKey: 'dashboard.units.tasks',
            rows: paged.map(g => {
                const meta = catMap[g.analysis] || { name: g.analysis };
                const isGate = g.isGate;
                return {
                    key: g.analysis,
                    title: meta.name,
                    context: isGate ? 'Operational gate' : 'Analytical method',
                    contextKey: isGate ? 'dashboard.workQueue.context.operationalGate' : 'dashboard.workQueue.context.analyticalMethod',
                    status: 'Unassigned',
                    statusKey: 'dashboard.workQueue.status.unassigned',
                    count: g.count,
                    unit: isGate ? 'checklists' : 'determinations',
                    unitKey: isGate ? 'dashboard.units.checklists' : 'dashboard.units.determinations',
                    action: 'Assign by method',
                    actionKey: 'dashboard.workQueue.action.assignByMethod',
                    route: `/manager-queue?lane=assign&analysis=${g.analysis}`,
                    note: `${g.count} unassigned work items ready for allocation to bench technicians.`,
                    noteKey: 'dashboard.workQueue.notes.unassignedAllocation',
                    noteParams: { count: g.count },
                    tone: ''
                };
            }),
            total,
            page,
            pageSize,
            hasMore: skip + paged.length < total
        };
    }

    if (queueKey === 'manager.intake') {
        const where = scopedWhere(sampleWhere, { status: 'RECEIVED' });
        const [total, samples] = await Promise.all([
            prisma.sample.count({ where }),
            prisma.sample.findMany({
                where,
                orderBy: { receptionDate: 'desc' },
                skip,
                take: pageSize,
                select: { id: true, originalId: true, labId: true, projectCode: true, receptionDate: true }
            })
        ]);
        return {
            queueKey,
            unit: 'samples',
            unitKey: 'dashboard.units.samples',
            rows: samples.map(s => ({
                key: s.id,
                title: s.labId || s.originalId,
                context: `${s.projectCode || 'Project'} · Received ${s.receptionDate ? new Date(s.receptionDate).toLocaleDateString() : ''}`,
                contextKey: 'dashboard.workQueue.context.receivedWithDate',
                contextParams: { project: s.projectCode || 'Project', date: s.receptionDate ? new Date(s.receptionDate).toLocaleDateString() : '' },
                status: 'Awaiting acceptance',
                statusKey: 'dashboard.workQueue.status.awaitingAcceptance',
                count: 1,
                unit: 'sample',
                unitKey: 'dashboard.units.sample',
                action: 'Inspect intake',
                actionKey: 'dashboard.workQueue.action.inspectIntake',
                route: `/manager-queue?lane=intake&sampleId=${s.id}`,
                note: 'Verify sample condition and accept intake to generate laboratory work items.',
                noteKey: 'dashboard.workQueue.notes.verifyIntakeCondition',
                tone: 'waiting'
            })),
            total,
            page,
            pageSize,
            hasMore: skip + samples.length < total
        };
    }

    // ─── REPORT & VIEWER QUEUES ───
    if (queueKey === 'external.released' || queueKey === 'viewer.released' || queueKey === 'project.released' || queueKey === 'master.released') {
        const where = {
            status: 'PUBLISHED',
            ...(actorScope.projects.length > 0 && ['EXTERNAL_VIEWER', 'VIEWER', 'PROJECT_MANAGER'].includes(actorScope.role)
                ? { projectCode: { in: actorScope.projects } }
                : {})
        };
        const [total, reports] = await Promise.all([
            prisma.report.count({ where }),
            prisma.report.findMany({
                where,
                orderBy: { publishedAt: 'desc' },
                skip,
                take: pageSize,
                select: { id: true, sampleId: true, sampleLabId: true, version: true, publishedAt: true, projectCode: true }
            })
        ]);
        return {
            queueKey,
            unit: 'reports',
            rows: reports.map(r => ({
                key: r.id,
                title: r.sampleLabId || r.sampleId,
                context: `${r.projectCode || 'Project'} · Version ${r.version} · Issued ${r.publishedAt ? new Date(r.publishedAt).toLocaleDateString() : ''}`,
                status: 'Published',
                count: 1,
                unit: 'report',
                action: 'Open report',
                route: `/result-reports?reportId=${r.id}`,
                note: 'Current published analytical certificate.',
                tone: ''
            })),
            total,
            page,
            pageSize,
            hasMore: skip + reports.length < total
        };
    }

    // ─── SUPER_ADMIN / GLOBAL ADMIN QUEUES ───
    if (queueKey === 'admin.configuration') {
        const labs = await prisma.lab.findMany({
            orderBy: { name: 'asc' },
            select: { id: true, name: true, country: true, timezone: true }
        });
        const issues = [];
        for (const lab of labs) {
            const hasTz = lab.timezone && lab.timezone !== 'null' && lab.timezone.trim() !== '';
            if (!hasTz) {
                issues.push({
                    key: `config-tz-${lab.id}`,
                    title: lab.name || lab.id,
                    context: `${lab.id} · ${lab.country || 'National Lab'} · Timezone missing`,
                    status: 'Timezone not configured',
                    count: 1,
                    unit: 'issue',
                    action: 'Configure laboratory',
                    route: `/admin/labs?labId=${lab.id}`,
                    note: 'Configure an IANA timezone before showing this laboratory’s daily metrics.',
                    tone: 'problem'
                });
            }
        }
        let filteredIssues = issues;
        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            filteredIssues = issues.filter(i =>
                (i.title && i.title.toLowerCase().includes(q)) ||
                (i.context && i.context.toLowerCase().includes(q)) ||
                (i.key && i.key.toLowerCase().includes(q))
            );
        }
        const total = filteredIssues.length;
        const paged = filteredIssues.slice(skip, skip + pageSize);
        return {
            queueKey,
            unit: 'issues',
            rows: paged,
            total,
            page,
            pageSize,
            hasMore: skip + paged.length < total
        };
    }

    if (queueKey === 'admin.labs') {
        let where = {};
        if (search && search.trim()) {
            const q = search.trim();
            where = {
                OR: [
                    { id: { contains: q } },
                    { name: { contains: q } },
                    { country: { contains: q } }
                ]
            };
        }
        const [total, labs] = await Promise.all([
            prisma.lab.count({ where }),
            prisma.lab.findMany({
                where,
                orderBy: { name: 'asc' },
                skip,
                take: pageSize,
                select: { id: true, name: true, country: true, timezone: true, isActive: true }
            })
        ]);
        return {
            queueKey,
            unit: 'laboratories',
            rows: labs.map(lab => {
                const hasTz = lab.timezone && lab.timezone !== 'null' && lab.timezone.trim() !== '';
                return {
                    key: lab.id,
                    title: lab.name || lab.id,
                    context: `${lab.id} · ${lab.country || 'National Lab'} · ${hasTz ? lab.timezone : 'Timezone missing'}`,
                    status: hasTz ? 'Operational' : 'Configuration required',
                    count: 1,
                    unit: 'laboratory',
                    action: 'View laboratory',
                    route: `/admin/labs?labId=${lab.id}`,
                    note: hasTz ? 'Laboratory active and operational.' : 'Timezone configuration required.',
                    tone: hasTz ? '' : 'waiting'
                };
            }),
            total,
            page,
            pageSize,
            hasMore: skip + labs.length < total
        };
    }

    if (queueKey === 'admin.activity') {
        let where = {};
        if (search && search.trim()) {
            const q = search.trim();
            where = {
                OR: [
                    { entity: { contains: q } },
                    { action: { contains: q } },
                    { performedBy: { contains: q } },
                    { details: { contains: q } }
                ]
            };
        }
        const [total, events] = await Promise.all([
            prisma.auditLog.count({ where }),
            prisma.auditLog.findMany({
                where,
                orderBy: { timestamp: 'desc' },
                skip,
                take: pageSize,
                select: { id: true, entity: true, entityId: true, action: true, details: true, performedBy: true, timestamp: true }
            })
        ]);
        return {
            queueKey,
            unit: 'events',
            rows: events.map(ev => ({
                key: ev.id,
                title: `${ev.entity} ${ev.action}`,
                context: `${ev.performedBy || 'System'} · ${ev.timestamp ? new Date(ev.timestamp).toLocaleDateString() + ' ' + new Date(ev.timestamp).toLocaleTimeString() : 'N/A'}`,
                status: 'Audit recorded',
                count: 1,
                unit: 'event',
                action: 'Inspect audit',
                route: `/admin/audit?id=${ev.id}`,
                note: ev.details || `${ev.entity} ${ev.action} performed by ${ev.performedBy}`,
                tone: ''
            })),
            total,
            page,
            pageSize,
            hasMore: skip + events.length < total
        };
    }

    // ─── AUDIT & QUALITY ASSURANCE QUEUES ───
    if (queueKey === 'audit.qc') {
        const batchWhere = {};
        if (actorScope.activeLabId) {
            batchWhere.OR = [
                { labId: actorScope.activeLabId },
                { labId: null }
            ];
        }
        if (search && search.trim()) {
            const q = search.trim();
            const searchClause = {
                OR: [
                    { id: { contains: q } },
                    { analysis: { contains: q } },
                    { instrument: { contains: q } },
                    { notes: { contains: q } },
                    { status: { contains: q } }
                ]
            };
            if (batchWhere.OR) {
                batchWhere.AND = [searchClause];
            } else {
                Object.assign(batchWhere, searchClause);
            }
        }

        const [total, qcFailedCount, batches] = await Promise.all([
            prisma.batch.count({ where: batchWhere }),
            prisma.batch.count({
                where: {
                    AND: [batchWhere, unresolvedQcWhere()]
                }
            }),
            prisma.batch.findMany({
                where: batchWhere,
                orderBy: { createdAt: 'desc' },
                skip,
                take: pageSize,
                include: {
                    ...QC_RUN_INCLUDE,
                    _count: {
                        select: { workItems: true }
                    }
                }
            })
        ]);

        return {
            queueKey,
            unit: 'batches',
            qcFailedCount,
            rows: batches.map(b => {
                const analysisName = catMap[b.analysis]?.name || b.analysis;
                const view = batchApiView(b);
                const isFailed = String(b.status || '').toUpperCase().includes('FAIL');
                return {
                    key: b.id,
                    title: b.id,
                    context: `${analysisName} · ${b.labId || 'Global'} · ${b.instrument || 'Bench Run'}`,
                    status: view.result === 'NOT_REQUIRED' ? 'NOT_REQUIRED' : b.status || 'OPEN',
                    count: b._count?.workItems || 0,
                    unit: 'samples',
                    action: 'Inspect batch',
                    route: `/qa?tab=qc&batchId=${b.id}`,
                    note: b.notes || (view.result === 'NOT_REQUIRED' ? 'QC not required (mode OFF)' : isFailed ? 'Batch failed QC thresholds; review required.'
                        : view.result === 'PASS' ? 'Batch within acceptable tolerances.' : 'QC evidence awaiting evaluation.'),
                    tone: isFailed ? 'problem' : ''
                };
            }),
            total,
            page,
            pageSize,
            hasMore: skip + batches.length < total
        };
    }

    if (queueKey === 'audit.history') {
        const amendWhere = {};
        if (actorScope.activeLabId) {
            amendWhere.sample = { assignedLab: actorScope.activeLabId };
        }
        if (search && search.trim()) {
            const q = search.trim();
            const searchClause = {
                OR: [
                    { sampleId: { contains: q } },
                    { reason: { contains: q } },
                    { type: { contains: q } },
                    { status: { contains: q } },
                    { createdBy: { contains: q } }
                ]
            };
            if (amendWhere.sample) {
                amendWhere.AND = [searchClause];
            } else {
                Object.assign(amendWhere, searchClause);
            }
        }

        const [total, amendments] = await Promise.all([
            prisma.sampleAmendment.count({ where: amendWhere }),
            prisma.sampleAmendment.findMany({
                where: amendWhere,
                orderBy: { createdAt: 'desc' },
                skip,
                take: pageSize,
                include: {
                    sample: {
                        select: { id: true, assignedLab: true, matrix: true }
                    }
                }
            })
        ]);

        return {
            queueKey,
            unit: 'amendments',
            rows: amendments.map(a => ({
                key: a.id,
                title: `${a.sampleId} · ${a.type || 'AMENDMENT'}`,
                context: `${a.reason || 'No justification provided'} · by ${a.createdBy || 'System'}`,
                status: a.status || 'RECORDED',
                count: 1,
                unit: 'amendment',
                action: 'View dossier',
                route: `/samples/${a.sampleId}`,
                note: a.impactAssessment || `Amendment recorded at ${new Date(a.createdAt).toLocaleString()}`,
                tone: a.status === 'PENDING' ? 'waiting' : ''
            })),
            total,
            page,
            pageSize,
            hasMore: skip + amendments.length < total
        };
    }

    if (queueKey === 'audit.auditorOk' || queueKey === 'audit.references') {
        const simple = await simpleAuditorWork(actorScope);
        const all = !simple ? [] : queueKey === 'audit.auditorOk'
            ? simple.waiting.map(row => ({ key: row.sampleId, title: row.sampleCode, context: [row.originalId, row.projectCode].filter(Boolean).join(' · ') || null,
                status: 'Waiting for your OK', statusKey: 'dashboard.rows.waitingForOk', count: 1, unit: 'sample', action: 'Open auditor\'s OK', actionKey: 'dashboard.rows.openAuditorOk',
                route: '/auditor-ok', note: row.approvedBy ? `Approved by ${row.approvedBy}` : null, tone: 'problem' }))
            : simple.references.map(row => ({ key: row.analysis, title: row.analysisName, context: simple.today,
                status: row.today ? 'Reference check failed' : 'No reference reading today', statusKey: row.today ? 'dashboard.rows.referenceFailed' : 'dashboard.rows.referenceMissing',
                count: 1, unit: 'analysis', action: 'Open auditor\'s OK', actionKey: 'dashboard.rows.openAuditorOk', route: '/auditor-ok', tone: 'problem' }));
        return { queueKey, unit: queueKey === 'audit.auditorOk' ? 'samples' : 'analyses', rows: all.slice(skip, skip + pageSize),
            total: all.length, page, pageSize, hasMore: skip + pageSize < all.length };
    }

    if (queueKey === 'audit.exceptions') {
        const excWhere = scopedWhere(sampleWhere, { status: 'APPROVED', results: { none: {} } });
        if (search && search.trim()) {
            const q = search.trim();
            excWhere.AND = [
                {
                    OR: [
                        { id: { contains: q } },
                        { originalId: { contains: q } },
                        { matrix: { contains: q } }
                    ]
                }
            ];
        }

        const [total, samples] = await Promise.all([
            prisma.sample.count({ where: excWhere }),
            prisma.sample.findMany({
                where: excWhere,
                orderBy: { createdAt: 'desc' },
                skip,
                take: pageSize,
                select: {
                    id: true,
                    originalId: true,
                    matrix: true,
                    assignedLab: true,
                    createdAt: true
                }
            })
        ]);

        return {
            queueKey,
            unit: 'samples',
            rows: samples.map(s => ({
                key: s.id,
                title: s.id,
                context: `${s.assignedLab || 'Unassigned'} · ${s.matrix || 'SOIL'} · Approved with zero analytical results`,
                status: 'Missing Results',
                count: 1,
                unit: 'sample',
                action: 'Inspect sample',
                route: `/samples/${s.id}`,
                note: 'Sample was approved without recorded test measurements.',
                tone: 'problem'
            })),
            total,
            page,
            pageSize,
            hasMore: skip + samples.length < total
        };
    }

    // Default fallback empty queue
    return {
        queueKey,
        unit: 'items',
        rows: [],
        total: 0,
        page,
        pageSize,
        hasMore: false
    };
}

/**
 * Public Queue Rows Fetcher with Role Authorization Guard
 */
async function getQueueRows(user, queueKey, options = {}) {
    const allowed = ALLOWED_ROLE_QUEUES[user.role] || [];
    if (!allowed.includes(queueKey) && user.role !== 'SUPER_ADMIN') {
        const err = new Error(`Access denied: Queue ${queueKey} is not authorized for role ${user.role}`);
        err.statusCode = 403;
        err.code = 'FORBIDDEN_QUEUE';
        throw err;
    }

    const actorScope = await resolveActorScope(user, options);
    const catMap = await getAnalysisCatalogueMap();
    const isDryingApplicable = await checkDryingApplicable(actorScope.activeLabId);

    const pageSize = Math.min(Math.max(parseInt(options.pageSize || 25), 1), 100);
    const page = Math.max(parseInt(options.page || 1), 1);

    return getQueueRowsInternal(actorScope, queueKey, {
        page,
        pageSize,
        catMap,
        isDryingApplicable,
        search: options.search || ''
    });
}

module.exports = {
    ALLOWED_ROLE_QUEUES,
    getDashboardHome,
    getQueueRows,
    getQueueData: getQueueRows
};
