// #607: the amendment dialog asks which analyses an order amendment adds.
const fs = require('node:fs'), path = require('node:path');
const { mountUi } = require('../helpers/qcWorksheetUi');
const catalogue = [{ code: 'PH_H2O', name: 'pH', orderable: true }, { code: 'SPEC_MIR', name: 'MIR', orderable: true },
    { code: 'SPEC_VIS_NIR', name: 'NIR', orderable: true }, { code: 'DRYING', name: 'Drying', orderable: false }];
function mount({ amendments = [], sampleStatus = 'APPROVED', orderedAnalyses = '["PH_H2O"]' } = {}) {
    const axios = { get: jest.fn(async url => ({ data: url === '/api/config/analyses' ? catalogue : { amendments, requiresSecondPerson: true } })),
        post: jest.fn(async () => ({ data: {} })) };
    return mountUi('components/sample/AmendmentDialog.jsx', { sampleId: 'owned', sampleStatus, orderedAnalyses, workItems: [], initialType: 'ORDER',
        onClose: jest.fn(), onChanged: jest.fn() }, { canEdit: true, user: { username: 'authoriser' }, axios });
}
const button = (view, label) => view.all().find(node => node.type === 'button' && node.props.children === label);
const boxes = view => view.all().filter(node => node.type === 'input' && node.props.type === 'checkbox').map(node => node.props['data-testid']);

test('it offers only orderable analyses that are not on the order, and sends the chosen ones', async () => {
    const view = mount(); await view.render(); await view.render();
    expect(boxes(view)).toEqual(['amendment-add-SPEC_MIR', 'amendment-add-SPEC_VIS_NIR']);
    view.all().find(node => node.type === 'textarea').props.onChange({ target: { value: ' Add MIR ' } }); await view.render();
    expect(button(view, 'amendment.request').props.disabled).toBe(true);
    view.find('amendment-add-SPEC_MIR').props.onChange({ target: { checked: true } }); await view.render();
    expect(button(view, 'amendment.request').props.disabled).toBe(false);
    await button(view, 'amendment.request').props.onClick(); await view.render();
    const body = view.axios.post.mock.calls[0][1];
    expect(body).toMatchObject({ type: 'ORDER', reason: 'Add MIR' });
    expect([...body.addAnalyses]).toEqual(['SPEC_MIR']);
    view.unmount();
});
test('a chosen analysis stays visible while searching for another', async () => {
    const view = mount(); await view.render(); await view.render();
    view.find('amendment-add-SPEC_MIR').props.onChange({ target: { checked: true } }); await view.render();
    view.find('amendment-analysis-search').props.onChange({ target: { value: 'nir' } }); await view.render();
    expect(boxes(view)).toEqual(['amendment-add-SPEC_MIR', 'amendment-add-SPEC_VIS_NIR']);
    view.find('amendment-add-SPEC_MIR').props.onChange({ target: { checked: false } }); await view.render();
    expect(boxes(view)).toEqual(['amendment-add-SPEC_VIS_NIR']); view.unmount();
});
test('the history says what each order amendment adds, or that it is only recorded', async () => {
    const row = { type: 'ORDER', reason: 'r', status: 'APPROVED', version: 2, createdBy: 'x', selectedWorkItemIds: '[]' };
    const view = mount({ amendments: [{ ...row, id: 'a', requestPayload: '{"contract":"210-v1","addAnalyses":["SPEC_MIR"]}' },
        { ...row, id: 'b', requestPayload: '{"contract":"210-v1"}' }] });
    await view.render(); await view.render();
    expect(view.text()).toContain('amendment.addAnalyses: SPEC_MIR'); expect(view.text()).toContain('amendment.orderRecordOnly'); view.unmount();
});
test('an archived sample cannot request added analyses', async () => {
    const view = mount({ sampleStatus: 'ARCHIVED' }); await view.render(); await view.render();
    view.find('amendment-add-SPEC_MIR').props.onChange({ target: { checked: true } });
    view.all().find(node => node.type === 'textarea').props.onChange({ target: { value: 'x' } }); await view.render();
    expect(button(view, 'amendment.request').props.disabled).toBe(true); view.unmount();
});
test.each(['en', 'es', 'es-419', 'fr', 'pt'])('the new texts are present in %s', locale => {
    const texts = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../client/src/translations', locale + '.json'), 'utf8')).amendment;
    for (const key of ['orderHelp', 'addAnalyses', 'searchAnalyses', 'noAnalyses', 'catalogueFailed', 'orderRecordOnly', 'orderAuthorisedNotice'])
        expect(texts[key].trim()).not.toBe('');
});
test.each([['ACCEPTED', 'amendment.repeatDone', 'amendment.repeatOpen'], ['REPEAT_REQUIRED', 'amendment.repeatOpen', 'amendment.repeatDone']])(
    'a repeated analysis in %s shows whether the repeat is still to do', async (status, shown, hidden) => {
        const view = mountUi('components/sample/WorkItemsTable.jsx', { sampleId: 's', isGateOpen: true, loading: false, workItems: [{ id: 'w', sampleId: 's',
            analysis: 'PH_H2O', status, assignedTo: 'tech1', category: 'Analysis', reanalysisReason: 'Client retest' }] },
        { user: { username: 'tech1', role: 'LAB_TECHNICIAN' } });
        await view.render();
        expect(view.text()).toContain(shown); expect(view.text()).not.toContain(hidden); view.unmount();
    });
