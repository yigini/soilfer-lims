const { execFileSync } = require('node:child_process');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');
const { createRootClient } = require('../../utils/prismaClientIdentity');
const { PrismaBetterSqlite3 } = require('@prisma/adapter-better-sqlite3');

const articleId = 'review-submission';

test('initial setup publishes the manager guide in every locale and preserves editorial work on restart', async () => {
    const fixture = beforeGuards({ actor: 'system:fixture' });
    const url = 'file:' + fixture.file;
    const db = createRootClient({ adapter: new PrismaBetterSqlite3({ url }) });
    const seed = () => execFileSync(process.execPath, ['seed.js'], {
        cwd: path.resolve(__dirname, '../..'),
        env: { ...process.env, DATABASE_PATH: fixture.file, DATABASE_URL: url,
            DEPLOYMENT_MODE: 'local', ADMIN_INITIAL_PASSWORD: 'first-run-test-only-123' }
    });
    try {
        expect(await db.helpArticle.count()).toBe(0);
        seed();
        const manager = await db.user.findUniqueOrThrow({ where: { username: 'admin' } });
        const token = jwt.sign({ id: manager.id }, require('../../config/auth').JWT_SECRET);
        await jest.isolateModulesAsync(async () => {
            jest.doMock('../../prisma', () => db);
            const app = require('../../app');
            const guide = '/api/help/articles/' + articleId;
            await request(app).get(guide).expect(404);
            for (const locale of ['en', 'fr', 'es', 'es-419', 'pt']) {
                const expected = require('../../data/help/content.' + locale + '.json').articles.find(a => a.id === articleId);
                const get = route => request(app).get(route).query({ locale }).set('Authorization', 'Bearer ' + token).expect(200);
                const list = await get('/api/help/articles');
                expect(list.body.articles).toContainEqual(expect.objectContaining({ id: articleId, title: expected.title }));
                const { body } = await get(guide);
                expect(body.article.title).toBe(expected.title);
                expect(body.article.sections[0].steps.length).toBeGreaterThan(0);
            }
        });
        const original = await db.helpPublication.findFirstOrThrow({ where: { articleId, isCurrent: true } });
        const where = { revisionId_locale: { revisionId: original.revisionId, locale: 'fr' } };
        await db.helpLocaleRevision.update({ where, data: { title: 'Local editorial change' } });
        await db.helpLabNote.create({ data: { articleId, authorId: manager.id, labId: manager.labId, noteText: 'Local SOP' } });
        const draft = await db.helpRevision.create({ data: { articleId, revisionNumber: 2, title: 'Draft',
            summary: '', steps: '[]', success: '', caution: '', related: '[]', sourceHash: 'unreviewed' } });
        seed();
        expect(await db.helpPublication.findMany({ where: { articleId } })).toEqual([original]);
        expect((await db.helpLocaleRevision.findUniqueOrThrow({ where })).title).toBe('Local editorial change');
        expect(await db.helpRevision.findUnique({ where: { id: draft.id } })).toEqual(draft);
        expect((await db.helpLabNote.findFirstOrThrow({ where: { articleId } })).noteText).toBe('Local SOP');
    } finally {
        await db.$disconnect();
        fixture.close();
    }
}, 60000);
