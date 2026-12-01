// Per-bag sampling details for box reception (#498).
//
// The box form holds one value for the whole box (defaults.samplingDetails).
// A bag only stores what differs from the box, so changing the box value later
// still reaches every bag that was not changed by hand.

export const LAND_USE_VALUES = ['Cropland', 'Pasture', 'Forest', 'Garden', 'Greenhouse'];

export const landUseLabelKey = value => `reception.${value === 'Garden' ? 'garden' : value.toLowerCase()}`;

const pad = n => String(n).padStart(2, '0');
const isoDay = (y, m, d) => {
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
};

/**
 * A sampling date from a manifest cell as YYYY-MM-DD, or null when it can't be read safely.
 * Handles ISO dates, Excel serial numbers and day-first dates (dd/mm/yyyy), which is how
 * the pilot labs write them. Month-first text is not guessed.
 */
export function normalizeSamplingDate(value) {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? isoDay(value.getFullYear(), value.getMonth() + 1, value.getDate()) : null;
    if (typeof value === 'number' || /^\d+(?:\.\d+)?$/.test(String(value).trim())) {
        const serial = Number(value);
        // Excel day 1 = 1900-01-01 (with the 1900 leap-year bug); keep to plausible sampling years.
        if (serial < 20000 || serial > 80000) return null;
        const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
        return isoDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    }
    const text = String(value).trim();
    let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
    if (match) return isoDay(Number(match[1]), Number(match[2]), Number(match[3]));
    match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (match) return isoDay(Number(match[3]), Number(match[2]), Number(match[1]));
    return null;
}

/**
 * The land use from a manifest cell. Known values (in English or as shown in the
 * current language) become the standard value; anything else is kept as written.
 */
export function normalizeLandUse(value, t) {
    const text = value === null || value === undefined ? '' : String(value).trim();
    if (!text) return null;
    const lower = text.toLowerCase();
    const known = LAND_USE_VALUES.find(option => option.toLowerCase() === lower ||
        (typeof t === 'function' && String(t(landUseLabelKey(option))).toLowerCase() === lower) ||
        (option === 'Garden' && lower === 'home garden'));
    return known || text;
}

/** What the bag will be saved with: the box value, unless the bag has its own. */
export const bagSampling = (row, boxSampling = {}) => ({ ...boxSampling, ...(row?.samplingDetails || {}) });

/** Set one sampling field on a bag. An empty value goes back to the box value. */
export function setBagSamplingField(row, key, value) {
    const own = { ...(row.samplingDetails || {}) };
    if (value === '' || value === null || value === undefined) delete own[key];
    else own[key] = value;
    const next = { ...row };
    if (Object.keys(own).length) next.samplingDetails = own;
    else delete next.samplingDetails;
    return next;
}

/** Keep only the fields that differ from the box, so the bag keeps following the box for the rest. */
export function bagOverrides(sampling = {}, boxSampling = {}) {
    return Object.fromEntries(Object.entries(sampling).filter(([key, value]) =>
        value !== undefined && value !== '' && JSON.stringify(value) !== JSON.stringify(boxSampling[key])));
}
