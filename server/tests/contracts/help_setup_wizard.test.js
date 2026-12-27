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

test.each(locales)('%s describes the Simple handoff on the setup, shared work and auditor screens', async locale => {
    const labels = require('../../../client/src/translations/' + locale + '.json');
    const wizard = await help.getArticleById(id, manager, locale);
    expect(wizard.steps.join(' ')).toContain(labels.labVersion.SIMPLE.title);
    expect(wizard.steps.join(' ')).toContain(labels.labVersion.ADVANCED.title);
    const manifest = require('../../data/help/RELEASE_MANIFEST_v1.json');
    for (const [route, articleId, role, label] of [
        ['/shared-workbench', 'bench-find', 'LAB_TECHNICIAN', labels.nav.sharedWorkbench],
        ['/auditor-ok', 'review-report', 'AUDIT_USER', labels.nav.auditorOk]
    ]) {
        const reader = { ...manager, role };
        const context = await help.getContextHelp({ route, user: reader, locale });
        expect(context.articles[0]).toMatchObject({ id: articleId, isFallback: false });
        const article = await help.getArticleById(articleId, reader, locale);
        expect(article.steps[0]).toContain(label);
        expect(await help.getArticleById(articleId, null, locale)).toBeNull();
        const entry = manifest.articles.find(a => a.id === articleId);
        expect(entry.mappedRoutes).toContain(route);
        const { title, summary, steps, success, caution } = registry(locale).articles.find(a => a.id === articleId);
        const payload = JSON.stringify({ title, summary, steps, success, caution });
        expect(entry.localeHashes[locale]).toBe(crypto.createHash('sha256').update(payload).digest('hex'));
    }
});

test.each([
    ['en', 'The lab manager', 'only lists issued reports'],
    ['fr', 'Le responsable du laboratoire', 'uniquement les rapports déjà publiés'],
    ['pt', 'O responsável do laboratório', 'apenas os relatórios já emitidos'],
    ['es', 'El responsable del laboratorio', 'solo los informes ya emitidos'],
    ['es-419', 'El responsable del laboratorio', 'solo los informes ya emitidos']
])('%s hands an audited sample back to the manager for release on the sample', async (locale, actor, issuedOnly) => {
    const { nav, auditorOk, status } = require('../../../client/src/translations/' + locale + '.json');
    const auditor = { ...manager, role: 'AUDIT_USER' };
    const context = await help.getContextHelp({ route: '/auditor-ok', user: auditor, locale });
    const guide = context.articles[0].id;
    const article = await help.getArticleById(guide, auditor, locale);
    const forManager = await help.getArticleById(guide, manager, locale);
    const authored = registry(locale).articles.find(a => a.id === guide);
    expect(article.steps).toEqual(forManager.steps);
    expect(article.steps).toEqual(authored.steps);
    // The full guide and the concise steps must give the same route, even
    // when the sample controls still have English captions in a translated UI.
    const steps = authored.sections.flatMap(section => section.steps);
    expect(article.steps).toHaveLength(steps.length);
    steps.forEach(({ action, expected }, index) => {
        expect(article.steps[index]).toContain(action);
        expect(article.steps[index]).toContain(expected);
    });
    const [decision, sample, release, issued] = article.steps;
    expect(decision).toContain(nav.auditorOk);
    expect(decision).toContain(auditorOk.ready.title);
    expect(decision).not.toContain('Authorize & release report');
    expect(sample).toContain(actor);
    expect(sample).toContain(nav.samples);
    expect(sample).toContain(status.APPROVED);
    expect(sample).toContain('Reports');
    expect(release).toContain(actor);
    expect(release).toContain('Authorize & release report');
    expect(release).toContain('View Report v1');
    expect(issued).toContain(nav.reports);
    expect(issued).toContain(issuedOnly);
    expect(article.quick).toContain(nav.samples);
    expect(article.quick).toContain('Authorize & release report');
    expect(article.problems[0].why).toContain(issuedOnly);
});
