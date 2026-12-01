// "I'll do this later" lasts for this browser session only. The next time the
// manager signs in to a lab that is not ready yet, the wizard opens again.
const KEY = 'soilfer.setupWizard.later';
// What "later" is remembered under for a platform administrator who has no laboratory yet.
export const NO_LAB = 'no-lab';
let deferredLabId = null;

export function markSetupLater(labId) {
    if (!labId) return;
    deferredLabId = String(labId);
    try { sessionStorage.setItem(KEY, deferredLabId); } catch { /* use the in-memory choice */ }
}

export function setupLaterChosen(labId) {
    if (!labId) return false;
    const id = String(labId);
    if (deferredLabId === id) return true;
    try { return sessionStorage.getItem(KEY) === id; } catch { return false; }
}

export function clearSetupLater() {
    deferredLabId = null;
    try { sessionStorage.removeItem(KEY); } catch { /* storage may be blocked */ }
}
