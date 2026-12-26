// Set up through the same manager screens as chapters 9 and 12.
// Samples 7 and 8 already have Olsen drafts. Use unstarted work on sample 5
// for the file import so no existing readings need to be cleared.
async function prepare({page, click, go, login}) {
  await login('manager1')
  await require('./12.cjs').register({page, click, go, shot:async () => {}})
  await go('/manager-queue')
  await page.locator('[data-tour="manager-queue-container"] button.group').first().waitFor()
  await page.waitForTimeout(600)
  const button = name => page.getByRole('button', {name})
  await click(button(/^Assign Work/))
  await click(page.locator('button[aria-label]').filter({hasText:'FIELD-2026-005'}))
  const row = page.locator('#ordered-analyses-table tbody tr').filter({hasText:/Olsen/i})
  await row.getByRole('checkbox').check()
  await page.locator('select:has(option:text-is("Assign to..."))').selectOption('tech1')
  await click(button(/^Assign Selected$/))
  await page.getByText('Assignment Successful', {exact:true}).waitFor()
  await click(button(/^OK$/))
  await login('tech1')
  await go('/workbench')
  const byId = id => page.getByTestId(id)
  await click(byId('my-runs-start'))
  await byId('start-run-analysis').selectOption('["P_OLSEN","DEMO"]')
  await byId('start-run-method').selectOption('GLOSOLAN_P_OLSEN')
  await byId('start-run-instrument').selectOption({label:'UV-Vis Spectrophotometer 01'})
  await byId('start-run-lrm-lot').selectOption({label:'LRM-DEMO-01 · LRM-2026-B1'})
  const sample = byId('start-run-form').locator('label').filter({hasText:/0005/})
  const code = (await sample.innerText()).trim()
  await sample.getByRole('checkbox').check()
  await click(byId('start-run-confirm'))
  await byId('worksheet-grid').getByText(/FIELD-2026-005/).first().waitFor()
  return code
}

// Synthetic teaching data for the fictional lab only.
function spectrum(sample) {
  const x = Array.from({length:876}, (_, i) => 4000 - i * 4)
  const peaks = [[3620,22,.12],[3370,185,.07],[2916,33,.03],[1635,42,.13],[1420,37,.08],[1035,86,.43],[900,27,.14],[795,20,.17],[694,27,.12],[536,30,.19]]
  const y = x.map(n => peaks.reduce((v,[centre,width,height]) =>
    v + height * Math.exp(-0.5 * ((n-centre)/width)**2), .17 + .004*Math.cos(n/12)).toFixed(4))
  return Buffer.from('Lab ID,'+x.join(',')+'\n'+sample+','+y.join(',')+'\n')
}

module.exports = async function (context) {
  const {page, shot, go, click} = context
  const code = await prepare(context)
  const byId = id => page.getByTestId(id)
  const button = name => page.getByRole('button', {name})
  const center = async (slug, target) => {
    await target.evaluate(node => node.scrollIntoView({block:'center', behavior:'instant'}))
    await shot(slug, target)
  }
  await center('run', byId('run-method-revision').first())
  const panel = byId('instrument-import-panel').locator('summary')
  await center('import', panel)
  await click(panel)
  await byId('import-template').selectOption({index:1})
  await center('mapping', byId('import-template'))
  await byId('import-file').setInputFiles({
    name:'demo-olsen.csv', mimeType:'text/csv',
    buffer:Buffer.from('Lab ID,P mg/kg,Dilution\n'+code+',20.4,1\nRINSE,0.01,1\n')
  })
  await shot('file', byId('import-file'))
  await shot('preview', byId('import-preview'))
  await click(byId('import-preview'))
  const preview = byId('import-preview-results')
  await center('match', preview.locator('tr').filter({hasText:code}))
  await shot('unmatched', preview.locator('tr').filter({hasText:'RINSE'}))
  await shot('commit', byId('import-commit'))
  await click(byId('import-commit'))
  await preview.waitFor({state:'detached'})

  const workType = page.locator('select:has(option[value="EC"])').first()
  await workType.selectOption('EC')
  await center('paste', button(/^Paste Values$/))
  await click(button(/^Paste Values$/))
  await byId('paste-input').fill('FIELD-2026-007\t0.38')
  await shot('columns', byId('paste-input'))
  await shot('separator', byId('paste-delimiter'))
  await click(byId('paste-preview'))
  await shot('apply', byId('paste-apply'))
  await click(byId('paste-apply'))
  const seven = byId('worksheet-grid').locator('tr').filter({hasText:'FIELD-2026-007'})
  await page.waitForTimeout(1400)
  await center('draft', seven.locator('input[inputmode=decimal]'))
  const sampleCode = (await seven.locator('.sf-sample-id').innerText()).trim()

  await go('/spectral-library')
  const upload = button(/^Batch Upload/)
  await upload.waitFor()
  await shot('library', upload)
  await click(upload)
  const spectrometer = page.locator('select:has(option:text-matches("Demo MIR"))')
  await spectrometer.selectOption({label:'Demo MIR (MIR 01)'})
  await click(button(/^MIR DRIFTS$/))
  await center('instrument', spectrometer)
  const file = page.locator('input[type=file][accept*=".opus"]')
  await file.setInputFiles({name:'demo-mir.csv', mimeType:'text/csv', buffer:spectrum(sampleCode)})
  await center('spectrum', button(/^Read and preview$/))
  await click(button(/^Read and preview$/))
  const quantity = byId('spectral-quantity-field').locator('select')
  await quantity.selectOption('ABSORBANCE')
  await center('quantity', quantity)
  await center('upload', button(/^Upload$/))
  await click(button(/^Upload$/))
  await center('receipt', page.getByText('Spectra saved: 1.', {exact:true}))
}
