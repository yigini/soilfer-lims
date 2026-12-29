// The seed has expected bags but no Kobo connection. Add a pair of fictional,
// previously imported records to the isolated demo COPY only. Nothing syncs.
function addFieldRecords(databasePath) {
  const assert = require('node:assert/strict')
  const Database = require('../../../server/node_modules/better-sqlite3')
  const db = new Database(databasePath, { fileMustExist: true })
  try {
    db.transaction(() => {
      const survey = 'PRJ-DEMO-2026'
      const form = 'DEMO-TOPSOIL'
      const origin = 'https://kobo.invalid'
      assert.deepEqual(db.prepare('SELECT id, name FROM Lab').all(), [{ id: 'DEMO', name: 'Demo Soil Lab' }])
      assert.deepEqual(db.prepare('SELECT code FROM Project').all(), [{ code: survey }])
      assert.equal(db.prepare('SELECT count(*) FROM KoboConfig').pluck().get(), 0)
      db.prepare(`INSERT INTO KoboConfig
        (id, labId, projectCode, formId, koboServerUrl, apiToken, isActive, updatedAt)
        VALUES ('video-demo-offline', 'DEMO', ?, ?, ?, '', 0, CURRENT_TIMESTAMP)`).run(survey, form, origin)
      for (const n of [18, 19]) {
        const id = 'FIELD-2026-0' + n
        const sample = db.prepare(`SELECT metadata FROM Sample WHERE originalId = ? AND
          projectCode = ? AND status = 'EXPECTED' AND assignedLab = 'DEMO'`).get(id, survey)
        assert.ok(sample, 'Chapter 4 needs the two expected demo bags')
        const metadata = JSON.parse(sample.metadata || '{}')
        assert.equal(metadata.kobo_id, undefined)
        const record = { ...metadata, sourceServerUrl: origin, sourceFormId: form, kobo_id: n,
          site_id: 'DEMO-POINT-0' + n, depth: 'D1', surveyor: 'Demo Field Team',
          collected_at: '2026-12-18', submission_time: '2026-12-18T16:00:00Z' }
        db.prepare('UPDATE Sample SET metadata = ?, depthTopCm = 0, depthBottomCm = 20 WHERE originalId = ?')
          .run(JSON.stringify(record), id)
      }
    })()
  } finally { db.close() }
}

module.exports = async function ({ page, shot, click, login, databasePath }) {
  addFieldRecords(databasePath)
  const centre = async locator =>
    locator.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
  const receive = page.locator('aside nav a[href="/reception"]')
  const fieldPage = page.getByTestId('field-check-page')
  const fieldRows = page.getByTestId('field-check-row')
  const filter = fieldPage.getByRole('checkbox').first()
  const panel = page.getByTestId('field-check-panel')
  const defaults = page.getByTestId('batch-defaults')
  const add = page.getByTestId('open-awaiting-picker')
  const paste = page.getByTestId('picker-paste')
  const tick = page.getByRole('button', { name: /Tick these|Cocher ceux-ci|Marcar estes/i })
  const include = page.getByRole('button', { name: /Add 2 to the box|Ajouter 2 à la boîte|Adicionar 2 à caixa/i })
  const submit = page.getByRole('button', { name: /Submit Consignment|Soumettre le lot|Enviar remessa/i })
  const print = page.getByRole('button', { name: /Print Sample Labels|Imprimer les étiquettes d’échantillons|Imprimir etiquetas de amostras/i })

  await login('reception1')
  await shot('reception', receive)
  await click(receive)
  await shot('kobo', page.getByTestId('kobo-check-card'))
  await click(page.getByTestId('kobo-check-card'))
  await shot('check', page.getByTestId('field-check-id-error-count'))
  await shot('filter', filter)
  await filter.uncheck()
  await shot('rows', fieldRows.first().locator('td').first())
  await click(fieldRows.first())
  await shot('compare', panel.locator('dl'))
  await click(panel.getByRole('button').first())
  await click(fieldPage.locator('a[href="/reception"]'))
  const mode = page.getByRole('button', { name: /Project Sample|Échantillon de projet|Amostra de projeto/i })
  await shot('session', mode)
  await click(mode)
  await click(page.getByRole('button', { name: /National Topsoil Fertility Survey/ }))
  await shot('box', page.getByTestId('receive-project-box'))
  await click(page.getByTestId('receive-project-box'))
  const delivery = page.getByTestId('box-first-row').locator('+ div')
  await delivery.locator('input').nth(0).fill('DEMO-BOX-018')
  await delivery.locator('input').nth(1).fill('Demo Field Courier')
  await delivery.locator('input').nth(2).fill('2')
  await shot('count', delivery.locator('input').nth(2))
  await shot('bundle', defaults.locator('select').first())
  const pass = page.getByRole('button', { name: /Mark all OK/ })
  await centre(pass)
  await click(pass)
  await shot('condition', pass)
  const land = page.locator('[data-field-key="landUse"] select')
  const date = page.locator('[data-field-key="samplingDate"] input')
  const depth = page.locator('[data-field-key="samplingDepth"] input')
  const composite = page.locator('[data-field-key="composite"] select')
  if (await land.isVisible()) await land.selectOption('Cropland')
  if (await date.isVisible()) await date.fill('2026-12-18')
  if (await depth.count()) {
    await depth.first().fill('0')
    await depth.last().fill('20')
  }
  if (await composite.isVisible()) await composite.selectOption('false')
  await centre(add)
  await shot('picker', add)
  await click(add)
  await paste.fill('FIELD-2026-018\nFIELD-2026-019')
  await shot('paste', tick)
  await click(tick)
  await include.waitFor()
  await shot('choose', include)
  await click(include)
  await centre(defaults)
  await defaults.locator('input[type=number]').fill('600')
  await defaults.locator('select').nth(1).selectOption('DRY')
  const apply = defaults.locator('button').last()
  await shot('apply', apply)
  await click(apply)
  await centre(submit)
  await shot('review', page.locator('tr').filter({ hasText: 'FIELD-2026-018' }).first())
  await shot('submit', submit)
  await click(submit)
  await shot('receipt', print)
  await click(print)
  await page.getByTestId('label-preview').waitFor()
  await shot('labels', page.getByTestId('label-print'))
  const recorded = page.waitForResponse(r => r.url().endsWith('/api/samples/labels/print') && r.ok())
  await click(page.getByTestId('label-print'))
  await recorded
}
