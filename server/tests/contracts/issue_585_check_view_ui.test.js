'use strict';
// #585: the check view sets ID errors apart from photo warnings, shows what differs between
// the site ID and the sample ID, and fixes a swapped topsoil/subsoil pair in one step.
const fs = require('node:fs'), path = require('node:path');
const read = file => fs.readFileSync(path.resolve(__dirname, '../../../client/src', file), 'utf8');

describe('#585 check view: client wiring', () => {
    const src = read('pages/FieldCheck.jsx');

    test('ID errors and warnings are separate groups with their own counts and look', () => {
        expect(src).toMatch(/const WARNING_FLAGS = \['NO_BAG_PHOTO'\];/);
        expect(src).toMatch(/const ID_ERROR_FLAGS = \[[^\]]*'TOP_SUB_SWAPPED'[^\]]*\];/);
        expect(src.match(/const ID_ERROR_FLAGS = \[[^\]]*\];/)[0]).not.toContain('NO_BAG_PHOTO');
        expect(src).toMatch(/data-testid="field-check-id-error-count"/);
        expect(src).toMatch(/summary\.idErrorRecords/);
        expect(src).toMatch(/data-kind=\{warning \? 'warning' : 'id-error'\}/);
    });

    test('a mismatch with the site shows both IDs with the differing characters marked', () => {
        expect(src).toMatch(/data-testid="field-check-id-diff"/);
        expect(src).toMatch(/differingPart\(row\.siteId, row\.idStem\)/);
        expect(src).toMatch(/Either one can be wrong/);
        // The helper itself: GHA0113-2-1C against GHA0113-1-1C differs in one character.
        const body = src.slice(src.indexOf('function differingPart'), src.indexOf('// #585: the site ID above'));
        const differingPart = new Function(`${body}; return differingPart;`)();
        expect(differingPart('GHA0113-2-1C', 'GHA0113-1-1C')).toEqual([['GHA0113-', '2', '-1C'], ['GHA0113-', '1', '-1C']]);
        expect(differingPart('GHA0301-1-1C', 'GHA0310-1-1C')).toEqual([['GHA03', '01', '-1-1C'], ['GHA03', '10', '-1-1C']]);
        expect(differingPart('AB', 'ABC')).toEqual([['AB', '', ''], ['AB', 'C', '']]);
    });

    test('a swapped pair offers "Swap the IDs" as the first choice and shows what each bag becomes', () => {
        // #590: a not-collected record or a confirmed one starts on its own choice; otherwise a swapped pair comes first.
        expect(src).toMatch(/const \[action, setAction\] = useState\([^\n]*canSwap \? 'SWAP_IDS' : row\.suggestedId \? 'CORRECT_ID'/);
        expect(src).toMatch(/data-testid="field-check-swap-preview"/);
        expect(src).toMatch(/data-testid="field-check-swap-help"/);
    });

    test('the project rules form sends whether a missing photo alone blocks reception', () => {
        const modal = read('components/projects/ProjectActionsModal.jsx');
        expect(modal).toMatch(/photoBlocksReception: value\.photoBlocksReception/);
        expect(modal).toMatch(/projects\.fieldIds\.photoBlocksReception/);
    });
});
