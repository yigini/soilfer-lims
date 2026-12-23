'use strict';
// 1.27.1: the Kobo sync reads only the few metadata keys it needs for the whole project (1.27.0 ran out of heap).
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { beforeGuards } = require('../helpers/legacyWorkflowDatabase');

// 1. Temporary isolated SQLite fixture database (zero mutation of dev.db or production)
const sourcePath = process.env.LIMS_OWNED_TEST_TEMPLATE
    ? path.resolve(process.env.LIMS_OWNED_TEST_TEMPLATE) : path.join(__dirname, '../../prisma/dev.db');
const devDbHashBefore = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');

const { file: fixtureDbPath } = beforeGuards({ actor: 'system:fixture' });

process.env.DATABASE_PATH = fixtureDbPath;
process.env.DATABASE_URL = 'file:' + fixtureDbPath;
process.env.NODE_ENV = 'test';

const prisma = require('../../prisma');
const koboValidationSync = require('../../services/koboValidationSync');
const { createSampleFixture } = require('../helpers/workflowFixtures');

describe('Kobo sync reads a light index of the project samples', () => {
    const SUFFIX = 'KLI-' + Date.now();
    const FORM = 'form_' + SUFFIX;
    let lab, project, config;
    const filler = {};
    for (let i = 0; i < 40; i++) filler[`group_${i}/question_${i}`] = 'x'.repeat(40);
    const sample = (n, metadata, extra = {}) => createSampleFixture(prisma, { data: {
        id: `smp-${SUFFIX}-${n}`, originalId: `F-${SUFFIX}-${n}`, projectCode: project.code, assignedLab: lab.id,
        status: 'EXPECTED', metadata: metadata === undefined ? null : (typeof metadata === 'string' ? metadata : JSON.stringify(metadata)), ...extra } });

    beforeAll(async () => {
        lab = await prisma.lab.create({ data: { id: 'LAB-' + SUFFIX, code: 'LI' + SUFFIX.slice(-4), name: 'Lab ' + SUFFIX, country: 'Ghana', isActive: true } });
        project = await prisma.project.create({ data: { id: 'PRJ-' + SUFFIX, code: 'GHL-' + SUFFIX.slice(-4), name: 'Light index project', status: 'ACTIVE',
            projectType: 'KOBO_LINKED', labId: lab.id, countries: JSON.stringify(['Ghana']), assignedLabIds: JSON.stringify([lab.id]) } });
        config = { id: 'CFG-' + SUFFIX, labId: lab.id, projectCode: project.code, formId: FORM, koboServerUrl: 'https://kobo.fixture.test', apiToken: 't' };
        await sample(1, { kobo_id: 501, sourceFormId: FORM, depth: 'D1', kobo_uuid: 'u-501', site_id: 'S1', ...filler });
        await sample(2, { kobo_id: '501', depth: 'D2', koboEdited: { uuid: 'u-x', changes: [] }, ...filler });
        await sample(3, { kobo_id: 502, sourceFormId: 'another_form', ...filler });
        await sample(4, { site_id: 'no kobo id', ...filler });
        await sample(5, 'not json');
        await sample(6);
        await sample(7, { kobo_id: 503, sourceFormId: FORM, koboWithheld: { status: 'on_hold', submissionId: '503' }, ...filler }, { status: 'RECEIVED' });
        await createSampleFixture(prisma, { data: { id: `smp-${SUFFIX}-other`, originalId: `F-${SUFFIX}-other`, projectCode: 'OTHER-' + SUFFIX,
            assignedLab: lab.id, status: 'EXPECTED', metadata: JSON.stringify({ kobo_id: 504, sourceFormId: FORM }) } });
    });

    afterAll(async () => {
        await prisma.$disconnect();
        for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${fixtureDbPath}${suffix}`, { force: true });
        expect(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')).toBe(devDbHashBefore);
    });

    test('only the Kobo keys of this project and form are read', async () => {
        const index = await koboValidationSync.koboIdIndex(prisma, config);
        expect([...index.keys()].sort()).toEqual(['501', '503']);
        const [first, second] = index.get('501').sort((a, b) => a.id.localeCompare(b.id));
        expect(first).toEqual({ id: `smp-${SUFFIX}-1`, originalId: `F-${SUFFIX}-1`, status: 'EXPECTED',
            meta: { kobo_id: '501', sourceFormId: FORM, depth: 'D1', kobo_uuid: 'u-501' } });
        expect(second.meta).toEqual({ kobo_id: '501', depth: 'D2', koboEdited: { uuid: 'u-x' } });
        expect(index.get('503')[0].meta.koboWithheld).toEqual({ status: 'on_hold', submissionId: '503' });
        // Without a project code the lab's samples are read, as before.
        const byLab = await koboValidationSync.koboIdIndex(prisma, { ...config, projectCode: null });
        expect([...byLab.keys()].sort()).toEqual(['501', '503', '504']);
    });

    test('a sync with no new submissions never loads the full metadata of the project', async () => {
        const findMany = jest.spyOn(prisma.sample, 'findMany');
        const findUnique = jest.spyOn(prisma.sample, 'findUnique');
        const kobo = {
            fetchValidationIndex: async () => [501, 502, 503].map(id => ({ _id: id, _uuid: id === 501 ? 'u-501' : 'u-new', _validation_status: { uid: 'validation_status_approved' } })),
            getFormFields: async () => [], fetchSubmissionsByIds: jest.fn(async () => []), transformSubmission: () => []
        };
        const out = await koboValidationSync.prepareBatch(prisma, kobo, config, [], { actor: 'test' });
        expect(out.submissions).toEqual([]);
        expect(out.summary).toMatchObject({ withheld: 0, released: 0, recovered: 0 });
        expect(findMany.mock.calls.filter(([args]) => args?.select?.metadata && !args?.where?.id)).toEqual([]);
        expect(findUnique).not.toHaveBeenCalled();
        findMany.mockRestore();
        findUnique.mockRestore();
    });

    test('withholding and releasing keep every other metadata key of the sample', async () => {
        const run = status => koboValidationSync.prepareBatch(prisma, {
            fetchValidationIndex: async () => [{ _id: 501, _uuid: 'u-501', _validation_status: { uid: `validation_status_${status}` } }],
            getFormFields: async () => []
        }, config, [], { actor: 'test' });
        const meta = async () => JSON.parse((await prisma.sample.findUnique({ where: { id: `smp-${SUFFIX}-1` } })).metadata);

        expect((await run('on_hold')).summary).toMatchObject({ withheld: 2 });
        const held = await meta();
        expect(held.koboWithheld).toMatchObject({ status: 'on_hold', submissionId: '501' });
        expect(held).toMatchObject({ kobo_id: 501, site_id: 'S1', kobo_uuid: 'u-501', ...filler });
        expect((await run('on_hold')).summary).toMatchObject({ withheld: 0 });

        expect((await run('approved')).summary).toMatchObject({ released: 2 });
        const released = await meta();
        expect(released.koboWithheld).toBeUndefined();
        expect(released).toEqual({ kobo_id: 501, sourceFormId: FORM, depth: 'D1', kobo_uuid: 'u-501', site_id: 'S1', ...filler });
    });
});
