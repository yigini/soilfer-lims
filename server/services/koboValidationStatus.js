'use strict';
// Kobo "Validation" column of a submission: "-" (none), "Approved", "Not approved" or "On hold".
// Kobo sends `_validation_status` as {} when unset, or { uid: 'validation_status_approved', label: 'Approved', ... }.
// Only "-" and "Approved" submissions go into the LIMS.

function validationStatus(submission) {
    const raw = submission?._validation_status;
    const uid = String((raw && typeof raw === 'object' ? (raw.uid || raw.label) : raw) || '')
        .trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!uid) return 'none';
    if (uid.includes('not_approved')) return 'not_approved';
    if (uid.includes('on_hold')) return 'on_hold';
    if (uid.includes('approved')) return 'approved';
    return 'none';
}

function isImportable(submission) {
    return ['none', 'approved'].includes(validationStatus(submission));
}

// "Sampling succeeded" question of the SoilFER form. When the form asks it, only records answered
// "yes" go into the LIMS (a "no" or no answer — e.g. site not accessible — is not a sample).
const SAMPLING_QUESTIONS = ['sampling_succeeded', 'muestreo_exitoso'];

function samplingAnswer(submission) {
    for (const [key, value] of Object.entries(submission || {})) {
        if (!SAMPLING_QUESTIONS.includes(key.split('/').pop().toLowerCase())) continue;
        const answer = String(value == null ? '' : value).trim().toLowerCase();
        return answer || null;
    }
    return null;
}

function isSampled(submission) {
    return ['yes', 'si', 'sí', 'oui', 'sim', 'true', '1'].includes(samplingAnswer(submission) || '');
}

/** Why a submission is left out: 'on_hold' / 'not_approved' (Validation), 'not_sampled', or null when it is imported. */
function exclusionStatus(submission, { requireSampled = false } = {}) {
    const status = validationStatus(submission);
    if (status === 'on_hold' || status === 'not_approved') return status;
    if (requireSampled && !isSampled(submission)) return 'not_sampled';
    return null;
}

module.exports = { validationStatus, isImportable, samplingAnswer, isSampled, exclusionStatus, SAMPLING_QUESTIONS };
