#!/usr/bin/env node
// Samples page speed (27 Dec 2026): installs the small SampleListFact table, the triggers on
// "Sample" that keep it, and fills it once for the samples already in the lab.
// The optional startup context must not become a default CLI/image-copy dependency.
function openReadonlyDatabase(Database, target, options, startupContext) {
    return startupContext
        ? require('../utils/startupReadinessContext').openReadonlyDatabase(Database, target, options, startupContext)
        : new Database(target, options);
}
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto'),Database=require('better-sqlite3');
const {loadSampleListFactsMigrationSource}=require('../services/sampleListFactsMigrationSource');
const MARKER='sample_list_facts',TABLES=['SampleListFact','SampleListFactCounter'];
const fail=(code,message,differences=[])=>Object.assign(new Error(message),{statusCode:409,code,differences,totalChanges:0});
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const normalized=sql=>(sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|\s+|[^\s'"]+/g)||[]).filter(token=>!/^\s+$/.test(token)).join('').replace(/;$/,'');
function objects(sql,expected){
 const found=[...[...sql.matchAll(/^CREATE TABLE "([^"]+)"[\s\S]*?^\);/gm)].map(m=>({name:m[1],table:m[1],type:'table',sql:m[0]})),
  ...[...sql.matchAll(/^CREATE (?:UNIQUE )?INDEX "([^"]+)"[^;]*;/gm)].map(m=>({name:m[1],table:m[0].match(/ ON "([^"]+)"/)[1],type:'index',sql:m[0]})),
  ...[...sql.matchAll(/^CREATE TRIGGER "([^"]+)"[\s\S]*?^END;/gm)].map(m=>({name:m[1],table:m[0].match(/ ON "([^"]+)"/)[1],type:'trigger',sql:m[0]}))];
 if(found.length!==expected)throw fail('SAMPLE_LIST_FACTS_SOURCE_MISMATCH','Samples page facts release objects differ.');
 return found;
}
const count=(db,table)=>db.prepare('SELECT count(*) n FROM "'+table+'"').get().n;

// Fresh Prisma files (tables from schema.prisma, no triggers) are adopted only while both tables are
// empty; a partial or edited install is refused with zero writes.
function classify(db,source){
 if(db.pragma('integrity_check',{simple:true})!=='ok'||db.pragma('foreign_key_check').length)throw fail('SAMPLE_LIST_FACTS_INTEGRITY_REFUSED','An intact database is required.');
 for(const [table,column] of [['Sample','updatedAt'],['Sample','metadata'],['Sample','fieldMetadata'],['SampleHold','resolvedAt'],['_schema_migrations','details']])
  if(!db.prepare('PRAGMA table_info("'+table+'")').all().some(row=>row.name===column))throw fail('SAMPLE_LIST_FACTS_PREREQUISITE_REQUIRED','Install the previous application schema first.');
 const differences=[],schema=objects(source.schemaSql,3),triggers=objects(source.guardsSql,3);
 const check=wanted=>{
  const row=db.prepare('SELECT type,tbl_name,sql FROM sqlite_master WHERE name=?').get(wanted.name);
  if(row&&(row.type!==wanted.type||row.tbl_name!==wanted.table||normalized(row.sql)!==normalized(wanted.sql)))differences.push(wanted.name+' differs');
  return Boolean(row);
 };
 const schemaPresent=schema.map(check),triggersPresent=triggers.map(check),known=new Set([...schema,...triggers].map(row=>row.name));
 for(const row of db.prepare("SELECT name FROM sqlite_master WHERE tbl_name IN (?,?) AND name NOT LIKE 'sqlite_autoindex_%'").all(...TABLES))
  if(!known.has(row.name))differences.push(row.name+' is not part of this release');
 for(const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='Sample' AND name LIKE 'SampleListFact%'").all())
  if(!known.has(row.name))differences.push(row.name+' is not part of this release');
 const sources={migrationSha256:source.sha256,contractVersion:'sample-list-facts-v1'};
 const marker=db.prepare('SELECT details FROM _schema_migrations WHERE id=?').get(MARKER);let receipt;
 if(marker){
  try{receipt=JSON.parse(marker.details);}catch{/* Refuse unverified provenance. */}
  const keys=['sources','originalRowsSha256','originalRowsPreserved','backfilledCount','receiptSha256'];
  if(!receipt||JSON.stringify(Object.keys(receipt).sort())!==JSON.stringify(keys.sort())||JSON.stringify(receipt.sources)!==JSON.stringify(sources)||
   !/^[a-f0-9]{64}$/.test(receipt.originalRowsSha256)||receipt.originalRowsPreserved!==true||!Number.isInteger(receipt.backfilledCount)||receipt.backfilledCount<0||
   receipt.receiptSha256!==fingerprint(Object.fromEntries(Object.entries(receipt).filter(([key])=>key!=='receiptSha256'))))differences.push('Samples page facts receipt differs');
 }
 const all=[...schemaPresent,...triggersPresent,Boolean(marker)];let classification;
 if(all.every(value=>!value))classification='PRE_SAMPLE_LIST_FACTS';
 else if(schemaPresent.every(Boolean)&&triggersPresent.every(value=>!value)&&!marker){
  classification='FRESH_PRISMA_SAMPLE_LIST_FACTS';
  for(const table of TABLES)if(count(db,table))differences.push('Unmarked '+table+' rows must not be adopted');
 }else if(all.every(Boolean)){
  classification='COMPLETE_SAMPLE_LIST_FACTS';
  if(!db.prepare("SELECT 1 FROM \"SampleListFactCounter\" WHERE id='samples'").get())differences.push('Samples page facts counter is missing');
 }else differences.push('Samples page facts installation is partial or unmarked');
 if(differences.length)throw fail('SAMPLE_LIST_FACTS_SCHEMA_MISMATCH','Samples page facts storage differs from this release.',differences);
 return{classification,sources,...(receipt&&{receipt})};
}
function snapshot(db){
 const tables={};
 for(const {name}of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN (?,?) ORDER BY name").all(...TABLES)){
  const quoted='"'+name.replace(/"/g,'""')+'"',columns=db.prepare('PRAGMA table_xinfo('+quoted+')').all().filter(row=>row.hidden===0).map(row=>row.name);
  const selected=columns.map(column=>'"'+column.replace(/"/g,'""')+'"').join(','),hash=createHash('sha256');let rows=0;
  const where=name==='_schema_migrations'?' WHERE id<>?':'';
  for(const row of db.prepare('SELECT '+selected+' FROM '+quoted+where+' ORDER BY '+selected).iterate(...(where?[MARKER]:[]))){hash.update(JSON.stringify(columns.map(column=>row[column]))+'\n');rows++;}
  tables[name]={columns,rows,sha256:hash.digest('hex')};
 }
 return tables;
}
function installSampleListFacts({dbPath,apply=false, startupContext}={}){
 if(typeof dbPath!=='string'||!dbPath.trim())throw fail('SAMPLE_LIST_FACTS_DATABASE_REQUIRED','Provide an explicit database path.');
 const target=path.resolve(dbPath),source=loadSampleListFactsMigrationSource();
 const reader=openReadonlyDatabase(Database, target, {readonly:true,fileMustExist:true}, apply ? undefined : startupContext);let reviewed;
 try{reviewed=reader.transaction(()=>classify(reader,source))();}finally{reader.close();}
 if(!apply||reviewed.classification==='COMPLETE_SAMPLE_LIST_FACTS')return{...reviewed,mode:apply?'NO_OP':'DRY_RUN',totalChanges:0,backfilledCount:0};
 const db=new Database(target,{fileMustExist:true,timeout:5000});
 try{
  db.pragma('foreign_keys=ON');
  return db.transaction(()=>{
   const current=classify(db,source);
   if(current.classification==='COMPLETE_SAMPLE_LIST_FACTS')return{...current,mode:'NO_OP',totalChanges:0,backfilledCount:0};
   const before=snapshot(db),release=loadSampleListFactsMigrationSource();
   db.exec(current.classification==='PRE_SAMPLE_LIST_FACTS'?release.sql:release.guardsSql);
   // Every sample has exactly one fact row, and nothing outside the two new tables changed.
   const samples=count(db,'Sample'),backfilledCount=count(db,'SampleListFact');
   if(backfilledCount!==samples||db.prepare('SELECT count(*) n FROM "Sample" s LEFT JOIN "SampleListFact" f ON f."sampleId"=s."id" WHERE f."sampleId" IS NULL').get().n)
    throw fail('SAMPLE_LIST_FACTS_BACKFILL_REFUSED','Not every sample received its facts.');
   if(fingerprint(snapshot(db))!==fingerprint(before))throw fail('SAMPLE_LIST_FACTS_PRESERVATION_REFUSED','Installation changed existing rows.');
   const receipt={sources:current.sources,originalRowsSha256:fingerprint(before),originalRowsPreserved:true,backfilledCount};receipt.receiptSha256=fingerprint(receipt);
   db.prepare('INSERT INTO _schema_migrations(id,details) VALUES(?,?)').run(MARKER,JSON.stringify(receipt));
   if(db.pragma('integrity_check',{simple:true})!=='ok'||db.pragma('foreign_key_check').length)throw fail('SAMPLE_LIST_FACTS_INTEGRITY_REFUSED','Installation failed integrity checks.');
   return{...classify(db,source),previousClassification:current.classification,mode:'APPLIED',backfilledCount,totalChanges:db.prepare('SELECT total_changes() n').get().n};
  }).immediate();
 }finally{db.close();}
}
function assertSampleListFactsStartupReady(dbPath, startupContext){
 if(typeof dbPath!=='string'||!dbPath.trim()||!fs.existsSync(dbPath))throw fail('SAMPLE_LIST_FACTS_DATABASE_REQUIRED','The lab database does not exist.');
 const result=installSampleListFacts({dbPath, startupContext});
 if(result.classification!=='COMPLETE_SAMPLE_LIST_FACTS')throw fail('SAMPLE_LIST_FACTS_STARTUP_REQUIRED','Run the reviewed Samples page facts installer before starting the lab.');
 return result;
}
function parseArguments(args){
 const options={apply:false},seen=new Set();
 for(let i=0;i<args.length;i++){
  const arg=args[i];if(seen.has(arg))throw fail('SAMPLE_LIST_FACTS_ARGUMENT_INVALID','Repeated argument.');seen.add(arg);
  if(arg==='--apply')options.apply=true;else if(arg==='--dry-run')continue;
  else if(arg==='--db'&&args[i+1]&&!args[i+1].startsWith('--'))options.dbPath=args[++i];
  else throw fail('SAMPLE_LIST_FACTS_ARGUMENT_INVALID','Unknown or incomplete argument.');
 }
 if(!options.dbPath||seen.has('--apply')&&seen.has('--dry-run'))throw fail('SAMPLE_LIST_FACTS_ARGUMENT_INVALID','Provide --db and one mode.');
 return options;
}
if(require.main===module){
 try{process.stdout.write(JSON.stringify(installSampleListFacts(parseArguments(process.argv.slice(2))),null,2)+'\n');}
 catch(error){process.stderr.write(JSON.stringify({error:error.code||'SAMPLE_LIST_FACTS_INSTALL_REFUSED',message:error.message,differences:error.differences||[],totalChanges:0})+'\n');process.exitCode=1;}
}
module.exports={installSampleListFacts,assertSampleListFactsStartupReady,parseArguments,MARKER};
