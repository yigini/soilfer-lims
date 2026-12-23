// A spectrum is a curve, not a reported value, so it never enters resultGroups. The
// certificate states instead that the acquisition was done and approved.
const { SPECTRAL_ACQUISITION_CODES } = require('../config/spectralAcquisition');
const { iso } = require('./reportContentEvidence');

const parse = value => { try { return (typeof value === 'string' ? JSON.parse(value) : value) || {}; } catch { return {}; } };
const distinct = values => [...new Set(values.filter(Boolean))];

function instrumentOf(scan) {
    if (scan.equipment) return [scan.equipment.name, scan.equipment.model].filter(Boolean).join(' ');
    const name = String(parse(scan.metadata).instrument || '').trim();
    return /^unknown$/i.test(name) ? '' : name;
}

/** One row per accepted spectral analysis of the sample, from its current approved scans. */
async function assemble(db, sample, analysisMap) {
    const items = (sample.workItems || []).filter(item => item.status === 'ACCEPTED' && SPECTRAL_ACQUISITION_CODES.includes(item.analysis));
    if (!items.length) return [];
    // Never load the points of the curve: only what the certificate states.
    const scans = await db.spectralData.findMany({
        where: { sampleId: sample.id, workItemId: { in: items.map(item => item.id) }, isCurrent: true, status: 'APPROVED',
            OR: [{ scanType: null }, { scanType: { not: 'CONTROL' } }] },
        select: { id: true, workItemId: true, quantity: true, timestamp: true, metadata: true, equipment: { select: { name: true, model: true } } },
        orderBy: [{ timestamp: 'asc' }, { id: 'asc' }]
    });
    const methods = new Map((await db.methodology.findMany({ where: { id: { in: distinct(items.map(item => item.methodologyId)) } } })).map(row => [row.id, row]));
    return items.flatMap(item => {
        const own = scans.filter(scan => scan.workItemId === item.id);
        if (!own.length) return [];
        // The same rule as for results: a method edited after the work is not named.
        const method = methods.get(item.methodologyId);
        const unchanged = method && new Date(method.updatedAt) <= new Date(own[0].timestamp);
        return [{
            analysisId: item.analysis, name: analysisMap.get(item.analysis)?.name || null,
            method: unchanged ? method.name || null : null, standard: unchanged ? method.standard || null : null,
            quantities: distinct(own.map(scan => scan.quantity)), instruments: distinct(own.map(instrumentOf)),
            // When the file was stored. The scan date is not known: files do not carry it reliably.
            recordedFrom: iso(own[0].timestamp), recordedTo: iso(own.at(-1).timestamp), spectrumIds: own.map(scan => scan.id)
        }];
    });
}

/** Marks what a revision adds. Reports issued before this section list their analyses in workItems. */
function markRevision(content, predecessor) {
    const listed = new Set((predecessor.workItems || []).filter(item => item.status === 'ACCEPTED').map(item => item.analysis));
    for (const row of content.spectroscopy || []) {
        const before = (predecessor.spectroscopy || []).find(old => old.analysisId === row.analysisId);
        if (before ? JSON.stringify([...before.spectrumIds].sort()) !== JSON.stringify([...row.spectrumIds].sort()) : !listed.has(row.analysisId)) {
            row.amendmentChange = before ? 'CHANGED' : 'ADDED';
        }
    }
}

/** Frozen wording in the language of the report; the page and the PDF only print it. */
function present(rows, { labels, names, accreditationClaimed }) {
    if (!rows?.length) return null;
    const text = labels.certificate, day = value => value?.slice(0, 10) || '';
    return {
        heading: text.spectroscopyHeading,
        columns: [text.spectroscopyTechnique, text.spectroscopyQuantity, text.spectroscopyInstrument, text.spectroscopyRecordedOn, text.spectroscopyCount],
        rows: rows.map(row => ({
            name: `${row.amendmentChange === 'ADDED' ? `${labels.amendmentAddedMark} ` : row.amendmentChange === 'CHANGED' ? `${labels.amendmentChangedMark} ` : ''}${
                row.name || names[row.analysisId] || labels.unnamedParameter}`,
            method: [row.method, row.standard].filter(Boolean).join(' · ') || labels.methodNotRecorded,
            cells: [
                row.quantities.map(code => text.spectroscopyQuantities[code] || code).join(', ') || labels.notRecorded,
                row.instruments.join(', ') || labels.notRecorded,
                distinct([day(row.recordedFrom), day(row.recordedTo)]).join(' – ') || labels.notRecorded,
                String(row.spectrumIds.length)
            ]
        })),
        note: [text.spectroscopyNote, accreditationClaimed && text.notAccreditedLegend].filter(Boolean).join(' ')
    };
}

module.exports = { assemble, markRevision, present };
