import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { Camera, ImageUp, RefreshCw, X } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

// Map a getUserMedia / html5-qrcode failure to a status we can explain to the user.
export const cameraErrorStatus = (error) => {
    const text = String(error?.name || error?.message || error || '');
    if (/NotAllowed|Permission|denied/i.test(text)) return 'denied';
    if (/NotFound|Overconstrained|no camera|Requested device not found/i.test(text)) return 'noCamera';
    if (/NotReadable|TrackStart|Could not start video source|in use/i.test(text)) return 'busy';
    return 'failed';
};

export const cameraSupportStatus = (win = typeof window !== 'undefined' ? window : undefined) => {
    if (!win) return 'unsupported';
    if (win.isSecureContext === false) return 'insecure';
    if (!win.navigator?.mediaDevices?.getUserMedia) return 'unsupported';
    return null;
};

/**
 * Sample ID scanner. Starts the camera as soon as it opens (the browser asks for
 * permission the first time), and always offers a photo/file fallback.
 *
 * The previous version used Html5QrcodeScanner, whose built-in dashboard was torn
 * down and rebuilt on every parent render (onScan was an effect dependency), so the
 * camera permission flow could never finish. This version starts the camera once
 * per open and keeps the latest onScan in a ref.
 */
const QRScanner = ({ onScan, onClose }) => {
    const { t } = useLanguage();
    const regionId = useRef(`qr-reader-${Math.random().toString(36).slice(2, 10)}`).current;
    const scannerRef = useRef(null);
    const onScanRef = useRef(onScan);
    const doneRef = useRef(false);
    const fileInputRef = useRef(null);
    const [status, setStatus] = useState('starting');
    const [attempt, setAttempt] = useState(0);

    useEffect(() => { onScanRef.current = onScan; }, [onScan]);

    const stopScanner = useCallback(async () => {
        const scanner = scannerRef.current;
        if (!scanner) return;
        try {
            if (scanner.isScanning) await scanner.stop();
        } catch { /* already stopped */ }
        try { scanner.clear(); } catch { /* region already gone */ }
    }, []);

    const finish = useCallback(async (decodedText) => {
        if (doneRef.current) return;
        doneRef.current = true;
        await stopScanner();
        onScanRef.current?.(String(decodedText).trim());
    }, [stopScanner]);

    useEffect(() => {
        let cancelled = false;
        const unsupported = cameraSupportStatus();
        if (unsupported) {
            setStatus(unsupported);
            return undefined;
        }
        setStatus('starting');
        const scanner = new Html5Qrcode(regionId, /* verbose= */ false);
        scannerRef.current = scanner;
        scanner.start(
            { facingMode: 'environment' },
            {
                fps: 10,
                qrbox: (width, height) => {
                    const size = Math.max(150, Math.floor(Math.min(width, height) * 0.7));
                    return { width: size, height: size };
                }
            },
            (decodedText) => { finish(decodedText); },
            () => { /* no code in this frame */ }
        ).then(() => {
            if (cancelled) { stopScanner(); return; }
            setStatus('active');
        }).catch((error) => {
            if (cancelled) return;
            console.warn('[QRScanner] camera start failed', error);
            setStatus(cameraErrorStatus(error));
        });
        return () => {
            cancelled = true;
            stopScanner();
        };
    }, [regionId, attempt, finish, stopScanner]);

    const handleFile = async (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setStatus('readingImage');
        await stopScanner();
        try {
            const reader = new Html5Qrcode(regionId, false);
            scannerRef.current = reader;
            const decodedText = await reader.scanFile(file, false);
            await finish(decodedText);
        } catch (error) {
            console.warn('[QRScanner] image scan failed', error);
            setStatus('noCodeInImage');
        }
    };

    const messages = {
        starting: t('qrScanner.starting', 'Starting the camera… If your browser asks, choose Allow.'),
        active: t('qrScanner.align', 'Align the QR code or barcode within the frame'),
        denied: t('qrScanner.denied', 'Camera access is blocked. Allow the camera for this site in your browser (padlock icon in the address bar). On a Mac, also check System Settings → Privacy & Security → Camera and switch your browser on.'),
        noCamera: t('qrScanner.noCamera', 'No camera was found on this device. You can scan a photo of the label instead.'),
        busy: t('qrScanner.busy', 'The camera is being used by another app (for example Teams or Zoom). Close it there and try again.'),
        insecure: t('qrScanner.insecure', 'The camera only works on a secure (https) address. Open the LIMS with https:// and try again.'),
        unsupported: t('qrScanner.unsupported', 'This browser cannot use the camera. You can scan a photo of the label instead.'),
        failed: t('qrScanner.failed', 'The camera could not start. Try again, or scan a photo of the label instead.'),
        readingImage: t('qrScanner.readingImage', 'Reading the image…'),
        noCodeInImage: t('qrScanner.noCodeInImage', 'No QR code or barcode was found in that image. Try a sharper, closer photo.')
    };
    const isProblem = !['starting', 'active', 'readingImage'].includes(status);
    const canRetry = ['denied', 'noCamera', 'busy', 'failed', 'noCodeInImage'].includes(status);

    return (
        <div className="fixed inset-0 bg-black/80 z-[100] flex flex-col items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby={`${regionId}-title`}>
            <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden relative">
                <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                    <h3 id={`${regionId}-title`} className="font-bold text-gray-800">{t('qrScanner.title', 'Scan Sample ID')}</h3>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={t('common.close', 'Close')}
                        className="p-2 hover:bg-gray-200 rounded-full transition-colors"
                    >
                        <X size={20} />
                    </button>
                </div>

                <div className="p-6">
                    <div className="relative w-full min-h-[240px] overflow-hidden rounded-xl border-2 border-dashed border-gray-300 bg-gray-900/5">
                        <div id={regionId} data-testid="qr-reader" className="w-full" />
                        {status !== 'active' && (
                            <div className="absolute inset-0 flex items-center justify-center text-gray-400 pointer-events-none">
                                <Camera size={40} className={status === 'starting' ? 'animate-pulse' : ''} />
                            </div>
                        )}
                    </div>

                    <div className="mt-5 text-center" aria-live="polite">
                        <p data-testid="qr-status" data-status={status} className={`text-sm mb-2 ${isProblem ? 'text-amber-700' : 'text-gray-500'}`}>{messages[status]}</p>
                        {status === 'active' && (
                            <div className="flex justify-center items-center gap-2">
                                <span className="w-2 h-2 bg-blue-500 rounded-full animate-ping"></span>
                                <span className="text-xs font-bold text-blue-600 uppercase tracking-widest">{t('qrScanner.active', 'Scanner active')}</span>
                            </div>
                        )}
                    </div>

                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                        {canRetry && (
                            <button type="button" onClick={() => { doneRef.current = false; setAttempt(n => n + 1); }}
                                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-gray-300 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                                <RefreshCw size={16} /> {t('qrScanner.retry', 'Try camera again')}
                            </button>
                        )}
                        <button type="button" onClick={() => fileInputRef.current?.click()}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-gray-300 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                            <ImageUp size={16} /> {t('qrScanner.fromImage', 'Scan from a photo')}
                        </button>
                        <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleFile} data-testid="qr-file-input" />
                    </div>
                </div>

                <div className="p-4 bg-gray-50 border-t flex justify-center">
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-6 py-2 text-gray-600 font-bold hover:text-gray-900"
                    >
                        {t('common.cancel', 'Cancel')}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default QRScanner;
