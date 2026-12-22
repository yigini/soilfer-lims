const rules=require('./workflowStateRules');
const {hasPermission}=require('../config/roles');
const {normalizedSelection}=require('./orderRevisionContract');
const fail=(code,message,status=409,details)=>new rules.TransitionError(message,status,code,details);
const capabilities=new WeakMap();

// #607: only applyAdditions creates a token, after the PENDING order amendment
// was authorised in this transaction. No caller can mint one.
function assertOrderReopenCapability(tx,capability,sample,actor){
 rules.requireTransaction(tx);
 const grant=capability&&typeof capability==='object'?capabilities.get(capability):null;
 if(!grant||grant.tx!==tx||grant.sampleId!==sample.id||grant.labReference!==sample.assignedLab||
  grant.actor!==rules.actorName(actor)||!hasPermission(actor,'APPROVE_RESULTS'))
  throw fail('AMENDMENT_CAPABILITY_REQUIRED','Reopening for added analyses requires the current authorisation transaction.');
}
function addsAnalyses(amendment){
 if(amendment.type!=='ORDER')return false;
 try{return Array.isArray(JSON.parse(amendment.requestPayload)?.addAnalyses);}catch{return false;}
}
// Used at request and again at authorisation, so a changed order or catalogue is refused.
async function planAdditions(tx,sample,value){
 rules.requireTransaction(tx);
 if(sample.status!=='APPROVED')throw fail('AMENDMENT_SAMPLE_UNAVAILABLE','Analyses can only be added by amendment to an approved sample.');
 await require('./sampleHoldService').assertNotHeld(tx,sample);
 const additions=normalizedSelection(value),current=require('./orderService').currentAnalyses(sample);
 if(!additions.length)throw fail('AMENDMENT_ANALYSES_REQUIRED','Choose at least one analysis to add.',400);
 const present=additions.filter(code=>current.includes(code));
 if(present.length)throw fail('AMENDMENT_ANALYSES_PRESENT','These analyses are already on the order: '+present.join(', ')+'.',409,{analyses:present});
 const analyses=[...current,...additions];
 const selection=await require('./cataloguePolicy').validateSelection(analyses,{labId:sample.assignedLab,existing:current,db:tx});
 if(!selection.valid)throw fail('INVALID_ANALYSIS_SELECTION',selection.error,400,{issues:selection.issues});
 return{additions,analyses};
}
// Accepted work and its results stay sealed. The issued report stays valid
// until the revision replaces it, because no reported value is in question.
async function applyAdditions(tx,sample,amendment,plan,actor){
 rules.requireTransaction(tx);
 const capability=Object.freeze({});
 capabilities.set(capability,{tx,sampleId:sample.id,labReference:sample.assignedLab,actor:rules.actorName(actor)});
 try{
  await require('./sampleStateService').transitionSample(sample.id,'PROCESSING',actor,amendment.reason,{},tx,
   {expectedStatus:'APPROVED',action:'ORDER_AMENDMENT_AUTHORISED',amendmentCapability:capability,
    details:JSON.stringify({amendmentId:amendment.id,addAnalyses:plan.additions,priorApprovedBy:sample.approvedBy,priorApprovedAt:sample.approvedAt})});
 }finally{capabilities.delete(capability);}
 return require('./orderService').reviseAnalyses(sample.id,{analyses:plan.analyses,reason:amendment.reason},actor,{tx,mode:'order'});
}
module.exports={assertOrderReopenCapability,addsAnalyses,planAdditions,applyAdditions};
