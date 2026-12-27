const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const { chromium } = require('playwright');
const prisma = require('../../prisma');
const policy = require('../../services/policyService');
const { JWT_SECRET } = require('../../config/auth');
const en = require('../../../client/src/translations/en.json');

// The built client and real practice API share this suite's disposable lab.
let server, browser, origin;
beforeAll(async () => {
    const previous = process.env.SERVE_CLIENT;
    process.env.SERVE_CLIENT = 'true';
    try {
        const app = require('../../app');
        server = await new Promise(resolve => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        origin = 'http://127.0.0.1:' + server.address().port;
        browser = await chromium.launch();
    } finally {
        if (previous === undefined) delete process.env.SERVE_CLIENT;
        else process.env.SERVE_CLIENT = previous;
    }
});

afterAll(async () => {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await prisma.$disconnect();
});

async function managerPage({ presetCode, simple = false, auditor = true, locale = 'en' }) {
    const id = randomUUID(), labId = 'P-' + id.slice(0, 8);
    await prisma.lab.create({ data: {
        id: labId, code: labId, name: 'Training lab', country: 'TEST', timezone: 'Africa/Tunis',
        settings: JSON.stringify({ analysisScope: { codes: ['PH_H2O'] } })
    } });
    const user = await prisma.user.create({ data: {
        id, username: 'practice-' + id, role: 'LAB_MANAGER', labId, email: id + '@example.test',
        password: 'fixture', isActive: true, mustChangePassword: false
    } });
    await policy.change(user, labId, { presetCode, reason: 'Set up training lab', changes: [
        { key: 'numbers.decimalSeparator', value: ',' },
        { key: 'workflow.mode', value: simple ? 'SIMPLE' : 'ADVANCED' },
        { key: 'workflow.simpleAuditorOk', value: auditor }
    ] });
    const page = await browser.newPage({ baseURL: origin, viewport: { width: 360, height: 740 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(7500);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.addInitScript(({ token, user, locale }) => {
        localStorage.setItem('token', token);
        localStorage.setItem('user', JSON.stringify(user));
        sessionStorage.setItem('soilfer_locale_override', locale);
    }, { token: jwt.sign({ id, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '10m' }), user, locale });
    return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const next = page => button(page, 'Next');
async function enterReadings(page, first, second) {
    await page.goto('/setup/practice');
    for (let i = 0; i < 3; i++) await next(page).click();
    await page.locator('input').first().fill(first);
    if (second) {
        await page.locator('input').last().fill(second);
        await button(page, 'Check these readings').click();
        await page.getByTestId('practice-outcome').waitFor();
    }
}

test('Strict blocks a failed duplicate until the current pair passes, and the example explains its value', async () => {
    const page = await managerPage({ presetCode: 'ISO17025_STRICT' });
    await enterReadings(page, '5,03', '8,03');
    const outcome = page.getByTestId('practice-outcome');
    expect(await outcome.innerText()).toContain(en.setupPractice.results.failBlock);
    expect(await next(page).isDisabled()).toBe(true);
    await page.locator('input').last().fill('5,04');
    expect(await next(page).isDisabled()).toBe(true);
    await button(page, 'Check these readings').click();
    await page.getByText(en.setupPractice.results.pass).waitFor();
    await next(page).click();
    await next(page).click();
    expect(await page.getByTestId('practice-certificate').innerText()).toContain('5,03');
    expect(await page.getByText(en.setupPractice.certificate.example).isVisible()).toBe(true);
    await button(page, 'Back').click();
    await button(page, 'Back').click();
    await page.locator('input').last().fill('8,03');
    expect(await next(page).isDisabled()).toBe(true);
    await page.goto('/setup/wizard?step=qc');
    await button(page, en.setupWizard.qc.changePreset).click();
    await page.waitForURL(/step=rules/);
    await page.close();
});

test.each([true, false])('Simple respects auditor requirement %s independently of a relaxed QC warning', async auditor => {
    const page = await managerPage({ presetCode: 'BASIC', simple: true, auditor });
    const message = auditor ? en.setupWizard.team.auditorRequired : en.auditorOk.stepOff;
    for (const step of ['team', 'ready']) {
        await page.goto('/setup/wizard?step=' + step);
        await page.getByText(message, { exact: true }).waitFor();
    }
    await enterReadings(page, '5,03', '8,03');
    expect(await page.getByTestId('practice-outcome').innerText()).toContain(en.setupPractice.results.failWarn);
    await next(page).click();
    await page.getByText(message, { exact: true }).waitFor();
    await next(page).click();
    await page.getByTestId('practice-certificate').waitFor();
    expect(await page.getByText(en.setupPractice.certificate.audited).isVisible()).toBe(auditor);
    await page.close();
});

test('practice without a duplicate accepts a single reading in the lab number format', async () => {
    const page = await managerPage({ presetCode: 'ADVISORY' });
    await enterReadings(page, 'abc');
    await button(page, 'Use this reading').click();
    expect(await next(page).isDisabled()).toBe(true);
    await page.locator('input').first().fill('6,43');
    await button(page, 'Use this reading').click();
    await next(page).click();
    await next(page).click();
    expect(await page.getByTestId('practice-certificate').innerText()).toContain('6,43');
    await page.close();
});

test.each(['fr', 'pt', 'es', 'es-419'])('%s shows the local auditor requirement and the direct preset action on a phone', async locale => {
    const labels = require('../../../client/src/translations/' + locale + '.json');
    const page = await managerPage({ presetCode: 'BASIC', simple: true, locale });
    await page.goto('/setup/wizard?step=ready');
    await page.getByText(labels.setupWizard.team.auditorRequired, { exact: true }).waitFor();
    await page.goto('/setup/wizard?step=qc');
    await button(page, labels.setupWizard.qc.changePreset).click();
    await page.waitForURL(/step=rules/);
    await page.close();
});
