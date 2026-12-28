// UX-017: what a drying or preparation record still needs before it can be confirmed.
// Mirrors the server's checks in server/services/preparationRecordService.js.
export const REQUIRED_FIELDS = Object.freeze({
    DRYING: ['method', 'temperatureC', 'startedAt', 'endedAt'],
    SIEVING: ['massBeforeG', 'sieveMm', 'coarseFractionG', 'startedAt', 'endedAt'],
    GRINDING: ['grindMm', 'startedAt', 'endedAt'],
    SPLITTING: ['startedAt', 'endedAt']
});

const empty = value => value === undefined || value === null || String(value).trim() === '';
const time = value => (empty(value) ? NaN : new Date(value).getTime());

/** The steps whose record fields are shown for an operational task. */
export const operationSteps = (analysis, preparationSteps) => preparationSteps || (analysis === 'DRYING' ? ['DRYING'] : []);

/** [{ code, field }] still missing, in screen order. An end at or before the start counts as a missing end. */
export function missingPreparationFields(steps = [], records = []) {
    const missing = [];
    for (const code of steps) {
        const record = (records || []).find(row => row?.gateCode === code) || {};
        for (const field of REQUIRED_FIELDS[code] || []) if (empty(record[field])) missing.push({ code, field });
        const start = time(record.startedAt), end = time(record.endedAt);
        if (Number.isFinite(start) && Number.isFinite(end) && end <= start) missing.push({ code, field: 'endedAt' });
    }
    return missing;
}

/** Missing fields for a work item row of the worksheet (drying and preparation only). */
export const itemMissingFields = item => (['DRYING', 'PREPARATION'].includes(item?.analysis)
    ? missingPreparationFields(operationSteps(item.analysis, item.preparationSteps), item.draft?.records || []) : []);
