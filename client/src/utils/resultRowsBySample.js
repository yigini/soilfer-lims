/**
 * Data Results: the server sends one row per reported result (each with its own result trail),
 * so a sample with four analyses arrives as four rows. The table shows one row per sample, with
 * each analysis in its own column, like a normal results sheet.
 *
 * A real value wins over a pending/empty cell; the first row's sample columns are kept.
 */
const isPending = value => value && typeof value === 'object' && !Array.isArray(value);

export function resultRowsBySample(rows = []) {
    const bySample = new Map();
    for (const row of rows) {
        const key = row.sampleId || row.id;
        const merged = bySample.get(key);
        if (!merged) {
            bySample.set(key, { ...row, id: key });
            continue;
        }
        for (const [field, value] of Object.entries(row)) {
            if (value === undefined || value === null || value === '') continue;
            const current = merged[field];
            if (current === undefined || current === null || current === '' || (isPending(current) && !isPending(value))) merged[field] = value;
        }
    }
    return [...bySample.values()];
}

export default resultRowsBySample;
