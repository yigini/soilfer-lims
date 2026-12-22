export function operationalEvidence(item) {
    if (!['DRYING', 'PREPARATION'].includes(item?.analysis)) return null;
    try {
        const evidence = typeof item.result === 'string' ? JSON.parse(item.result) : item.result;
        if (evidence?.revision && Array.isArray(evidence.steps) && Array.isArray(evidence.checks) && evidence.steps.length === evidence.checks.length) return evidence;
    } catch { /* Older operational records may contain only a completion marker. */ }
    return null;
}

// Callers without a translator keep the English text.
const say = (t, key, english, params = {}) => t ? t(key, params, english) : english;

export function workItemEvidenceText(item, t) {
    if (['DRYING', 'PREPARATION'].includes(item?.analysis)) {
        const evidence = operationalEvidence(item);
        const confirmed = evidence?.checks.filter(c => c === true).length;
        if (evidence) return say(t, 'workItemsTable.checksConfirmed', `${confirmed}/${evidence.steps.length} checks confirmed`, { count: confirmed, total: evidence.steps.length });
        return item?.result ? say(t, 'workItemsTable.legacyOperational', 'Legacy operational record') : say(t, 'common.notRecorded', 'Not recorded');
    }
    const result = item?.result;
    return result === null || result === undefined || result === '' ? say(t, 'common.notRecorded', 'Not recorded') : typeof result === 'object' ? String(result.value ?? '') : String(result);
}
