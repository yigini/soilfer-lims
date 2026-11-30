const { randomUUID } = require('node:crypto');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const express = require('express');
const request = require('supertest');
const esbuild = require('../../../client/node_modules/esbuild');
const prisma = require('../../prisma');
const { getAuthToken } = require('../setup');
const layerDepths = require('../../services/projectLayerDepthService');

function clientDepth() {
    const module = { exports: {} };
    const file = path.resolve(__dirname, '../../../client/src/utils/sampleDepth.js');
    vm.runInNewContext(esbuild.transformSync(fs.readFileSync(file, 'utf8'), { loader: 'js', format: 'cjs' }).code, { module, exports: module.exports, JSON, Number, String, Object });
    return module.exports;
}

describe('per-project depth for Kobo layer codes (YY, 30 Nov 2026)', () => {
    test('settings are validated, normalised and merged without touching other policy', () => {
        expect(layerDepths.normalizeLayerDepths({ d1: { topCm: '0', bottomCm: '20' }, D2: { topCm: '', bottomCm: '' } })).toEqual({ D1: { topCm: 0, bottomCm: 20 } });
        for (const bad of [{ D1: { topCm: 20, bottomCm: 10 } }, { D1: { topCm: 0 } }, { D1: { topCm: -1, bottomCm: 5 } }, { 'bad code!': { topCm: 0, bottomCm: 5 } }, ['D1']])
            expect(() => layerDepths.normalizeLayerDepths(bad)).toThrow(expect.objectContaining({ code: 'PROJECT_LAYER_DEPTHS_INVALID' }));
        const raw = JSON.stringify({ allowedChannels: ['DESK'], sample: { retentionDaysAfterReport: 30 } });
        const next = layerDepths.withLayerDepths(raw, { D1: { topCm: 0, bottomCm: 20 }, D2: { topCm: 20, bottomCm: 50 } });
        expect(JSON.parse(next)).toEqual({ allowedChannels: ['DESK'], sample: { retentionDaysAfterReport: 30, layerDepths: { D1: { topCm: 0, bottomCm: 20 }, D2: { topCm: 20, bottomCm: 50 } } } });
        expect(layerDepths.withLayerDepths(next, { D1: { topCm: '0', bottomCm: '20' }, D2: { topCm: 20, bottomCm: 50 } })).toBe(next);
        expect(JSON.parse(layerDepths.withLayerDepths(next, null))).toEqual({ allowedChannels: ['DESK'], sample: { retentionDaysAfterReport: 30 } });
    });

    test('reception uses the recorded depth first and the project layer depth only as a fallback', () => {
        const depth = clientDepth();
        const project = { policyConfig: JSON.stringify({ sample: { layerDepths: { D1: { topCm: 0, bottomCm: 20 }, D2: { topCm: 20, bottomCm: 50 } } } }) };
        const kobo = layer => ({ fieldMetadata: JSON.stringify({ depth: { value: layer, source: 'KOBO' } }) });
        expect(depth.receptionDepth(kobo('D2'), project)).toEqual({ top: 20, bottom: 50, source: 'PROJECT_LAYER_DEFAULT' });
        expect(depth.receptionDepth({ ...kobo('D1'), depthTopCm: 5, depthBottomCm: 15 }, project)).toEqual({ top: 5, bottom: 15, source: 'RECORDED' });
        expect(depth.receptionDepth(kobo('D3'), project)).toEqual({ top: null, bottom: null, source: null });
        expect(depth.receptionDepth(kobo('D1'), { policyConfig: '{}' }).source).toBeNull();
        expect(depth.receptionDepth(kobo('D1'), undefined).source).toBeNull();
    });

    test('the project settings form sends the D1/D2 depths', () => {
        const src = fs.readFileSync(path.resolve(__dirname, '../../../client/src/components/projects/ProjectActionsModal.jsx'), 'utf8');
        expect(src).toMatch(/data-testid="project-layer-depths"/);
        expect(src).toMatch(/\{ layerDepths: editLayerDepths \}/);
    });
});

describe('PUT /api/projects/:id layerDepths', () => {
    const labId = 'LAYER-' + randomUUID();
    let app, token;
    beforeAll(async () => {
        await prisma.lab.create({ data: { id: labId, code: labId, name: 'Layer depth laboratory', country: 'GTM', timezone: 'UTC' } });
        token = await getAuthToken('LAB_MANAGER', labId);
        app = express(); app.use(express.json()); app.use(require('../../middleware/authMiddleware').verifyToken);
        app.use('/api/projects', require('../../routes/projectRoutes'));
    });

    test('saves, audits, validates and clears the project layer depths', async () => {
        const project = await prisma.project.create({ data: { id: randomUUID(), code: randomUUID(), name: 'Kobo layers', status: 'ACTIVE', labId,
            policyConfig: JSON.stringify({ sample: { otherSetting: 'kept' } }) } });
        const update = body => request(app).put(`/api/projects/${project.id}`).set('Authorization', `Bearer ${token}`).send(body);
        expect((await update({ layerDepths: { D1: { topCm: '0', bottomCm: '20' }, D2: { topCm: 20, bottomCm: 50 } } })).status).toBe(200);
        expect(JSON.parse((await prisma.project.findUnique({ where: { id: project.id } })).policyConfig))
            .toEqual({ sample: { otherSetting: 'kept', layerDepths: { D1: { topCm: 0, bottomCm: 20 }, D2: { topCm: 20, bottomCm: 50 } } } });
        expect(JSON.parse((await prisma.auditLog.findFirst({ where: { entityId: project.id, action: 'PROJECT_UPDATED' }, orderBy: { timestamp: 'desc' } })).details))
            .toMatchObject({ layerDepths: { old: {}, new: { D1: { topCm: 0, bottomCm: 20 } } } });
        const bad = await update({ layerDepths: { D1: { topCm: 30, bottomCm: 10 } } });
        expect(bad.status).toBe(400); expect(bad.body.code).toBe('PROJECT_LAYER_DEPTHS_INVALID');
        expect((await update({ layerDepths: null })).status).toBe(200);
        expect(JSON.parse((await prisma.project.findUnique({ where: { id: project.id } })).policyConfig)).toEqual({ sample: { otherSetting: 'kept' } });
    });
});
