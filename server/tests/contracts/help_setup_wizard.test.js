// The setup wizard Help guide is published in all five languages, appears on the
// /setup screens, stays visible to signed-in users only, and is bound in the
// release manifest.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const help = require('../../services/helpContentService');
const prisma = require('../../prisma');

const id = 'admin-setup-wizard';
const locales = ['en', 'fr', 'pt', 'es', 'es-419'];
const manager = { id: 'help-setup-reader', role: 'LAB_MANAGER', labId: 'DEMO' };
const dataDir = path.resolve(__dirname, '../../data/help');
const registry = locale => JSON.parse(fs.readFileSync(path.join(dataDir, `content.${locale}.json`), 'utf8'));

afterAll(async () => { await prisma.$disconnect(); });

test.each(locales)('%s setup wizard guide is published and readable without English fallback', async locale => {
    const authored = registry(locale).articles.find(a => a.id === id);
    expect(authored).toBeDefined();
    expect(authored.steps.length).toBeGreaterThanOrEqual(3);
    if (locale !== 'en') expect(authored.title).not.toBe(registry('en').articles.find(a => a.id === id).title);
    const served = await help.getArticleById(id, manager, locale);
    expect(served).not.toBeNull();
    expect(served.isFallback).toBe(false);
    expect(served.title).toBe(authored.title);
    expect(served.steps).toEqual(authored.steps);
});

test.each(['/setup', '/setup/wizard'])('%s recommends the setup wizard guide', async route => {
    const context = await help.getContextHelp({ route, user: manager, locale: 'en' });
    expect(context.availability).toBe('AVAILABLE');
    expect(context.articles.some(a => a.id === id)).toBe(true);
});

test('the setup wizard guide is not public', async () => {
    expect(await help.getArticleById(id, null, 'en')).toBeNull();
});

test('the release manifest binds the guide to all five translations and both setup routes', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'RELEASE_MANIFEST_v1.json'), 'utf8'));
    const entry = manifest.articles.find(a => a.id === id);
    expect(entry.approvedLocales.slice().sort()).toEqual(locales.slice().sort());
    expect(entry.mappedRoutes.slice().sort()).toEqual(['/setup', '/setup/wizard']);
    for (const locale of locales) {
        const a = registry(locale).articles.find(a => a.id === id);
        const payload = { title: a.title, summary: a.summary, steps: a.steps, success: a.success, caution: a.caution };
        expect(entry.localeHashes[locale]).toBe(crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
    }
});
