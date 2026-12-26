'use strict'
// Run after packaging. Optionally pass the folder of an extracted multilingual ZIP.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { once } = require('node:events')
const serverModules = {paths:[path.resolve(__dirname, '../../../server')]}
const express = require(require.resolve('express',serverModules))
const { chromium } = require(require.resolve('playwright',serverModules))
const course = path.resolve(process.argv[2] || path.join(process.env.FILM,'launch/course'))
const root = __dirname
const questions = { ...require(root + '/ask1.json'), ...require(root + '/ask2.json') }
const entry = 'index.html'
const languages = ['en','fr','pt','es','es-419']
const roles = [[0,1,2,3,4,5,6,7,8,9,10,11,12,13],[0,1,3,4],[0,1,5,6,7,8,13],[0,1,2,8,9,10,11,12,13],[0,1,2,8,9,10,13],[0,1,11]]
const num = i => String(i).padStart(2,'0')
const app = express()
app.get('/favicon.ico', (_,res)=>res.status(204).end())
app.use(express.static(course))
async function main(){
  assert(fs.existsSync(path.join(course,entry)), 'Missing index.html')
  const server = app.listen(0,'127.0.0.1')
  let browser, label = 'startup'
  const errors = []
  try {
    await once(server,'listening')
    const url = 'http://127.0.0.1:' + server.address().port + '/' + encodeURIComponent(entry)
    browser = await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium', args:['--disable-dev-shm-usage']})
    const make = async (mobile=false) => {
      const page = await browser.newPage({viewport: mobile ? {width:390,height:844} : {width:1440,height:950}, isMobile:mobile, hasTouch:mobile, locale:'en-GB', serviceWorkers:'block'})
      page.setDefaultTimeout(12000)
      page.on('pageerror', e => errors.push([label,e.message]))
      page.on('response', r=>{if(r.status()>=400)errors.push([label,r.status(),r.url()])})
      return page
    }
    const meta = async (page, lang, n) => {
      const name = num(n)+'-'+lang
      const rel = lang+'/'+name+'.mp4'
      await page.waitForFunction(rel=>{
        const v=document.querySelector('video')
        return v.currentSrc.endsWith('/'+rel) && (v.readyState>=1 || !!v.error)
      },rel)
      const result = await page.evaluate(async () => {
        const $=s=>document.querySelector(s), v=$('video')
        const image=new Image()
        image.src=v.poster
        await image.decode()
        return {lang:document.documentElement.lang, title:$('h1').textContent, role:$('#role').textContent,
          selected:$('nav button[aria-current="true"] b')?.textContent,
          transcript:[...document.querySelectorAll('#lines button span')].map(e=>e.textContent),
          error:v.error?.message, dimensions:[v.videoWidth,v.videoHeight],duration:v.duration,
          poster:!!image.naturalWidth && image.naturalWidth*9===image.naturalHeight*16,
          download:$('#download').getAttribute('href'),capt:$('#capt').getAttribute('href'),
          current:v.currentSrc===$('#download').href,manual:$('#manual').href,
          sheet:$('#sheet').getAttribute('href'), sheetLabel:$('#sheet').textContent,
          width:document.documentElement.scrollWidth-window.innerWidth}
      })
      const expected = require(path.join(root,num(n)+'.json')), k=languages.indexOf(lang)
      assert(!result.error, result.error)
      assert.equal(result.lang,lang)
      assert.equal(result.title,expected.title[k])
      assert(result.role.includes(expected.role[k]))
      assert.equal(result.selected,num(n))
      assert.deepEqual(result.dimensions,[1920,1080])
      assert(Math.abs(result.duration-(n?128:198))<.1,'Unexpected duration '+result.duration)
      assert(result.current && result.poster)
      assert.equal(result.download,rel)
      assert.equal(result.capt,rel.replace(/mp4$/,'srt'))
      assert(result.sheetLabel && result.sheet==='week-'+lang+'.html')
      assert(!result.manual.includes('undefined') && result.manual.startsWith('https://github.com/yigini/soilfer-lims/'))
      assert(result.width<=1,'Horizontal overflow '+result.width)
      const subtitles=fs.readFileSync(path.join(course,result.capt),'utf-8').trim().split(/\r?\n\r?\n/).map(x=>x.split(/\r?\n/).slice(2).join(' '))
      assert.deepEqual(result.transcript,subtitles)
      assert.equal(result.transcript.length,n?24:38)
    }
    const quiz = async (page,lang,n) => {
      const q=questions[num(n)][languages.indexOf(lang)]
      const results=await page.evaluate(([prompt,correct,incorrect,reason])=>{
        const choices=[...document.querySelectorAll('#answers button')]
        if(choices.length!==2 || document.querySelector('#quiz h2').textContent!==prompt)throw Error('Incorrect question')
        const feedback=document.querySelector('#feedback')
        const fresh=!feedback.textContent
        return [fresh,...[incorrect,correct].map(item=>{
          const button=choices.find(e=>e.textContent===item)
          button.click()
          return [button.dataset.ok,feedback.textContent.endsWith(reason),choices.filter(e=>e.dataset.ok).length]
        })]
      },q)
      assert.deepEqual(results,[true,['no',true,1],['yes',true,1]])
    }
    const seek = async page => {
      await page.locator('summary').click()
      await page.locator('#lines button').nth(6).click()
      const expectPlaying = async target=>{
        await page.waitForFunction(t=>{
          const v=document.querySelector('video')
          return v.readyState>=2 && !v.seeking && !v.paused && v.currentTime>=t-.01 && v.currentTime<t+4
        },target)
        await page.locator('video').evaluate(v=>v.pause())
      }
      await expectPlaying(33)
      await page.waitForFunction(()=>document.querySelectorAll('#lines button')[6].getAttribute('aria-current')==='true')
      await page.locator('#back').click()
      await expectPlaying(23)
      await page.locator('summary').click()
    }
    const screenshot=async (page,variant)=>{
      await page.evaluate(()=>window.scrollTo(0,0))
      await page.mouse.move(1,1)
      await page.waitForFunction(()=>document.querySelector('video').readyState>=2)
      if(process.env.FILM)await page.screenshot({path:path.join(process.env.FILM, 'launch','player-'+variant+'.png'),fullPage:true})
    }
    const desktop=await make()
    await desktop.goto(url,{waitUntil:'domcontentloaded'})
    assert.equal(await desktop.locator('#lang option').count(),5)
    let count=0
    for(const [k,lang] of languages.entries()){
      label=lang+' entry'
      if(k)await desktop.selectOption('#lang',String(k))
      await meta(desktop,lang,0)
      if(!k)await screenshot(desktop,'desktop')
      const week=await desktop.request.get(new URL('week-'+lang+'.html',url).href)
      assert.equal(week.status(),200)
      const pdf = await desktop.request.get(new URL('week-'+lang+'.pdf',url).href)
      assert.equal(pdf.status(),200)
      assert.equal(pdf.headers()['content-type'],'application/pdf')
      for(let n=0;n<14;n++){
        label=num(n)+'-'+lang
        if(n){
          await desktop.locator('nav button').nth(n).click()
          await meta(desktop,lang,n)
        }
        await quiz(desktop,lang,n)
        count++
      }
      label=lang+' role filters'
      for(const i of [1,2,3,4,5,0]){
        await desktop.selectOption('#filter',String(i))
        assert.deepEqual(await desktop.locator('nav button b').allTextContents(),roles[i].map(num))
        await desktop.locator('nav button').nth(-2).click()
        await desktop.locator('#next').click()
        assert.equal(await desktop.locator('nav button[aria-current=true] b').textContent(),num(roles[i].at(-1)))
        assert(await desktop.locator('#next').isHidden())
      }
      label=lang+' transcript + replay'
      await desktop.locator('nav button').first().click()
      await meta(desktop,lang,0)
      await seek(desktop)
      if(k!==languages.length-1){
        const position=await desktop.locator('video').evaluate(v=>v.currentTime)
        await desktop.selectOption('#lang',String(k+1))
        await meta(desktop,languages[k+1],0)
        await desktop.waitForFunction(t=>Math.abs(document.querySelector('video').currentTime-t)<.1,position)
        await desktop.selectOption('#lang',String(k))
        await meta(desktop,lang,0)
      }
      console.log(lang+' verified 14 videos, posters, transcripts and quizzes, all roles, next, seek and replay')
    }
    const mobile=await make(true)
    label='mobile'
    await mobile.goto(url+'#es-419',{waitUntil:'domcontentloaded'})
    await meta(mobile,'es-419',0)
    await screenshot(mobile,'mobile')
    await mobile.selectOption('#filter','3')
    await mobile.locator('nav button').nth(4).click()
    await meta(mobile,'es-419',9)
    await quiz(mobile,'es-419',9)
    await seek(mobile)
    await screenshot(mobile,'mobile-seek')
    assert.equal(count,70)
    assert.deepEqual(errors,[])
    console.log('PASS',count,'videos')
  }catch(e){console.error('Failed at',label,errors);throw e}
  finally{if(browser)await browser.close();server.close();server.closeAllConnections?.()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
