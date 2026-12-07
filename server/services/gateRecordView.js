// How a sample's drying and preparation steps read on screen. The simple version
// waives these steps instead of recording them; a step recorded before a laboratory
// switched to the simple version keeps its receipt and still reads as completed.
const GATES = Object.freeze(['DRYING', 'PREPARATION']);

function gateReceipt(workItems, analysis) {
    const result = (workItems || []).find(item => item.analysis === analysis && !item.duplicateOf)?.result;
    if (!result) return null;
    try {
        const receipt = JSON.parse(result);
        if (!Array.isArray(receipt?.checklist) || typeof receipt.receiptId !== 'string' || !receipt.receiptId.trim()) return null;
        return { receiptId: receipt.receiptId, schemaVersion: typeof receipt.schemaVersion === 'string' ? receipt.schemaVersion : null };
    } catch {
        return null;
    }
}

// #558: every item for the step was waived and nothing was recorded.
function gateNotRecorded(workItems, analysis) {
    const items = (workItems || []).filter(item => item.analysis === analysis && !item.duplicateOf);
    return items.length > 0 && items.every(item => item.status === 'WAIVED') && !gateReceipt(items, analysis);
}

// sampleId -> { drying, preparation } for the workbench queue, in one read.
async function notRecordedBySample(db, sampleIds) {
    const ids = [...new Set((sampleIds || []).filter(Boolean))];
    const out = new Map();
    if (!ids.length) return out;
    const rows = await db.workItem.findMany({ where: { sampleId: { in: ids }, analysis: { in: [...GATES] } },
        select: { sampleId: true, analysis: true, status: true, result: true, duplicateOf: true } });
    for (const id of ids) {
        const own = rows.filter(row => row.sampleId === id);
        out.set(id, { drying: gateNotRecorded(own, 'DRYING'), preparation: gateNotRecorded(own, 'PREPARATION') });
    }
    return out;
}

module.exports = { gateReceipt, gateNotRecorded, notRecordedBySample };
