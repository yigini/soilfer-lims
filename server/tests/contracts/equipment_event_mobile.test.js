const path = require('node:path');
const { chromium } = require('playwright');

test('failed calibration stays reachable above the phone navigation and saves by touch', async () => {
    const dist = path.resolve(__dirname, '../../../client/dist');
    const manager = { id: 'manager', username: 'manager', role: 'LAB_MANAGER', labId: 'lab', language: 'en' };
    const meter = { id: 'meter', labId: 'lab', name: 'Bench pH Meter', assetType: 'PH_METER', status: 'IN_SERVICE',
        readiness: 'READY', qualification: {}, createdAt: '2026-01-01', events: [], scheduleRules: [] };
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
        await page.addInitScript(actor => {
            localStorage.setItem('user', JSON.stringify(actor));
            localStorage.setItem('token', 'test-session');
        }, manager);
        const saved = [];
        await page.route('**/*', route => {
            const request = route.request();
            const { pathname } = new URL(request.url());
            if (pathname === '/equipment') return route.fulfill({ path: path.join(dist, 'index.html') });
            if (/^\/assets\/[\w.-]+\.(js|css)$/.test(pathname)) return route.fulfill({ path: path.join(dist, pathname) });
            if (pathname === '/api/auth/me') return route.fulfill({ json: manager });
            if (pathname === '/api/equipment') return route.fulfill({ json: [meter] });
            if (pathname === '/api/equipment/meter') return route.fulfill({ json: meter });
            if (pathname === '/api/equipment/events' && request.method() === 'POST') saved.push(request.postDataJSON());
            return route.fulfill({ json: {} });
        });
        await page.goto('http://localhost/equipment');
        await page.getByText(meter.name, { exact: true }).tap();
        const open = page.getByRole('button', { name: 'Calibration Task' });
        const form = page.locator('form');
        for (const action of ['Cancel', 'Save']) {
            await open.tap();
            await form.locator('input[required]:not([type=date])').fill('Certificate 123');
            await form.getByRole('button', { name: 'FAIL', exact: true }).tap();
            await form.getByText(/OUT OF SERVICE/).waitFor();
            const target = form.getByRole('button', { name: action, exact: true });
            expect(await target.evaluate(node => {
                const r = node.getBoundingClientRect();
                return [1, r.height / 2, r.height - 1].every(y =>
                    node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + y)));
            })).toBe(true);
            await target.tap();
            await form.waitFor({ state: 'detached' });
        }
        expect(saved).toEqual([expect.objectContaining({ equipmentId: meter.id, outcome: 'FAIL', summary: 'Certificate 123' })]);
    } finally { await browser.close(); }
}, 60000);
