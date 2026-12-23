/** Real Chromium and the built styles: a link with its own text colour keeps it under the cursor, in every theme. */
const fs = require('node:fs'), path = require('node:path');
const { chromium } = require('playwright');
const client = path.resolve(__dirname, '../../../client');

test('the active side menu entry stays readable under the cursor in every theme', async () => {
    const assets = path.join(client, 'dist/assets');
    const css = fs.readFileSync(path.join(assets, fs.readdirSync(assets).find(name => /^index-.*\.css$/.test(name))), 'utf8');
    const app = fs.readFileSync(path.join(client, 'src/App.jsx'), 'utf8');
    const active = app.match(/isActive\s*\?\s*'(bg-\[var\(--sf-side-active\)\][^']+)'/)[1];
    const themes = [...new Set(['default', ...[...css.matchAll(/data-theme="?([a-z-]+)"?\]/g)].map(match => match[1])])];
    expect(themes.length).toBeGreaterThan(5);
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        await page.setContent(`<style>${css}</style><style>*{transition:none!important}</style>
            <aside style="background:var(--sf-sidebar)"><a id="menu" href="#" class="${active}">Sample Reception</a></aside>
            <p><a id="button" href="#" class="bg-blue-600 text-white">Open</a></p><p><a id="plain" href="#">Plain link</a></p><p id="away">-</p><i id="focus" style="color:var(--sf-focus)">-</i>`);
        const read = id => page.$eval(id, node => {
            const style = getComputedStyle(node);
            const light = colour => colour.match(/[\d.]+/g).slice(0, 3).map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
                .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
            const [a, b] = [light(style.color), light(style.backgroundColor)].sort((x, y) => y - x);
            return { colour: style.color, contrast: (a + 0.05) / (b + 0.05) };
        });
        const problems = [];
        for (const theme of themes) for (const appearance of ['light', 'dark']) {
            await page.evaluate(([name, mode]) => { Object.assign(document.documentElement.dataset, { theme: name, appearance: mode }); }, [theme, appearance]);
            for (const id of ['#menu', '#button', '#plain']) {
                await page.hover('#away');
                const before = await read(id);
                await page.hover(id);
                const under = await read(id);
                const expected = id === '#plain' ? (await read('#focus')).colour : before.colour;
                if (under.colour !== expected) problems.push(`${theme}/${appearance} ${id}: ${before.colour} -> ${under.colour}`);
                if (id === '#menu' && under.contrast < 4.5) problems.push(`${theme}/${appearance} ${id}: contrast ${under.contrast.toFixed(1)}`);
            }
        }
        expect(problems).toEqual([]);
    } finally { await browser.close(); }
}, 60000);
