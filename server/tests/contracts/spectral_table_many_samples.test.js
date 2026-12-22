// One CSV can hold the spectra of many samples. The rows share one file, so its checksum
// must not make the second sample look like a duplicate of the first.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('../../app');
const prisma = require('../../prisma');
const { getAuthToken, ensureTestLab } = require('../setup');
const { createSampleFixture, requestSpectroscopyFixture } = require('../helpers/workflowFixtures');
const labId = 'LAB-SPECTRAL-TABLE';

describe('a CSV with the spectra of many samples', () => {
    let token;
    beforeAll(async () => {
        await ensureTestLab(labId, 'GTM');
        token = await getAuthToken('LAB_MANAGER', labId);
    });
    async function samples(count) {
        const ids = Array.from({ length: count }, () => `TABLE-${crypto.randomUUID()}`);
        for (const id of ids) {
            await createSampleFixture(prisma, { data: { id, originalId: id, labId: id, assignedLab: labId, status: 'PROCESSING',
                receptionDate: new Date(), dryingStatus: 'DONE', preparationStatus: 'DONE' } });
            await requestSpectroscopyFixture(prisma, id, { status: 'ASSIGNED', assignedLab: labId });
        }
        return ids;
    }
    // Sent as the upload window sends it: the file, and its rows in a form field.
    function table(ids, { points = 60, value = (_row, i) => 0.2 + i / 1000 } = {}) {
        const wavelengths = Array.from({ length: points }, (_, i) => 400 + i);
        const rows = ids.map((id, row) => ({ labId: id, values: wavelengths.map((_, i) => value(row, i)) }));
        const csv = [['unique_id', ...wavelengths].join(','), ...rows.map(row => [row.labId, ...row.values].join(','))].join('\n');
        const scans = rows.map(row => ({ ...row, wavelengths, filename: 'table.csv', modality: 'NIR', quantity: 'ABSORBANCE' }));
        return { csv, scans };
    }
    async function upload({ csv, scans }, fields = {}) {
        let call = request(app).post('/api/spectral/batch').set('Authorization', `Bearer ${token}`).attach('files', Buffer.from(csv), 'table.csv')
            .field('scans', JSON.stringify(scans));
        for (const [name, content] of Object.entries(fields)) call = call.field(name, content);
        const response = await call;
        if (response.status !== 200) throw new Error(`${response.status} ${JSON.stringify(response.body)}`);
        return response.body.results;
    }
    const stored = ids => prisma.spectralData.findMany({ where: { sampleId: { in: ids } }, orderBy: { timestamp: 'asc' } });

    test.each([
        ['different spectra', { value: (row, i) => 0.2 + row / 10 + i / 1000 }],
        ['equal values in every row', {}]
    ])('every sample is saved with %s', async (_name, options) => {
        const ids = await samples(3), file = table(ids, options);
        expect(await upload(file)).toMatchObject({ success: 3, failed: 0, skipped: 0, errors: [] });
        const scans = await stored(ids);
        expect(scans.map(scan => scan.sampleId).sort()).toEqual([...ids].sort());
        for (const scan of scans) {
            expect(JSON.parse(scan.values)).toEqual(file.scans.find(row => row.labId === scan.sampleId).values);
            expect((await prisma.workItem.findUnique({ where: { id: scan.workItemId } }))).toMatchObject({ sampleId: scan.sampleId, status: 'COMPLETED' });
        }
        // One stored copy of the original file, unchanged, with its own checksum.
        expect(new Set(scans.map(scan => scan.sourceFile)).size).toBe(1);
        expect(fs.readFileSync(path.join(__dirname, '../..', scans[0].sourceFile), 'utf8')).toBe(file.csv);
        expect(new Set(scans.map(scan => scan.sha256))).toEqual(new Set([crypto.createHash('sha256').update(file.csv).digest('hex')]));
    });

    test('the same file again adds nothing and names each sample', async () => {
        const ids = await samples(3), file = table(ids);
        await upload(file);
        const before = await stored(ids), again = await upload(file);
        expect(again).toMatchObject({ success: 0, failed: 0, skipped: 3 });
        expect(again.errors.map(row => [row.labId, row.code])).toEqual(ids.map(id => [id, 'SPECTRUM_ALREADY_SAVED']));
        expect(await stored(ids)).toEqual(before);
    });

    test('a sample that is not saved does not stop the others', async () => {
        const [first, second] = await samples(2), unknown = `UNKNOWN-${crypto.randomUUID()}`;
        const results = await upload(table([first, unknown, first, second]));
        expect(results).toMatchObject({ success: 2, failed: 0, skipped: 2 });
        expect(results.errors.map(row => [row.labId, row.code])).toEqual([[unknown, 'SPECTRUM_NO_SAMPLE'], [first, 'SPECTRUM_REPEATED_IN_FILE']]);
        expect((await stored([first, second])).map(scan => scan.sampleId).sort()).toEqual([first, second].sort());
    });

    test('from one sample, the rows of other samples are refused by name', async () => {
        const [target, other] = await samples(2);
        const results = await upload(table([target, other]), { contextSampleId: target });
        expect(results).toMatchObject({ success: 1, failed: 1, errors: [expect.objectContaining({ labId: other, code: 'SPECTRUM_OTHER_SAMPLE' })] });
        expect((await stored([target, other])).map(scan => scan.sampleId)).toEqual([target]);
    });

    test('a full Vis-NIR table larger than 1 MB is saved', async () => {
        const ids = await samples(40), file = table(ids, { points: 2101, value: (row, i) => 0.0930389597441859 + row / 100 + i / 100000 });
        expect(JSON.stringify(file.scans).length).toBeGreaterThan(1024 * 1024);
        expect(await upload(file)).toMatchObject({ success: 40, failed: 0, skipped: 0 });
        expect(await stored(ids)).toHaveLength(40);
    }, 60000);
});
