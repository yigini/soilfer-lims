const { registerRootClient } = require('../../utils/prismaClientIdentity');
const {qcGateFixture}=require('../helpers/qcGateFixture');
const rules=require('../../services/workflowStateRules');
const {appendReportedSelection}=require('../../services/reportedValueSelectionService');
const {readSampleReportedValues}=require('../../services/reportedValueReadService');
const {assembleReport}=require('../../services/reportAssembly');
const {canPublish}=require('../../services/workEligibility');
const {formatReportedValue}=require('../../../shared/reportedValueFormat');
const owned=[];
afterEach(async()=>{for(const f of owned.splice(0))await f.close();});
async function fixture({count=1,sharedSample=false}={}) {
    const f=await qcGateFixture({count,sharedSample,status:'ACCEPTED',criteria:{blankPerBatch:0,lrmPerBatch:0,duplicateEvery:0,crmEveryNBatches:0,ccvEvery:0}});
    owned.push(f);f.row=await f.result(f.items[0]);
    await f.db.sample.update({where:{id:f.items[0].sampleId},data:{latitude:1,longitude:2}});
    f.choose=choice=>rules.inTransaction(f.db,tx=>appendReportedSelection(tx,f.items[0],f.actor,choice));
    return f;
}
async function invoke(f,controller,action,{query={},body={},params={}}={}) {
    let response; const previousSource=process.env.SOURCE_SYSTEM_ID;
    process.env.SOURCE_SYSTEM_ID='owned-audit-192-source';
    try { await jest.isolateModulesAsync(async()=>{
        jest.doMock('../../prisma',()=>f.db);
        const res={headersSent:false,getHeader:()=>null,setHeader:()=>{},status(status){this.statusCode=status;return this;},
            json(value){response={status:this.statusCode || 200,body:value};return this;}};
        await require('../../controllers/'+controller)[action]({query,body,params,user:f.actor,
            sisAuth:{...f.actor,type:'USER',countries:['*'],projects:['*']}},res);
    }); } finally {jest.dontMock('../../prisma'); if(previousSource===undefined)delete process.env.SOURCE_SYSTEM_ID;else process.env.SOURCE_SYSTEM_ID=previousSource;}
    return response;
}
test('assembly reads the saved selection once, keeps full precision, source ids and methodology precision',async()=>{
    const f=await fixture(), saved=await f.choose(), before=await f.snapshot();
    const report=await assembleReport(f.items[0].sampleId,{...f.actor,language:'en'},{db:f.db});
    expect(report.content.resultGroups.flatMap(group=>group.items)).toHaveLength(1);
    expect(report.content.resultGroups[0].items[0]).toMatchObject({value:saved[0].valueText,reportedValueSelectionId:saved[0].id,
        sourceResultIds:[f.row.id],decimalPlaces:f.method.decimalPlaces});
    expect(report.content.evidence.reportedValueSelections[0]).toMatchObject({selectionGroupId:saved[0].selectionGroupId});
    expect(await f.snapshot()).toEqual(before);
});
test.each(['en','es','es-419','fr','pt'])('not-reportable assembly displays its localized recorded reason (%s) and supplies publication proof',async locale=>{
    const f=await fixture();await f.choose({mode:'NOT_REPORTABLE',reason:'Reference worksheet incomplete'});
    // #478: the report language is the client's, then the laboratory's, not the person's who issues it.
    await f.db.lab.update({where:{id:f.labId},data:{branding:JSON.stringify({defaultLanguage:locale})}});
    const sample=await f.db.sample.findUnique({where:{id:f.items[0].sampleId},include:{workItems:true,results:true}});
    const proof=await readSampleReportedValues(f.db,sample), before=await f.snapshot();
    const originalQc=await require('../../services/qcGateService').resolveForSample(sample,[],f.db);
    const options={...originalQc,qcModes:Object.fromEntries(Object.entries(originalQc.qcGates).map(([id,gate])=>[id,gate.mode])),
        reportedSelectionProof:proof};
    expect(canPublish({...sample,status:'APPROVED'},null,f.actor,options)).toMatchObject({allowed:true});
    const report=await assembleReport(sample.id,{...f.actor,language:locale},{db:f.db,reportedSelectionProof:proof});
    expect(report.content.resultGroups[0].items[0]).toMatchObject({reportedMode:'NOT_REPORTABLE',
        value:require('../../locales/'+locale+'.json').reportedValue.notReportable+': Reference worksheet incomplete',unit:''});
    expect(await f.snapshot()).toEqual(before);
});
test('accepted measured work with no selection refuses assembly instead of reading a raw result',async()=>{
    const f=await fixture(), before=await f.snapshot();
    await expect(assembleReport(f.items[0].sampleId,f.actor,{db:f.db})).rejects.toMatchObject({code:'REPORTED_VALUE_SELECTION_REQUIRED'});
    expect(await f.snapshot()).toEqual(before);
});
test('no draft PDF is built for a sample with a missing selection, with zero writes',async()=>{
    const f=await fixture(),before=await f.snapshot();
    const response=await invoke(f,'reportController','getSampleReportPdf',{params:{sampleId:f.items[0].sampleId}});
    // Wave 1 #2: no draft certificate is built any more; an unpublished sample has no PDF at all.
    expect(response).toMatchObject({status:404,body:{code:'NO_PUBLISHED_REPORT'}});
    expect(await f.snapshot()).toEqual(before);
});
test.each([false,true])('bulk views disclose only a missing test and retain good selections (shared sample: %s)',async sharedSample=>{
    const f=await fixture({count:2,sharedSample});await f.choose();await f.result(f.items[1]);
    await f.db.sample.update({where:{id:f.items[1].sampleId},data:{latitude:1,longitude:2}});
    const goodSample=await f.db.sample.findUnique({where:{id:f.items[0].sampleId}}),badSample=await f.db.sample.findUnique({where:{id:f.items[1].sampleId}});
    const error={sampleId:f.items[1].sampleId,workItemId:f.items[1].id,analysisCode:f.items[1].analysis,code:'REPORTED_VALUE_SELECTION_REQUIRED'};
    const grid=await invoke(f,'dataResultsController','getAnalyticalResults');expect(grid.status).toBe(200);
    expect(grid.body.reportedValueErrors).toEqual([expect.objectContaining(error)]);
    expect(grid.body.data.some(row=>row.sampleId===f.items[0].sampleId && row[f.analysisCode]===Number(f.row.value))).toBe(true);
    const exported=await invoke(f,'exportController','getExportData',{body:{type:'WET_CHEM',includeUnapproved:true}});
    expect(exported.status).toBe(200);expect(exported.body.meta.reportedValueErrors).toEqual([expect.objectContaining(error)]);
    expect(exported.body.data.find(row=>row['Sample ID']===goodSample.originalId)[f.analysisCode]).toBe(Number(f.row.value));
    if(!sharedSample)expect(exported.body.data.find(row=>row['Sample ID']===badSample.originalId)[f.items[1].analysis]).toBeUndefined();
    for(const action of ['getSamples','getGeoJson','getResultsMatrix','syncDelta']) {
        const response=await invoke(f,'sisController',action,{query:{updatedSince:'2020-01-01T00:00:00Z'}});expect(response.status).toBe(200);
        const rows=action==='getGeoJson'?response.body.features.map(row=>row.properties):action==='syncDelta'?response.body.samples:response.body.data;
        expect(rows.flatMap(row=>row.reportedValueErrors)).toEqual([expect.objectContaining(error)]);
        const good=rows.find(row=>row.analyticalResults?.[f.analysisCode] || row[action==='getGeoJson'?f.analysisCode.toLowerCase():f.analysisCode]!==undefined);
        if(action==='getSamples' || action==='syncDelta')expect(good.analyticalResults[f.analysisCode].value).toBe(Number(f.row.value));
        else expect(good[action==='getGeoJson'?f.analysisCode.toLowerCase():f.analysisCode]).toBe(Number(f.row.value));
    }
});

test.each([
    ['REQUIRED_WARN','REPORTED_VALUE_SOURCE_QC_BLOCKED'],
    ['REQUIRED_BLOCKING','REPORTED_VALUE_SOURCE_INVALID']
])('later persisted QC failure isolates the blocked accepted test in every bulk surface (%s) and preserves history',async(mode,code)=>{
    const f=await qcGateFixture({count:2,criteria:{blankPerBatch:1,lrmPerBatch:0,duplicateEvery:0,crmEveryNBatches:0,ccvEvery:0}});
    owned.push(f);await f.setPolicy([{key:'qc.mode',value:mode}]);
    const native=require('../../services/qcNativeRunService'),measurements=require('../../services/qcNativeMeasurementService');
    const runs=[],results=[];
    for(const item of f.items) {
        const run=await native.startNativeRun(f.db,(await native.buildNativeRun(f.db,f.actor,{...f.input,workItemIds:[item.id]})).id,f.actor);
        runs.push(run);await measurements.writeNativeMeasurements(f.db,run.id,f.actor,{measurements:[{positionId:run.positions.find(row=>row.kind==='BLANK').id,value:0}]});
        const actual=await f.db.workItem.findUnique({where:{id:item.id}});results.push(await f.result(actual));
        await require('../../services/workItemStateService').transitionWorkItem(item.id,'COMPLETED',f.actor,'Owned passing source ready for review',{},f.db);
        await require('../../services/submissionStateService').createSubmissionForItems({db:f.db,actor:f.actor,sampleId:item.sampleId,type:'FULL',workItemIds:[item.id]});
        await require('../helpers/qcRunHttpHarness').withQcRunHttp(f.db,f.actor,async(app,token)=>{
            const response=await require('supertest')(app).post('/api/work/'+item.id+'/review').set('Authorization','Bearer '+token).send({decision:'ACCEPT'});
            expect(response.status).toBe(200);
        },{reviews:true});
        await f.db.sample.update({where:{id:item.sampleId},data:{latitude:1,longitude:2}});
    }
    const bad=f.items[1],run=runs[1],beforeLateResults=await f.db.reportedValueSelection.findMany({orderBy:{id:'asc'}});
    await require('../../services/qcNativeLifecycleService').reopenNativeRun(f.db,run.id,f.actor,'Investigate later blank observation');
    await measurements.writeNativeMeasurements(f.db,run.id,f.actor,{reason:'Later blank failed its frozen limit',
        corrections:[{positionId:run.positions.find(row=>row.kind==='BLANK').id,value:10}]},{correction:true});
    expect(await f.db.reportedValueSelection.findMany({orderBy:{id:'asc'}})).toEqual(beforeLateResults);
    const sample=await f.db.sample.findUnique({where:{id:bad.sampleId}}),error={sampleId:bad.sampleId,workItemId:bad.id,
        analysisCode:bad.analysis,code};
    await expect(readSampleReportedValues(f.db,sample)).rejects.toMatchObject({code:error.code,statusCode:409,details:{workItemId:bad.id}});
    const before=await f.snapshot(),attempts=await f.db.workAttempt.findMany({orderBy:{id:'asc'}}),
        qc=await Promise.all([f.db.qcEvaluation.findMany({orderBy:{id:'asc'}}),f.db.qcMeasurement.findMany({orderBy:{id:'asc'}})]);
    const grid=await invoke(f,'dataResultsController','getAnalyticalResults');expect(grid.status).toBe(200);
    expect(grid.body.reportedValueErrors).toEqual([expect.objectContaining(error)]);
    expect(grid.body.data.find(row=>row.sampleId===f.items[0].sampleId)[f.analysisCode]).toBe(Number(results[0].value));
    const exported=await invoke(f,'exportController','getExportData',{body:{type:'WET_CHEM',includeUnapproved:true}});
    expect(exported.status).toBe(200);expect(exported.body.meta.reportedValueErrors).toEqual([expect.objectContaining(error)]);
    const goodSample=await f.db.sample.findUnique({where:{id:f.items[0].sampleId}});
    expect(exported.body.data.find(row=>row['Sample ID']===goodSample.originalId)[f.analysisCode]).toBe(Number(results[0].value));
    expect(exported.body.data.find(row=>row['Sample ID']===sample.originalId)[bad.analysis]).toBeUndefined();
    for(const action of ['getSamples','getGeoJson','getResultsMatrix','syncDelta']) {
        const response=await invoke(f,'sisController',action,{query:{updatedSince:'2020-01-01T00:00:00Z'}});expect(response.status).toBe(200);
        const rows=action==='getGeoJson'?response.body.features.map(row=>row.properties):action==='syncDelta'?response.body.samples:response.body.data;
        expect(rows.flatMap(row=>row.reportedValueErrors)).toEqual([expect.objectContaining(error)]);
        const good=rows.find(row=>row.analyticalResults?.[f.analysisCode] || row[action==='getGeoJson'?f.analysisCode.toLowerCase():f.analysisCode]!==undefined);
        if(action==='getSamples'||action==='syncDelta')expect(good.analyticalResults[f.analysisCode].value).toBe(Number(results[0].value));
        else expect(good[action==='getGeoJson'?f.analysisCode.toLowerCase():f.analysisCode]).toBe(Number(results[0].value));
    }
    const pdf=await invoke(f,'reportController','getSampleReportPdf',{params:{sampleId:bad.sampleId}});
    // Wave 1 #2: no draft certificate is built any more; an unpublished sample has no PDF at all.
    expect(pdf).toMatchObject({status:404,body:{code:'NO_PUBLISHED_REPORT'}});
    const detail=await invoke(f,'sisController','getSampleById',{params:{id:bad.sampleId}});
    expect(detail).toMatchObject({status:409,body:{code:error.code}});
    const after=await f.snapshot();
    // Only the normal export audit is appended; analytical/QC/review/workflow
    // history and every retained audit row remain unchanged by these reads.
    before.forEach((rows,index)=>{
        if(index!==5)expect(after[index]).toEqual(rows);
        else expect(after[index]).toEqual(expect.arrayContaining(rows));
    });
    const appended=after[5].filter(row=>!before[5].some(old=>old.id===row.id));
    expect(appended).toHaveLength(1);expect(appended[0]).toMatchObject({entity:'EXPORT',action:'WET_CHEM'});
    expect(await f.db.workAttempt.findMany({orderBy:{id:'asc'}})).toEqual(attempts);
    expect(await Promise.all([f.db.qcEvaluation.findMany({orderBy:{id:'asc'}}),f.db.qcMeasurement.findMany({orderBy:{id:'asc'}})])).toEqual(qc);
});

test.each(['P2021','REPORTED_VALUE_STORAGE_FAILURE'])('partial reader still throws an unexpected storage error (%s) with zero writes',async code=>{
    const f=await fixture();await f.choose();const before=await f.snapshot(),sample=await f.db.sample.findUnique({where:{id:f.items[0].sampleId}});
    const failure=Object.assign(new Error('Owned database fault'),{code,statusCode:500});
    const db=registerRootClient({$transaction:execute=>f.db.$transaction(tx=>execute(new Proxy(tx,{get(target,key){
        if(key==='reportedValueSelection')return new Proxy(target[key],{get(delegate,operation){
            if(operation==='findMany')return async()=>{throw failure;};return delegate[operation];
        }});return target[key];
    }})))});
    await expect(readSampleReportedValues(db,sample,{partial:true})).rejects.toBe(failure);
    expect(await f.snapshot()).toEqual(before);
});
test.each(['en','es','es-419','fr','pt'])('SIS v1 receives the requesting user locale for a not-reportable value (%s)',async locale=>{
    const f=await fixture();f.actor.language=locale;await f.choose({mode:'NOT_REPORTABLE',reason:'Missing worksheet'});
    const response=await invoke(f,'sisController','getSamples');expect(response.status).toBe(200);
    expect(response.body.data[0].analyticalResults[f.analysisCode].value)
        .toBe(require('../../locales/'+locale+'.json').reportedValue.notReportable+': Missing worksheet');
});
test('an unselected unresolved historical TEXTURE test is disclosed without resolving its layout or hiding the selected scalar',async()=>{
    const f=await fixture();await f.choose();
    const item=await require('../helpers/workflowFixtures').createWorkItemFixture(f.db,{data:{id:require('node:crypto').randomUUID(),sampleId:f.items[0].sampleId,
        analysis:'TEXTURE',assignedLab:f.labId,status:'ACCEPTED'}});
    const before=await f.snapshot(),response=await invoke(f,'dataResultsController','getAnalyticalResults');
    expect(response.status).toBe(200);expect(response.body.data[0][f.analysisCode]).toBe(Number(f.row.value));
    expect(response.body.reportedValueErrors).toEqual([expect.objectContaining({workItemId:item.id,analysisCode:'TEXTURE',code:'REPORTED_VALUE_SELECTION_REQUIRED'})]);
    await expect(assembleReport(item.sampleId,f.actor,{db:f.db})).rejects.toMatchObject({statusCode:409,code:'REPORTED_VALUE_SELECTION_REQUIRED'});
    expect(await f.snapshot()).toEqual(before);
});
test.each(['ATTEMPT','NOT_REPORTABLE'])('WET_CHEM, reported grid and every SIS v1 surface match the persisted %s outcome',async mode=>{
    const f=await fixture(), reason='Reference worksheet incomplete';
    const saved=await f.choose(mode==='NOT_REPORTABLE'?{mode,reason}:{mode,attemptIds:[f.row.attemptId]});
    const expected=mode==='NOT_REPORTABLE'?'Not reportable: '+reason:Number(f.row.value);
    const before=await f.snapshot();
    const exported=await invoke(f,'exportController','getExportData',{body:{type:'WET_CHEM',includeUnapproved:true}});
    expect(exported.status).toBe(200);expect(exported.body.data[0][f.analysisCode]).toBe(expected);
    expect(exported.body.data[0][f.analysisCode.toLowerCase()+'_selection_id']).toBe(saved[0].id);
    const grid=await invoke(f,'dataResultsController','getAnalyticalResults');
    expect(grid.status).toBe(200);expect(grid.body.data).toHaveLength(1);expect(grid.body.data[0][f.analysisCode]).toBe(expected);
    expect(grid.body.data[0]).toMatchObject({reportedValueSelectionId:saved[0].id,sourceResultIds:JSON.parse(saved[0].resultIds)});
    for(const action of ['getSamples','getSampleById','getResultsMatrix','syncDelta']) {
        const response=await invoke(f,'sisController',action,{params:{id:f.items[0].sampleId},query:{updatedSince:'2020-01-01T00:00:00Z'}});
        expect({action,status:response.status,body:response.body}).toMatchObject({status:200});
        const sample=action==='getSamples'?response.body.data[0]:action==='syncDelta'?response.body.samples[0]:response.body.data;
        if(action==='getResultsMatrix')expect(response.body.data[0][f.analysisCode]).toBe(expected);
        else expect(sample.analyticalResults[f.analysisCode]).toMatchObject({value:expected,reportedValueSelectionId:saved[0].id});
    }
    const geo=await invoke(f,'sisController','getGeoJson');expect(geo.status).toBe(200);
    expect(geo.body.features[0].properties[f.analysisCode.toLowerCase()]).toBe(expected);
    // Export appends its audit; every analytical, attempt and report row remains.
    const after=await f.snapshot();for(const index of [0,1,2,3,4,6,7,8])expect(after[index]).toEqual(before[index]);
});
test('raw v2 rows, counts and ordering retain their contract; only selection membership is added',async()=>{
    const f=await fixture();
    const before=await invoke(f,'sisV2Controller','getObservations');
    expect(before.status).toBe(200);expect(before.body.data[0]).toMatchObject({observationId:f.row.id,reportedValueSelectionId:null});
    const saved=await f.choose(), retained=await f.snapshot(), after=await invoke(f,'sisV2Controller','getObservations');
    expect(after.status).toBe(200);expect(after.body.total).toBe(before.body.total);expect(after.body.count).toBe(before.body.count);
    expect(after.body.nextCursor).toBe(before.body.nextCursor);
    const strip=rows=>rows.map(({reportedValueSelectionId,...row})=>row);
    expect(strip(after.body.data)).toEqual(strip(before.body.data));
    expect(after.body.data[0].reportedValueSelectionId).toBe(saved[0].id);
    expect(await f.snapshot()).toEqual(retained);
    const capabilities=await invoke(f,'sisV2Controller','getCapabilities');
    expect(capabilities.body.observationFields.reportedValueSelectionId).toMatchObject({nullable:true});
});
test.each([
    {value:'12.3456789',decimalPlaces:2,expected:'12.35'},
    {value:'12.3456789',decimalPlaces:0,expected:'12'},
    {value:'12.3456789',decimalPlaces:null,expected:'12.3456789'},
    {value:'<0.005123',decimalPlaces:2,censoring:'LT',expected:'<0.005123'},
    {value:'Not reportable: No evidence',reportedMode:'NOT_REPORTABLE',decimalPlaces:2,expected:'Not reportable: No evidence'},
    {value:'loam',decimalPlaces:2,expected:'loam'}
])('report rendering applies frozen methodology precision to $value',({expected,...item})=>{
    expect(formatReportedValue(item)).toBe(expected);
});
