import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import QRCode from 'qrcode';
import { CheckCircle2, Printer, ScanLine } from 'lucide-react';
import { StandardLabelCard, CompactLabelCard } from '../common/LabelPrintDialog';

// The wizard's printer and scanner test. The label belongs to no sample, so
// nothing is added to the lab's records except the fact that the test worked.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function testCode() {
    const bytes = new Uint8Array(6);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return `TEST-${[...bytes].map(byte => ALPHABET[byte % ALPHABET.length]).join('')}`;
}

const PAGE = {
    STANDARD: { size: '101mm 54mm', width: '101mm', height: '54mm' },
    COMPACT: { size: '50mm 25mm', width: '50mm', height: '25mm' }
};

export default function LabelTest({ labId, labName, done, reload, t }) {
    const code = useMemo(testCode, []);
    const [format, setFormat] = useState('STANDARD'), [qr, setQr] = useState('');
    const [printing, setPrinting] = useState(false), [printed, setPrinted] = useState(false);
    const [scanned, setScanned] = useState(''), [state, setState] = useState(done ? 'passed' : 'waiting'), [failed, setFailed] = useState('');
    const scanBox = useRef(null);

    useEffect(() => {
        let current = true;
        QRCode.toDataURL(code, { width: 240, margin: 1, errorCorrectionLevel: 'M' }).then(url => { if (current) setQr(url); }).catch(() => {});
        return () => { current = false; };
    }, [code]);

    useEffect(() => {
        if (!printing) return undefined;
        const finish = () => { setPrinting(false); setPrinted(true); setTimeout(() => scanBox.current?.focus(), 0); };
        window.addEventListener('afterprint', finish);
        // window.print() blocks in most browsers; afterprint covers the others.
        const run = requestAnimationFrame(() => { window.print(); finish(); });
        return () => { cancelAnimationFrame(run); window.removeEventListener('afterprint', finish); };
    }, [printing]);

    const check = async (event, typed = scanned) => {
        event?.preventDefault();
        const value = typed.trim();
        if (!value || state === 'saving') return;
        setFailed('');
        if (value !== code) {
            setState('mismatch'); setScanned('');
            scanBox.current?.focus();
            return;
        }
        setState('saving');
        try {
            await axios.post(`/api/labs/${encodeURIComponent(labId)}/setup/label-test`, { code, scanned: value });
            setState('passed');
            await reload();
        } catch (err) {
            setState('waiting');
            setFailed(err?.response?.data?.error || t('setupWizard.saveFailed', 'That did not save. Please check and try again.'));
        }
    };

    const sample = { labelCode: code, assignedLab: labName, originalId: t('setupWizard.tryIt.labelNote', 'Printer test. Not a sample.') };
    const Card = format === 'STANDARD' ? StandardLabelCard : CompactLabelCard;
    const page = PAGE[format];

    if (state === 'passed') {
        return (
            <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 p-3 text-sm font-semibold">
                <CheckCircle2 size={18} aria-hidden="true" />{t('setupWizard.tryIt.passed', 'Your printer and scanner work. You are ready for real samples.')}
            </p>
        );
    }

    return (
        <div className="space-y-4 text-sm">
            <ol className="list-decimal pl-5 space-y-1.5">
                <li>{t('setupWizard.tryIt.step1', 'Choose the label size you use and print the test label below.')}</li>
                <li>{t('setupWizard.tryIt.step2', 'Click in the box under the label, then scan the printed label with your scanner.')}</li>
                <li>{t('setupWizard.tryIt.step3', 'If the code matches, your printer and scanner are ready.')}</li>
            </ol>
            <div className="flex flex-wrap items-end gap-3">
                <label className="space-y-1">
                    <span className="block font-semibold">{t('setupWizard.tryIt.size', 'Label size')}</span>
                    <select className="border border-sf-divider rounded-md px-3 py-2 bg-white dark:bg-transparent" value={format} onChange={e => setFormat(e.target.value)}>
                        <option value="STANDARD">{t('setupWizard.tryIt.standard', 'Standard (101 × 54 mm)')}</option>
                        <option value="COMPACT">{t('setupWizard.tryIt.compact', 'Small (50 × 25 mm)')}</option>
                    </select>
                </label>
                <button type="button" onClick={() => setPrinting(true)} disabled={!qr || printing}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 font-semibold disabled:opacity-50">
                    <Printer size={16} aria-hidden="true" />{printed ? t('setupWizard.tryIt.printAgain', 'Print it again') : t('setupWizard.tryIt.print', 'Print the test label')}
                </button>
            </div>
            <div className="overflow-auto rounded-md border border-dashed border-sf-divider p-3 bg-gray-50 dark:bg-white/5 w-fit max-w-full" data-testid="label-test-preview">
                <Card sample={sample} qrDataUrl={qr} />
            </div>
            <form onSubmit={check} className="space-y-1.5">
                <label className="block font-semibold" htmlFor="label-test-scan">
                    <ScanLine size={16} className="inline mr-1.5 -mt-0.5" aria-hidden="true" />{t('setupWizard.tryIt.scanHere', 'Scan the printed label here')}
                </label>
                <input id="label-test-scan" ref={scanBox} value={scanned} onChange={e => {
                        const typed = e.target.value;
                        setScanned(typed); if (state === 'mismatch') setState('waiting');
                        // Some scanners do not press Enter. A scan that already matches the label is enough.
                        if (typed.trim() === code) check(null, typed);
                    }}
                    autoComplete="off" spellCheck={false} className="w-full max-w-sm border border-sf-divider rounded-md px-3 py-2 font-mono bg-white dark:bg-transparent"
                    placeholder={t('setupWizard.tryIt.scanPlaceholder', 'The code appears here when you scan')} />
                <p className="text-xs text-sf-muted">{t('setupWizard.tryIt.scanHint', 'Most scanners press Enter by themselves. If yours does not, press Enter.')}</p>
                {state === 'mismatch' && <p role="alert" className="text-red-700">{t('setupWizard.tryIt.mismatch', "That is not the code on the test label. Check that you scanned the new label and try again.")}</p>}
                {state === 'saving' && <p role="status" className="text-sf-muted">{t('setupWizard.saving', 'Saving…')}</p>}
                {failed && <p role="alert" className="text-red-700">{failed}</p>}
            </form>
            {printing && createPortal(
                <div id="label-print-portal" className="print-only hidden">
                    <style>{`@media print {
                        @page { margin:0; size:${page.size}; }
                        html, body { margin:0 !important; padding:0 !important; height:auto !important; min-height:0 !important; background:white !important; }
                        body > * { display:none !important; }
                        body > #label-print-portal { display:block !important; }
                        .sample-label-page { width:${page.width}; height:${page.height}; overflow:hidden; margin:0; }
                    }`}</style>
                    <div className="sample-label-page"><Card sample={sample} qrDataUrl={qr} isPrint /></div>
                </div>, document.body)}
        </div>
    );
}
