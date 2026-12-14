/**
 * /samples: the lifecycle strip, quick filters and Filters button use translation keys
 * that exist in every language, so they follow the selected language.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../../../client/src');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const LANGS = ['en', 'es', 'es-419', 'fr', 'pt'];
const dicts = Object.fromEntries(LANGS.map(l => [l, JSON.parse(read(`translations/${l}.json`))]));
const lookup = (d, key) => key.split('.').reduce((n, p) => (n && typeof n === 'object' ? n[p] : undefined), d);

const keysIn = src => [
    ...src.matchAll(/\bt\(\s*'([\w.-]+)'/g),
    ...src.matchAll(/(?:labelKey|descKey): '([\w.-]+)'/g),
].map(m => m[1]);

describe('samples page header is translated', () => {
    const header = read('components/samples/SamplesHeader.jsx');
    const filterBar = read('components/samples/SamplesFilterBar.jsx');

    test('lifecycle labels and descriptions go through t()', () => {
        expect(header).toContain('t(status.labelKey, status.label)');
        expect(header).toContain('t(status.descKey, status.description)');
        expect(header).not.toMatch(/\{status\.label\}/);
        expect((header.match(/labelKey: 'samplesSection\.lifecycle\./g) || []).length).toBe(6);
    });

    test('every status quick filter has a translation key', () => {
        const rows = filterBar.match(/\{ id: '[^']+', label: [^\n]+/g);
        expect(rows.length).toBeGreaterThanOrEqual(9);
        rows.forEach(row => expect(row).toContain('labelKey:'));
    });

    test.each(LANGS)('every key used exists in %s', lang => {
        const missing = [...new Set([...keysIn(header), ...keysIn(filterBar)])]
            .filter(key => typeof lookup(dicts[lang], key) !== 'string');
        expect(missing).toEqual([]);
    });

    test('Spanish shows Spanish words', () => {
        expect(lookup(dicts.es, 'samplesSection.lifecycle.expected')).toBe('Esperada');
        expect(lookup(dicts.es, 'samplesSection.filterBar.filtersButton')).toBe('Filtros');
    });
});
