const { writeResult, writeTextureDetermination, deriveTextureResult } = require('../services/resultWriteService');
const crypto = require('crypto');
const operationalChecklists = require('../data/operationalChecklists.json');
const prisma = require('../prisma');
const analysisService = require('../services/analysisService');
const workflow = require('../workflowContract');
const validationController = require('./validationController');
const draftService = require('../services/draftService');
const validationService = require('../services/workbenchValidationService');
const { getNumberFormat } = require('../services/numberFormatService');
const readinessService = require('../services/workbenchReadinessService');
const { calculateUsdaTexture } = require('../utils/soilCalculations');
const { broadcastToLab } = require('../wsServer');
const scopeGuard = require('../utils/scopeGuard');
const { SPECTRAL_ACQUISITION_CODES } = require('../config/spectralAcquisition');
const stateRules = require('../services/workflowStateRules');
const { transitionWorkItem } = require('../services/workItemStateService');
const { transitionSample } = require('../services/sampleStateService');
const { deriveSubmissionLifecycle } = require('../services/submissionLifecycleService');
const { sampleReplicateQueueView } = require('../services/sampleReplicateQueueService');
// #520/#524: tasks that are finished or removed and can no longer take a value.
const CLOSED_WORK_STATUSES = ['SUBMITTED', 'ACCEPTED', 'WAIVED', 'CANCELLED'];

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/workbench/queue
// Returns work items assigned to the current technician, grouped by analysis.
// Now includes: eligible equipment (with calibration status), gate statuses,
// and version for optimistic locking.
// ─────────────────────────────────────────────────────────────────────────────
exports.getQueue = async (req, res) => {
    const user = req.user;
    const { view, workItemId, sampleId, search, q } = req.query || {}; // 'my_work' | 'ready_to_submit' | 'submitted' | 'completed'

    try {
        let targetScopedItem = null;
        let canonicalSampleTarget = null;

        if (workItemId) {
            const target = await prisma.workItem.findUnique({
                where: { id: String(workItemId) },
                include: {
                    sample: {
                        select: {
                            id: true,
                            originalId: true,
                            labId: true,
                            projectCode: true,
                            country: true,
                            status: true,
                            dryingStatus: true,
                            preparationStatus: true,
                            assignedLab: true
                        }
                    }
                }
            });

            if (!target) {
                return res.status(404).json({
                    error: 'WORK_ITEM_NOT_FOUND',
                    message: `Work item '${workItemId}' not found.`
                });
            }

            // Central Scope & Authorization MUST precede contradictory diagnostics:
            // 1. Fail closed for inactive / restricted accounts
            if (user.isActive === false || user.status === 'INACTIVE') {
                return res.status(403).json({
                    error: 'FORBIDDEN',
                    message: 'User account is inactive.'
                });
            }

            // 2. Strict technician assignment check: technician cannot access another technician's work item
            if (user.role === 'LAB_TECHNICIAN' && target.assignedTo !== user.username) {
                return res.status(403).json({
                    error: 'FORBIDDEN',
                    message: 'Access denied to work item assigned to another technician.'
                });
            }

            // 3. Central scope validation on the work item
            if (!scopeGuard.canAccessEntity(user, target, { entityType: 'WorkItem', labField: 'assignedLab', altLabField: 'labId' })) {
                return res.status(403).json({
                    error: 'FORBIDDEN',
                    message: 'Access denied to work item in another laboratory.'
                });
            }

            // 4. Central scope validation on the associated sample (including country grants for MASTER_USER)
            if (target.sample && !scopeGuard.canAccessEntity(user, target.sample, { entityType: 'Sample', labField: 'assignedLab', altLabField: 'labId' })) {
                return res.status(403).json({
                    error: 'FORBIDDEN',
                    message: 'Access denied to sample outside authorized scope.'
                });
            }

            // 5. Conflicting sample/work-item laboratories check
            const targetLab = target.assignedLab || ((target.labId !== target.sample?.id && target.labId !== target.sample?.labId) ? target.labId : target.sample?.assignedLab);
            const sampleLab = target.sample?.assignedLab || target.sample?.labId;
            if (targetLab && sampleLab && targetLab !== sampleLab) {
                if (!scopeGuard.hasGlobalAccess(user) && (!user.labId || (user.labId !== targetLab || user.labId !== sampleLab))) {
                    return res.status(403).json({
                        error: 'FORBIDDEN',
                        message: 'Access denied: conflicting work item and sample laboratories outside authorized scope.'
                    });
                }
            }

            // 6. AFTER authorization, check contradictory identifiers when sampleId is also provided
            if (sampleId) {
                const sid = String(sampleId).trim();
                const matchedSamples = await prisma.sample.findMany({
                    where: {
                        OR: [
                            { id: sid },
                            { labId: sid },
                            { originalId: sid }
                        ]
                    }
                });

                if (matchedSamples.length === 0) {
                    return res.status(404).json({
                        error: 'SAMPLE_NOT_FOUND',
                        message: `Sample '${sampleId}' not found.`
                    });
                }

                if (matchedSamples.length > 1) {
                    return res.status(400).json({
                        error: 'AMBIGUOUS_SAMPLE_IDENTIFIER',
                        message: `Identifier '${sampleId}' matches multiple samples across identifier columns.`
                    });
                }

                const resolvedSample = matchedSamples[0];
                if (!scopeGuard.canAccessEntity(user, resolvedSample, { entityType: 'Sample', labField: 'assignedLab', altLabField: 'labId' })) {
                    return res.status(403).json({
                        error: 'FORBIDDEN',
                        message: 'Access denied to sample outside authorized scope.'
                    });
                }

                if (target.sampleId !== resolvedSample.id && target.sample?.id !== resolvedSample.id) {
                    return res.status(400).json({
                        error: 'CONTRADICTORY_IDENTIFIERS',
                        message: `Work item '${workItemId}' does not belong to sample '${sampleId}'.`
                    });
                }
            }

            targetScopedItem = target;
        } else if (sampleId) {
            const sid = String(sampleId).trim();
            const matchedSamples = await prisma.sample.findMany({
                where: {
                    OR: [
                        { id: sid },
                        { labId: sid },
                        { originalId: sid }
                    ]
                }
            });

            if (matchedSamples.length === 0) {
                return res.status(404).json({
                    error: 'SAMPLE_NOT_FOUND',
                    message: `Sample '${sampleId}' not found.`
                });
            }

            if (matchedSamples.length > 1) {
                return res.status(400).json({
                    error: 'AMBIGUOUS_SAMPLE_IDENTIFIER',
                    message: `Identifier '${sampleId}' matches multiple samples across identifier columns.`
                });
            }

            const targetSample = matchedSamples[0];

            if (user.isActive === false || user.status === 'INACTIVE') {
                return res.status(403).json({
                    error: 'FORBIDDEN',
                    message: 'User account is inactive.'
                });
            }

            if (!scopeGuard.canAccessEntity(user, targetSample, { entityType: 'Sample', labField: 'assignedLab', altLabField: 'labId' })) {
                return res.status(403).json({
                    error: 'FORBIDDEN',
                    message: 'Access denied to sample in another laboratory.'
                });
            }

            canonicalSampleTarget = targetSample;
        }

        const searchTerm = (search || q || '').trim();
        let matchingAnalyses = [];
        if (searchTerm) {
            const matchedAnalyses = await prisma.analysis.findMany({
                where: {
                    OR: [
                        { code: { contains: searchTerm } },
                        { name: { contains: searchTerm } }
                    ]
                },
                select: { code: true }
            });
            matchingAnalyses = matchedAnalyses.map(m => m.code);
        }

        const isGlobal = scopeGuard.hasGlobalAccess(user);

        if (!isGlobal && !user.labId) {
            return res.json({
                groups: [],
                stats: {
                    totalPending: 0,
                    totalInProgress: 0,
                    totalReanalysis: 0,
                    totalDrafts: 0,
                    totalGroups: 0,
                    totalItems: 0,
                    myWorkCount: 0,
                    readyToSubmitCount: 0,
                    submittedCount: 0,
                    completedCount: 0
                },
                targetScopedItem: null,
                ...(canonicalSampleTarget && !workItemId ? {
                    target: {
                        sampleId: canonicalSampleTarget.id,
                        status: 'NO_ASSIGNED_WORK_FOR_SAMPLE'
                    }
                } : {})
            });
        }

        const labScopeCondition = !isGlobal ? {
            AND: [
                // 1. Work item must belong to the user's lab (or be unassigned to any specific lab)
                {
                    OR: [
                        { assignedLab: user.labId },
                        { AND: [{ assignedLab: null }, { labId: user.labId }] },
                        { AND: [{ assignedLab: null }, { labId: null }] }
                    ]
                },
                // 2. Linked sample must belong to this lab and must not have conflicting cross-lab assignment
                {
                    sample: {
                        OR: [
                            { assignedLab: user.labId },
                            { AND: [{ assignedLab: null }, { labId: user.labId }] },
                            { AND: [{ assignedLab: null }, { labId: null }] }
                        ]
                    }
                }
            ]
        } : null;

        let whereClause = {
            assignedTo: user.username
        };

        if (labScopeCondition) {
            whereClause.AND = [labScopeCondition];
        }

        if (view === 'ready_to_submit') {
            whereClause.status = 'COMPLETED';
            whereClause.submissionId = null;
            whereClause.analysis = { notIn: ['DRYING', 'PREPARATION', 'ARCHIVING', 'ARCH', 'Archive', 'DISPOSAL', 'DISP', 'Dispose'] };
        } else if (view === 'submitted') {
            whereClause.status = 'SUBMITTED';
        } else if (view === 'completed') {
            whereClause.status = { in: ['ACCEPTED', 'COMPLETED', 'WAIVED'] };
        } else {
            // Default: 'my_work'
            // Retain only completed rows with an eligible absent required/third
            // reading below; other completed rows keep the existing views.
            whereClause.status = { in: ['ASSIGNED', 'IN_PROGRESS', 'REPEAT_REQUIRED', 'REANALYSIS_REQUIRED', 'COMPLETED'] };
        }

        if (searchTerm) {
            whereClause.OR = [
                { id: { contains: searchTerm } },
                { analysis: { contains: searchTerm } },
                ...(matchingAnalyses.length > 0 ? [{ analysis: { in: matchingAnalyses } }] : []),
                { methodology: { name: { contains: searchTerm } } },
                { methodology: { standard: { contains: searchTerm } } },
                { sample: { labId: { contains: searchTerm } } },
                { sample: { originalId: { contains: searchTerm } } },
                { sample: { id: { contains: searchTerm } } },
                { sample: { projectCode: { contains: searchTerm } } }
            ];
        }

        let items = await prisma.workItem.findMany({
            where: whereClause,
            include: {
                methodology: {
                    select: {
                        id: true,
                        name: true,
                        standard: true
                    }
                },
                sample: {
                    select: {
                        id: true,
                        originalId: true,
                        labId: true,
                        projectCode: true,
                        country: true,
                        status: true,
                        dryingStatus: true,
                        preparationStatus: true,
                        assignedLab: true
                    }
                }
            },
            orderBy: [
                { priority: 'desc' },
                { createdAt: 'asc' }
            ]
        });

        // Filter out stale cross-lab assignments and ensure full scope compliance (R2)
        items = items.filter(item => {
            if (user.role === 'LAB_TECHNICIAN') {
                if (item.assignedTo !== user.username && item.assignedTo !== user.id) {
                    return false;
                }
            }
            if (isGlobal) return true;

            if (!scopeGuard.canAccessEntity(user, item, { entityType: 'WorkItem', labField: 'assignedLab', altLabField: 'labId' })) {
                return false;
            }
            if (item.sample && !scopeGuard.canAccessEntity(user, item.sample, { entityType: 'Sample', labField: 'assignedLab', altLabField: 'labId' })) {
                return false;
            }
            const itemLab = item.assignedLab || (item.sample?.assignedLab || item.labId);
            if (itemLab && itemLab !== user.labId) return false;

            const sampleLab = item.sample?.assignedLab || item.sample?.labId;
            if (sampleLab && sampleLab !== user.labId) return false;

            return true;
        });

        if (targetScopedItem) {
            const alreadyInItems = items.some(i => i.id === targetScopedItem.id);
            if (!alreadyInItems) {
                items.unshift(targetScopedItem);
            }
        } else if (canonicalSampleTarget && !workItemId) {
            // Use resolved canonical sample ID and enforce same scope
            const sampleWorkItems = await prisma.workItem.findMany({
                where: {
                    sampleId: canonicalSampleTarget.id,
                    ...(user.role === 'LAB_TECHNICIAN' ? { assignedTo: user.username } : {}),
                    ...(labScopeCondition ? labScopeCondition : {})
                },
                include: {
                    methodology: {
                        select: {
                            id: true,
                            name: true,
                            standard: true
                        }
                    },
                    sample: {
                        select: {
                            id: true,
                            originalId: true,
                            labId: true,
                            projectCode: true,
                            country: true,
                            status: true,
                            dryingStatus: true,
                            preparationStatus: true,
                            assignedLab: true
                        }
                    }
                }
            });
            for (const swi of sampleWorkItems) {
                if (scopeGuard.canAccessEntity(user, swi, { entityType: 'WorkItem', labField: 'assignedLab', altLabField: 'labId' })) {
                    const swiMatches = swi.assignedLab === user.labId || swi.labId === user.labId;
                    const swiHasLab = Boolean(swi.assignedLab || swi.labId);
                    const swiSampleMatches = swi.sample?.assignedLab === user.labId || swi.sample?.labId === user.labId;
                    const swiSampleHasLab = Boolean(swi.sample?.assignedLab || swi.sample?.labId);
                    if (isGlobal || ((!swiHasLab || swiMatches) && (!swiSampleHasLab || swiSampleMatches))) {
                        if (!items.some(i => i.id === swi.id)) {
                            items.push(swi);
                        }
                    }
                }
            }
        }

        // Fetch user's active drafts within authorized lab scope via canonical draftService
        const userDrafts = await draftService.getDrafts(user);
        const draftMap = {};
        userDrafts.forEach(d => {
            draftMap[d.workItemId] = {
                id: d.id,
                value: d.value,
                values: d.values,
                checks: d.checks,
                records: d.records,
                basis: d.basis,
                replicateNo: d.replicateNo,
                instrumentId: d.instrumentId,
                baseVersion: d.baseVersion,
                draftVersion: d.draftVersion,
                conflictValue: d.conflictValue,
                savedBy: d.userId,
                updatedAt: d.updatedAt
            };
        });

        // Fetch all analysis definitions for enrichment
        const analysisCodes = [...new Set(items.map(i => i.analysis))];
        const analyses = await prisma.analysis.findMany({
            where: { code: { in: analysisCodes } },
            select: { code: true, name: true, units: true, unitCode: true, validation: true, categoryId: true }
        });
        const valueAnalyses = new Map(analyses.map(row => [row.code, row]));
        const valueMethods = new Map((await prisma.methodology.findMany({ where: {
            id: { in: [...new Set(items.map(row => row.methodologyId).filter(Boolean))] }
        } })).map(row => [row.id, row]));
        const analysisMap = {};
        analyses.forEach(a => {
            let validationRules = null;
            if (a.validation) {
                try { validationRules = JSON.parse(a.validation); } catch (e) { /* ignore */ }
            }
            analysisMap[a.code] = { name: a.name, unit: a.units, validation: validationRules, categoryId: a.categoryId };
        });

        // Fetch categories
        const categoryIds = [...new Set(analyses.map(a => a.categoryId).filter(Boolean))];
        const categories = await prisma.analysisCategory.findMany({
            where: { id: { in: categoryIds } },
            select: { id: true, name: true }
        });
        const categoryMap = {};
        categories.forEach(c => categoryMap[c.id] = c.name);

        // Fetch existing results for these samples/analyses
        const sampleIds = [...new Set(items.map(i => i.sampleId))];
        const existingResults = await prisma.result.findMany({
            where: {
                sampleId: { in: sampleIds },
                param: { in: analysisCodes },
                isCurrent: true
            },
            orderBy: { createdAt: 'asc' }
        });
        const resultMap = {};
        existingResults.forEach(r => {
            resultMap[`${r.sampleId}::${r.param}`] = { value: r.value, unit: r.unit, isValid: r.isValid };
        });

        // Prefetch active spectral scans for spectral analyses
        const spectralScansList = await prisma.spectralData.findMany({
            where: {
                sampleId: { in: sampleIds },
                isCurrent: true,
                status: { not: 'DELETED' }
            },
            select: {
                id: true,
                sampleId: true,
                labId: true,
                modality: true,
                replicateNo: true,
                status: true,
                qcStatus: true,
                qcFlags: true,
                sourceFormat: true,
                filename: true,
                equipmentId: true,
                timestamp: true
            }
        });
        const spectralMap = {};
        spectralScansList.forEach(s => {
            const key = `${s.sampleId}::${s.modality}`;
            if (!spectralMap[key]) spectralMap[key] = [];
            spectralMap[key].push(s);
        });

        // Reuse identical reads only during this queue projection. Keep the
        // complete Prisma arguments in the key: lab, method, batch, selection
        // and item-specific predicates must never share another scope's data.
        // Clone every result so a service's projection cannot mutate the cache.
        const reads = new Map();
        const readOperations = new Set(['findUnique', 'findFirst', 'findMany', 'count']);
        const queueDb = new Proxy(prisma, {
            get(client, model) {
                const delegate = client[model];
                if (!delegate || typeof delegate.findMany !== 'function') {
                    return typeof delegate === 'function' ? delegate.bind(client) : delegate;
                }
                return new Proxy(delegate, {
                    get(target, operation) {
                        const method = target[operation];
                        if (!readOperations.has(operation)) {
                            return typeof method === 'function' ? method.bind(target) : method;
                        }
                        return (...args) => {
                            const key = JSON.stringify([model, operation, args]);
                            if (!reads.has(key)) reads.set(key, Promise.resolve(method.apply(target, args)));
                            return reads.get(key).then(value => structuredClone(value));
                        };
                    }
                });
            }
        });
        const equipmentOptions = new Map();

        // Group by analysis
        const groupsMap = {};
        const numberFormats = new Map();
        const calculationSelections = new Map(), preparationSteps = new Map();
        const gatesNotRecorded = await require('../services/gateRecordView').notRecordedBySample(queueDb, items.map(item => item.sampleId));
        for (const item of items) {
            const code = item.analysis;
            // #520/#524: a sample deep link loads every task of the sample. Finished
            // (submitted, accepted) and removed (waived, cancelled) tasks belong in
            // Sent & Completed, not in My Work; only an explicitly opened task stays.
            if (!['ready_to_submit', 'submitted', 'completed'].includes(view) && CLOSED_WORK_STATUSES.includes(item.status) &&
                targetScopedItem?.id !== item.id) continue;
            const labId = item.sample?.assignedLab || item.assignedLab || item.labId;
            if (!numberFormats.has(labId)) numberFormats.set(labId, await getNumberFormat(labId));
            const equipKey = JSON.stringify([labId, code, item.methodologyId || null]);
            if (!equipmentOptions.has(equipKey)) equipmentOptions.set(equipKey,
                await readinessService.eligibleEquipmentForItem(queueDb, item, labId));
            const { eligibleEquipment } = equipmentOptions.get(equipKey);

            if (!groupsMap[code]) {
                const meta = analysisMap[code] || {};
                const categoryName = operationalChecklists[code] ? 'Operational Gates' : meta.categoryId ? (categoryMap[meta.categoryId] || 'Uncategorized') : 'Uncategorized';

                groupsMap[code] = {
                    analysis: code,
                    analysisName: operationalChecklists[code]?.name || meta.name || await analysisService.getAnalysisName(code),
                    category: categoryName,
                    unit: operationalChecklists[code] ? null : meta.unit || null,
                    validation: meta.validation || null,
                    equipmentRequired: false,
                    eligibleEquipment: [],
                    items: []
                };
            }
            groupsMap[code].eligibleEquipment = [...new Map([...groupsMap[code].eligibleEquipment, ...eligibleEquipment]
                .map(asset => [asset.id, asset])).values()];

            const resultKey = `${item.sampleId}::${code}`;
            const itemDraft = draftMap[item.id] || null;
            const runContext = await require('../services/resultWriteService').resolveResultRunContext(queueDb, item);
            const selectedEquipId = runContext.instrumentSource === 'RUN' ? runContext.equipmentId : item.equipmentId || itemDraft?.instrumentId || null;
            const readiness = await readinessService.evaluateExecutionReadiness(queueDb, item, user, {
                selectedEquipmentId: selectedEquipId
            });
            groupsMap[code].equipmentRequired ||= readiness.equipmentRequired;
            const stepsKey = JSON.stringify([labId, code]);
            if (operationalChecklists[code] && !preparationSteps.has(stepsKey)) preparationSteps.set(stepsKey,
                await require('../services/preparationRecordService').requiredSteps(queueDb, labId, code));

            const isSpectral = SPECTRAL_ACQUISITION_CODES.includes(code);
            const isTexture = ['TEXTURE', 'SOIL_PSD_TEXTURE', 'SOIL_TEXTURE', 'PSA', 'pSA', 'Particle Size Analysis'].includes(code);
            const sampleReplicates = !isSpectral && !isTexture && !operationalChecklists[code]
                ? await sampleReplicateQueueView(queueDb, item, user, readiness) : null;
            if (!['ready_to_submit', 'submitted', 'completed'].includes(view) && item.status === 'COMPLETED' &&
                !sampleReplicates?.canAppend && targetScopedItem?.id !== item.id) continue;
            const modality = (code === 'SPEC_MIR' || code === 'SPEC_FTIR') ? 'MIR' : 'NIR';
            const scans = isSpectral ? (spectralMap[`${item.sampleId}::${modality}`] || []) : [];
            const latestScan = scans.length > 0 ? scans[0] : null;
            const editorKind = isSpectral ? 'SPECTRAL'
                : (['TEXTURE', 'SOIL_PSD_TEXTURE', 'SOIL_TEXTURE', 'PSA', 'pSA', 'Particle Size Analysis'].includes(code)
                    ? 'TEXTURE' : (groupsMap[code].category === 'Operational Gates' ? 'OPERATIONAL' : 'NUMERIC'));
            const valueContext = editorKind === 'NUMERIC' && valueAnalyses.has(code)
                ? await require('../services/resultValueRulesService').resolveNumericValueRules(queueDb, {
                    labId, analysis: valueAnalyses.get(code), method: valueMethods.get(item.methodologyId) || null
                }) : null;

            const calculationScope = JSON.stringify([labId,code,item.methodologyId || null]);
            if (!calculationSelections.has(calculationScope)) {
                const active = isSpectral || groupsMap[code].category === 'Operational Gates' ? null :
                    await require('../services/policyService').calcTemplate(labId,{analysisCode:code,methodologyId:item.methodologyId || null},{db:queueDb});
                const template = active && await queueDb.calcTemplate.findUnique({where:{id:active.templateId}});
                calculationSelections.set(calculationScope, active ? {...active,
                    requiresCurve:Boolean(require('../services/calculationTemplateService').decode(template).curve)} : null);
            }
            if (valueContext && calculationSelections.get(calculationScope)?.requiresCurve) valueContext.rules.calibrationMax = null;
            groupsMap[code].items.push({
                id: item.id,
                workItemId: item.id,
                sampleId: item.sampleId,
                sampleDisplayId: item.sample?.labId || item.labId || item.sampleId,
                labId: item.sample?.labId || item.labId,
                originalId: item.sample?.originalId || null,
                laboratoryId: item.sample?.assignedLab || item.assignedLab || item.labId || null,
                numberFormat: valueContext?.numberFormat || numberFormats.get(labId),
                valueRules: valueContext?.rules || null,
                dilutionOpportunity: editorKind === 'NUMERIC'
                    ? await require('../services/workbenchValueValidationService').dilutionOpportunity(queueDb,item,user) : null,
                calculationTemplate: calculationSelections.get(calculationScope),
                projectCode: item.sample?.projectCode || null,
                analysis: code,
                analysisCode: code,
                analysisName: groupsMap[code].analysisName,
                methodologyId: item.methodologyId || null,
                methodologyName: item.methodology?.name || null,
                methodologyStandard: item.methodology?.standard || null,
                methodRevision: item.methodRevision || 'rev1',
                editorKind,
                status: item.status,
                // #524: read-only summary for finished or removed tasks.
                closedRecord: CLOSED_WORK_STATUSES.includes(item.status) ? {
                    status: item.status,
                    reviewedBy: item.reviewedBy || null,
                    reviewedAt: item.reviewedAt || null,
                    submittedAt: item.submittedAt || null,
                    reason: item.waiveReason || item.cancellationReason || null,
                    actor: item.status === 'CANCELLED' ? item.cancelledBy || null : null
                } : null,
                priority: item.priority,
                currentResult: resultMap[resultKey]?.value ?? (operationalChecklists[code] ? item.result : null),
                currentUnit: resultMap[resultKey]?.unit || null,
                previousResult: operationalChecklists[code] ? null : resultMap[resultKey] || null,
                equipmentId: runContext.equipmentId,
                instrumentSource: runContext.instrumentSource,
                equipmentRequired: readiness.equipmentRequired,
                eligibleEquipment,
                dryingStatus: item.sample?.dryingStatus || 'PENDING',
                preparationStatus: item.sample?.preparationStatus || 'PENDING',
                // The simple version's skipped steps, per step; a recorded step reads as completed.
                gatesNotRecorded: gatesNotRecorded.get(item.sampleId) || { drying: false, preparation: false },
                sampleStatus: item.sample?.status || null,
                ...(operationalChecklists[code] && { preparationSteps: preparationSteps.get(JSON.stringify([labId, code])) }),
                version: item.version,
                category: groupsMap[code].category,
                rackPosition: item.rackPosition !== undefined ? item.rackPosition : null,
                batchId: item.batchId || null,
                readiness,
                sampleReplicates,
                draft: itemDraft,
                spectralScans: isSpectral ? scans : undefined,
                hasSpectrum: scans.length > 0,
                latestSpectralScan: latestScan
            });
        }

        // Sort items within each group by rackPosition (if assigned), else by priority
        for (const group of Object.values(groupsMap)) {
            group.items.sort((a, b) => {
                const posA = typeof a.rackPosition === 'number' ? a.rackPosition : null;
                const posB = typeof b.rackPosition === 'number' ? b.rackPosition : null;
                if (posA !== null && posB !== null) return posA - posB;
                if (posA !== null) return -1;
                if (posB !== null) return 1;
                return (b.priority || 0) - (a.priority || 0);
            });
        }

        // Sort groups: Operational Gates first, then alphabetically
        const groups = Object.values(groupsMap).filter(group => group.items.length > 0).sort((a, b) => {
            if (a.category === 'Operational Gates' && b.category !== 'Operational Gates') return -1;
            if (b.category === 'Operational Gates' && a.category !== 'Operational Gates') return 1;
            return a.analysisName.localeCompare(b.analysisName);
        });

        // Compute multi-view counts for tabs with matching lab scope
        const baseCountWhere = { assignedTo: user.username };
        if (labScopeCondition) {
            baseCountWhere.AND = [labScopeCondition];
        }

        const [myWorkCount, readyToSubmitCount, submittedCount, completedCount] = await Promise.all([
            prisma.workItem.count({ where: { ...baseCountWhere, status: { in: ['ASSIGNED', 'IN_PROGRESS', 'REPEAT_REQUIRED', 'REANALYSIS_REQUIRED'] } } }),
            prisma.workItem.count({ where: { ...baseCountWhere, status: 'COMPLETED', submissionId: null, analysis: { notIn: ['DRYING', 'PREPARATION', 'ARCHIVING', 'ARCH', 'Archive', 'DISPOSAL', 'DISP', 'Dispose'] } } }),
            prisma.workItem.count({ where: { ...baseCountWhere, status: 'SUBMITTED' } }),
            prisma.workItem.count({ where: { ...baseCountWhere, status: { in: ['ACCEPTED', 'COMPLETED', 'WAIVED'] } } })
        ]);

        // Stats
        const stats = {
            totalPending: items.filter(i => i.status === 'ASSIGNED').length,
            totalInProgress: items.filter(i => i.status === 'IN_PROGRESS').length,
            totalReanalysis: items.filter(i => workflow.normalizeWorkItemState(i.status) === 'REPEAT_REQUIRED').length,
            totalDrafts: userDrafts.length,
            totalGroups: groups.length,
            totalItems: groups.reduce((total, group) => total + group.items.length, 0),
            myWorkCount,
            readyToSubmitCount,
            submittedCount,
            completedCount
        };

        const target = canonicalSampleTarget && !workItemId ? {
            sampleId: canonicalSampleTarget.id,
            status: groups.some(g => g.items.some(i => i.sampleId === canonicalSampleTarget.id))
                ? 'OK'
                : 'NO_ASSIGNED_WORK_FOR_SAMPLE'
        } : null;

        res.json({ groups, stats, targetScopedItem: targetScopedItem?.id || null, ...(target ? { target } : {}) });
    } catch (error) {
        console.error('[workbench.getQueue] Error:', error);
        if (error.statusCode) return res.status(error.statusCode).json({ code: error.code, error: error.message });
        res.status(500).json({ error: 'Failed to fetch workbench queue' });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/workbench/batch-save
// Body: { entries: [{ workItemId, value, equipmentId?, version, overrideReason? }], draft: bool }
//
// Fixes applied:
//   Fix 3 – Workflow transition enforcement via isValidWorkItemTransition
//   Fix 3 – Optimistic version lock (where: { id, version })
//   Fix 4 – Out-of-range values block completion unless manager + overrideReason
//   Fix 2b – Equipment eligibility prefetched before the loop
// ─────────────────────────────────────────────────────────────────────────────
async function assertWorkbenchItemsScope(user, items) {
    const scope = require('../utils/scopeGuard');
    if (items.some(item => !scope.canAccessEntity(user, item.sample || item, { altLabField: 'assignedLab' }))) {
        throw new stateRules.TransitionError('Work item is outside your laboratory scope.', 403, 'WORKITEM_SCOPE_DENIED');
    }
}

exports.batchSave = async (req, res) => {
    const { entries, draft = true } = req.body;
    const user = req.user;

    if (!entries || !Array.isArray(entries) || entries.length === 0) {
        return res.status(400).json({ error: 'entries array is required and must not be empty' });
    }

    try {
        if (draft) draftService.assertNoReceiptFields(req.body);
        const now = new Date();
        const workItemIds = entries.map(e => e.workItemId);

        // Fetch all work items
        const workItems = await prisma.workItem.findMany({
            where: { id: { in: workItemIds } },
            include: {
                sample: {
                    select: {
                        id: true, status: true, labId: true, assignedLab: true,
                        dryingStatus: true, preparationStatus: true, country: true
                    }
                }
            }
        });

        await assertWorkbenchItemsScope(user, workItems);
        const itemMap = {};
        workItems.forEach(wi => itemMap[wi.id] = wi);

        // Load analysis definitions for validation
        const methods = await analysisService.loadAnalyses();
        const methodMap = {};
        methods.forEach(m => methodMap[m.code] = m);

        // ─── Fix 2b: Prefetch equipment eligibility + assets before the loop ───
        const labCodes = [...new Set(workItems.map(wi => wi.sample?.assignedLab || wi.sample?.labId).filter(Boolean))];
        const analysisCodes = [...new Set(workItems.map(wi => wi.analysis))];

        const equipMappings = await prisma.equipmentMethodEligibility.findMany({
            where: { labId: { in: labCodes }, analysisCode: { in: analysisCodes } }
        });
        const equipReqMap = {};
        equipMappings.forEach(e => {
            equipReqMap[`${e.labId}::${e.analysisCode}`] = {
                isRequired: e.isRequired,
                eligibleIds: e.eligibleEquipmentIds ? JSON.parse(e.eligibleEquipmentIds) : []
            };
        });

        // Prefetch all referenced equipment assets
        const allEquipIds = [
            ...new Set([
                ...Object.values(equipReqMap).flatMap(e => e.eligibleIds),
                ...entries.map(e => e.equipmentId).filter(Boolean)
            ])
        ];
        let assetMap = {};
        if (allEquipIds.length > 0) {
            const assets = await prisma.equipmentAsset.findMany({
                where: { id: { in: allEquipIds } },
                select: { id: true, status: true }
            });
            assets.forEach(a => assetMap[a.id] = a);
        }

        // UX-001: a value pasted or typed inside one run names that run. Only that run's
        // own sample positions take it, and only while the run is still open or running.
        const runIds = [...new Set(entries.map(e => e.batchId).filter(id => typeof id === 'string' && id))];
        const runMembers = new Map();
        if (runIds.length) {
            const runs = await prisma.batch.findMany({ where: { id: { in: runIds } }, select: { id: true, status: true,
                positions: { where: { kind: 'SAMPLE' }, select: { workItems: { select: { workItemId: true } } } } } });
            for (const run of runs) runMembers.set(run.id, { open: ['OPEN', 'RUNNING'].includes(run.status),
                ids: new Set(run.positions.flatMap(position => position.workItems.map(link => link.workItemId))) });
        }

        const results = [];
        const errors = [];
        // Collect operations per work‐item keyed by workItemId for sequential $transaction
        const operationBundles = [];

        // Build an entry map for version lookup
        const entryMap = {};
        entries.forEach(e => entryMap[e.workItemId] = e);

        for (const entry of entries) {
            const item = itemMap[entry.workItemId];
            if (!item) {
                errors.push({ workItemId: entry.workItemId, error: 'Work item not found' });
                continue;
            }

            // An unknown run id is left to the result batch check below (RESULT_BATCH_MISMATCH).
            const run = entry.batchId ? runMembers.get(entry.batchId) : null;
            if (run) {
                if (!run.ids.has(item.id) && item.batchId !== entry.batchId) {
                    errors.push({ workItemId: entry.workItemId, code: 'NOT_IN_RUN', error: 'This sample is not in the selected run.' });
                    continue;
                }
                if (!run.open) {
                    errors.push({ workItemId: entry.workItemId, code: 'RUN_CLOSED', error: 'The selected run is no longer open for readings.' });
                    continue;
                }
            }

            // Permission check
            if (user.role === 'LAB_TECHNICIAN' && item.assignedTo !== user.username) {
                errors.push({ workItemId: entry.workItemId, error: 'Not assigned to you' });
                continue;
            }

            // Sealed check
            const sealedStates = ['SUBMITTED', 'ACCEPTED', 'WAIVED'];
            if (sealedStates.includes(item.status)) {
                errors.push({ workItemId: entry.workItemId, error: `Item is sealed (${item.status})` });
                continue;
            }

            // Scope check: Work item itself
            const scopeGuard = require('../utils/scopeGuard');
            if (!scopeGuard.canAccessEntity(user, item, { entityType: 'WorkItem', labField: 'assignedLab', altLabField: 'labId' })) {
                errors.push({ workItemId: entry.workItemId, error: 'Access denied: Work item is in another laboratory', code: 'OUT_OF_SCOPE' });
                continue;
            }

            const sample = item.sample;
            if (!sample) {
                errors.push({ workItemId: entry.workItemId, error: 'Sample not found' });
                continue;
            }

            if (!scopeGuard.canAccessEntity(user, sample, { entityType: 'Sample', labField: 'assignedLab', altLabField: 'labId' })) {
                errors.push({ workItemId: entry.workItemId, error: 'Access denied: Sample is in another laboratory', code: 'OUT_OF_SCOPE' });
                continue;
            }

            const checklist = operationalChecklists[item.analysis];
            const isOperationalTask = !!checklist;
            const executionReadiness = await readinessService.evaluateExecutionReadiness(prisma, item, user,
                { selectedEquipmentId: entry.equipmentId });
            if (!executionReadiness.isReady) {
                if (executionReadiness.blockers.includes('GATE_STATE_MISMATCH')) throw new stateRules.TransitionError(
                    executionReadiness.reasons.join('; '), 409, 'GATE_STATE_MISMATCH');
                errors.push({ workItemId: entry.workItemId, error: executionReadiness.reasons.join('; '), code: executionReadiness.equipmentBlocked ? 'EQUIPMENT_NOT_READY' : 'EXECUTION_BLOCKED' });
                continue;
            }
            if (isOperationalTask && entry.value != null && entry.value !== '') {
                errors.push({ workItemId: entry.workItemId, error: 'Preparation work requires checklist evidence, not a numerical result.', code: 'OPERATIONAL_SCALAR_FORBIDDEN' });
                continue;
            }
            if (isOperationalTask && (!Array.isArray(entry.checks) || entry.checks.length !== checklist.steps.length || entry.checks.some(c => typeof c !== 'boolean'))) {
                errors.push({ workItemId: entry.workItemId, error: 'Supply the complete operational checklist with explicit confirmations.' });
                continue;
            }
            if (isOperationalTask && !draft && !entry.checks.every(c => c === true)) {
                errors.push({ workItemId: entry.workItemId, error: 'Confirm every operational checklist step before completing this work.' });
                continue;
            }

            // HARD BLOCK: Spectral acquisition tasks require spectrometer scans, never scalar values
            const isSpectralAnalysis = SPECTRAL_ACQUISITION_CODES.includes(item.analysis);
            if (isSpectralAnalysis) {
                if (!draft) {
                    errors.push({
                        workItemId: entry.workItemId,
                        error: 'Spectral acquisition tasks require spectrometer scan upload or linked library spectrum. Scalar determinations are forbidden.',
                        code: 'SPECTRAL_SCALAR_FORBIDDEN'
                    });
                    continue;
                } else if (entry.value !== null && entry.value !== undefined && entry.value !== '') {
                    errors.push({
                        workItemId: entry.workItemId,
                        error: 'Scalar numeric values cannot be saved for spectral acquisition tasks.',
                        code: 'SPECTRAL_SCALAR_FORBIDDEN'
                    });
                    continue;
                }
            }

            const isTextureTask = ['TEXTURE', 'SOIL_PSD_TEXTURE', 'SOIL_TEXTURE', 'PSA', 'pSA', 'Particle Size Analysis'].includes(item.analysis);

            let textureFractions = null;
            if (isTextureTask) {
                if (Array.isArray(entry.values)) {
                    // Do not convert positional arrays; preserve array so validationService catches INVALID_FORMAT
                    textureFractions = entry.values;
                } else if (entry.values && typeof entry.values === 'object') {
                    textureFractions = {
                        sand: entry.values.sand ?? entry.values.SAND ?? entry.values.Sand ?? null,
                        silt: entry.values.silt ?? entry.values.SILT ?? entry.values.Silt ?? null,
                        clay: entry.values.clay ?? entry.values.CLAY ?? entry.values.Clay ?? null
                    };
                }
            }

            const hasTextureDraft = isTextureTask && textureFractions && (
                Array.isArray(textureFractions) ? textureFractions.length > 0 : (
                    (textureFractions.sand !== null && textureFractions.sand !== undefined && String(textureFractions.sand).trim() !== '') ||
                    (textureFractions.silt !== null && textureFractions.silt !== undefined && String(textureFractions.silt).trim() !== '') ||
                    (textureFractions.clay !== null && textureFractions.clay !== undefined && String(textureFractions.clay).trim() !== '')
                )
            );
            const hasScalarDraft = !isOperationalTask && !isTextureTask && (entry.value !== null && entry.value !== undefined && String(entry.value).trim() !== '');
            const hasChecksDraft = isOperationalTask && Array.isArray(entry.checks);

            // Skip empty values for draft mode
            if (draft && !hasChecksDraft && !hasTextureDraft && !hasScalarDraft) {
                results.push({ workItemId: entry.workItemId, status: 'skipped', validation: { valid: true, flags: [] } });
                continue;
            }

            // Validation
            let validation = { valid: true, flags: [] };
            let value = entry.value;
            let textureClassification = null;
            const numberFormat = !isOperationalTask ? await getNumberFormat(item.sample?.assignedLab || item.assignedLab || item.labId) : null;

            if (isOperationalTask) {
                value = !draft ? JSON.stringify({ revision: checklist.revision, steps: checklist.steps, checks: entry.checks, recordedBy: user.username, recordedAt: now.toISOString() }) : null;
            } else if (isTextureTask) {
                const method = methodMap[item.analysis];
                const methodTolerance = (method?.validation && typeof method.validation.tolerance === 'number') ? method.validation.tolerance : null;
                if (!draft) {
                    if (!textureFractions ||
                        textureFractions.sand === null || textureFractions.sand === undefined || String(textureFractions.sand).trim() === '' ||
                        textureFractions.silt === null || textureFractions.silt === undefined || String(textureFractions.silt).trim() === '' ||
                        textureFractions.clay === null || textureFractions.clay === undefined || String(textureFractions.clay).trim() === '') {
                        errors.push({
                            workItemId: entry.workItemId,
                            error: 'All three fractions (Sand, Silt, Clay) are required to complete texture determination.',
                            code: 'INCOMPLETE_FRACTIONS'
                        });
                        continue;
                    }
                    const textVal = validationService.validateTextureFractions(textureFractions, methodTolerance, numberFormat);
                    if (!textVal.isValid) {
                        if (textVal.flags?.includes('INVALID_FORMAT') || textVal.flags?.includes('BELOW_MIN')) {
                            errors.push({
                                workItemId: entry.workItemId,
                                error: 'Invalid fraction format: fractions must be numbers between 0 and 100%',
                                code: textVal.code || 'INVALID_FORMAT'
                            });
                            continue;
                        }
                        if (!entry.overrideReason || entry.overrideReason.trim() === '') {
                            errors.push({
                                workItemId: entry.workItemId,
                                error: textVal.error || `Texture closure check failed. Override reason required.`,
                                code: 'TEXTURE_CLOSURE_FAILED',
                                closureError: textVal.closureError
                            });
                            continue;
                        }
                        if (user.role === 'LAB_TECHNICIAN') {
                            errors.push({
                                workItemId: entry.workItemId,
                                error: 'Texture closure failure requires manager approval. Save as draft and notify your supervisor.',
                                code: 'MANAGER_OVERRIDE_REQUIRED'
                            });
                            continue;
                        }
                        validation.overrideReason = entry.overrideReason.trim();
                        validation.overriddenBy = user.username;
                        validation.flags = ['TEXTURE_CLOSURE_OVERRIDE', 'MANAGER_OVERRIDE'];
                    }
                    textureClassification = textVal;
                    value = textVal.className || 'Loam';
                    validation = { ...validation, valid: textVal.isValid || !!validation.overrideReason, className: textVal.className, code: textVal.code, closureError: textVal.closureError };
                } else if (hasTextureDraft) {
                    const textVal = validationService.validateTextureFractions(textureFractions, methodTolerance, numberFormat);
                    validation = { valid: textVal.isValid, flags: textVal.flags || [], className: textVal.className, code: textVal.code, closureError: textVal.closureError };
                }
            } else if (!isOperationalTask && value !== null && value !== undefined && value !== '') {
                let checked;
                try { checked = await require('../services/workbenchValueValidationService').validateNumericEntry(prisma,item,user,entry,{approval:!draft}); }
                catch (error) { errors.push({workItemId:item.id,error:error.message,code:error.code}); continue; }
                validation = { ...checked, valid: checked.isValid };
                if (!draft && checked.nonOverridable) {
                    errors.push({workItemId:item.id,error:'A censoring limit must not be below the method LOQ.',code:'CENSOR_LIMIT_BELOW_LOQ',flags:checked.flags});
                    continue;
                }
                if (!draft && ['AMBIGUOUS_NUMBER', 'INVALID_NUMBER'].includes(checked.code)) {
                    errors.push({ workItemId: item.id, code: checked.code, error: checked.code === 'AMBIGUOUS_NUMBER' ? 'Clarify the decimal or thousands separator.' : 'Invalid number format.' });
                    continue;
                }
                if (!draft && checked.isValid) value = checked.raw;
            }

            // ─── Fix 3: Compute target status and enforce workflow transitions ───
            // When completing, allow ASSIGNED→COMPLETED by chaining through IN_PROGRESS
            const targetStatus = draft
                ? (item.status === 'ASSIGNED' ? workflow.WORK_ITEM_STATES.IN_PROGRESS : item.status)
                : workflow.WORK_ITEM_STATES.COMPLETED;

            // For completion from ASSIGNED, we allow the jump (implicit IN_PROGRESS step)
            const isCompletionFromAssigned = !draft && item.status === 'ASSIGNED';
            // #191: completing the first replica does not seal its RECORDED
            // execution. The writer rechecks frozen context and ownership in
            // the transaction before appending an explicitly absent replica.
            const recordedAppend = !draft && !isOperationalTask && item.status === 'COMPLETED'
                ? await require('../services/resultWriteService').recordedExecution(prisma,item,item.analysis) : null;
            const isAbsentReplicateAppend = recordedAppend &&
                !recordedAppend.results.some(row=>row.replicateNo===Number(entry.replicateNo ?? 1));

            if (!draft) {
                if (!isCompletionFromAssigned && !isAbsentReplicateAppend && !workflow.isValidWorkItemTransition(item.status, targetStatus)) {
                    errors.push({
                        workItemId: entry.workItemId,
                        error: `Cannot transition from ${item.status} to ${targetStatus}. ` +
                            (workflow.normalizeWorkItemState(item.status) === 'REPEAT_REQUIRED'
                                ? 'This item must be reassigned before results can be entered.'
                                : `Allowed transitions: ${(workflow.WORK_ITEM_TRANSITIONS[item.status] || []).join(', ')}`)
                    });
                    continue;
                }
            } else if (item.status !== targetStatus) {
                if (!workflow.isValidWorkItemTransition(item.status, targetStatus)) {
                    errors.push({
                        workItemId: entry.workItemId,
                        error: `Cannot transition from ${item.status} to ${targetStatus}. ` +
                            (workflow.normalizeWorkItemState(item.status) === 'REPEAT_REQUIRED'
                                ? 'This item must be reassigned before results can be entered.'
                                : `Allowed transitions: ${(workflow.WORK_ITEM_TRANSITIONS[item.status] || []).join(', ')}`)
                    });
                    continue;
                }
            }

            // Dedicated draft branch: save strictly to WorkItemDraft without creating Result or completing WorkItem
            if (draft) {
                try {
                    const savedDraft = await draftService.saveDraft(user, {
                        workItemId: item.id,
                        sampleId: item.sampleId,
                        analysis: item.analysis,
                        value: value !== undefined && value !== null ? String(value) : null,
                        values: entry.values || null,
                        checks: entry.checks || null,
                        records: entry.records,
                        basis: entry.basis || 'AIR_DRY',
                        replicateNo: entry.replicateNo || 1,
                        instrumentId: entry.equipmentId || item.equipmentId || null,
                        methodologyId: item.methodologyId || null,
                        notes: entry.notes || null,
                        baseVersion: entry.version !== undefined ? entry.version : item.version
                    });
                    results.push({
                        workItemId: entry.workItemId,
                        status: 'drafted',
                        validation,
                        draftId: savedDraft.id,
                        newVersion: savedDraft.workItemVersion
                    });
                } catch (draftErr) {
                    errors.push({ workItemId: entry.workItemId, error: draftErr.message, ...(draftErr.code && { code: draftErr.code }) });
                }
                continue;
            }

            // For non-draft mode, run gate checks
            if (!draft) {
                if (sample.status === 'ON_HOLD') {
                    errors.push({ workItemId: entry.workItemId, error: 'Sample is ON_HOLD — contact your lab manager' });
                    continue;
                }

                if (item.category !== 'Post-Analytical') {
                    if (sample.dryingStatus === 'FAILED') {
                        errors.push({ workItemId: entry.workItemId, error: 'Drying FAILED — sample cannot be processed' });
                        continue;
                    }
                    if (item.analysis === 'DRYING') {
                        const allowedStates = ['ACCEPTED', 'PROCESSING', 'SUBMITTED_PARTIAL'];
                        if (!allowedStates.includes(sample.status)) {
                            errors.push({ workItemId: entry.workItemId, error: `Cannot complete DRYING — sample status is ${sample.status} (needs ACCEPTED or PROCESSING)` });
                            continue;
                        }
                    } else if (item.analysis === 'PREPARATION') {
                        if (sample.dryingStatus !== 'DONE') {
                            errors.push({ workItemId: entry.workItemId, error: 'Drying must be completed before Preparation' });
                            continue;
                        }
                    } else if (item.category !== 'Operational Gates') {
                        if (sample.dryingStatus !== 'DONE' || sample.preparationStatus !== 'DONE') {
                            const missing = [];
                            if (sample.dryingStatus !== 'DONE') missing.push(`Drying (${sample.dryingStatus})`);
                            if (sample.preparationStatus !== 'DONE') missing.push(`Preparation (${sample.preparationStatus})`);
                            errors.push({ workItemId: entry.workItemId, error: `Prerequisites not met: ${missing.join(', ')}` });
                            continue;
                        }
                    }
                }

                // Equipment policy and method specificity use the shared
                // readiness decision above and are re-read inside result writes.

                // Block completion if value is empty
                if (value === null || value === undefined || value === '') {
                    errors.push({ workItemId: entry.workItemId, error: 'Result value is required to complete' });
                    continue;
                }

                // ─── Fix 4: Block out-of-range unless manager override ───
                if (!validation.valid) {
                    if (validation.flags.includes('INVALID_FORMAT')) {
                        errors.push({ workItemId: entry.workItemId, error: 'Invalid result format — value must be numeric' });
                        continue;
                    }
                    // Out-of-range (BELOW_MIN / ABOVE_MAX): require override
                    if (!entry.overrideReason || entry.overrideReason.trim() === '') {
                        errors.push({
                            workItemId: entry.workItemId,
                            error: `Result out of range (${validation.flags.join(', ')}). Provide an override reason to complete.`,
                            code: 'OUT_OF_RANGE',
                            flags: validation.flags
                        });
                        continue;
                    }
                    if (user.role === 'LAB_TECHNICIAN') {
                        errors.push({
                            workItemId: entry.workItemId,
                            error: 'Out-of-range results require manager approval. Save as draft and notify your supervisor.',
                            code: 'MANAGER_OVERRIDE_REQUIRED',
                            flags: validation.flags
                        });
                        continue;
                    }
                    // Manager/admin with override reason: allow through, log override
                    validation.overrideReason = entry.overrideReason.trim();
                    validation.overriddenBy = user.username;
                }
            }

            // Build work item update
            const history = stateRules.requireHistory(item.history);

            history.push({
                status: targetStatus,
                result: value !== undefined ? 'Result Updated' : null,
                changedBy: user.username,
                timestamp: now,
                action: draft ? 'DRAFT_SAVE' : 'BATCH_COMPLETE',
                ...(validation.overrideReason ? { overrideReason: validation.overrideReason } : {})
            });

            const updateData = {
                status: targetStatus,
                ...(executionReadiness.instrumentSource !== 'RUN' && { equipmentId: entry.equipmentId || item.equipmentId }),
                version: { increment: 1 },
                history: JSON.stringify(history),
                updatedAt: now
            };

            if (!draft && targetStatus === 'COMPLETED') {
                updateData.completedAt = now;
            }

            // ─── Fix 3: Optimistic version lock ───
            const expectedVersion = entry.version !== undefined ? entry.version : item.version;
            const ops = [];

            if (isOperationalTask) {
                ops.push(async tx => {
                    const outcome = await require('../services/operationalConfirmationService').confirmOperation({
                        actor: user, workItemId: item.id, checklist: entry.checks, observations: entry.notes, records: entry.preparationRecords,
                        verificationRequired: entry.verificationRequired ?? false,
                        expected: { status: item.status, version: expectedVersion }, db: tx
                    });
                    const result = results.find(row => row.workItemId === item.id);
                    if (result) { result.status = outcome.workItem.status === 'AWAITING_VERIFICATION' ? 'awaiting_verification' : 'completed'; result.newVersion = outcome.workItem.version; }
                });
            } else {
                ops.push(async tx => {
                    const measurement = { param: item.analysis, value: entry.value, replicateNo: entry.replicateNo,
                        basis: entry.basis, aliquotId: entry.aliquotId ?? entry.values?.aliquotId, methodologyId: item.methodologyId, equipmentId: entry.equipmentId,
                        overrideReason: entry.overrideReason,
                        calculation:entry.calculation ?? entry.values?.calculation,
                        overrideRequestId: entry.overrideRequestId,
                        ...(Object.hasOwn(entry,'unit') && {unit:entry.unit}),
                        ...(Object.hasOwn(entry, 'batchId') && { batchId: entry.batchId }) };
                    if (isTextureTask && textureClassification) {
                        await writeTextureDetermination(tx, { sampleId: item.sampleId, workItemId: item.id,
                            actor: user, measurement, fractions: textureFractions, now,
                            attemptMetadata:{materialAliquot:'FINE_EARTH_2MM',version:expectedVersion+1} });
                    } else {
                        await writeResult(tx, { sampleId: item.sampleId, workItemId: item.id, actor: user, measurement, now });
                    }
                    await transitionWorkItem(item.id, targetStatus, user, 'Determination recorded in workbench', updateData, tx,
                        { expected: { status: item.status, version: expectedVersion }, conflictCode: 'VERSION_CONFLICT' });
                });
            }

            // Both analytical results and operational evidence replace their working draft.
            ops.push(tx => tx.workItemDraft.deleteMany({ where: { workItemId: item.id } }));

            // Handle operational gate side-effects (non-draft only)
            if (!draft && targetStatus === 'COMPLETED') {
                // Equipment usage log
                if (entry.equipmentId) {
                    ops.push(tx => tx.workItemEquipmentUse.create({
                        data: {
                            id: `use-${item.id}-${Date.now()}`,
                            labId: item.labId || item.assignedLab,
                            workItemId: item.id,
                            sampleId: item.sampleId,
                            equipmentId: entry.equipmentId,
                            usedAt: now,
                            notes: `Used during ${item.analysis} (batch entry)`
                        }
                    }));
                }
            }

            // Audit log
            ops.push(tx => tx.auditLog.create({
                data: {
                    id: crypto.randomUUID(),
                    entity: 'WORKITEM',
                    entityId: item.id,
                    action: draft ? 'WORKBENCH_DRAFT' : 'WORKBENCH_COMPLETE',
                    details: `${user.username} ${draft ? 'drafted' : 'completed'} ${item.analysis} = ${value}` +
                        (validation.overrideReason ? ` [OVERRIDE: ${validation.overrideReason}]` : ''),
                    performedBy: user.username,
                    timestamp: now,
                    sampleId: String(item.sampleId),
                    analysisCode: item.analysis
                }
            }));

            operationBundles.push({ workItemId: entry.workItemId, ops, validation, draft,
                texture: !draft && !textureClassification && ['SAND', 'SILT', 'CLAY'].includes(item.analysis)
                    ? { sampleId: item.sampleId, replicateNo: Number(entry.replicateNo ?? 1), actor: user, workItemId: item.id, now, retainRawInput: true }
                    : null });

            results.push({
                workItemId: entry.workItemId,
                status: draft ? 'drafted' : 'completed',
                validation,
                newVersion: expectedVersion + 1
            });
        }

        // Execute all operations in a transaction, handling version conflicts
        if (operationBundles.length > 0) {
            const commitBundles = bundles => prisma.$transaction(async tx => {
                for (const bundle of bundles) for (const operation of bundle.ops) await operation(tx);
                const derived = new Set();
                for (const bundle of bundles) {
                    if (!bundle.texture) continue;
                    const key = JSON.stringify([bundle.texture.sampleId, bundle.texture.replicateNo]);
                    if (derived.has(key)) continue;
                    derived.add(key);
                    try {await deriveTextureResult(tx, bundle.texture);}
                    catch(error) {
                        if(error.code!=='RESULT_WORKITEM_REQUIRED')throw error;
                        const result=results.find(row=>row.workItemId===bundle.workItemId);
                        if(result)result.derivation={skipped:error.code};
                    }
                }
            });
            try {
                await commitBundles(operationBundles);
            } catch (txError) {
                // ─── Fix 3: Handle version conflict (P2025 = record not found) ───
                if (txError.details?.equipmentBlocked || ['P2025', 'VERSION_CONFLICT', 'WORKITEM_STATE_CHANGED', 'EQUIPMENT_NOT_READY'].includes(txError.code)) {
                    // Determine which items had version conflicts
                    // Re-run individually to identify conflicts
                    const verifiedResults = [];
                    const verifiedErrors = [...errors];

                    for (const bundle of operationBundles) {
                        try {
                            await commitBundles([bundle]);
                            verifiedResults.push({
                                workItemId: bundle.workItemId,
                                status: bundle.draft ? 'drafted' : 'completed',
                                validation: bundle.validation
                            });
                        } catch (itemErr) {
                            if (['P2025', 'VERSION_CONFLICT', 'WORKITEM_STATE_CHANGED'].includes(itemErr.code)) {
                                verifiedErrors.push({
                                    workItemId: bundle.workItemId,
                                    error: 'Version conflict — this item was modified by another user. Refresh the page to get the latest data.',
                                    code: 'VERSION_CONFLICT'
                                });
                            } else {
                                verifiedErrors.push({
                                    workItemId: bundle.workItemId,
                                    error: `Save failed: ${itemErr.message}`, ...(itemErr.code && { code: itemErr.details?.equipmentBlocked ? 'EQUIPMENT_NOT_READY' : itemErr.code })
                                });
                            }
                        }
                    }

                    return res.json({
                        success: verifiedResults.length > 0,
                        draft,
                        saved: verifiedResults.length,
                        errors: verifiedErrors.length > 0 ? verifiedErrors : undefined,
                        results: verifiedResults
                    });
                }
                throw txError;
            }
        }

        // ─── Real-time push: broadcast WORKITEM_CHANGED for drafts AND completions ───
        if (results.length > 0) {
            const affectedSampleIds = [...new Set(
                operationBundles.map(b => {
                    const item = itemMap[b.workItemId];
                    return item?.sampleId;
                }).filter(Boolean)
            )];

            if (affectedSampleIds.length > 0) {
                try {
                    // Build per-item update details for real-time patching
                    const updates = operationBundles.map(b => {
                        const item = itemMap[b.workItemId];
                        const entry = entryMap[b.workItemId];
                        return {
                            workItemId: b.workItemId,
                            sampleId: item?.sampleId,
                            analysis: item?.analysis,
                            status: results.find(row => row.workItemId === b.workItemId)?.status === 'awaiting_verification' ? 'AWAITING_VERIFICATION' :
                                draft ? (item?.status === 'ASSIGNED' ? 'IN_PROGRESS' : item?.status) : 'COMPLETED',
                            result: entry?.value ?? null,
                            isDraft: draft,
                            version: (entry?.version ?? item?.version ?? 0) + 1
                        };
                    });

                    broadcastToLab(user.labId, 'WORKITEM_CHANGED', {
                        sampleIds: affectedSampleIds,
                        updates,
                        updatedBy: user.username,
                        updatedAt: now.toISOString(),
                        action: draft ? 'DRAFT_SAVE' : 'BATCH_COMPLETE',
                        count: results.length
                    });
                } catch (wsErr) {
                    console.error('[WS] Failed to broadcast WORKITEM_CHANGED:', wsErr);
                }
            }
        }

        const receipt = !draft && results.length > 0 ? {
            receiptId: `REC-REC-${Date.now()}-${Math.random().toString(36).substr(2, 4).toUpperCase()}`,
            type: 'RECORD',
            action: 'RECORD_RESULTS',
            count: results.length,
            recordedAt: now.toISOString(),
            recordedBy: user.username,
            items: results
        } : null;

        const totalSaved = results.length;
        const totalErrors = errors.length;

        if (totalSaved === 0 && totalErrors > 0) {
            return res.status(422).json({
                success: false,
                draft,
                saved: 0,
                receipt: null,
                errors,
                results: []
            });
        }

        const isPartial = totalSaved > 0 && totalErrors > 0;
        res.status(200).json({
            success: !isPartial,
            partial: isPartial,
            draft,
            saved: totalSaved,
            receipt,
            errors: totalErrors > 0 ? errors : undefined,
            results
        });
    } catch (error) {
        console.error('[workbench.batchSave] Error:', error);
        if (error.statusCode) return res.status(error.statusCode).json({ code: error.code, error: error.message });
        res.status(500).json({ error: 'Failed to save batch results' });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/workbench/drafts
// Returns dedicated drafts from WorkItemDraft
// ─────────────────────────────────────────────────────────────────────────────
exports.getDrafts = async (req, res) => {
    const user = req.user;

    try {
        const drafts = await draftService.getDrafts(user);

        // Group by analysis for client convenience
        const grouped = {};
        drafts.forEach(d => {
            if (!grouped[d.analysis]) grouped[d.analysis] = [];
            grouped[d.analysis].push({
                workItemId: d.workItemId,
                sampleId: d.sampleId,
                value: d.value,
                values: d.values,
                checks: d.checks,
                records: d.records,
                basis: d.basis,
                replicateNo: d.replicateNo,
                instrumentId: d.instrumentId,
                baseVersion: d.baseVersion,
                draftVersion: d.draftVersion,
                conflictValue: d.conflictValue
            });
        });

        res.json({ drafts: grouped, items: drafts });
    } catch (error) {
        console.error('[workbench.getDrafts] Error:', error);
        res.status(500).json({ error: 'Failed to fetch drafts' });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /api/workbench/drafts/:analysis
// Clears draft values for a specific analysis group without leaving zombie Results
// ─────────────────────────────────────────────────────────────────────────────
exports.clearDrafts = async (req, res) => {
    const { analysis } = req.params;
    const user = req.user;

    try {
        const allUserDrafts = await draftService.getDrafts(user);
        const userDrafts = allUserDrafts.filter(d => (!analysis || analysis === 'all') ? true : d.analysis === analysis);

        if (userDrafts.length === 0) {
            return res.json({ success: true, message: `No authorized drafts found for ${analysis}`, count: 0 });
        }

        await stateRules.inTransaction(prisma, async tx => {
            for (const draft of userDrafts) await draftService.discardDraft(user, draft.workItemId, tx);
            await tx.auditLog.create({
            data: {
                id: crypto.randomUUID(),
                entity: 'WorkItemDraft',
                action: 'DRAFT_DISCARDED',
                performedBy: user.username,
                details: `Cleared ${userDrafts.length} drafts for ${analysis}`,
                entityId: analysis || 'all',
                timestamp: new Date()
            }
            });
        });

        res.json({ success: true, message: `Drafts cleared for ${analysis}`, count: userDrafts.length });
    } catch (error) {
        console.error('[workbench.clearDrafts] Error:', error);
        res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Failed to clear drafts',
            ...(error.code && { code: error.code }) });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /api/workbench/drafts/item/:workItemId
// Discard a single draft determination with receipt
// ─────────────────────────────────────────────────────────────────────────────
exports.discardDraft = async (req, res) => {
    const { workItemId } = req.params;
    const user = req.user;

    try {
        const result = await draftService.discardDraft(user, workItemId);
        res.json(result);
    } catch (err) {
        const status = err.status || err.statusCode || 400;
        res.status(status).json({ error: err.message, ...(err.code && { code: err.code }) });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/workbench/drafts/item/:workItemId/resolve-conflict
// Resolve a concurrency conflict on a draft
// ─────────────────────────────────────────────────────────────────────────────
exports.resolveConflict = async (req, res) => {
    const { workItemId } = req.params;
    const { resolution, reason } = req.body;
    const user = req.user;

    try {
        const result = await draftService.resolveConflict(user, workItemId, { resolution, reason });
        res.json(result);
    } catch (err) {
        const status = err.status || err.statusCode || 400;
        res.status(status).json({ error: err.message });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/workbench/v2/completion/preview
// Preflight check of items to record: separates into included vs excluded with reasons
// ─────────────────────────────────────────────────────────────────────────────
exports.previewCompletion = async (req, res) => {
    const { entries } = req.body;
    const user = req.user;

    if (!entries || !Array.isArray(entries) || entries.length === 0) {
        return res.status(400).json({ error: 'entries array is required and must not be empty' });
    }

    try {
        const workItemIds = entries.map(e => e.workItemId);
        const workItems = await prisma.workItem.findMany({
            where: { id: { in: workItemIds } },
            include: { sample: true }
        });
        await assertWorkbenchItemsScope(user, workItems);
        const itemMap = {};
        workItems.forEach(wi => itemMap[wi.id] = wi);

        const methods = await analysisService.loadAnalyses();
        const methodMap = {};
        methods.forEach(m => methodMap[m.code] = m);

        const included = [];
        const excluded = [];

        for (const entry of entries) {
            const item = itemMap[entry.workItemId];
            if (!item) {
                excluded.push({
                    workItemId: entry.workItemId,
                    reasons: ['Work item not found'],
                    blockers: ['NOT_FOUND']
                });
                continue;
            }

            const scopeGuard = require('../utils/scopeGuard');
            if (!scopeGuard.canAccessEntity(user, item, { entityType: 'WorkItem', labField: 'assignedLab', altLabField: 'labId' })) {
                excluded.push({
                    workItemId: item.id,
                    sampleId: item.sampleId,
                    blockers: ['OUT_OF_SCOPE'],
                    reasons: ['Work is outside your laboratory scope']
                });
                continue;
            }

            if (item.sample && !scopeGuard.canAccessEntity(user, item.sample, { entityType: 'Sample', labField: 'assignedLab', altLabField: 'labId' })) {
                excluded.push({
                    workItemId: item.id,
                    sampleId: item.sampleId,
                    blockers: ['OUT_OF_SCOPE'],
                    reasons: ['Work is outside your laboratory scope']
                });
                continue;
            }

            const labId = item.sample?.assignedLab || item.sample?.labId || item.labId;




            // 1. Readiness check
            const readiness = await readinessService.evaluateExecutionReadiness(prisma, item, user, {


                selectedEquipmentId: entry.equipmentId
            });

            // 2. Validation check
            let validation = { isValid: true, flags: [] };
            let approvalError = null;
            const isSpectralAnalysis = SPECTRAL_ACQUISITION_CODES.includes(item.analysis);
            const isTextureAnalysis = ['TEXTURE', 'SOIL_PSD_TEXTURE', 'SOIL_TEXTURE', 'PSA', 'pSA', 'Particle Size Analysis'].includes(item.analysis) ||
                (entry.values != null && !Object.hasOwn(entry.values,'calculation'));
            if (isSpectralAnalysis) {
                validation = { isValid: false, flags: ['SPECTRAL_SCAN_REQUIRED'] };
            } else if (isTextureAnalysis) {
                const method = methodMap[item.analysis];
                const tolerance = (method?.validation && typeof method.validation.tolerance === 'number') ? method.validation.tolerance : null;
                validation = validationService.validateTextureFractions(entry.values, tolerance, await getNumberFormat(labId));
            } else if (item.category === 'Operational Gates') {
                validation = validationService.validateOperationalTask(entry.checks, operationalChecklists[item.analysis]?.steps.length || 3);
            } else {
                try { validation = await require('../services/workbenchValueValidationService').validateNumericEntry(prisma,item,user,entry); }
                catch (error) { approvalError=error;validation={isValid:false,flags:[]}; }
            }

            // Version check
            let versionMismatch = false;
            if (entry.version !== undefined && entry.version !== item.version) {
                versionMismatch = true;
            }

            const blockers = [...readiness.blockers];
            const reasons = [...readiness.reasons];
            let calculationPreview=null;
            if (readiness.isReady && !isSpectralAnalysis && !isTextureAnalysis && item.category !== 'Operational Gates') {
                const calculation=entry.calculation ?? entry.values?.calculation;
                if(calculation != null || await require('../services/policyService').calcTemplate(labId,
                    {analysisCode:item.analysis,methodologyId:item.methodologyId || null},{db:prisma})) {
                    try {
                        calculationPreview=await require('../services/resultWriteService').previewResultCalculation(prisma,
                            {sampleId:item.sampleId,workItemId:item.id,actor:user,
                                measurement:{param:item.analysis,value:entry.value,calculation,equipmentId:entry.equipmentId,
                                    replicateNo:entry.replicateNo,basis:entry.basis}});
                        if (calculationPreview.curve) validation = await require('../services/workbenchValueValidationService')
                            .validateNumericEntry(prisma,item,user,entry,{calibrationCurve:calculationPreview.curve});
                        if(calculationPreview.calculation?.intermediate.aboveRange)
                            validation.flags=[...new Set([...validation.flags,'ABOVE_RANGE'])];
                    } catch(error) {
                        if(!error.statusCode)throw error;
                        blockers.push(error.code);reasons.push(error.message);
                    }
                }
            }
            if (approvalError) { blockers.push(approvalError.code);reasons.push(approvalError.message); }
            if (validation.nonOverridable) { blockers.push('CENSOR_LIMIT_BELOW_LOQ');reasons.push('A censoring limit must not be below the method LOQ.'); }

            if (isSpectralAnalysis) {
                blockers.push('SPECTRAL_SCAN_REQUIRED');
                reasons.push('Spectral acquisition tasks cannot be completed with scalar values. Use spectrum intake or library link.');
            }

            if (versionMismatch) {
                blockers.push('VERSION_CONFLICT');
                reasons.push('Item was updated on server. Refresh before recording.');
            }

            if (!validation.isValid) {
                if (validation.flags?.includes('INVALID_FORMAT')) {
                    blockers.push('INVALID_FORMAT');
                    reasons.push('Value format is invalid');
                }
                if (validation.flags?.includes('BELOW_MIN') || validation.flags?.includes('ABOVE_MAX')) {
                    if (!entry.overrideReason && !entry.overrideRequestId) {
                        blockers.push('OUT_OF_RANGE');
                        reasons.push(`Value out of range (${validation.flags.join(', ')}). Override reason required.`);
                    }
                }
                if (validation.flags?.includes('INCOMPLETE_FRACTIONS')) {
                    blockers.push('INCOMPLETE_FRACTIONS');
                    reasons.push(validation.error || 'All three fractions (Sand, Silt, Clay) are required');
                }
                if (validation.flags?.includes('TEXTURE_CLOSURE_FAILED')) {
                    if (!entry.overrideReason) {
                        blockers.push('TEXTURE_CLOSURE_FAILED');
                        reasons.push(validation.error || 'Texture closure failed');
                    }
                }
                if (validation.flags?.includes('SOP_STEPS_INCOMPLETE')) {
                    blockers.push('SOP_STEPS_INCOMPLETE');
                    reasons.push('All SOP checklist steps must be verified');
                }
                if (validation.flags?.includes('VALUE_REQUIRED')) {
                    blockers.push('VALUE_REQUIRED');
                    reasons.push('Result value is required');
                }
            }

            // Display metadata only. The issued-code read never allocates or
            // repairs a code, and is reached only after both scope checks.
            const sampleDisplayId = item.sample ? await require('../services/workbenchWorksheetService').displayCode(item.sample, prisma) : null;
            const displayAnalysis = await prisma.analysis.findUnique({ where: { code: item.analysis }, select: { units: true, unitCode: true } });
            const reportingUnit = entry.unit && [displayAnalysis?.units, displayAnalysis?.unitCode].includes(entry.unit)
                ? entry.unit : displayAnalysis?.units || displayAnalysis?.unitCode || null;
            const displayMetadata = { labSampleCode: sampleDisplayId, rackPosition: item.rackPosition ?? null,
                displayUnit: isTextureAnalysis ? '%' : calculationPreview?.calculationEvidence?.outputUnit ?? reportingUnit };
            const originalId = item.sample?.originalId || null;

            if (blockers.length > 0) {
                excluded.push({
                    workItemId: item.id,
                    sampleId: item.sampleId,
                    sampleDisplayId,
                    ...displayMetadata,
                    labId: item.sample?.labId || item.labId,
                    originalId,
                    analysis: item.analysis,
                    value: entry.value,
                    values: entry.values,
                    checks: entry.checks,
                    blockers,
                    reasons,
                    warnings: readiness.warnings
                });
            } else {
                included.push({
                    workItemId: item.id,
                    sampleId: item.sampleId,
                    sampleDisplayId,
                    ...displayMetadata,
                    labId: item.sample?.labId || item.labId,
                    originalId,
                    analysis: item.analysis,
                    value: entry.value,
                    values: entry.values,
                    ...(entry.calculation != null && {calculation:entry.calculation}),
                    ...(calculationPreview?.calculationEvidence && {calculationEvidence:calculationPreview.calculationEvidence}),
                    checks: entry.checks,
                    basis: entry.basis || 'AIR_DRY',
                    replicateNo: entry.replicateNo || 1,
                    ...(entry.overrideRequestId && {overrideRequestId:entry.overrideRequestId}),
                    ...(Object.hasOwn(entry,'unit') && {unit:entry.unit}),
                    equipmentId: (await require('../services/resultWriteService').resolveResultRunContext(prisma, item, { equipmentId: entry.equipmentId })).equipmentId,
                    version: item.version,
                    validation,
                    warnings: readiness.warnings
                });
            }
        }

        res.json({
            eligibleCount: included.length,
            blockedCount: excluded.length,
            included,
            excluded
        });
    } catch (err) {
        console.error('[workbench.previewCompletion] Error:', err);
        if (err.statusCode) return res.status(err.statusCode).json({ code: err.code, error: err.message });
        res.status(500).json({ error: 'Failed to generate completion preview' });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/workbench/v2/completion/commit
// Atomically records valid determinations and completes work items with receipt
// ─────────────────────────────────────────────────────────────────────────────
exports.commitCompletion = async (req, res) => {
    req.body.draft = false;
    return exports.batchSave(req, res);
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/workbench/v2/submissions/preview
// Previews completed items ready to be bundled into sample submissions for review
// ─────────────────────────────────────────────────────────────────────────────
exports.previewSubmissions = async (req, res) => {
    const { sampleIds, workItemIds } = req.body;
    const user = req.user;

    try {
        const whereClause = {
            sample: { is: require('../utils/scopeGuard').buildScopedWhere(user) },
            status: 'COMPLETED',
            submissionId: null,
            analysis: { notIn: ['DRYING', 'PREPARATION', 'ARCHIVING', 'ARCH', 'Archive', 'DISPOSAL', 'DISP', 'Dispose'] }
        };
        if (user.role === 'LAB_TECHNICIAN') {
            whereClause.assignedTo = user.username;
        }
        if (sampleIds && Array.isArray(sampleIds) && sampleIds.length > 0) {
            whereClause.sampleId = { in: sampleIds };
        }
        if (workItemIds && Array.isArray(workItemIds) && workItemIds.length > 0) {
            whereClause.id = { in: workItemIds };
        }

        const completedItems = await prisma.workItem.findMany({
            where: whereClause,
            include: {
                sample: {
                    select: {
                        id: true,
                        originalId: true,
                        labId: true,
                        assignedLab: true,
                        projectCode: true,
                        status: true
                    }
                }
            }
        });

        // Filter items: exclude bare legacy "Done" or missing scientific evidence
        const validCompletedItems = [];
        const excludedItems = [];

        for (const item of completedItems) {
            const rawRes = item.result;
            const hasValidValue = rawRes !== null && rawRes !== undefined && String(rawRes).trim() !== '' && String(rawRes).trim() !== 'Done';
            let hasScan = false;
            const isSpectral = ['NIR', 'MIR', 'SPECTRAL', 'VIS-NIR', 'VISNIR', 'SCAN'].some(k => (item.analysis || '').toUpperCase().includes(k));
            if (isSpectral) {
                const scan = await prisma.spectralData.findFirst({
                    where: {
                        OR: [
                            { workItemId: item.id },
                            { sampleId: String(item.sampleId), modality: item.analysis }
                        ]
                    }
                });
                if (scan) hasScan = true;
            }

            if (hasValidValue || hasScan) {
                validCompletedItems.push(item);
            } else {
                excludedItems.push({
                    workItemId: item.id,
                    sampleId: item.sampleId,
                    analysis: item.analysis,
                    reason: 'Missing valid scientific measurement or scan (bare Done or unrecorded)'
                });
            }
        }

        // Group by sample
        const sampleGroupMap = {};
        for (const item of validCompletedItems) {
            const sId = item.sampleId;
            if (!sampleGroupMap[sId]) {
                sampleGroupMap[sId] = {
                    sampleId: sId,
                    sample: item.sample,
                    completedItems: []
                };
            }
            sampleGroupMap[sId].completedItems.push({
                workItemId: item.id,
                analysis: item.analysis,
                result: item.result,
                completedAt: item.completedAt
            });
        }

        const targetSampleIds = Object.keys(sampleGroupMap);
        const eligibleSamples = [];
        for (const sId of targetSampleIds) {
            const group = sampleGroupMap[sId];
            const completedCount = group.completedItems.length;
            const derived = await deriveSubmissionLifecycle(prisma, sId, {
                previewSelection: group.completedItems.map(item => item.workItemId)
            });

            eligibleSamples.push({
                sampleId: sId,
                originalId: group.sample?.originalId || null,
                projectCode: group.sample?.projectCode || null,
                submissionType: derived.type,
                completedCount,
                totalCount: derived.counted,
                items: group.completedItems
            });
        }

        res.json({
            eligibleSamples,
            totalEligibleSamples: eligibleSamples.length,
            totalCompletedItems: validCompletedItems.length,
            excludedItems: excludedItems.length > 0 ? excludedItems : undefined
        });
    } catch (err) {
        console.error('[workbench.previewSubmissions] Error:', err);
        res.status(500).json({ error: 'Failed to preview submissions' });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/workbench/v2/submissions/commit
// Creates sample-scoped Submission records and transitions items to SUBMITTED
// ─────────────────────────────────────────────────────────────────────────────
exports.commitSubmissions = async (req, res) => {
    const { sampleIds, workItemIds, note } = req.body;
    const user = req.user;
    console.log(`[commitSubmissions] Invoked by ${user?.username} with ${sampleIds?.length || 0} samples:`, sampleIds?.slice(0, 5));

    if (!sampleIds || !Array.isArray(sampleIds) || sampleIds.length === 0) {
        return res.status(400).json({ error: 'sampleIds array is required and must not be empty' });
    }

    try {
        const now = new Date();
        const createdSubmissions = [];
        const scopeGuard = require('../utils/scopeGuard');

        // S19: Verify lab scope for all requested samples upfront
        for (const sampleId of sampleIds) {
            const sample = await prisma.sample.findUnique({ where: { id: sampleId } });
            if (!sample) continue;
            if (!scopeGuard.canAccessEntity(user, sample, { labField: 'labId', altLabField: 'assignedLab' })) {
                return res.status(403).json({ error: 'Access denied: Sample is outside your lab scope.' });
            }
        }

        await stateRules.inTransaction(prisma, async tx => {
        for (const sampleId of sampleIds) {
            const itemWhere = {
                sampleId,
                status: 'COMPLETED',
                submissionId: null,
                analysis: { notIn: ['DRYING', 'PREPARATION', 'ARCHIVING', 'ARCH', 'Archive', 'DISPOSAL', 'DISP', 'Dispose'] },
                ...(user.role === 'LAB_TECHNICIAN' ? { assignedTo: user.username } : {})
            };
            if (workItemIds && Array.isArray(workItemIds) && workItemIds.length > 0) {
                itemWhere.id = { in: workItemIds };
            }

            const rawItems = await tx.workItem.findMany({
                where: itemWhere,
                include: { sample: true }
            });

            // Ensure items have valid scientific evidence (exclude bare "Done")
            const items = rawItems.filter(i => {
                const resVal = i.result;
                return resVal !== null && resVal !== undefined && String(resVal).trim() !== '' && String(resVal).trim() !== 'Done';
            });

            if (items.length === 0) continue;

            const sample = items[0].sample;
            stateRules.assertScope(user, sample);
            const resultEvidence = require('../services/resultEvidenceService');
            resultEvidence.assertAmendable(sample);
            await resultEvidence.assertNoPreparationRevert(tx, sample.id);
            await require('../services/sampleStateService').advanceCompletedGates(sample, user, tx);
            const itemIds = items.map(i => i.id);
            const subId = `SUB-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;

            // Atomic transaction for submission, work items, sample status, and audit
                await tx.submission.create({
                    data: {
                        id: subId,
                        sampleId,
                        labId: sample.assignedLab || user.labId,
                        assignedLab: sample.assignedLab,
                        type: 'PARTIAL',
                        status: 'PENDING_REVIEW',
                        note: note || null,
                        submittedBy: user.username,
                        submittedAt: now,
                        workItemIds: JSON.stringify(itemIds),
                        workItemCount: itemIds.length
                    }
                });
                for (const item of items) {
                    await transitionWorkItem(item.id, 'SUBMITTED', user, 'Workbench submission', {
                        submissionId: subId,
                        submittedAt: now,
                        history: JSON.stringify([...stateRules.requireHistory(item.history), { status: 'SUBMITTED', action: 'SUBMITTED',
                            submissionId: subId, timestamp: now.toISOString(), changedBy: user.username }])
                    }, tx, { expected: { status: item.status, version: item.version }, audit: { action: 'WORKITEM_SUBMITTED' } });
                    await require('../services/workAttemptEventService').submitRecordedAttempt(tx,item,user);
                }
                const derived = await deriveSubmissionLifecycle(tx, sampleId);
                await tx.submission.update({ where: { id: subId }, data: { type: derived.type } });
                await transitionSample(sampleId, derived.sampleStatus, user, 'Workbench submission', {
                    lastSubmissionId: subId, lastSubmissionType: derived.type, lastSubmissionAt: now
                }, tx);
                await tx.auditLog.create({
                    data: {
                        id: crypto.randomUUID(),
                        entity: 'Submission',
                        entityId: subId,
                        sampleId,
                        action: 'WORKBENCH_SUBMIT',
                        performedBy: user.username,
                        details: `Submitted ${itemIds.length} item(s) for sample ${sampleId} (${derived.type})`,
                        after: JSON.stringify({ derivedType: derived.type, sampleStatus: derived.sampleStatus }),
                        timestamp: now
                    }
                });

            createdSubmissions.push({
                submissionId: subId,
                sampleId,
                type: derived.type,
                itemCount: itemIds.length
            });
        }
        if (createdSubmissions.length === 0) throw new stateRules.TransitionError(
            'Select completed work items before submitting.', 400, 'EMPTY_SUBMISSION_SELECTION');
        });

        // Broadcast to lab
        if (createdSubmissions.length > 0) {
            try {
                broadcastToLab(user.labId, 'SUBMISSION_CREATED', {
                    sampleIds,
                    submissions: createdSubmissions,
                    submittedBy: user.username,
                    submittedAt: now.toISOString()
                });
            } catch (wsErr) {
                console.error('[WS] Failed to broadcast SUBMISSION_CREATED:', wsErr);
            }
        }

        res.json({
            success: true,
            receipt: {
                receiptId: `REC-SUB-${Date.now()}-${Math.random().toString(36).substr(2, 4).toUpperCase()}`,
                type: 'SUBMISSION',
                action: 'SUBMIT_FOR_REVIEW',
                submittedAt: now.toISOString(),
                submittedBy: user.username,
                sampleCount: createdSubmissions.length,
                submissions: createdSubmissions
            }
        });
    } catch (err) {
        console.error('[workbench.commitSubmissions] Error:', err);
        const mapped = stateRules.mapStateError(err);
        res.status(mapped.statusCode || 500).json({ error: mapped.statusCode ? mapped.message : 'Failed to commit submissions',
            ...(mapped.code && { code: mapped.code }), ...(mapped.details && { details: mapped.details }) });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/workbench/v2/receipts
// Returns durable activity receipts for the current user
// ─────────────────────────────────────────────────────────────────────────────
exports.getReceipts = async (req, res) => {
    const user = req.user;

    try {
        const logs = await prisma.auditLog.findMany({
            where: {
                performedBy: user.username,
                action: { in: ['WORKBENCH_COMPLETE', 'WORKBENCH_SUBMIT', 'DRAFT_DISCARDED', 'DRAFT_CONFLICT_RESOLVED', 'SPECTRAL_IMPORT'] }
            },
            orderBy: { timestamp: 'desc' },
            take: 50
        });

        const receipts = logs.map(l => ({
            id: l.id,
            action: l.action,
            entity: l.entity,
            entityId: l.entityId,
            sampleId: l.sampleId,
            details: l.details,
            timestamp: l.timestamp
        }));

        res.json({ receipts });
    } catch (err) {
        console.error('[workbench.getReceipts] Error:', err);
        res.status(500).json({ error: 'Failed to fetch receipts' });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/workbench/operations/confirm
// Confirms an operational gate task (DRYING / PREPARATION) via checklist
// ─────────────────────────────────────────────────────────────────────────────
exports.confirmOperation = async (req, res) => {
    const { workItemId, checklist, observations, records, idempotencyKey, runId, verificationRequired, version } = req.body;
    const user = req.user;

    try {
        const OperationalConfirmationService = require('../services/operationalConfirmationService');
        const outcome = await OperationalConfirmationService.confirmOperation({
            actor: user,
            workItemId,
            checklist,
            observations,
            records,
            idempotencyKey,
            runId,
            verificationRequired,
            // #205 A21: the client's work item version is the confirmation CAS.
            ...(Number.isInteger(version) && { expected: { version } })
        });

        res.json(outcome);
    } catch (err) {
        console.error('[workbench.confirmOperation] Error:', err);
        res.status(err.status || err.statusCode || 500).json({
            error: err.message || 'Failed to confirm operational procedure',
            code: err.code || 'OPERATION_CONFIRM_FAILED',
            ...(err.details && Object.keys(err.details).length && { details: err.details })
        });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/workbench/operations/verify
// Manager verifies an operational gate task (when verification was required)
// ─────────────────────────────────────────────────────────────────────────────
exports.verifyOperation = async (req, res) => {
    const { workItemId, decision, note, idempotencyKey } = req.body;
    const user = req.user;

    try {
        const OperationalConfirmationService = require('../services/operationalConfirmationService');
        const outcome = await OperationalConfirmationService.verifyOperation({
            actor: user,
            workItemId,
            decision,
            note,
            idempotencyKey
        });

        res.json(outcome);
    } catch (err) {
        console.error('[workbench.verifyOperation] Error:', err);
        res.status(err.status || err.statusCode || 500).json({
            error: err.message || 'Failed to verify operational procedure',
            code: err.code || 'OPERATION_VERIFY_FAILED'
        });
    }
};

module.exports = exports;
