/**
 * Data Results: approved spectra with the chemistry of their samples, one row per spectrum.
 *
 * Spectra share a table only when they have the same modality, physical quantity, axis unit and
 * axis points. Nothing is interpolated or converted: different axes give separate tables.
 */
const prisma = require('../prisma');
const scopeGuard = require('../utils/scopeGuard');
const MAX_SPECTRA = 2000;
const parseJson = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { return null; } };
const day = value => (value && !Number.isNaN(new Date(value).getTime()) ? new Date(value).toISOString().slice(0, 10) : '');

const SCAN_COLUMNS = ['Spectrum ID', 'Modality', 'Quantity', 'Axis unit', 'Scan date', 'Uploaded', 'Instrument', 'Operator',
    'Replicate', 'Moisture state', 'Preparation', 'Spectrum QC', 'Spectrum approved by', 'Spectrum approved on', 'Source file'];

// Current scans of samples; instrument control scans are not results.
const sampleScans = { isCurrent: true, sampleId: { not: null }, OR: [{ scanType: null }, { scanType: { not: 'CONTROL' } }] };

/** Ids of the samples that have a spectrum: any in use, or only approved ones. */
async function sampleIdsWithSpectra({ approvedOnly = false } = {}) {
    const scans = await prisma.spectralData.findMany({
        where: { ...sampleScans, status: approvedOnly ? 'APPROVED' : { notIn: ['REJECTED', 'DELETED'] } },
        select: { sampleId: true }, distinct: ['sampleId']
    });
    return scans.map(scan => scan.sampleId);
}

/** The samples are already limited to the user's scope; the laboratory of the scan must be too. */
async function readableScans(user, scans) {
    if (scopeGuard.hasGlobalAccess(user)) return scans;
    const { resolveLab } = require('./policyService');
    const access = new Map();
    for (const { labId } of scans) {
        if (!labId || access.has(labId)) continue;
        const lab = await resolveLab(labId, prisma);
        access.set(labId, scopeGuard.canAccessEntity(user, { labId: lab?.id || labId, country: lab?.country }, { labField: 'labId', altLabField: null }));
    }
    return scans.filter(scan => !scan.labId || access.get(scan.labId));
}

/** Axis from low to high, with each value kept on its own point; null when the scan cannot be read. */
function spectrumOf(scan) {
    const axis = parseJson(scan.wavelengths), values = parseJson(scan.values);
    if (!Array.isArray(axis) || !Array.isArray(values) || !axis.length || axis.length !== values.length) return null;
    const points = axis.map((point, index) => [Number(point), values[index]]);
    if (points.some(([point]) => !Number.isFinite(point))) return null;
    points.sort((a, b) => a[0] - b[0]);
    return { axis: points.map(point => point[0]), values: points.map(point => point[1]) };
}

/**
 * @param samples       samples in the user's scope, after the page filters
 * @param profiles      buildProfiles() of those samples: the chemistry, with method and unit
 * @param sampleValues  sample -> values of the sample columns
 * @param limit         most spectra allowed; more is refused, never cut silently
 */
async function buildSpectra({ user, samples, profiles, sampleValues, limit = MAX_SPECTRA }) {
    const byId = new Map(samples.map(sample => [sample.id, sample]));
    const where = { ...sampleScans, status: 'APPROVED', sampleId: { in: [...byId.keys()] } };
    const allowed = await readableScans(user, await prisma.spectralData.findMany({ where, select: { id: true, labId: true } }));
    const max = Math.min(Number(limit) > 0 ? Number(limit) : MAX_SPECTRA, MAX_SPECTRA);
    if (allowed.length > max) {
        throw Object.assign(new Error(`Too many spectra for one file: ${allowed.length} (at most ${max}). Use the filters to choose fewer samples.`),
            { statusCode: 413, code: 'TOO_MANY_SPECTRA', count: allowed.length, limit: max });
    }
    const scans = await prisma.spectralData.findMany({
        where: { id: { in: allowed.map(scan => scan.id) } },
        include: { equipment: { select: { name: true, model: true } } },
        orderBy: [{ timestamp: 'asc' }, { id: 'asc' }]
    });
    const chemistryOf = new Map();
    for (const profile of profiles) for (const row of profile.rows) {
        chemistryOf.set(row.sampleId, profile.columns.map(column => ({ key: JSON.stringify([column.analysisCode, column.label]), label: column.label, value: row.values[column.key] }))
            .filter(cell => cell.value !== '' && cell.value !== null && cell.value !== undefined));
    }
    const groups = new Map(), unreadable = [];
    for (const scan of scans) {
        const sample = byId.get(scan.sampleId), spectrum = spectrumOf(scan);
        if (!spectrum) { unreadable.push(sample.labId || sample.originalId || scan.id); continue; }
        const key = JSON.stringify([scan.modality, scan.quantity, scan.axisUnit, spectrum.axis]);
        if (!groups.has(key)) groups.set(key, { modality: scan.modality, quantity: scan.quantity, axisUnit: scan.axisUnit, axis: spectrum.axis, chemistry: new Map(), rows: [] });
        const group = groups.get(key), cells = chemistryOf.get(sample.id) || [], meta = parseJson(scan.metadata) || {};
        for (const cell of cells) group.chemistry.set(cell.key, cell.label);
        group.rows.push({
            sampleId: sample.id, sample: sampleValues(sample),
            scan: {
                'Spectrum ID': scan.id, 'Modality': scan.modality, 'Quantity': scan.quantity, 'Axis unit': scan.axisUnit,
                'Scan date': day(meta.scanDate), 'Uploaded': day(scan.timestamp),
                'Instrument': scan.equipment ? [scan.equipment.name, scan.equipment.model].filter(Boolean).join(' ') : (meta.instrument || ''),
                'Operator': meta.operator || '', 'Replicate': scan.replicateNo, 'Moisture state': scan.moistureState || '',
                'Preparation': scan.preparation || '', 'Spectrum QC': scan.qcStatus || '',
                'Spectrum approved by': scan.reviewedBy || '', 'Spectrum approved on': day(scan.reviewedAt), 'Source file': scan.filename
            },
            chemistry: Object.fromEntries(cells.map(cell => [cell.key, cell.value])), spectrum: spectrum.values
        });
    }
    const used = new Map();
    return {
        scanColumns: SCAN_COLUMNS, unreadable,
        groups: [...groups.values()].map(({ chemistry, ...group }) => {
            // At most 31 characters: also the name of the Excel sheet.
            const base = `${group.modality} ${String(group.quantity).toLowerCase().replace(/_/g, ' ')}`.slice(0, 26);
            const count = (used.get(base) || 0) + 1;
            used.set(base, count);
            return { ...group, name: count > 1 ? `${base} (${count})` : base,
                chemistryColumns: [...chemistry].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label)) };
        })
    };
}

module.exports = { MAX_SPECTRA, SCAN_COLUMNS, sampleIdsWithSpectra, spectrumOf, buildSpectra };
