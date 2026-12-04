const fs = require('node:fs');
const path = require('node:path');

// #528: the setup wizard shows the lab's own analyses in a second, ticked box under the main list.
const steps = fs.readFileSync(path.resolve(__dirname, '../../../client/src/components/setup/wizardSteps.jsx'), 'utf8');
const analysesStep = steps.slice(steps.indexOf('function AnalysesStep('), steps.indexOf('// ── 5. Packages'));

describe('setup wizard: "Analyses your lab runs" box', () => {
    test('the box replaces the plain-text list under the main list', () => {
        expect(analysesStep).not.toContain('analysis-your-list');
        expect(analysesStep).toContain('data-testid="analysis-chosen-box"');
        expect(analysesStep.indexOf('data-testid="analysis-tick-list"')).toBeLessThan(analysesStep.indexOf('data-testid="analysis-chosen-box"'));
        expect(analysesStep.indexOf('data-testid="analysis-chosen-box"')).toBeLessThan(analysesStep.indexOf('className={primaryButton} onClick={save}'));
    });

    test('both lists tick and untick the same selection, so the count and save button follow either one', () => {
        expect(analysesStep.match(/onChange=\{\(\) => toggle\(row\.code\)\}/g)).toHaveLength(2);
        expect(analysesStep).toContain("t('setupWizard.analyses.boxTitle', { count: chosenRows.length }, 'Analyses your lab runs ({count})')");
        // Only ticked analyses are saved.
        expect(analysesStep).toContain('codes: chosenRows.map(row => row.code)');
    });

    test('an unticked analysis stays in the box, greyed out, until the step is left or saved', () => {
        expect(analysesStep).toContain('const change = next => { setPicked(next); setInBox(box => new Set([...box, ...next])); onDirty?.(true); };');
        expect(analysesStep).toContain('data.analyses.filter(item => inBox.has(item.code) || picked.has(item.code))');
        expect(analysesStep).toContain("${on ? '' : 'opacity-60'}");
        expect(analysesStep).toContain("t('setupWizard.analyses.boxRemoved', 'Removed. Tick it again to keep it.')");
    });

    test('each row shows its method, or offers "Choose a method" that leads to the row in the main list', () => {
        expect(analysesStep).toContain('<span className="text-sf-muted"> — {method}</span>');
        expect(analysesStep).toContain('onClick={() => goToMethod(row.code)}');
        expect(analysesStep).toContain('id={`analysis-row-${row.code}`}');
        expect(analysesStep).toContain('<select id={`analysis-method-${row.code}`}');
        expect(analysesStep).toContain("document.getElementById(`analysis-method-${code}`)?.focus({ preventScroll: true })");
    });

    test('an empty box says how to start, and a long box scrolls on its own', () => {
        expect(analysesStep).toContain("t('setupWizard.analyses.boxEmpty', 'No analyses selected yet. Tick them in the list above or start from a ready-made set.')");
        expect(analysesStep).toContain('<div className="max-h-[18rem] overflow-y-auto">');
        expect(analysesStep).toContain('aria-labelledby="analysis-chosen-title"');
    });
});
