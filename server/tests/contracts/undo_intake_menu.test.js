'use strict';
// Sample workspace: "Undo intake" is offered for ACCEPTED samples (the only state the server
// can undo), to lab managers and admins, with a required reason sent to the server.
const fs = require('node:fs');
const path = require('node:path');

const client = rel => fs.readFileSync(path.resolve(__dirname, '../../../client/src', rel), 'utf8');
const page = client('pages/SampleDetail.jsx');
const server = fs.readFileSync(path.resolve(__dirname, '../../controllers/sampleController.js'), 'utf8');

test('the menu item shows for ACCEPTED samples and managers, not for RECEIVED ones', () => {
    expect(page).toContain("{identity.status === 'ACCEPTED' && isManager && (");
    expect(page).not.toMatch(/identity\.status === 'RECEIVED' && isReception && \(\s*<button\s+onClick=\{\(\) => \{ setMoreActionsOpen\(false\); handleUndoIntake/);
    expect(page).toContain('data-testid="undo-intake"');
});

test('a reason is required and sent with the request', () => {
    expect(page).toContain("await axios.post(`/api/samples/${id}/undo-intake`, { reason });");
    expect(page).toContain('disabled={!undoIntakeModal.reason.trim()}');
    expect(page).toContain('data-testid="undo-intake-dialog"');
});

test('the server undoes ACCEPTED samples only, for managers, and keeps the reason', () => {
    expect(server).toMatch(/exports\.undoIntake[\s\S]*hasPermission\(user, 'APPROVE_RESULTS'\)/);
    expect(server).toContain("if (sample.status !== 'ACCEPTED' && sample.status !== 'LAB_ID_ASSIGNED')");
    expect(server).toContain('req.body?.reason?.trim()');
});

test('the unused old summary card is gone', () => {
    expect(fs.existsSync(path.resolve(__dirname, '../../../client/src/components/sample/SampleSummary.jsx'))).toBe(false);
});

test.each(['en', 'es', 'es-419', 'fr', 'pt'])('texts exist in %s', locale => {
    const dict = JSON.parse(client(`translations/${locale}.json`));
    expect(typeof dict.sampleDetail.undoIntake).toBe('string');
    expect(typeof dict.sampleDetail.undoIntakeReason).toBe('string');
    expect(typeof dict.sampleHolds.undoConfirmation).toBe('string');
});
