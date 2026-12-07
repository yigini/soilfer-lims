'use strict';
// Fixed-value lists (instrument type, service status, item type...) are stored as codes such as PH_METER.
// People type what they see on the form ("pH meter", "PH-METER"), so case, spaces and hyphens are ignored.
const canonical = value => String(value ?? '').trim().toUpperCase().replace(/[\s_-]+/g, '_');

function matchEnum(value, allowed, aliases = {}) {
    const key = canonical(value);
    if (!key) return null;
    const exact = allowed.find(choice => canonical(choice) === key);
    if (exact) return exact;
    const alias = Object.entries(aliases || {}).find(([from]) => canonical(from) === key);
    return alias && allowed.includes(alias[1]) ? alias[1] : null;
}

module.exports = { canonical, matchEnum };
