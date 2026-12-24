/**
 * Data Results: approved spectra with the chemistry of their samples, one row per spectrum.
 *
 * Spectra share a table only when they have the same modality, physical quantity, axis unit and
 * axis points. Nothing is interpolated or converted: different axes give separate tables.
 */
const prisma = require('../prisma');
const scopeGuard = require('../utils/scopeGuard');
const MAX_SPECTRA = 2000;
const SAMPLE_PIECE = 2000;   // sample ids in one query; SQLite refuses very long lists
// The database answers without pausing, so long work must let the other users in between pieces.
const letOthersIn = () => new Promise(resolve => setImmediate(resolve));
const SCAN_PIECE = 50;       // spectra read at once: each one has thousands of points
const parseJson = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { return null; } };
const day = value => (value && !Number.isNaN(new Date(value).getTime()) ? new Date(value).toISOString().slice(0, 10) : '');

// What was measured, as recorded in each spectrum: the catalogue has one unit per analysis, which a scan may not follow.
const Y_AXIS = 'Y axis (measured quantity)', X_AXIS = 'X axis';
const QUANTITIES = { ABSORBANCE: 'Absorbance', REFLECTANCE: 'Reflectance', TRANSMITTANCE: 'Transmittance', LOG_1_R: 'log(1/R)',
    KUBELKA_MUNK: 'Kubelka-Munk', RADIANCE: 'Radiance', UNVERIFIED: 'Not stated in the source file' };
const AXES = { WAVELENGTH_NM: 'Wavelength (nm)', WAVENUMBER_CM1: 'Wavenumber (cm-1)' };

const SCAN_COLUMNS = ['Spectrum ID', 'Modality', Y_AXIS, X_AXIS, 'Scan date', 'Uploaded', 'Instrument', 'Operator',
    'Replicate', 'Moisture state', 'Preparation', 'Spectrum QC', 'Spectrum approved by', 'Spectrum approved on', 'Source file'];

// Current scans of samples; instrument control scans are not results.
const sampleScans = { isCurrent: true, sampleId: { not: null }, OR: [{ scanType: null }, { scanType: { not: 'CONTROL' } }] };

/**
 * Ids of the samples that have a spectrum (any in use, or only approved ones), in pieces and in order.
 * SpectralData has no relation to Sample, so the caller joins each piece with its own sample filter:
 * neither the whole list of ids nor any sample is ever held in memory.
 */
async function* sampleIdsWithSpectra({ approvedOnly = false, size = SAMPLE_PIECE } = {}) {
    const status = approvedOnly ? `"status" = 'APPROVED'` : `"status" NOT IN ('REJECTED', 'DELETED')`;
    for (let after = ''; ;) {
        await letOthersIn();
        const rows = await prisma.$queryRawUnsafe(`SELECT DISTINCT "sampleId" FROM "SpectralData" WHERE "sampleId" > ? AND "isCurrent" = 1
            AND ("scanType" IS NULL OR "scanType" <> 'CONTROL') AND ${status} ORDER BY "sampleId" LIMIT ?`, after, size);
        if (rows.length) yield rows.map(row => row.sampleId);
        if (rows.length < size) return;
        after = rows.at(-1).sampleId;
    }
}

/** The newest samples that have a spectrum and match `where`: at most `take` ids. `eachPiece` gets the filter of every piece. */
async function newestSamplesWithSpectra({ where, take, eachPiece = async () => {} }) {
    let newest = [];
    for await (const ids of sampleIdsWithSpectra()) {
        const piece = { id: { in: ids } };
        await eachPiece(piece);
        newest.push(...await prisma.sample.findMany({ where: { AND: [where, piece] }, select: { id: true, receptionDate: true }, orderBy: { receptionDate: 'desc' }, take }));
        newest = newest.sort((a, b) => (b.receptionDate?.getTime() ?? -Infinity) - (a.receptionDate?.getTime() ?? -Infinity) || 0).slice(0, take);
    }
    return newest.map(sample => sample.id);
}

const spectraLimit = limit => Math.min(Number(limit) > 0 ? Number(limit) : MAX_SPECTRA, MAX_SPECTRA);
const tooMany = (count, max) => Object.assign(new Error(`Too many spectra for one file: ${count} (at most ${max}). Use the filters to choose fewer samples.`),
    { statusCode: 413, code: 'TOO_MANY_SPECTRA', count, limit: max });

/**
 * The approved spectra of the samples that match `where`: Map(sampleId -> [spectrum id]). Only ids are
 * read, and more than the limit is refused before anything else is loaded.
 *
 * @param inProfile  with a profile filter: sample ids -> the ones in the profile. It has to load the samples,
 *                   so it gets them in small pieces, and only when the spectra are too many without it.
 */
async function chooseSpectra({ user, where, limit, inProfile = null }) {
    const max = spectraLimit(limit), readable = scanReader(user);
    const count = async keep => {
        const chosen = new Map();
        let total = 0;
        for await (const ids of sampleIdsWithSpectra({ approvedOnly: true, size: keep ? 200 : SAMPLE_PIECE })) {
            let samples = (await prisma.sample.findMany({ where: { AND: [where, { id: { in: ids } }] }, select: { id: true } })).map(sample => sample.id);
            if (keep && samples.length) samples = await keep(samples);
            if (!samples.length) continue;
            const scans = await readable(await prisma.spectralData.findMany({ where: { ...sampleScans, status: 'APPROVED', sampleId: { in: samples } }, select: { id: true, sampleId: true, labId: true } }));
            total += scans.length;
            if (total > max) {
                chosen.clear();
                // Every sample would have to be loaded to know the exact number.
                if (keep) throw tooMany(`${max}+`, max);
            } else for (const scan of scans) chosen.set(scan.sampleId, [...(chosen.get(scan.sampleId) || []), scan.id]);
        }
        return { chosen, total };
    };
    const { chosen, total } = await count(null);
    if (total <= max) return chosen;
    if (!inProfile) throw tooMany(total, max);
    return (await count(inProfile)).chosen;
}

/** The samples are already limited to the user's scope; the laboratory of the scan must be too. */
function scanReader(user) {
    const access = new Map();
    return async scans => {
        if (scopeGuard.hasGlobalAccess(user)) return scans;
        const { resolveLab } = require('./policyService');
        for (const { labId } of scans) {
            if (!labId || access.has(labId)) continue;
            const lab = await resolveLab(labId, prisma);
            access.set(labId, scopeGuard.canAccessEntity(user, { labId: lab?.id || labId, country: lab?.country }, { labField: 'labId', altLabField: null }));
        }
        return scans.filter(scan => !scan.labId || access.get(scan.labId));
    };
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
 * @param chosen        chooseSpectra(): already limited in number, scope and laboratory
 */
async function buildSpectra({ samples, profiles, sampleValues, chosen }) {
    const byId = new Map(samples.map(sample => [sample.id, sample]));
    const order = await prisma.spectralData.findMany({
        where: { id: { in: samples.flatMap(sample => chosen.get(sample.id) || []) } }, select: { id: true }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }]
    });
    const chemistryOf = new Map();
    for (const profile of profiles) for (const row of profile.rows) {
        chemistryOf.set(row.sampleId, profile.columns.map(column => ({ key: JSON.stringify([column.analysisCode, column.label]), label: column.label, value: row.values[column.key] }))
            .filter(cell => cell.value !== '' && cell.value !== null && cell.value !== undefined));
    }
    const groups = new Map(), unreadable = [];
    for (let start = 0; start < order.length; start += SCAN_PIECE) {
        await letOthersIn();
        const scans = await prisma.spectralData.findMany({
            where: { id: { in: order.slice(start, start + SCAN_PIECE).map(({ id }) => id) } },
            include: { equipment: { select: { name: true, model: true } } }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }]
        });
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
                    'Spectrum ID': scan.id, 'Modality': scan.modality, [Y_AXIS]: QUANTITIES[scan.quantity] || scan.quantity, [X_AXIS]: AXES[scan.axisUnit] || scan.axisUnit,
                    'Scan date': day(meta.scanDate), 'Uploaded': day(scan.timestamp),
                    'Instrument': scan.equipment ? [scan.equipment.name, scan.equipment.model].filter(Boolean).join(' ') : (meta.instrument || ''),
                    'Operator': meta.operator || '', 'Replicate': scan.replicateNo, 'Moisture state': scan.moistureState || '',
                    'Preparation': scan.preparation || '', 'Spectrum QC': scan.qcStatus || '',
                    'Spectrum approved by': scan.reviewedBy || '', 'Spectrum approved on': day(scan.reviewedAt), 'Source file': scan.filename
                },
                chemistry: Object.fromEntries(cells.map(cell => [cell.key, cell.value])), spectrum: spectrum.values
            });
        }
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

module.exports = { letOthersIn, MAX_SPECTRA, SCAN_COLUMNS, newestSamplesWithSpectra, chooseSpectra, spectrumOf, buildSpectra };
