const path = require('node:path');
const { chromium } = require('playwright');
const spanish = require('../../../client/src/translations/es-419.json');
const english = require('../../../client/src/translations/en.json');
const dist = path.resolve(__dirname, '../../../client/dist');

// Exercise the built UI and CSS. All routes, including the origin, are local fixtures.
let browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

async function phone(role, language = 'en', width = 360) {
    const page = await browser.newPage({ baseURL: 'http://127.0.0.1', hasTouch: true, isMobile: true,
        viewport: { width, height: 740 }, serviceWorkers: 'block' });
    const user = { id: 'phone', role, username: 'phone', language, labId: role === 'SUPER_ADMIN' ? null : 'LAB-1' };
    await page.addInitScript(person => {
        localStorage.setItem('user', JSON.stringify(person));
        sessionStorage.setItem('soilfer_locale_override', person.language);
    }, user);
    await page.route('**/*', route => {
        const { pathname, searchParams } = new URL(route.request().url());
        if (route.request().isNavigationRequest()) return route.fulfill({ path: path.join(dist, 'index.html') });
        if (pathname.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, pathname) });
        if (pathname === '/api/audit-final') return route.fulfill({ json: {
            data: [{ action: 'STATUS_CHANGE', user: 'phone', details: 'Sample received', category: 'SYSTEM', time: 1000 }],
            meta: { page: Number(searchParams.get('page')), total: 60, totalPages: 2 }
        } });
        if (pathname === '/api/data-results') return route.fulfill({ json: {
            columns: [{ key: 'labId', label: 'Lab ID', frozen: true }, { key: 'originalId', label: 'Original ID' },
                { key: 'latitude', label: 'Latitude' }], data: []
        } });
        if (pathname === '/api/labs') return route.fulfill({ json: [
            { id: 'LAB-1', name: 'First lab' }, { id: 'LAB-2', name: 'Second lab' }
        ] });
        if (pathname.endsWith('/policies')) return route.fulfill({ json: {
            version: 1, registry: {}, presets: [], analyses: [], methodologies: [], overrides: [], history: []
        } });
        if (pathname.endsWith('/readiness')) return route.fulfill({ json: {
            mode: 'SIMPLE', counts: { block: 1 }, steps: [{ key: 'team', checks: [{ code: 'PERSON_AUDITS', status: 'block' }] }]
        } });
        return route.fulfill({ json: [] });
    });
    return page;
}

async function expectInView(control) {
    const box = await control.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(control.page().viewportSize().width);
}

test('the Spanish audit search fits a sample ID, with focusable results and named page controls', async () => {
    const page = await phone('SUPER_ADMIN', 'es-419');
    await page.goto('/admin/audit');
    const input = page.getByRole('textbox', { name: spanish.auditSection.searchLogs });
    await input.waitFor();
    await expectInView(input);
    await input.fill('FIELD-2026-012');
    expect(await input.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.keyboard.press('Tab');
    const region = page.getByRole('region', { name: spanish.auditSection.title });
    expect(await region.evaluate(node => node === document.activeElement)).toBe(true);
    const previous = page.getByRole('button', { name: spanish.common.previous, exact: true });
    const next = page.getByRole('button', { name: spanish.common.next, exact: true });
    await page.getByText('Sample received').waitFor();
    expect(await previous.isDisabled()).toBe(true);
    const second = page.waitForRequest(req => req.url().includes('/audit-final?') && new URL(req.url()).searchParams.get('page') === '2');
    await next.tap();
    expect(new URL((await second).url()).searchParams.get('search')).toBe('FIELD-2026-012');
    await page.close();
});

test('Data Results shows exports and column choices without horizontal scrolling, including default columns', async () => {
    const page = await phone('VIEWER');
    await page.goto('/data-results');
    const button = name => page.getByRole('button', { name, exact: true });
    await button(english.dataResults.columns).waitFor();
    await expectInView(button(english.dataResults.exportExcel));
    await button(english.dataResults.columns).tap();
    const latitude = page.getByRole('checkbox', { name: 'Latitude' });
    await latitude.waitFor();
    for (const box of await page.getByRole('checkbox').all()) await expectInView(box);
    expect(await latitude.isChecked()).toBe(true);
    const heading = page.getByRole('columnheader', { name: /latitude/i });
    await heading.waitFor();
    await latitude.tap();
    await heading.waitFor({ state: 'detached' });
    await latitude.tap();
    await heading.waitFor();
    await page.close();
});

test('the auditor setup check offers both the team step and Policies for the selected lab', async () => {
    const page = await phone('SUPER_ADMIN', 'en', 390);
    await page.goto('/setup/wizard?step=ready&labId=LAB-2');
    const line = page.getByRole('listitem').filter({ hasText: 'Add an auditor' });
    const policies = line.getByRole('link', { name: english.policies.title });
    await policies.waitFor();
    await expectInView(policies);
    expect(await policies.getAttribute('href')).toBe('/lab-policies?labId=LAB-2');
    expect(await line.getByText(english.setupWizard.ready.goThere).getAttribute('href')).toContain('step=team');
    await policies.tap();
    await page.getByRole('heading', { name: english.policies.title, exact: true }).waitFor();
    expect(await page.getByRole('combobox', { name: english.policies.laboratory, exact: true }).inputValue()).toBe('LAB-2');
    await page.close();
});
