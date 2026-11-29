// "I'll do this later" lasts for this browser session only. The next time the
// manager signs in to a lab that is not ready yet, the wizard opens again.
const KEY = 'soilfer.setupWizard.later';

export function markSetupLater(labId) {
    try { sessionStorage.setItem(KEY, String(labId || '')); } catch { /* storage may be blocked */ }
}

export function setupLaterChosen(labId) {
    try { return sessionStorage.getItem(KEY) === String(labId || ''); } catch { return false; }
}
