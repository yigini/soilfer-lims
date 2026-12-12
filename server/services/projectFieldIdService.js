'use strict';

// #580: per-project rules for the sample IDs that field teams enter in Kobo.
// Stored in Project.policyConfig as
//   { sample: { fieldIds: { suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix, pattern, requireBagPhoto,
//                           blockReception, photoBlocksReception } } }
// Nothing here is hard-coded for one lab: a project without saved rules takes the
// defaults of its template (SoilFER projects: <site>-T for D1, <site>-S for D2).

const LAYER = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/;
const MAX_SUFFIX = 20;
const MAX_PATTERN = 200;

function fail(message) {
    const error = new Error(message);
    error.statusCode = 400;
    error.code = 'PROJECT_FIELD_ID_RULES_INVALID';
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

// blockReception: a bag whose Kobo record still needs checking cannot be received (#580 step 3).
// photoBlocksReception (#585): a missing bag photo is a warning about the evidence, not an ID error.
// It only counts as "needs checking" (and so can block reception) when the project says so.
const EMPTY_RULES = Object.freeze({ suffixes: {}, requireSitePrefix: false, pattern: null, requireBagPhoto: false, blockReception: false, photoBlocksReception: false, bagPhotoQuestion: null, correctionsNeedApproval: false, notInKoboNeedsManager: false });
const SOILFER_RULES = Object.freeze({ suffixes: { D1: '-T', D2: '-S' }, requireSitePrefix: true, pattern: null, requireBagPhoto: true, blockReception: true, photoBlocksReception: false, bagPhotoQuestion: null, correctionsNeedApproval: false, notInKoboNeedsManager: false });

/** Validate and normalise saved rules. Returns null when value is null (= use template defaults). */
function normalizeFieldIdRules(value) {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'object' || Array.isArray(value)) throw fail('Sample ID rules must be an object.');
    const suffixes = {};
    if (value.suffixes != null) {
        if (typeof value.suffixes !== 'object' || Array.isArray(value.suffixes)) throw fail('Depth suffixes must be an object keyed by layer code.');
        const entries = Object.entries(value.suffixes);
        if (entries.length > 10) throw fail('At most 10 layer codes can have a suffix.');
        for (const [layer, suffix] of entries) {
            if (!LAYER.test(layer)) throw fail(`"${layer}" is not a valid layer code.`);
            const text = suffix == null ? '' : String(suffix).trim();
            if (!text) continue;
            if (text.length > MAX_SUFFIX) throw fail(`The suffix for ${layer} is too long.`);
            suffixes[layer.toUpperCase()] = text;
        }
    }
    let pattern = value.pattern == null ? '' : String(value.pattern).trim();
    if (pattern.length > MAX_PATTERN) throw fail('The ID pattern is too long.');
    if (pattern) {
        try { new RegExp(pattern); } catch { throw fail('The ID pattern is not a valid regular expression.'); }
        // The pattern runs on every Kobo record at each sync and page load: refuse shapes that can
        // backtrack badly (a repeated group that itself repeats, or back-references).
        if (/\([^()]*[*+}][^()]*\)\s*[*+{?]/.test(pattern) || /\\[1-9]|\\k</.test(pattern) || /\(\?<?[=!]/.test(pattern)) {
            throw fail('The ID pattern is too complex. Use a simple pattern without repeated groups.');
        }
    } else pattern = null;
    // The Kobo question that holds the photo of the labelled bags. Empty = recognise it by its name.
    let bagPhotoQuestion = value.bagPhotoQuestion == null ? '' : String(value.bagPhotoQuestion).trim();
    if (bagPhotoQuestion.length > 200) throw fail('The bag photo question name is too long.');
    if (bagPhotoQuestion && !/^[A-Za-z0-9_./-]+$/.test(bagPhotoQuestion)) throw fail('The bag photo question must be a Kobo question name (letters, digits, _ . / -).');
    bagPhotoQuestion = bagPhotoQuestion || null;
    return {
        suffixes,
        requireSitePrefix: Boolean(value.requireSitePrefix),
        pattern,
        requireBagPhoto: Boolean(value.requireBagPhoto),
        blockReception: Boolean(value.blockReception),
        photoBlocksReception: Boolean(value.photoBlocksReception),
        bagPhotoQuestion,
        correctionsNeedApproval: Boolean(value.correctionsNeedApproval),
        // Samples not in Kobo: reception registers them with a warning and a reason, unless the project
        // says a lab manager must.
        notInKoboNeedsManager: Boolean(value.notInKoboNeedsManager)
    };
}

function savedFieldIdRules(rawPolicyConfig) {
    try { return normalizeFieldIdRules(parse(rawPolicyConfig).sample?.fieldIds); } catch { return null; }
}

/** The rules in force for a project: its saved rules, or its template's defaults. */
function fieldIdRulesFor(project) {
    const saved = savedFieldIdRules(project?.policyConfig);
    if (saved) return { ...saved, source: 'PROJECT' };
    const { getEffectiveTemplate, PROJECT_TEMPLATES } = require('./projectPolicyService');
    const template = project ? getEffectiveTemplate(project) : null;
    const defaults = template === PROJECT_TEMPLATES.SOILFER_V1 ? SOILFER_RULES : EMPTY_RULES;
    return { ...defaults, suffixes: { ...defaults.suffixes }, source: 'TEMPLATE' };
}

/** Return the new policyConfig string, or the raw value unchanged when nothing changes. null clears saved rules. */
function withFieldIdRules(rawPolicyConfig, value) {
    const settings = parse(rawPolicyConfig);
    const next = normalizeFieldIdRules(value);
    const previous = savedFieldIdRules(rawPolicyConfig);
    if (JSON.stringify(previous) === JSON.stringify(next)) return rawPolicyConfig;
    const sample = { ...settings.sample };
    if (next) sample.fieldIds = next; else delete sample.fieldIds;
    return JSON.stringify({ ...settings, sample });
}

module.exports = { normalizeFieldIdRules, savedFieldIdRules, fieldIdRulesFor, withFieldIdRules, SOILFER_RULES, EMPTY_RULES };
