const { writeSpectralPrediction } = require('../../services/resultWriteService');
const { createExecutionResultFixture } = require('../helpers/workAttemptFixtures');
const { createSampleFixture, createWorkItemFixture, createWorkItemsFixture } = require('../helpers/workflowFixtures');
const prisma = require('../../prisma');
const { transitionWorkItem } = require('../../services/workItemStateService');
const resultsController = require('../../controllers/resultsController');
const { assembleReport } = require('../../services/reportAssembly');

describe('WP-31: Result Provenance Tracking', () => {
    let testSampleId;
    let createdResultIds = [];
    let repeatReviewer;
    let reviewerToken;
    const analyst = { username: 'test_analyst', role: 'LAB_TECHNICIAN', labId: 'LAB-DEFAULT' };
    async function reviewFixture(analyses) {
        for (const analysis of analyses) {
            const item=await prisma.workItem.findUnique({where:{id:`entry-${testSampleId}-${analysis}`}});
            if(item.status==='ACCEPTED')continue;
            // #525: the analyst completes and submits; the reviewer is another person.
            await transitionWorkItem(item.id,'COMPLETED',analyst,'Reviewed provenance fixture');
            await require('../../services/submissionStateService').createSubmissionForItems({db:prisma,actor:analyst,
                sampleId:testSampleId,type:'PARTIAL',workItemIds:[item.id]});
            const current=await prisma.result.findFirst({where:{sampleId:testSampleId,param:analysis,isCurrent:true}});
            const reviewed=await require('supertest')(require('../../app')).post('/api/work/'+item.id+'/review')
                .set('Authorization','Bearer '+reviewerToken).send({decision:'ACCEPT',
                    reportedValueSelection:{mode:'ATTEMPT',attemptIds:[current.attemptId]}});
            if(reviewed.status!==200)throw Error('Provenance review refused: '+JSON.stringify(reviewed.body));
            expect(reviewed.status).toBe(200);
        }
    }

    beforeAll(async () => {
        testSampleId = `SMP-PROV-${Date.now()}`;
        await prisma.user.upsert({ where: { username: analyst.username }, update: {}, create: {
            id: analyst.username, username: analyst.username, role: analyst.role, labId: analyst.labId,
            email: `${analyst.username}@example.test`, password: 'isolated-fixture'
        } });
        const reviewer=await prisma.user.create({data:{id:`provenance-reviewer-${Date.now()}`,username:`provenance-reviewer-${Date.now()}`,
            role:'LAB_MANAGER',labId:analyst.labId,email:`provenance-reviewer-${Date.now()}@example.test`,password:'isolated-fixture'}});
        repeatReviewer={id:reviewer.id,username:reviewer.username,role:reviewer.role,labId:reviewer.labId};
        reviewerToken=require('../setup').generateToken(repeatReviewer);
        await require('../setup').ensureTestLab(analyst.labId,'TEST');
        await require('../helpers/qcPolicyFixture').setFixtureQcRequirement(prisma,repeatReviewer,analyst.labId);
        for (const [code, name, units] of [['EC', 'Electrical conductivity', 'dS/m'], ['CLAY_PRED', 'Predicted clay fraction', '%'], ['SOC', 'Soil organic carbon', 'g/kg'], ['TOTAL_N', 'Total nitrogen', 'g/kg']]) {
            await prisma.analysis.upsert({ where: { code }, create: { code, name, units, status: 'active', validation: '{}' },
                update: { name, units, labId: null, validation: '{}' } });
        }
        await createSampleFixture(prisma, {
            data: {
                id: testSampleId,
                originalId: `ORIG-${testSampleId}`,
                status: 'PROCESSING',
                dryingStatus: 'DONE',
                preparationStatus: 'DONE',
                labId: 'LAB-DEFAULT',
                assignedLab: 'LAB-DEFAULT',
                requiredAnalyses: JSON.stringify(['EC', 'CLAY_PRED', 'SOC', 'TOTAL_N'])
            }
        });
        await createWorkItemsFixture(prisma, { data: ['EC', 'CLAY_PRED', 'SOC', 'TOTAL_N'].map(analysis => ({
            id: `entry-${testSampleId}-${analysis}`, sampleId: testSampleId, analysis,
            assignedLab: analyst.labId, assignedTo: analyst.username, status: 'IN_PROGRESS'
        })) });
        // #209: usable order context is declared only in this NEW owned fixture assembly.
        require('../../services/workflowStateRules').assertFixtureContext();
        await prisma.sampleOrderRevision.create({ data: { id: require('node:crypto').randomUUID(), sampleId: testSampleId,
            version: 1, status: 'ACTIVE', reason: 'Owned numerical execution order context', requestedBy: 'system:fixture',
            lines: { create: ['EC', 'CLAY_PRED', 'SOC', 'TOTAL_N'].map(analysis => ({ id: require('node:crypto').randomUUID(), analysis,
                workItemId: null, status: 'ACTIVE', isRequired: true })) } } });
        await require('../../services/qcRuleService').change(repeatReviewer,{labId:analyst.labId,analysisCode:'TOTAL_N',
            methodologyId:null,expectedVersion:0,reason:'Owned replicate provenance selection fixture',
            criteria:{blankPerBatch:0,lrmPerBatch:0,duplicateEvery:0,crmEveryNBatches:0,ccvEvery:0,repeatabilityLimit:0.1}},{db:prisma});
    });

    // Pin6059445324: immutable execution parents remain until owned database teardown.

    test('1. Direct prisma create defaults Result.provenance to MEASURED', async () => {
        await createWorkItemFixture(prisma, { data: { id: `entry-${testSampleId}-PH`, sampleId: testSampleId,
            analysis: 'PH', status: 'IN_PROGRESS', assignedLab: analyst.labId, assignedTo: analyst.username } });
        // #209: append only the newly assembled owner's line; retain every prior line.
        require('../../services/workflowStateRules').assertFixtureContext();
        const declaredOrder = await prisma.sampleOrderRevision.findFirst({ where: { sampleId: testSampleId, status: 'ACTIVE' } });
        await prisma.orderLine.create({ data: { id: require('node:crypto').randomUUID(), revisionId: declaredOrder.id,
            analysis: 'PH', workItemId: null, status: 'ACTIVE', isRequired: true } });
        const r = await createExecutionResultFixture(prisma, {
            data: {
                id: `RES-DEF-${Date.now()}`,
                sampleId: testSampleId,
                param: 'PH',
                value: '6.80',
                numericValue: 6.80,
                unit: 'pH_units'
            }
        });
        createdResultIds.push(r.id);

        const fetched = await prisma.result.findUnique({ where: { id: r.id } });
        expect(fetched.provenance).toBe('MEASURED');
    });

    test('2. typed results ignore claimed provenance and internal predictions retain PREDICTED', async () => {
        const req = {
            params: { sampleId: testSampleId },
            body: {
                measurements: [
                    { param: 'EC', value: '1.25', unit: 'dS/m', validation: { valid: true } },
                    { param: 'CLAY_PRED', value: '28.5', unit: '%', provenance: 'PREDICTED', validation: { valid: true } }
                ]
            },
            user: analyst
        };
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };

        await resultsController.saveResults(req, res);
        expect(res.json).toHaveBeenCalled();

        const ecRes = await prisma.result.findFirst({ where: { sampleId: testSampleId, param: 'EC', isCurrent: true } });
        expect(ecRes).not.toBeNull();
        expect(ecRes.provenance).toBe('MEASURED');
        createdResultIds.push(ecRes.id);

        const typedClay = await prisma.result.findFirst({ where: { sampleId: testSampleId, param: 'CLAY_PRED', isCurrent: true } });
        expect(typedClay.provenance).toBe('MEASURED');
        // Pin6069938801: a second execution uses the actual reasoned command.
        await require('../../services/workRepeatService').requestRepeat(prisma,`entry-${testSampleId}-CLAY_PRED`,repeatReviewer,
            {reason:'CONFIRMATION',note:'Independent spectral confirmation of the typed measurement'});
        await prisma.$transaction(tx => writeSpectralPrediction(tx, { sampleId: testSampleId, actor: analyst,
            measurement: { param: 'CLAY_PRED', value: '28.5', unit: '%' } }));
        const clayRes = await prisma.result.findFirst({ where: { sampleId: testSampleId, param: 'CLAY_PRED', isCurrent: true } });
        expect(clayRes).not.toBeNull();
        expect(clayRes.provenance).toBe('PREDICTED');
        createdResultIds.push(clayRes.id);
    });

    test('3. assembleReport includes provenance for each result item', async () => {
        await reviewFixture(['EC', 'CLAY_PRED', 'PH']);
        const owner=await createWorkItemFixture(prisma,{data:{id:`entry-${testSampleId}-TEXTURE`,sampleId:testSampleId,
            analysis:'TEXTURE',status:'IN_PROGRESS',assignedLab:analyst.labId,assignedTo:analyst.username}});
        // #209: append only the newly assembled owner's line; retain every prior line.
        require('../../services/workflowStateRules').assertFixtureContext();
        const declaredOrder = await prisma.sampleOrderRevision.findFirst({ where: { sampleId: testSampleId, status: 'ACTIVE' } });
        await prisma.orderLine.create({ data: { id: require('node:crypto').randomUUID(), revisionId: declaredOrder.id,
            analysis: 'TEXTURE', workItemId: null, status: 'ACTIVE', isRequired: true } });
        // A categorical report outcome retains its actual complete composite execution.
        const derivedRes=await require('../../services/workflowStateRules').inTransaction(prisma,tx=>
            require('../../services/resultWriteService').writeTextureDetermination(tx,{sampleId:testSampleId,workItemId:owner.id,
                actor:analyst,measurement:{param:'TEXTURE'},fractions:{sand:35,silt:35,clay:30}}));
        await reviewFixture(['TEXTURE']);
        createdResultIds.push(derivedRes.id);

        const { content } = await assembleReport(testSampleId, { username: 'admin' });
        expect(content).toBeDefined();
        expect(content.resultGroups).toBeDefined();

        const allItems = content.resultGroups.flatMap(g => g.items || []);
        const ecItem = allItems.find(i => i.param === 'EC');
        const clayItem = allItems.find(i => i.param === 'CLAY_PRED');
        const texItem = allItems.find(i => i.param === 'TEXTURE');

        expect(ecItem?.provenance).toBe('MEASURED');
        expect(clayItem?.provenance).toBe('PREDICTED');
        expect(texItem?.provenance).toBe('DERIVED');
    });

    test('4. WP-40: saveResults accepts chosen basis and stores censoring correctly', async () => {
        const req = {
            params: { sampleId: testSampleId },
            body: {
                measurements: [
                    { param: 'SOC', value: '<0.01', unit: 'g/kg', basis: 'OVEN_DRY', validation: { valid: true } }
                ]
            },
            user: analyst
        };
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };

        await resultsController.saveResults(req, res);
        expect(res.json).toHaveBeenCalled();

        const socRes = await prisma.result.findFirst({ where: { sampleId: testSampleId, param: 'SOC', isCurrent: true } });
        expect(socRes).not.toBeNull();
        expect(socRes.basis).toBe('OVEN_DRY');
        expect(socRes.censoring).toBe('BELOW_LOQ');
        createdResultIds.push(socRes.id);
    });

    test('5. WP-40: saveResults supports multiple replicates without overwriting previous determination', async () => {
        await require('../../services/policyService').change(repeatReviewer, analyst.labId, {
            reason: 'Explicit two-reading policy for the retained provenance contract',
            changes: [{ key: 'results.replicatesRequired', value: 2, analysisCode: 'TOTAL_N' }]
        }, { db: prisma });
        const reqR1 = {
            params: { sampleId: testSampleId },
            body: {
                measurements: [
                    { param: 'TOTAL_N', value: '1.20', unit: 'g/kg', replicateNo: 1, validation: { valid: true } }
                ]
            },
            user: analyst
        };
        const reqR2 = {
            params: { sampleId: testSampleId },
            body: {
                measurements: [
                    { param: 'TOTAL_N', value: '1.24', unit: 'g/kg', replicateNo: 2, validation: { valid: true } }
                ]
            },
            user: analyst
        };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

        await resultsController.saveResults(reqR1, res);
        await resultsController.saveResults(reqR2, res);

        const activeResults = await prisma.result.findMany({
            where: { sampleId: testSampleId, param: 'TOTAL_N', isCurrent: true },
            orderBy: { replicateNo: 'asc' }
        });

        expect(activeResults.length).toBe(2);
        expect(activeResults[0].replicateNo).toBe(1);
        expect(activeResults[0].value).toBe('1.20');
        expect(activeResults[1].replicateNo).toBe(2);
        expect(activeResults[1].value).toBe('1.24');
        activeResults.forEach(r => createdResultIds.push(r.id));
    });

    test('6. WP-40: assembleReport embeds basis, replicateNo, and censoring on result items', async () => {
        await reviewFixture(['SOC', 'TOTAL_N']);
        const { content } = await assembleReport(testSampleId, { username: 'admin' });
        const allItems = content.resultGroups.flatMap(g => g.items || []);
        
        const socItem = allItems.find(i => i.param === 'SOC');
        expect(socItem).toBeDefined();
        expect(socItem.basis).toBe('OVEN_DRY');
        expect(socItem.censoring).toBe('BELOW_LOQ');

        const nItems = allItems.filter(i => i.param === 'TOTAL_N');
        expect(nItems.length).toBeGreaterThanOrEqual(1);
    });
});
