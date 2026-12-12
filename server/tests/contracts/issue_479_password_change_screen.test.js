'use strict';

// #479: while a password change is pending every API call except /api/auth/me,
// change-password and logout answers PASSWORD_CHANGE_REQUIRED, so the screen
// behind the form must not load pages, menus or data.
const fs = require('node:fs');
const path = require('node:path');

const client = file => fs.readFileSync(path.join(__dirname, '../../../client/src', file), 'utf8');

test('the pending password change shows only the form', () => {
    const app = client('App.jsx');
    const start = app.indexOf('if (user.mustChangePassword) {');
    const end = app.indexOf('// Role/Permission Check');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = app.slice(start, end);
    expect(block).toContain('<ForcePasswordChangeModal />');
    for (const loader of ['<Layout', '{children}', 'NotificationProvider', 'SyncProvider', 'HelpProvider']) {
        expect(block).not.toContain(loader);
    }
});

test('app-wide catalogue and lab-mode loaders wait until the password is changed', () => {
    expect(client('context/AnalysisCatalogueContext.jsx')).toMatch(/const scope = user && !user\.mustChangePassword \?/);
    expect(client('context/LabModeContext.jsx')).toMatch(/const labId = user\?\.mustChangePassword \? null :/);
});
