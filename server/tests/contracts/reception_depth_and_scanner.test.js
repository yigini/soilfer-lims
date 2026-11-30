const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const esbuild = require('../../../client/node_modules/esbuild');

const client = (...p) => path.resolve(__dirname, '../../../client/src', ...p);
function loadDepth() {
    const module = { exports: {} };
    const code = esbuild.transformSync(fs.readFileSync(client('utils/sampleDepth.js'), 'utf8'), { loader: 'js', format: 'cjs' }).code;
    vm.runInNewContext(code, { module, exports: module.exports, JSON, Number, String, Object });
    return module.exports;
}
const depth = loadDepth();

describe('Kobo depth at reception (Luis, KOBOTEST)', () => {
    test('a layer code is never shown as centimetres', () => {
        expect(depth.formatDepthLabel('D1')).toBe('D1');
        expect(depth.formatDepthLabel('D1', { top: 0, bottom: 20 })).toBe('D1 · 0–20 cm');
        expect(depth.formatDepthLabel('0-20')).toBe('0–20 cm');
        expect(depth.formatDepthLabel('30')).toBe('30 cm');
        expect(depth.formatDepthLabel('0–30 cm')).toBe('0–30 cm');
        expect(depth.formatDepthLabel('', { top: 20, bottom: 50 })).toBe('20–50 cm');
        expect(depth.formatDepthLabel(null)).toBeNull();
    });

    test('the interval comes from columns first, then the Kobo field metadata', () => {
        expect(depth.sampleDepthInterval({ depthTopCm: 0, depthBottomCm: 20 })).toEqual({ top: 0, bottom: 20 });
        const kobo = { fieldMetadata: JSON.stringify({ depth: { value: 'D2', source: 'KOBO' }, depthTopCm: { value: 20 }, depthBottomCm: { value: 50 } }) };
        expect(depth.sampleDepthInterval(kobo)).toEqual({ top: 20, bottom: 50 });
        expect(depth.sampleDepthLayer(kobo)).toBe('D2');
        expect(depth.sampleDepthInterval({ fieldMetadata: { depth: { value: 'D1' } } })).toEqual({ top: null, bottom: null });
    });

    test('reception carries the source depth into the intake form', () => {
        const src = fs.readFileSync(client('pages/Reception.jsx'), 'utf8');
        const body = src.slice(src.indexOf('const populateDeskFacts'), src.indexOf('const handleLookup = async'));
        expect(body).toMatch(/receptionDepth\(targetSample, targetProject\)/);
        expect(body).toMatch(/depthTopCm: sourceDepth\.top, depthBottomCm: sourceDepth\.bottom/);
    });
});

describe('Scan Sample ID camera', () => {
    const src = fs.readFileSync(client('components/common/QRScanner.jsx'), 'utf8');
    test('starts the camera directly and does not restart on every parent render', () => {
        expect(src).not.toMatch(/import \{ Html5QrcodeScanner \}/);
        expect(src).toMatch(/\.start\(\s*\{ facingMode: 'environment' \}/);
        expect(src).toMatch(/onScanRef\.current = onScan/);
        expect(src).not.toMatch(/\}, \[onScan\]\);\s*\n\s*return \(/);
    });
    test('explains blocked, missing and busy cameras and offers a photo fallback', () => {
        for (const key of ['denied', 'noCamera', 'busy', 'insecure', 'unsupported', 'fromImage', 'retry']) expect(src).toContain(`qrScanner.${key}`);
        const en = require('../../../client/src/translations/en.json');
        expect(en.qrScanner.denied).toMatch(/Privacy & Security/);
    });
});
