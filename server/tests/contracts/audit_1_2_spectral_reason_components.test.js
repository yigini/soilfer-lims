const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('../../../client/node_modules/esbuild');
const React = require('../../../client/node_modules/react');
const clientRoot = path.resolve(__dirname, '../../../client/src');
const settle = () => new Promise(resolve => setImmediate(resolve));
const t = key => key;
function load(file, resolve = () => ({})) {
    const module = { exports: {} };
    vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.join(clientRoot, file), 'utf8'),
        { loader: file.endsWith('.jsx') ? 'jsx' : 'js', format: 'cjs' }).code,
    { module, exports: module.exports, require: resolve, console, FileReader: class {
        readAsText(file) { this.onload({ target: { result: file.contents } }); }
    }, FormData: class {
        constructor() { this.fields = []; }
        append(key, value) { this.fields.push([key, value]); }
        set(key, value) { this.fields = this.fields.filter(([name]) => name !== key); this.append(key, value); }
        get(key) { return this.fields.find(([name]) => name === key)?.[1]; }
        getAll(key) { return this.fields.filter(([name]) => name === key).map(([, value]) => value); }
    }, window: { addEventListener() {}, removeEventListener() {} } });
    return module.exports;
}
const workflow = load('utils/spectralWorkflowRequest.js');
const quantities = load('utils/spectralQuantity.js');
function elements(tree, predicate) {
    if (Array.isArray(tree)) return tree.flatMap(node => elements(node, predicate));
    if (!tree || typeof tree !== 'object') return [];
    return [...(predicate(tree) ? [tree] : []), ...elements(tree.props?.children, predicate)];
}
function host(file, axios = {}, translate = t) {
    const states = [], showDialog = jest.fn();
    let cursor = 0;
    const hooks = { ...React, useState(initial) {
        const index = cursor++;
        if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
        return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    }, useMemo: fn => fn(), useCallback: fn => fn, useEffect: () => {} };
    const icons = new Proxy({}, { get: (_, iconName) => Object.assign(() => null, { iconName }) });
    const exported = load(file, name => {
        if (name === 'react') return hooks;
        if (name === 'axios') return axios;
        if (name === 'lucide-react' || name === 'recharts') return icons;
        if (name === 'react-router-dom') return { useSearchParams: () => [new URLSearchParams()] };
        if (name.includes('AuthContext')) return { useAuth: () => ({ user: { role: 'LAB_MANAGER' } }) };
        if (name.includes('LanguageContext')) return { useLanguage: () => ({ t: translate }) };
        if (name.includes('DialogContext')) return { useDialog: () => ({ showDialog }) };
        if (name.includes('NotificationContext')) return { useNotifications: () => ({}) };
        if (name.includes('spectralWorkflowRequest')) return workflow;
        if (name.includes('spectralQuantity')) return quantities;
        return () => null;
    });
    const component = exported.default || exported.DialogProvider;
    return { states, showDialog, render(props = {}) { cursor = 0; return component(props); } };
}

test('required prompt blocks whitespace by button and Enter and submits the actual reason', () => {
    const h = host('context/DialogContext.jsx');
    const confirm = jest.fn();
    h.render().props.value.showDialog({ type: 'prompt', title: 'Reason', inputRequired: true, onConfirm: confirm });
    let tree = h.render(), input = elements(tree, node => node.type === 'input')[0];
    input.props.onChange({ target: { value: '   ' } });
    tree = h.render(); input = elements(tree, node => node.type === 'input')[0];
    const button = elements(tree, node => node.type === 'button' && node.props.children === 'OK')[0];
    expect(button.props.disabled).toBe(true); button.props.onClick(); input.props.onKeyDown({ key: 'Enter' });
    expect(confirm).not.toHaveBeenCalled();
    input.props.onChange({ target: { value: 'Instrument recheck' } });
    tree = h.render();
    elements(tree, node => node.type === 'button' && node.props.children === 'OK')[0].props.onClick();
    expect(confirm).toHaveBeenCalledWith('Instrument recheck');
});

test('single library trash sends the required reason in the DELETE body', async () => {
    const axios = { delete: jest.fn().mockResolvedValue({ data: {} }) }, h = host('pages/SpectralLibrary.jsx', axios);
    h.render(); h.states[1] = [{ id: 'scan-179', labId: 'LABEL-179', status: 'PENDING', modality: 'NIR', metadata: {} }];
    h.states[8] = new Set(['scan-179']);
    const buttons = elements(h.render(), node => node.type === 'button' && elements(node, child => child.type?.iconName === 'Trash').length);
    buttons.at(-1).props.onClick();
    const prompt = h.showDialog.mock.calls.at(-1)[0];
    expect(prompt).toMatchObject({ type: 'prompt', inputRequired: true });
    await prompt.onConfirm('  '); expect(axios.delete).not.toHaveBeenCalled();
    await prompt.onConfirm('  Invalid acquisition  ');
    expect(axios.delete).toHaveBeenCalledWith('/api/spectral/scan-179', { data: { reason: 'Invalid acquisition' } });
});

test('batch trash preserves the selected ids and supplies one reason', async () => {
    const axios = { post: jest.fn().mockResolvedValue({ data: { message: 'Done' } }), get: jest.fn().mockResolvedValue({ data: { data: [] } }) };
    const h = host('pages/SpectralLibrary.jsx', axios); h.render(); h.states[6] = new Set(['scan-a', 'scan-b']);
    const button = elements(h.render(), node => node.type === 'button' && node.props.onClick?.name === 'handleBatchDelete')[0];
    button.props.onClick(); const prompt = h.showDialog.mock.calls.at(-1)[0];
    expect(prompt).toMatchObject({ type: 'prompt', inputRequired: true });
    await prompt.onConfirm('Replicates acquired in error');
    expect(axios.post).toHaveBeenCalledWith('/api/spectral/batch-delete', { ids: ['scan-a', 'scan-b'], reason: 'Replicates acquired in error' });
});

test('a reopen refusal prompts once and retries the same request with the supplied reason', async () => {
    const refusal = { response: { status: 409, data: { code: 'WORKITEM_REOPEN_REQUIRED' } } };
    const send = jest.fn().mockRejectedValueOnce(refusal).mockResolvedValueOnce({ data: { success: true } }), showDialog = jest.fn();
    const pending = workflow.requestWithSpectralReopen(send, showDialog, t); await settle();
    expect(showDialog.mock.calls[0][0]).toMatchObject({ type: 'prompt', inputRequired: true });
    showDialog.mock.calls[0][0].onConfirm('  A replacement scan is required  ');
    expect(await pending).toEqual({ data: { success: true } });
    expect(send.mock.calls).toEqual([[], ['A replacement scan is required']]);
});

test('canceling a reopen prompt does not retry; unrelated failures do not prompt', async () => {
    const send = jest.fn().mockRejectedValue({ response: { status: 409, data: { code: 'WORKITEM_REOPEN_REQUIRED' } } }), showDialog = jest.fn();
    const pending = workflow.requestWithSpectralReopen(send, showDialog, t); await settle();
    showDialog.mock.calls[0][0].onCancel(); expect(await pending).toBeNull(); expect(send).toHaveBeenCalledTimes(1);
    const other = { response: { status: 403, data: { code: 'ACCESS_DENIED' } } }; showDialog.mockClear(); send.mockRejectedValue(other);
    await expect(workflow.requestWithSpectralReopen(send, showDialog, t)).rejects.toBe(other); expect(showDialog).not.toHaveBeenCalled();
});

test('spectral reason prompts have messages in all five locales', () => {
    for (const locale of ['en', 'es', 'es-419', 'fr', 'pt']) {
        const messages = require(`../../../client/src/translations/${locale}.json`).spectralWorkflow;
        for (const key of ['reason', 'retry', 'reopenTitle', 'reopenMessage', 'trashTitle', 'trashMessage', 'batchTrashMessage', 'trashConfirm',
            'partialTitle', 'receiptTitle', 'receiptCounts', 'retryFailed', 'physicalQuantity', 'selectQuantity', 'quantityNotConfirmed']) {
            expect(messages[key]).toEqual(expect.any(String)); expect(messages[key].trim()).not.toBe('');
        }
    }
});

test('wide CSV upload requires and sends the selected physical quantity', async () => {
    const axios = { post: jest.fn(async url => ({ data: url === '/api/spectral/check-matches'
        ? { matchedCount: 1, unmatchedCount: 0 }
        : { results: { success: 1, failed: 0, errors: [] } } })) };
    const h = host('components/SpectraBatchUpload.jsx', axios);
    const wavelengths = Array.from({ length: 51 }, (_, i) => 400 + i);
    const file = {
        name: 'reflectance.csv',
        contents: ['LabID,' + wavelengths.join(','), 'SAMPLE-1,' + wavelengths.map(() => '0.4').join(',')].join('\n')
    };
    const setup = h.render();
    elements(setup, node => node.type === 'select')[0].props.onChange({ target: { value: 'spectrometer' } });
    elements(setup, node => node.type === 'input' && node.props.type === 'file')[0].props.onChange({ target: { files: [file] } });
    await elements(h.render(), node => node.type === 'button' && node.props.onClick?.name === 'handlePreview')[0].props.onClick();
    await settle();

    const preview = h.render();
    const uploadButton = tree => elements(tree, node => node.type === 'button' && node.props.onClick?.name === 'handleConfirm')[0];
    expect(uploadButton(preview).props.disabled).toBe(true);
    await uploadButton(preview).props.onClick();
    expect(axios.post).toHaveBeenCalledTimes(1);

    const selector = elements(preview, node => node.type === 'select' && node.props.required)[0];
    selector.props.onChange({ target: { value: 'REFLECTANCE' } });
    const confirmed = uploadButton(h.render());
    expect(confirmed.props.disabled).toBe(false);
    await confirmed.props.onClick();
    const [url, body] = axios.post.mock.calls[1];
    expect(url).toBe('/api/spectral/batch');
    expect(body.getAll('files')).toEqual([file]);
    expect(JSON.parse(body.get('scans'))).toEqual([expect.objectContaining({
        labId: 'SAMPLE-1', modality: 'NIR', quantity: 'REFLECTANCE', wavelengths
    })]);
});

const noSample = { filename: 'a.csv', error: 'No matching sample found for Lab ID "X". Spectrum was NOT uploaded.' };
const qcFailure = { filename: 'b.csv', saved: true, error: 'Saved with QC Failure: SATURATED. Requires manager review.' };
test.each([
    ['every file saved', { success: 2, failed: 0, skipped: 0, errors: [] }, 'spectralUpload.allSaved', 0, 0],
    ['every file skipped', { success: 0, failed: 0, skipped: 2, errors: [noSample, noSample] }, 'spectralUi.noneSaved', 2, 0],
    ['some files skipped', { success: 1, failed: 0, skipped: 1, errors: [noSample] }, 'spectralUi.someNotSaved', 1, 0],
    ['every file refused', { success: 0, failed: 1, skipped: 0, errors: [{ filename: 'c.csv', error: 'SAMPLE_NOT_FOUND' }] }, 'spectralUi.noneSaved', 1, 0],
    ['saved outside the quality limits', { success: 1, failed: 0, skipped: 0, errors: [qcFailure] }, 'spectralUpload.allSaved', 0, 1]
])('the upload receipt with %s', async (_name, results, title, refusedRows, qcRows) => {
    const axios = { post: jest.fn().mockResolvedValue({ data: { results } }) }, onUploadSuccess = jest.fn();
    const h = host('components/SpectraBatchUpload.jsx', axios), props = { onUploadSuccess };
    h.render(props);
    h.states[0] = 2; h.states[1] = { name: 'a.csv' }; h.states[2] = [h.states[1]]; h.states[9] = 'spectrometer';
    h.states[5] = { new: [], errors: [], scans: [{ labId: 'X', wavelengths: [4000, 400], values: [0.1, 0.2] }] };
    elements(h.render(props), node => node.type === 'select' && node.props.required)[0].props.onChange({ target: { value: 'ABSORBANCE' } });
    await elements(h.render(props), node => node.type === 'button' && node.props.onClick?.name === 'handleConfirm')[0].props.onClick();

    const receipt = h.render(props), part = id => elements(receipt, node => node.props?.['data-testid'] === id)[0];
    const rows = id => part(id) ? part(id).props.children.length : 0;
    expect(elements(receipt, node => node.type === 'h2')[0].props.children).toBe(title);
    expect(rows('spectral-upload-failures')).toBe(refusedRows);
    expect(rows('spectral-upload-qc')).toBe(qcRows);
    expect(Boolean(part('spectral-upload-skipped'))).toBe(results.skipped > 0);
    expect(onUploadSuccess).toHaveBeenCalledTimes(refusedRows ? 0 : 1);
});

test('the receipt names each row of a table by its Lab ID and translates the reason', async () => {
    const errors = [{ filename: 'table.csv', labId: 'LAB-2', code: 'SPECTRUM_ALREADY_SAVED', error: 'server text' }];
    const axios = { post: jest.fn().mockResolvedValue({ data: { results: { success: 2, failed: 0, skipped: 1, errors } } }) };
    const h = host('components/SpectraBatchUpload.jsx', axios);
    h.render(); h.states[0] = 2; h.states[1] = { name: 'table.csv' }; h.states[2] = [h.states[1]]; h.states[9] = 'spectrometer';
    h.states[5] = { errors: [], scans: [{ labId: 'LAB-1', wavelengths: [4000, 400], values: [0.1, 0.2] }] };
    elements(h.render(), node => node.type === 'select' && node.props.required)[0].props.onChange({ target: { value: 'ABSORBANCE' } });
    await elements(h.render(), node => node.type === 'button' && node.props.onClick?.name === 'handleConfirm')[0].props.onClick();
    const [row] = elements(h.render(), node => node.props?.['data-testid'] === 'spectral-upload-failures')[0].props.children;
    expect(row.props.children[0].props.children).toBe('LAB-2');
    expect(row.props.children).toContain('spectralUpload.reason.SPECTRUM_ALREADY_SAVED');
});

test('every text of the upload window and of the assignment notice exists in all five locales', () => {
    const fs = require('fs'), path = require('path'), client = path.join(__dirname, '../../../client/src');
    const used = ['components/SpectraBatchUpload.jsx', 'pages/SpectralLibrary.jsx', 'components/sample/WorkItemsTable.jsx']
        .flatMap(file => [...fs.readFileSync(path.join(client, file), 'utf8').matchAll(/'spectralUpload\.(\w+)'/g)].map(match => match[1]));
    const english = require('../../../client/src/translations/en.json');
    expect(new Set([...used, 'reason'])).toEqual(new Set(Object.keys(english.spectralUpload)));
    const parameters = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
    for (const locale of ['es', 'es-419', 'fr', 'pt']) {
        const messages = require(`../../../client/src/translations/${locale}.json`);
        for (const read of [pack => pack.spectralUpload, pack => pack.spectralUpload.reason, pack => pack.assignmentNotice]) {
            expect(Object.keys(read(messages))).toEqual(Object.keys(read(english)));
            for (const [key, text] of Object.entries(read(english))) if (typeof text === 'string') {
                expect(read(messages)[key].trim()).not.toBe('');
                expect(parameters(read(messages)[key])).toEqual(parameters(text));
            }
        }
    }
});

test.each([
    ['NIR', 'UNVERIFIED', 'Not confirmed'],
    ['MIR', undefined, 'Not confirmed'],
    ['NIR', 'ABSORBANCE', 'Absorbance']
])('the viewer labels %s data using its stored quantity (%s)', (modality, quantity, label) => {
    const messages = require('../../../client/src/translations/en.json').spectralWorkflow;
    const h = host('components/SpectraViewer.jsx', {}, key => messages[key.split('.').at(-1)]);
    const scan = { modality, quantity, chartData: [{ wavelength: 500, value: 0.4 }] };
    const tree = h.render({ data: scan });
    expect(elements(tree, node => node.type?.iconName === 'YAxis')[0].props.label.value).toBe(label);
});

test.each(['upload', 'review', 'staged'])('%s flow prompts once and resends the exact original files or decisions', async flow => {
    const refusal = { response: { status: 409, data: { code: 'WORKITEM_REOPEN_REQUIRED' } } };
    const calls = [], axios = { post: jest.fn((url, body) => {
        calls.push({ url, body, reason: body.get ? body.get('reopenReason') : body.reopenReason });
        return calls.length === 1 ? Promise.reject(refusal) : Promise.resolve({ data: {
            results: { success: 1, failed: 0, errors: [] }, success: 1, failed: 0, complete: true, message: 'Done'
        } });
    }), get: jest.fn().mockResolvedValue({ data: { data: [] } }) };
    const file = { name: 'retained-raw.csv', bytes: Buffer.from('wavelength,value\n4000,0.1') };
    const props = flow === 'staged' ? { isOpen: true } : { currentSampleId: 'same-sample', targetWorkItemId: 'same-work' };
    const h = host(flow === 'upload' ? 'components/SpectraBatchUpload.jsx' : flow === 'review' ? 'pages/SpectralLibrary.jsx'
        : 'components/workbench/SpectralIntakeModal.jsx', axios);
    h.render(props);
    if (flow === 'upload') {
        h.states[0] = 2; h.states[1] = file; h.states[2] = [file]; h.states[9] = 'same-equipment';
        h.states[5] = { new: [], errors: [], scans: [{ labId: 'retained-sample', wavelengths: [4000, 400], values: [0.1, 0.2] }] };
        elements(h.render(props), node => node.type === 'select' && node.props.required)[0].props.onChange({ target: { value: 'ABSORBANCE' } });
    } else if (flow === 'review') h.states[6] = new Set(['scan-a', 'scan-b']);
    else {
        h.states[0] = 3; h.states[2] = 'same-equipment'; h.states[6] = 'same-manifest';
        h.states[7] = [{ id: 'entry-a', filename: file.name, qcStatus: 'PASS', matchedSample: { id: 'same-sample' } }];
        h.states[9] = { 'entry-a': { decision: 'PROCEED', sampleId: 'same-sample', targetWorkItemId: 'same-work' } };
        h.states[10] = true;
    }
    const handler = flow === 'upload' ? 'handleConfirm' : flow === 'review' ? 'handleBatchApprove' : 'handleExecuteCommit';
    const button = elements(h.render(props), node => node.type === 'button' && node.props.onClick?.name === handler)[0];
    expect(button).toBeDefined(); let pending = button.props.onClick();
    if (flow === 'review') pending = h.showDialog.mock.calls.at(-1)[0].onConfirm();
    await settle(); const prompt = h.showDialog.mock.calls.at(-1)[0];
    expect(prompt).toMatchObject({ type: 'prompt', inputRequired: true });
    prompt.onConfirm('  Replacement reviewed  '); await pending;
    expect(h.showDialog.mock.calls.filter(([dialog]) => dialog.type === 'prompt')).toHaveLength(1);
    expect(axios.post).toHaveBeenCalledTimes(2); expect(calls[0].reason).toBeUndefined(); expect(calls[1].reason).toBe('Replacement reviewed');
    expect(calls[1].url).toBe(calls[0].url);
    if (flow === 'upload') {
        expect(calls[1].body).toBe(calls[0].body);
        expect(calls[1].body.getAll('files')).toEqual([file]);
        expect(JSON.parse(calls[1].body.get('scans'))).toEqual([{ ...h.states[5].scans[0], quantity: 'ABSORBANCE' }]);
        expect(calls[1].body.get('contextSampleId')).toBe('same-sample');
    } else {
        expect({ ...calls[1].body, reopenReason: undefined }).toEqual(calls[0].body);
        if (flow === 'staged') expect(calls[1].body.manifestId).toBe('same-manifest');
        else expect(calls[1].body.ids).toEqual(['scan-a', 'scan-b']);
    }
});

test('partial staged receipts show the failures and retain the manifest for an operator-controlled retry', async () => {
    const axios = { post: jest.fn().mockResolvedValue({ data: { success: 0, failed: 1, complete: false,
        manifestId: 'retained-manifest', errors: [{ filename: 'failed-entry.csv', error: 'Concurrent completion requires review' }] } }) };
    const h = host('components/workbench/SpectralIntakeModal.jsx', axios), props = { isOpen: true };
    h.render(props); h.states[0] = 3; h.states[6] = 'retained-manifest'; h.states[10] = true;
    const button = elements(h.render(props), node => node.type === 'button' && node.props.onClick?.name === 'handleExecuteCommit')[0];
    await button.props.onClick(); expect(axios.post).toHaveBeenCalledTimes(1); expect(h.showDialog).not.toHaveBeenCalled();
    const tree = h.render(props);
    expect(elements(tree, node => node.type === 'li').map(node => node.props.children.flat().join(''))).toContain('failed-entry.csv: Concurrent completion requires review');
    elements(tree, node => node.type === 'button' && node.props.children === 'spectralWorkflow.retryFailed')[0].props.onClick();
    expect(h.states[0]).toBe(3); expect(h.states[6]).toBe('retained-manifest'); expect(axios.post).toHaveBeenCalledTimes(1);
});
