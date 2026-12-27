const { chromium } = require('playwright');
const { get } = require('node:http');
const { gunzipSync } = require('node:zlib');
const { once } = require('node:events');

const locales = ['en', 'es', 'es-419', 'fr', 'pt'];
const bootstrap = '/api/public/i18n/bootstrap';
let browser, server, origin;

beforeAll(async () => {
    process.env.SERVE_CLIENT = 'true';
    process.env.DISABLE_BACKGROUND_JOBS = 'true';
    server = require('../../app').listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch();
});

afterAll(async () => {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await require('../../prisma').$disconnect();
});

async function phone(locale) {
    const page = await browser.newPage({ locale, viewport: { width: 360, height: 740 }, baseURL: origin });
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
        ? route.continue() : route.abort());
    return page;
}

function read(resource, encoding) {
    return new Promise((resolve, reject) => {
        get(origin + resource, { headers: { 'Accept-Encoding': encoding } }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('error', reject);
            response.on('end', () => resolve({ headers: response.headers, body: Buffer.concat(chunks) }));
        }).on('error', reject);
    });
}

test('scripts and public translations negotiate gzip and leave the offline help pack uncompressed', async () => {
    const html = await read('/login', 'identity');
    const script = html.body.toString().match(/src="(\/assets\/index-[^"]+\.js)"/)[1];
    for (const resource of [script, bootstrap]) {
        const plain = await read(resource, 'identity');
        const gzip = await read(resource, 'gzip');
        expect(plain.headers['content-encoding']).toBeUndefined();
        expect(gzip.headers['content-encoding']).toBe('gzip');
        expect(gzip.headers.vary).toContain('Accept-Encoding');
        expect(gzip.body.length).toBeLessThan(plain.body.length);
        const decoded = gunzipSync(gzip.body);
        // Translation dictionaries are assembled concurrently, so keys may arrive in a different order.
        if (resource === bootstrap) expect(JSON.parse(decoded)).toEqual(JSON.parse(plain.body));
        else expect(decoded.equals(plain.body)).toBe(true);
    }
    const guides = await read('/api/help/pack', 'gzip');
    expect(guides.body.length).toBeGreaterThan(1024);
    expect(guides.headers['content-encoding']).toBeUndefined();
});

test.each(locales)('%s recovery and password visibility work by keyboard with the language request pending', async locale => {
    const page = await phone(locale);
    const copy = require('../../../client/src/translations/' + locale + '.json').login;
    try {
        let pending;
        await page.route(bootstrap, route => { pending = route; });
        await page.goto('/login', { waitUntil: 'domcontentloaded' });
        await page.locator('#username').fill('reader');
        await page.keyboard.press('Tab');
        expect(await page.locator(':focus').innerText()).toBe(copy.forgotPassword);
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: copy.resetTitle });
        await dialog.waitFor();
        expect(await dialog.innerText()).toContain(copy.staffInstructions);
        expect(await dialog.innerText()).toContain(copy.managerInstructions);
        await pending.fulfill({ json: { languages: [{ code: 'en', name: 'English' }], brandingDefaultLanguage: 'en' } });
        await page.getByText(copy.updatingLanguages).waitFor({ state: 'hidden' });
        expect(await page.locator('html').getAttribute('lang')).toBe(locale);
        for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
            await page.keyboard.press(key);
            expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
        }
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: copy.forgotPassword }).and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Tab');
        expect(await page.locator('#password').evaluate(el => el === document.activeElement)).toBe(true);
        await page.keyboard.press('Tab');
        expect(await page.locator(':focus').getAttribute('aria-label')).toBe(copy.showPassword);
        await page.keyboard.press('Enter');
        expect(await page.locator('#password').getAttribute('type')).toBe('text');
        expect(await page.locator(':focus').getAttribute('aria-label')).toBe(copy.hidePassword);
        await page.keyboard.press('Space');
        expect(await page.locator('#password').getAttribute('type')).toBe('password');
    } finally { await page.close(); }
});

test('a late anonymous 401 cannot discard a successful sign-in or start an admin request', async () => {
    const page = await phone('fr');
    const adminRequests = [];
    let pending;
    try {
        await page.route('/api/admin/languages', route => {
            adminRequests.push(route.request().url());
            return route.fulfill({ status: 401 });
        });
        await page.route(bootstrap, route => { pending = route; });
        await page.route('/api/auth/login', route => route.fulfill({ json: {
            token: 'new-session', user: { username: 'reader', role: 'VIEWER' }
        } }));
        await page.route('/api/**', route => {
            if ([bootstrap, '/api/auth/login', '/api/admin/languages'].includes(new URL(route.request().url()).pathname)) {
                return route.fallback();
            }
            return route.fulfill({ json: {} });
        });
        await page.goto('/login', { waitUntil: 'domcontentloaded' });
        await page.locator('#username').fill('reader');
        await page.locator('#password').fill('test');
        await page.locator('#password').press('Enter');
        await page.waitForURL('/', { waitUntil: 'commit' });
        await pending.fulfill({ status: 401 });
        await page.waitForLoadState('networkidle');
        expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('new-session');
        expect(adminRequests).toEqual([]);
    } finally { await page.close(); }
});

test('a failed public refresh offers retry without clearing credentials or changing the selected language', async () => {
    const page = await phone('en');
    let attempts = 0;
    try {
        await page.route(bootstrap, route => ++attempts === 1 ? route.abort() : route.fulfill({ json: {
            languages: [{ code: 'fr', name: 'Français' }], brandingDefaultLanguage: 'en',
            translations: { fr: { login: { title: 'Portail du laboratoire' } } }
        } }));
        await page.goto('/login');
        await page.locator('#username').fill('reader');
        await page.locator('#password').fill('kept');
        await page.getByTitle('Français').click();
        await page.getByRole('button', { name: 'Réessayer' }).click();
        await page.getByText('Portail du laboratoire').waitFor();
        expect(await page.locator('#username').inputValue()).toBe('reader');
        expect(await page.locator('#password').inputValue()).toBe('kept');
    } finally { await page.close(); }
});

test('an empty Help Centre offers the configured manual without a fabricated guide', async () => {
    const page = await phone('en');
    try {
        await page.route('/api/help/articles*', route => route.fulfill({ json: { success: true, articles: [] } }));
        await page.route('/api/public/branding', route => route.fulfill({ json: {
            branding: { manualUrl: 'https://docs.example.org/manual/' }
        } }));
        await page.goto('/help');
        await page.locator('#main a[href="https://docs.example.org/manual/"]').waitFor();
        expect(await page.locator('#main a[href^="/help/articles/"]').count()).toBe(0);
    } finally { await page.close(); }
});
