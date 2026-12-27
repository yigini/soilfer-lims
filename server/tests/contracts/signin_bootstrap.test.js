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

async function phone(locale, options = {}) {
    const page = await browser.newPage({ locale, viewport: { width: 360, height: 740 }, baseURL: origin, ...options });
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

// WCAG relative luminance of the opaque sRGB colours rendered by Chromium.
function contrast(foreground, background) {
    const luminance = colour => {
        const [, r, g, b] = colour.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
        const linear = [r, g, b].map(c => c / 255)
            .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };
    const a = luminance(foreground), b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function checkFocus(control, { text = false } = {}) {
    expect(await control.isVisible()).toBe(true);
    const focus = await control.evaluate(el => {
        const css = getComputedStyle(el);
        // The offset outline sits on the surrounding page or dialog surface.
        let parent = el.parentElement;
        while (getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement;
        const surfaces = [getComputedStyle(parent).backgroundColor];
        // The toggle also overlaps the password input.
        if (el.previousElementSibling?.matches('#password')) {
            surfaces.push(getComputedStyle(el.previousElementSibling).backgroundColor);
        }
        return {
            visible: el.matches(':focus-visible'), surfaces, colour: css.color,
            outline: css.outlineColor, style: css.outlineStyle,
            width: parseFloat(css.outlineWidth), offset: parseFloat(css.outlineOffset)
        };
    });
    expect(focus.visible).toBe(true);
    for (const surface of focus.surfaces) {
        expect(contrast(focus.outline, surface)).toBeGreaterThanOrEqual(3);
    }
    expect(focus.style).toBe('solid');
    expect(focus.width).toBeGreaterThanOrEqual(2);
    expect(focus.offset).toBeGreaterThanOrEqual(2);
    if (text) expect(contrast(focus.colour, focus.surfaces[0])).toBeGreaterThanOrEqual(4.5);
}

const keyboardCases = locales.flatMap(locale => ['light', 'dark'].map(mode => [locale, mode]));
test.each(keyboardCases)('%s %s recovery and password visibility work by keyboard with the language request pending', async (locale, mode) => {
    const page = await phone(locale, { isMobile: true, hasTouch: true, colorScheme: mode });
    const copy = require('../../../client/src/translations/' + locale + '.json').login;
    try {
        let pending;
        await page.addInitScript(mode => sessionStorage.setItem('soilfer.appearance.session.v2',
            JSON.stringify({ subjectId: 'anonymous', themeId: 'soilfer-classic', mode })), mode);
        await page.route('/api/public/branding', route => route.fulfill({ json: {
            branding: { contactEmail: 'support@example.org' }
        } }));
        await page.route(bootstrap, route => { pending = route; });
        await page.goto('/login', { waitUntil: 'domcontentloaded' });
        const support = page.getByRole('link', { name: copy.support });
        await support.waitFor();
        expect(await page.locator('html').getAttribute('data-appearance')).toBe(mode);
        await page.locator('#username').fill('reader');
        await page.keyboard.press('Tab');
        const recovery = page.getByRole('button', { name: copy.forgotPassword });
        await checkFocus(recovery, { text: true });
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: copy.resetTitle });
        await dialog.waitFor();
        expect(await dialog.innerText()).toContain(copy.staffInstructions);
        expect(await dialog.innerText()).toContain(copy.managerInstructions);
        await pending.fulfill({ json: { languages: [{ code: 'en', name: 'English' }], brandingDefaultLanguage: 'en' } });
        await page.getByText(copy.updatingLanguages).waitFor({ state: 'hidden' });
        expect(await page.locator('html').getAttribute('lang')).toBe(locale);
        await checkFocus(dialog.getByRole('link'), { text: true });
        await page.keyboard.press('Tab');
        await checkFocus(dialog.getByRole('button', { name: copy.close }));
        for (const key of ['Tab', 'Shift+Tab', 'Shift+Tab']) {
            await page.keyboard.press(key);
            expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
        }
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await recovery.and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Tab');
        expect(await page.locator('#password').evaluate(el => el === document.activeElement)).toBe(true);
        await page.keyboard.press('Tab');
        expect(await page.locator(':focus').getAttribute('aria-label')).toBe(copy.showPassword);
        await checkFocus(page.getByRole('button', { name: copy.showPassword }));
        await page.keyboard.press('Enter');
        expect(await page.locator('#password').getAttribute('type')).toBe('text');
        expect(await page.locator(':focus').getAttribute('aria-label')).toBe(copy.hidePassword);
        await page.keyboard.press('Space');
        expect(await page.locator('#password').getAttribute('type')).toBe('password');
        await page.keyboard.press('Tab'); // Sign in
        await page.keyboard.press('Tab');
        await checkFocus(support, { text: true });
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
