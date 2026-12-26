'use strict'
// This module only creates disposable labs. It has no production URL or DB option.
const fs = require('node:fs')
const path = require('node:path')
const {randomBytes} = require('node:crypto')
const {spawn, spawnSync} = require('node:child_process')
const server = path.resolve(__dirname, '../../../server')
const root = path.resolve(process.env.FILM || path.join(server, '../scratch/video'))
const fresh = () => 'Aa7!' + randomBytes(22).toString('base64url')
const children = new Set()
process.on('exit', () => {for (const child of children) child.kill()})
process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => process.exit(143))

async function startLab(empty, port) {
  fs.mkdirSync(root, {recursive:true, mode:0o700})
  const databasePath = path.join(fs.mkdtempSync(path.join(root, 'lab-')), 'video.db')
  const env = {...process.env, NODE_ENV:'development', DATABASE_PATH:databasePath,
    DATABASE_URL:'file:'+databasePath, DEPLOYMENT_MODE:'local', JWT_SECRET:fresh(), PORT:String(port),
    SERVE_CLIENT:'true', DISABLE_BACKGROUND_JOBS:'true'}
  const run = (cmd, args, extra={}) => {
    const r = spawnSync(cmd, args, {cwd:server, env:{...env,...extra},encoding:'utf8',maxBuffer:32*1024*1024})
    // Never log stdout. The demo credentials appear only in this pipe.
    if(r.status !== 0) throw new Error([cmd,args[0],r.status,(r.stderr || '').split('\n').filter(l=> !/secret|password|pin:|token|Bearer/i.test(l)).slice(-14).join('\n')].join(' '))
    return r.stdout
  }
  if (process.env.VIDEO_EMPTY_SCHEMA) fs.copyFileSync(process.env.VIDEO_EMPTY_SCHEMA, databasePath, fs.constants.COPYFILE_EXCL)
  const accounts = {}
  if(empty) {
    if(!process.env.VIDEO_EMPTY_SCHEMA) run('node',['node_modules/prisma/build/index.js','db','push','--url',env.DATABASE_URL])
    accounts.admin = {password:fresh()}
    run('node',['seed.js'], {ADMIN_INITIAL_PASSWORD:accounts.admin.password})
    run('node',['seeds/units.js'])
    run('node',['seeds/references.js'])
    run('node',['seeds/catalogue.js','--confirm'])
  } else {
    const log = run('npm',['run','seed:demo'],{DEMO_SEED:'1',DEMO_SEED_PROFILE:'screenshots'})
    for (const m of log.matchAll(/^\s*([\w-]+)\s+\|.*?Password: (\S+)(?: \| Bench PIN: (\d+))?/gm))
      accounts[m[1]] = {password:m[2], pin:m[3]}
    if(Object.keys(accounts).length!==8) throw new Error('Demo seed did not return eight users')
    run('node',['seed.js'])
  }
  run('node',['seed_languages.js'])
  // Use exactly the installer list for this checkout, without accepting a legacy backfill.
  const entry = fs.readFileSync(path.join(server,'../docker-entrypoint.sh'),'utf8')
  const body = entry.split('run_startup_installers() {')[1].split('\n}')[0]
  for(const [,script,args] of body.matchAll(/^\s*node (scripts\/[\w.]+)(.*)$/gm)) {
    if(args.includes('--plan-sha256')) continue
    run('node',[script,...(args.includes('--db ')?['--db',databasePath]:[]),...(args.includes('--apply')?['--apply']:[])])
  }
  return listen(env,port,accounts,databasePath)
}

async function copyLab(empty,port,locale='en') {
  const Database = require('../../../server/node_modules/better-sqlite3')
  const bcrypt = require('../../../server/node_modules/bcryptjs')
  const databasePath = path.join(fs.mkdtempSync(path.join(root, 'take-')), 'copy.db')
  fs.copyFileSync(path.join(root,empty?'new.db':'demo.db'),databasePath,fs.constants.COPYFILE_EXCL)
  const db = new Database(databasePath,{fileMustExist:true})
  const lab = db.prepare('select name from Lab').all()
  if(lab.length!==1 || lab[0].name !== (empty?'My Laboratory':'Demo Soil Lab')) throw new Error('Expected demo template')
  const accounts={}
  for(const {username} of db.prepare('select username from User').all()) {
    // The seed output is gone. Rotate only the throwaway copy's credentials in memory.
    const password=fresh()
    accounts[username]={password}
    db.prepare('UPDATE User SET password=?,language=? WHERE username=?').run(bcrypt.hashSync(password,10),locale,username)
  }
  db.close()
  return listen({...process.env,NODE_ENV:'development',DATABASE_PATH:databasePath,
    DATABASE_URL:'file:'+databasePath,DEPLOYMENT_MODE:'local',JWT_SECRET:fresh(),PORT:String(port),
    SERVE_CLIENT:'true',DISABLE_BACKGROUND_JOBS:'true'},port,accounts,databasePath)
}

async function listen(env,port,accounts,databasePath) {
  const url = 'http://127.0.0.1:'+port
  const child = spawn('node',['index.js'],{cwd:server,env,stdio:['ignore','pipe','pipe']})
  children.add(child)
  let message = ''
  child.stderr.on('data', data => {message += data})
  await new Promise((resolve,reject) => {
    const timer=setTimeout(()=>reject(new Error('Demo startup timed out')),30000)
    child.stdout.on('data',data=>{if(data.toString().includes('Enterprise Server running')) { clearTimeout(timer); resolve() }})
    child.once('exit',()=>{clearTimeout(timer);children.delete(child);reject(new Error(message.slice(-1100)))})
  })
  const health=await fetch(url+'/api/health')
  if(!health.ok) throw new Error('Demo health check failed')
  console.log('Demo ready', accounts.admin?'(new installation)':'(sample workflow)', port)
  return {url,databasePath,accounts,close:()=>child.kill()}
}
module.exports = {root,startLab,copyLab,fresh}
if(require.main===module) (async()=>{
  const Database = require('../../../server/node_modules/better-sqlite3')
  for(const empty of [true,false]){
    const target=path.join(root,empty?'new.db':'demo.db')
    if(fs.existsSync(target)) throw Error('Use a new empty FILM directory')
    const lab=await startLab(empty,4518+Number(empty))
    const db=new Database(lab.databasePath,{readonly:true})
    await db.backup(target)
    db.close()
    lab.close()
  }
})()
