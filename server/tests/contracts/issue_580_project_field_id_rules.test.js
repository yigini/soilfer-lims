// #580: a project keeps its own rules for the sample IDs field teams enter in Kobo.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'), path = require('node:path');
const express = require('express');
const request = require('supertest');
const prisma = require('../../prisma');
const { getAuthToken } = require('../setup');

describe('PUT /api/projects/:id fieldIdRules', () => {
    const labId = 'FIDR-' + randomUUID();
    let app, token;
    beforeAll(async () => {
        await prisma.lab.create({ data: { id: labId, code: labId, name: 'Field ID rules laboratory', country: 'GHA', timezone: 'UTC' } });
        token = await getAuthToken('LAB_MANAGER', labId);
        app = express(); app.use(express.json()); app.use(require('../../middleware/authMiddleware').verifyToken);
        app.use('/api/projects', require('../../routes/projectRoutes'));
    });

    test('saves, audits, validates and clears the rules, keeping other settings', async () => {
        const project = await prisma.project.create({ data: { id: randomUUID(), code: randomUUID(), name: 'Kobo IDs', status: 'ACTIVE', labId,
            policyConfig: JSON.stringify({ sample: { otherSetting: 'kept' } }) } });
        const update = body => request(app).put(`/api/projects/${project.id}`).set('Authorization', `Bearer ${token}`).send(body);
        expect((await update({ fieldIdRules: { suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix: true } })).status).toBe(200);
        expect(JSON.parse((await prisma.project.findUnique({ where: { id: project.id } })).policyConfig)).toEqual({ sample: { otherSetting: 'kept',
            fieldIds: { suffixes: { D1: "-T", D2: "-S" }, requireSitePrefix: true, pattern: null, requireBagPhoto: false, blockReception: false, photoBlocksReception: false,
            bagPhotoQuestion: null, correctionsNeedApproval: false, notInKoboNeedsManager: false } } });
        expect(JSON.parse((await prisma.auditLog.findFirst({ where: { entityId: project.id, action: 'PROJECT_UPDATED' }, orderBy: { timestamp: 'desc' } })).details))
            .toMatchObject({ fieldIdRules: { old: null, new: { suffixes: { D1: '-T', D2: '-S' } } } });
        const bad = await update({ fieldIdRules: { pattern: '([' } });
        expect(bad.status).toBe(400); expect(bad.body.code).toBe('PROJECT_FIELD_ID_RULES_INVALID');
        expect((await update({ fieldIdRules: null })).status).toBe(200);
        expect(JSON.parse((await prisma.project.findUnique({ where: { id: project.id } })).policyConfig)).toEqual({ sample: { otherSetting: 'kept' } });
    });

    test('the project settings form sends the rules', () => {
        const src = fs.readFileSync(path.resolve(__dirname, '../../../client/src/components/projects/ProjectActionsModal.jsx'), 'utf8');
        expect(src).toMatch(/data-testid="project-field-id-rules"/);
        expect(src).toMatch(/fieldIdRules: fieldIdPayload\(editFieldIds\)/);
    });
});
