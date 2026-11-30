// Sample depth helpers shared by Reception and the sample detail cards.
//
// Kobo-synced samples carry a layer code ("D1", "D2") in fieldMetadata.depth.
// That code is NOT a depth in cm. The numeric interval (depthTopCm/depthBottomCm)
// only exists when the project's Kobo connection maps the form's depth fields.

const entryValue = (value) => (value && typeof value === 'object' && Object.hasOwn(value, 'value') ? value.value : value);

const parseJson = (value) => {
    if (!value) return {};
    if (typeof value === 'object') return value;
    try { return JSON.parse(value) || {}; } catch { return {}; }
};

const toNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};

/** Layer code such as "D1"/"D2" (or a horizon label), or null. */
export function sampleDepthLayer(sample) {
    const field = parseJson(sample?.fieldMetadata);
    const meta = parseJson(sample?.metadata);
    const layer = entryValue(field.depth) ?? meta.depth ?? null;
    if (layer === null || layer === undefined || String(layer).trim() === '') return null;
    return String(layer).trim();
}

/** Numeric interval in cm recorded for the sample, from its columns or its source metadata. */
export function sampleDepthInterval(sample) {
    const field = parseJson(sample?.fieldMetadata);
    const meta = parseJson(sample?.metadata);
    const top = toNumber(sample?.depthTopCm) ?? toNumber(sample?.depthTop) ?? toNumber(entryValue(field.depthTopCm)) ?? toNumber(meta.profileEvidence?.depthTopCm);
    const bottom = toNumber(sample?.depthBottomCm) ?? toNumber(sample?.depthBottom) ?? toNumber(entryValue(field.depthBottomCm)) ?? toNumber(meta.profileEvidence?.depthBottomCm);
    return { top, bottom };
}

const isNumericDepth = (text) => /^\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?$/.test(text);

/**
 * Human label for a depth value. Only numbers get "cm": a layer code like "D1"
 * is shown as-is instead of the misleading "D1 cm".
 */
export function formatDepthLabel(value, interval = {}) {
    const { top = null, bottom = null } = interval || {};
    const range = top !== null && bottom !== null ? `${top}–${bottom} cm` : (top !== null ? `${top} cm` : null);
    const text = value === null || value === undefined ? '' : String(value).trim();
    if (!text) return range;
    if (/\bcm\b/i.test(text)) return text;
    if (isNumericDepth(text)) return `${text.replace(/\s*-\s*/, '–')} cm`;
    return range ? `${text} · ${range}` : text;
}

/**
 * The project's configured depth for a layer code (e.g. D1 → 0–20 cm), from
 * Project.policyConfig.sample.layerDepths. Returns null when none is set.
 */
export function projectLayerDepth(project, layer) {
    if (!project || !layer) return null;
    let settings = {};
    try { settings = typeof project.policyConfig === 'string' ? JSON.parse(project.policyConfig || '{}') : (project.policyConfig || {}); } catch { return null; }
    const entry = settings?.sample?.layerDepths?.[String(layer).trim().toUpperCase()];
    const top = toNumber(entry?.topCm), bottom = toNumber(entry?.bottomCm);
    return top !== null && bottom !== null ? { top, bottom } : null;
}

/**
 * Depth to pre-fill at reception: what the source recorded, else the project's
 * default for the sample's layer code. `source` says which one was used.
 */
export function receptionDepth(sample, project) {
    const recorded = sampleDepthInterval(sample);
    if (recorded.top !== null || recorded.bottom !== null) return { ...recorded, source: 'RECORDED' };
    const fallback = projectLayerDepth(project, sampleDepthLayer(sample));
    return fallback ? { ...fallback, source: 'PROJECT_LAYER_DEFAULT' } : { top: null, bottom: null, source: null };
}
