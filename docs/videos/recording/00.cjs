// The explainer also uses frame references from individual role walkthroughs.
module.exports = async function ({page, go, login, shot}) {
  await login('manager1')
  await go('/admin/audit')
  await page.locator('tbody tr').first().waitFor()
  await page.waitForTimeout(600)
  await shot('history',page.locator('main h1').first())
}
