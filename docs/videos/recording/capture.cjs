'use strict'
const { chromium } = require('../../../server/node_modules/playwright')
const { root, copyLab, fresh } = require('./lab.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

async function record(number, locale='en') {
  assert.match(number,/^(0[0-9]|1[0-3])$/)
  assert.ok(['en','fr','pt'].includes(locale))
  const port = 4600 + Number(number) + 20*['en','fr','pt'].indexOf(locale)
  const lab = await copyLab(['02','13'].includes(number),port,locale)
  const first = number==='01' ? await copyLab(true,port+100) : lab
  let base = first.url
  const allowed = [lab.url,first.url]
  const out = path.join(root,locale,number)
  fs.mkdirSync(out,{recursive:true})
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium', args:['--disable-dev-shm-usage']})
  try {
    const page = await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1,
      locale:'en-GB', timezoneId:'UTC', colorScheme:'light',serviceWorkers:'block'})
    page.setDefaultTimeout(10500)
    await page.route('**/*',r=>allowed.includes(new URL(r.request().url()).origin)?r.continue():r.abort())
    const go = async route=>{
      assert.match(route,/^\/[^/]/)
      await page.goto(base+route)
      await page.waitForTimeout(500)
    }
    const login = async username=>{
      base=lab.url
      const res = await page.request.post(base+'/api/auth/login',{data:{username,password:lab.accounts[username].password}})
      assert.ok(res.ok(),'Could not sign in to isolated lab')
      const body=await res.json()
      await page.goto(base+'/login')
      await page.evaluate(({user,token})=>{
        localStorage.clear()
        sessionStorage.clear()
        localStorage.setItem('token',token)
        localStorage.setItem('user',JSON.stringify(user))
      },body.data||body)
      await go('/samples')
      if(username!=='admin' && number!=='13'){
        await page.locator('aside nav').waitFor()
        await page.locator('aside nav a[href="/"]').first().click()
        await page.waitForTimeout(600)
      }
      return page
    }
    const targets = {}
    async function clean() {
      assert.ok(allowed.includes(new URL(page.url()).origin))
      const safe = await page.evaluate(()=>{
        const fields = document.querySelectorAll('input[type="password"],input[autocomplete*="password"],input[autocomplete="one-time-code"]')
        const text=document.body.innerText
        return !Array.from(fields).some(x=>x.value) && !/eyJ[\w-]{12,}\.|[?&](?:token|secret)=|Bearer [\w.-]{10,}/i.test(text)
      })
      assert.ok(safe,'Sensitive content, capture refused')
    }
    const shot = async (slug,target) => {
      assert.match(slug,/^[a-z0-9_-]+$/i)
      if(target){
        await target.waitFor({state:'visible'})
        await target.scrollIntoViewIfNeeded()
      }
      await page.waitForTimeout(425)
      await page.evaluate(()=>document.fonts.ready)
      await clean()
      const box = target ? await target.boundingBox() : null
      if(target) assert.ok(box && box.x<1920 && box.y<1080 && box.y+box.height>0,'Target off screen')
      targets[slug]=box
      await page.screenshot({path:path.join(out,slug+'.png'),animations:'disabled',caret:'hide'})
      fs.writeFileSync(path.join(out,'targets.json'),JSON.stringify(targets,null,2))
      console.log(number,slug,box?Object.values(box).map(Math.round).join(' '):'')
    }
    const click=async target=>{await target.click();await page.waitForTimeout(250)}
    const context={page,shot,go,click,login,databasePath:lab.databasePath,accounts:lab.accounts,fresh,locale,base:lab.url}
    await require('./'+number+'.cjs')(context)
    const script=path.join(__dirname,number+'.json')
    const meta = require(script)
    for(const [id] of meta.scenes) {
      if(id==='recap'||meta.illustrations?.[id]) continue
      if(meta.shots?.[id]) {
        const [chapter, frame] = meta.shots[id]
        assert.ok(fs.existsSync(path.join(root,locale,chapter,frame+'.png')),'Capture chapter '+chapter+' before '+number)
      } else assert.ok(Object.hasOwn(targets,id),'Missing shot '+id)
    }
    console.log(number,'complete')
  } finally {await browser.close();lab.close();if(first!==lab) first.close()}
}
if(require.main===module) record(process.argv[2],process.argv[3]).catch(e=>{
  console.error(e.message.split('Call log:')[0].slice(0,200),e.stack.split('\n').filter(l=>l.trim().startsWith('at ')).slice(0,4))
  process.exitCode=1
})
module.exports=record
