'use strict';

// Per-project depth (cm) for field layer codes such as Kobo's D1/D2.
// Stored in Project.policyConfig as { sample: { layerDepths: { D1: { topCm, bottomCm }, ... } } }.
// Used only to pre-fill reception when the source recorded a layer code but no depth in cm,
// so already-synced Kobo evidence and fingerprints are never changed.

const LAYER = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/;
const MAX_CM = 100000;

function fail(message) {
    const error = new Error(message);
    error.statusCode = 400;
    error.code = 'PROJECT_LAYER_DEPTHS_INVALID';
    return error;
}

function parse(raw) {
    if (!raw) return {};
    let settings;
    try { settings = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { throw fail('Project settings need review.'); }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw fail('Project settings need review.');
    if (settings.sample != null && (typeof settings.sample !== 'object' || Array.isArray(settings.sample))) throw fail('Project settings need review.');
    return settings;
}

function number(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isFinite(n) || n < 0 || n > MAX_CM) throw fail('Layer depths must be numbers of centimetres from 0 to 100000.');
    return n;
}

/** Validate and normalise { D1: { topCm, bottomCm } }. Layers with both values empty are dropped. */
function normalizeLayerDepths(value) {
    if (value === null || value === undefined) return {};
    if (typeof value !== 'object' || Array.isArray(value)) throw fail('Layer depths must be an object keyed by layer code.');
    const entries = Object.entries(value);
    if (entries.length > 10) throw fail('At most 10 layer codes can have a depth.');
    const out = {};
    for (const [layer, interval] of entries) {
        if (!LAYER.test(layer)) throw fail(`"${layer}" is not a valid layer code.`);
        if (!interval || typeof interval !== 'object' || Array.isArray(interval)) throw fail(`Depth for ${layer} must have topCm and bottomCm.`);
        const topCm = number(interval.topCm), bottomCm = number(interval.bottomCm);
        if (topCm === null && bottomCm === null) continue;
        if (topCm === null || bottomCm === null) throw fail(`Enter both the top and bottom depth for ${layer}.`);
        if (bottomCm <= topCm) throw fail(`The bottom depth for ${layer} must be deeper than the top.`);
        out[layer.toUpperCase()] = { topCm, bottomCm };
    }
    return out;
}

function layerDepthsFrom(rawPolicyConfig) {
    try { return normalizeLayerDepths(parse(rawPolicyConfig).sample?.layerDepths); } catch { return {}; }
}

/** Return the new policyConfig string, or the raw value unchanged when nothing changes. */
function withLayerDepths(rawPolicyConfig, value) {
    const settings = parse(rawPolicyConfig);
    const next = normalizeLayerDepths(value);
    const previous = layerDepthsFrom(rawPolicyConfig);
    if (JSON.stringify(previous) === JSON.stringify(next)) return rawPolicyConfig;
    const sample = { ...settings.sample };
    if (Object.keys(next).length) sample.layerDepths = next; else delete sample.layerDepths;
    return JSON.stringify({ ...settings, sample });
}

module.exports = { normalizeLayerDepths, layerDepthsFrom, withLayerDepths };
