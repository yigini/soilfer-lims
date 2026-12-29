// Set up a disposable Simple lab in capture.cjs's fresh copy only.
// The first request waits for the manager to pass it. The second sample
// already has manager approval and is waiting for the auditor.
async function prepare({accounts, databasePath, fresh, locale}) {
  const path = require('node:path')
  const fs = require('node:fs')
  const {root} = require('./lab.cjs')
  const rel = path.relative(fs.realpathSync(root), fs.realpathSync(databasePath))
  if (!/^take-[A-Za-z0-9]+[\\/]copy\.db$/.test(rel) || !accounts.admin) {
    throw Error('Use an isolated new installation for this chapter')
  }
  Object.assign(process.env, {NODE_ENV:'test', DATABASE_PATH:databasePath,
    DATABASE_URL:'file:'+databasePath, JWT_SECRET:fresh(), DEPLOYMENT_MODE:'local'})
  const db = require('../../../server/prisma')
  const {hash} = require('../../../server/node_modules/bcryptjs')
  const policy = require('../../../server/services/policyService')
  const {createSampleFixture,createWorkItemFixture} = require('../../../server/tests/helpers/workflowFixtures')
  try {
    const lab = await db.lab.findFirst()
    if (lab.name !== 'My Laboratory' || await db.sample.count()) throw Error('Expected empty template')
    const labId = lab.id
    await db.lab.update({where:{id:labId}, data:{name:'Demo Soil Lab'}})
    const person = async (username,name,role) => {
      accounts[username] = {password:fresh()}
      return db.user.create({data:{id:username,username,name,labId,role,language:locale,
        email:username+'@example.test',password:await hash(accounts[username].password,10),
        isActive:true,mustChangePassword:false}})
    }
    const manager = await person('manager1','Demo Manager','LAB_MANAGER')
    await person('tech1','Demo Analyst','LAB_TECHNICIAN')
    await person('qa1','Demo Auditor','AUDIT_USER')
    await policy.change(manager,labId,{changes:[{key:'workflow.mode',value:'SIMPLE'}],
      reason:'Use the shared workbench for this training laboratory.'})
    for (const n of [1,2]) {
      const sampleId = 'DEMO-2026-000'+n
      const assignedLab = labId
      const analysis = 'PH_H2O'
      await createSampleFixture(db,{data:{id:sampleId,originalId:'FIELD-2026-00'+n,labId:sampleId,
        assignedLab,country:lab.country,receptionDate:new Date(),dryingStatus:'DONE',preparationStatus:'DONE',
        requiredAnalyses:JSON.stringify([analysis]),status:n===1?'ACCEPTED':'APPROVED',
        ...(n===2 && {approvedBy:manager.username,approvedAt:new Date()})}})
      await createWorkItemFixture(db,{data:{id:'PH-'+n,sampleId,analysis,assignedLab,
        status:n===1?'NOT_ASSIGNED':'ACCEPTED',...(n===2 && {result:'7.2'})}})
    }
  } finally {await db.$disconnect()}
}

module.exports = async function (context) {
  await prepare(context)
  const {page, go, login, click, shot} = context
  const section = id => page.getByTestId(id)
  const center = async (slug, target) => {
    await target.evaluate(node => node.scrollIntoView({block:'center', behavior:'instant'}))
    await shot(slug, target)
  }
  await login('manager1')
  await go('/setup')
  const version = section('lab-version-choice').getByRole('button', {name:/Simple version/})
  if (await version.getAttribute('aria-pressed') !== 'true') throw new Error('Use an isolated Simple demo for this chapter')
  await center('version', version)
  await go('/shared-workbench')
  await center('manager', section('shared-workbench').locator('h1'))
  const row = section('shared-waiting').locator('li').first()
  await center('waiting', row.locator('p').first())
  const pass = row.getByRole('button', {name:'Pass', exact:true})
  await shot('pass', pass)
  await click(pass)
  await center('open', section('shared-open').locator('li').first())
  await login('tech1')
  await go('/shared-workbench')
  const take = section('shared-open').getByRole('button', {name:'Take', exact:true}).first()
  await center('analyst', section('shared-open').locator('h2'))
  await shot('take', take)
  await click(take)
  const mine = section('shared-mine').locator('li').first()
  await center('mine', mine.locator('p').first())
  await shot('results', mine.getByRole('link', {name:'Enter results'}))
  const back = mine.getByRole('button', {name:'Put back'})
  await shot('return', back)
  await click(back)
  await center('again', take)
  await login('qa1')
  await go('/auditor-ok')
  const waiting = section('auditor-waiting')
  const sample = waiting.locator('li').first()
  await center('auditor', section('auditor-ok').locator('h1'))
  await center('approved', sample.getByRole('link').first())
  await shot('yes', sample.getByRole('button', {name:'Yes', exact:true}))
  const no = sample.getByRole('button', {name:'No', exact:true})
  await shot('no', no)
  await click(no)
  const reason = section('auditor-no-reason').locator('textarea')
  await reason.fill('Please verify the sample code against the original field sheet before release.')
  await center('reason', reason)
  const say = section('auditor-no-reason').getByRole('button', {name:'Say no'})
  await shot('send', say)
  await click(say)
  await center('follow', section('auditor-refused').getByRole('button', {name:'Yes now'}).first())
  await login('manager1')
  await go('/auditor-ok')
  await center('manager-view', section('auditor-refused').locator('li').first())
}
