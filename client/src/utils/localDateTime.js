// Values for <input type="datetime-local">.
//
// The box shows and takes wall-clock time with no zone. Filling it from
// toISOString() puts UTC digits in it, which the browser then reads back as
// local time, so the saved time moves by the lab's offset from UTC (UX-003).
// Fill it from local parts and turn it into one UTC instant only when sending.

const pad = n => String(n).padStart(2, '0');

/** A date (or anything Date can read) as the box's YYYY-MM-DDTHH:mm, in local time. '' when unreadable. */
export function toLocalDateTimeInput(value = new Date()) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The box's local YYYY-MM-DDTHH:mm as a UTC ISO instant, or null when empty or unreadable. */
export function localDateTimeInputToIso(value) {
    const match = typeof value === 'string' && value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return null;
    const [, y, mo, d, h, mi, s] = match.map(Number);
    const date = new Date(y, mo - 1, d, h, mi, s || 0, 0);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
