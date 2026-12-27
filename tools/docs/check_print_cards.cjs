'use strict';
// Run after mdbook build and the server's Playwright/Poppler install.
const { chromium } = require('../../server/node_modules/playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
    const book = path.resolve(process.argv[2] || path.join(__dirname, '../../docs/book/book'));
    const cards = fs.readdirSync(path.join(book, 'print')).filter(file => file.endsWith('.html') && file !== 'index.html');
    assert.equal(cards.length, 6, 'Expected six printable cards and posters');
    const browser = await chromium.launch();
    try {
        // Keep the entire check local, including fonts, styles and diagrams.
        const origin = 'http://127.0.0.1';
        const page = await browser.newPage({ viewport: { width: 698, height: 1026 } });
        await page.emulateMedia({ media: 'print' });
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            const file = path.resolve(book, '.' + decodeURIComponent(url.pathname));
            return url.origin === origin && file.startsWith(book + path.sep) && fs.existsSync(file)
                ? route.fulfill({ path: file }) : route.abort();
        });
        for (const name of cards) {
            await page.goto(origin + '/print/' + name);
            await page.evaluate(() => document.fonts.ready);
            const card = page.locator('main .print-card');
            assert.equal(await card.count(), 1, name);
            const fits = await card.evaluate(root =>
                [...root.querySelectorAll('table, img, li, p'), root].every(node => node.scrollWidth <= node.clientWidth + 1)
                && [...root.querySelectorAll('img')].every(img => img.complete && img.naturalWidth > 0));
            assert.ok(fits, name + ': check diagram loading and horizontal overflow');
            const pdf = await page.pdf({ format: 'A4', scale: 1, displayHeaderFooter: false,
                margin: { top: '12.7mm', right: '12.7mm', bottom: '12.7mm', left: '12.7mm' } });
            const info = execFileSync('pdfinfo', ['-'], { input: pdf, encoding: 'utf8' });
            assert.match(info, /^Pages:\s+1\s*$/m, name + ': expected one A4 page');
            const text = execFileSync('pdftotext', ['-', '-'], { input: pdf, encoding: 'utf8' });
            assert.match(text, /Pilot support/i, name + ': missing final support line');
            console.log(name + ' fits one A4 page');
        }
    } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
