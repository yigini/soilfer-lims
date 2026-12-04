// Wave 1 #6: a spectral batch commit may only clean up its own staged folder.
// A manifestId that is a path, '..', or a link must never reach the delete.
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('../../app');
const { getAuthToken, ensureTestLab } = require('../setup');
const { uploadsRoot } = require('../../utils/uploadFiles');

describe('Wave 1 #6: spectral batch commit manifest id stays in the staging area', () => {
    const stagingRoot = path.join(uploadsRoot(), 'staging');
    const victim = path.join(uploadsRoot(), `wave1-victim-${Date.now()}`);
    const link = path.join(stagingRoot, `wave1-link-${Date.now()}`);
    let token;

    beforeAll(async () => {
        await ensureTestLab('LAB-W1S', 'W1S');
        token = await getAuthToken('LAB_TECHNICIAN', 'LAB-W1S', ['W1S'], ['W1S-PROJ']);
        fs.mkdirSync(stagingRoot, { recursive: true });
        fs.mkdirSync(victim, { recursive: true });
        fs.writeFileSync(path.join(victim, 'manifest.json'), JSON.stringify({ labId: 'LAB-W1S', items: [],
            expiresAt: new Date(Date.now() + 3600000).toISOString(), equipmentId: null }));
        fs.symlinkSync(victim, link, 'dir');
    });

    afterAll(() => {
        try { fs.unlinkSync(link); } catch (_) {}
        fs.rmSync(victim, { recursive: true, force: true });
    });

    test.each([
        ['a parent path', `../${path.basename(victim)}`],
        ['an absolute path', victim],
        ['the parent folder (..)', '..'],
        ['a nested path', `x/../../${path.basename(victim)}`],
        ['a link to a folder outside', path.basename(link)],
        ['a value that is not text', { id: 'x' }]
    ])('refuses %s and leaves the folder alone', async (_label, manifestId) => {
        const res = await request(app).post('/api/spectral/batch/commit').set('Authorization', `Bearer ${token}`)
            .send({ manifestId, equipmentId: 'any', idempotencyKey: `w1-${Date.now()}` });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('MANIFEST_ID_INVALID');
        expect(fs.existsSync(path.join(victim, 'manifest.json'))).toBe(true);
    });

    test('a plain staged id that does not exist is still reported as not found', async () => {
        const res = await request(app).post('/api/spectral/batch/commit').set('Authorization', `Bearer ${token}`)
            .send({ manifestId: 'manif-0-deadbeef', equipmentId: 'any' });
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('MANIFEST_NOT_FOUND');
    });
});
