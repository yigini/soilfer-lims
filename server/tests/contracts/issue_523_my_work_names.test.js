const { mountUi, content } = require('../helpers/qcWorksheetUi');

test('#523: My Work shows the full sample code and field ID, not a cut laboratory or row id', async () => {
    const item = (sampleId, code, field) => ({ id: `wi-${sampleId}`, sampleId, labId: 'LAB-GHA', sampleLabId: code, originalId: field,
        analysis: 'PH_H2O', status: 'ASSIGNED', priority: 'NORMAL', createdAt: '2026-12-01T10:00:00Z' });
    const user = { username: 'angela', role: 'LAB_TECHNICIAN' };
    const view = mountUi('pages/MyWork.jsx', {}, { user, responses: {
        '/api/work?assignedTo=angela&page=1&limit=50': [item('s-1', 'GHA-26-0000044', 'GHA0637-2-1C-T'), item('s-2', 'GHA-26-0000045', 'GHA0637-2-1C-S')]
    } });
    await view.render();
    const names = ['s-1', 's-2'].map(id => content(view.find(`my-work-sample-${id}`)));
    expect(names).toEqual(['GHA-26-0000044', 'GHA-26-0000045']);
    expect(view.find('my-work-sample-s-1').props.className).not.toContain('truncate');
    expect(view.text()).toContain('GHA0637-2-1C-T');
    expect(view.text()).toContain('GHA0637-2-1C-S');
});
