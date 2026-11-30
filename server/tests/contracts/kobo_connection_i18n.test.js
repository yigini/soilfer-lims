// The Kobo connection card, its settings and the New project Kobo fields must
// use the screen language: every key they call exists in all five locales,
// French and Portuguese are not English copies, and the Sync Now summary is
// built from translated messages rather than hard-coded English.
const fs = require('fs');
const path = require('path');

const clientRoot = path.resolve(__dirname, '../../../client/src');
const locales = ['en', 'es', 'es-419', 'fr', 'pt'];
const files = [
    'components/projects/DataConnectionsTab.jsx',
    'components/projects/KoboConnectionSettings.jsx',
    'components/projects/NewProjectModal.jsx'
];

function flatten(obj, prefix = '', out = {}) {
    for (const [key, value] of Object.entries(obj)) {
        const full = prefix ? `${prefix}.${key}` : key;
        if (value && typeof value === 'object') flatten(value, full, out);
        else out[full] = value;
    }
    return out;
}

const packs = Object.fromEntries(locales.map(locale => [locale,
    flatten(JSON.parse(fs.readFileSync(path.join(clientRoot, 'translations', `${locale}.json`), 'utf8')))]));
const sources = files.map(file => fs.readFileSync(path.join(clientRoot, file), 'utf8'));
const keys = [...new Set(sources.flatMap(src => [...src.matchAll(/\bt\('([A-Za-z0-9_.]+)'/g)].map(m => m[1])))];

test('every Kobo connection key exists in all five screen languages', () => {
    expect(keys.length).toBeGreaterThan(40);
    for (const locale of locales) {
        const missing = keys.filter(key => typeof packs[locale][key] !== 'string');
        expect({ locale, missing }).toEqual({ locale, missing: [] });
    }
});

test('French and Portuguese Kobo screens are not English copies', () => {
    const allowedSame = new Set(['Kobo', 'URL']);
    for (const locale of ['fr', 'pt']) {
        const copies = keys.filter(key => (key.startsWith('projects.connections.') || key.startsWith('projects.create.'))
            && packs[locale][key] === packs.en[key] && !allowedSame.has(packs.en[key]) && packs.en[key].length > 3);
        expect({ locale, copies }).toEqual({ locale, copies: [] });
    }
});

test('the Sync Now summary and toggle messages are translated, not hard-coded English', () => {
    const tab = sources[0];
    expect(tab).not.toMatch(/`Sync complete:/);
    expect(tab).not.toMatch(/`Connection status updated to/);
    expect(tab).not.toMatch(/parts\.push\('Kobo returned/);
    for (const key of ['syncDone', 'syncDoneFrom', 'syncNoNew', 'syncUnrecognized', 'syncFieldsFound',
        'syncSkipped', 'syncSkippedWhy', 'syncForeignCollision', 'syncCollisionOwner', 'syncCollisionOwnerExamples',
        'toggledOn', 'toggledOff']) {
        expect(tab).toContain(`t('projects.connections.${key}'`);
    }
});
