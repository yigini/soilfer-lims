import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { CheckCircle2, Eye, PenLine } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { useLabMode } from '../../context/LabModeContext';

// What the system noticed about a sample's results, with a suggestion, on the simple
// version. It is advice for the manager and the auditor. They decide.

const SUGGESTION = {
    ACCEPT: ['simpleAdvice.suggestion.ACCEPT', 'Looks fine', 'bg-emerald-100 text-emerald-900', CheckCircle2],
    LOOK_AGAIN: ['simpleAdvice.suggestion.LOOK_AGAIN', 'Look again', 'bg-amber-100 text-amber-900', Eye],
    NEEDS_REASON: ['simpleAdvice.suggestion.NEEDS_REASON', 'Needs a written reason', 'bg-red-100 text-red-900', PenLine]
};

const NOTES = {
    REFERENCE_FAILED: ['simpleAdvice.notes.REFERENCE_FAILED', 'The reference sample read out of range that day.'],
    REFERENCE_MISSING: ['simpleAdvice.notes.REFERENCE_MISSING', 'No reference sample reading was written down for that day.'],
    REFERENCE_NOT_RECORDED: ['simpleAdvice.notes.REFERENCE_NOT_RECORDED', 'No reference sample reading that day (your lab does not ask for one).'],
    BLANK_HIGH: ['simpleAdvice.notes.BLANK_HIGH', 'The blank read higher than your lab allows.'],
    BATCH_QC: ['simpleAdvice.notes.BATCH_QC', 'This result belongs to a batch whose QC is not passed.'],
    OUTSIDE_TYPICAL_RANGE: ['simpleAdvice.notes.OUTSIDE_TYPICAL_RANGE', 'The value is outside the range your lab usually sees.'],
    BELOW_LOQ: ['simpleAdvice.notes.BELOW_LOQ', 'The value is below what the method can measure reliably.'],
    BELOW_LOD: ['simpleAdvice.notes.BELOW_LOD', 'The value is below what the method can detect.'],
    ABOVE_RANGE: ['simpleAdvice.notes.ABOVE_RANGE', 'The value is above the calibrated range.'],
    OVERRIDE_APPROVED: ['simpleAdvice.notes.OVERRIDE_APPROVED', 'The value was outside the possible range and the manager allowed it.']
};

function Chip({ suggestion, t }) {
    const [key, text, colour, Icon] = SUGGESTION[suggestion] || SUGGESTION.LOOK_AGAIN;
    return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${colour}`}><Icon size={12} aria-hidden="true" />{t(key, text)}</span>;
}

// `whenSimple`: on a page both versions share, ask the server only when the laboratory is on the simple version.
export default function SimpleAdvice({ sampleId, refreshKey = 0, compact = false, whenSimple = false }) {
    const { t } = useLanguage();
    const wanted = Boolean((useLabMode() || {}).simple) || !whenSimple;
    const [advice, setAdvice] = useState(null);

    const load = useCallback(async () => {
        if (!sampleId || !wanted) { setAdvice(null); return; }
        try { setAdvice((await axios.get(`/api/simple-qc/advice/${encodeURIComponent(sampleId)}`)).data); }
        catch { setAdvice(null); }
    }, [sampleId, wanted]);
    useEffect(() => { load(); }, [load, refreshKey]);

    if (!advice || advice.results.length === 0) return null;
    return (
        <div className={`rounded-md border border-sf-divider ${compact ? 'p-2' : 'p-3'} space-y-2 text-sm`} data-testid="simple-advice">
            <p className="flex flex-wrap items-center gap-2 font-semibold">
                {t('simpleAdvice.title', 'What the system noticed')} <Chip suggestion={advice.suggestion} t={t} />
                <span className="font-normal text-sf-muted">{t('simpleAdvice.adviceOnly', 'Advice only. You decide.')}</span>
            </p>
            <ul className="space-y-1">
                {advice.results.map(row => (
                    <li key={row.resultId} className="rounded border border-sf-divider px-2 py-1.5 space-y-1">
                        <p className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold">{row.analysisName}</span>
                            <span className="font-mono">{row.value}{row.unit ? ` ${row.unit}` : ''}</span>
                            <Chip suggestion={row.suggestion} t={t} />
                        </p>
                        {row.notes.map(note => <p key={note} className="text-sf-muted">{t((NOTES[note] || [note])[0], (NOTES[note] || [note, note])[1])}</p>)}
                        {row.reference && (
                            <p className="text-xs text-sf-muted">{row.reference.rule === 'DIFFERENCE'
                                ? t('simpleAdvice.referenceDiff', 'Reference sample: known value {expected}, read {measured} ({difference} away). Written by {name}.',
                                    { expected: row.reference.expected, measured: row.reference.measured, difference: row.reference.difference, name: row.reference.recordedByName })
                                : t('simpleAdvice.reference', 'Reference sample: known value {expected}, read {measured} ({percent}%). Written by {name}.',
                                    { expected: row.reference.expected, measured: row.reference.measured, percent: row.reference.recoveryPct, name: row.reference.recordedByName })}</p>
                        )}
                        {row.managerReason && (
                            <p className="text-xs"><span className="font-semibold">{t('simpleAdvice.managerReason', 'The manager accepted it and wrote:')}</span> {row.managerReason}</p>
                        )}
                    </li>
                ))}
            </ul>
            {advice.suggestion === 'NEEDS_REASON' && (
                <p className="text-xs text-sf-muted">{t('simpleAdvice.needsReasonHelp', 'To accept these results, ask the analyst for the reference sample reading, or write your reason in the box below.')}</p>
            )}
        </div>
    );
}
