/**
 * Historical data: reads and checks a file of soil samples analysed before the LIMS.
 *
 * Nothing is written here. The import page checks the whole file first, and the import checks every
 * row again before it saves it. A sample with any error is left out whole, with the reason.
 */
const prisma = require('../prisma');
const { TransitionError } = require('./workflowStateRules');
const { configurationIssues } = require('./cataloguePolicy');
const { isAvailable } = require('./methodResolution');
const { resolveNumericValueRules } = require('./resultValueRulesService');
const { validateNumericMethod } = require('./workbenchValidationService');

const MAX_ROWS = 20000;          // one file
const MAX_SAVE_ROWS = 200;       // one save request; the page sends the file in parts
const FIELDS = ['latitude', 'longitude', 'depthTop', 'depthBottom', 'depthRange', 'collectionDate', 'siteName'];
const NOT_ANALYSES = new Set(['DRYING', 'PREPARATION', 'ARCHIVING', 'DISPOSAL', 'ARCH', 'DISP', 'DISPOSAL_PENDING', 'SPEC_VIS_NIR', 'SPEC_MIR']);
const BLANKS = new Set(['', '-', '--', 'na', 'n/a', 'nan', 'null']);
const isBlank = value => BLANKS.has(String(value ?? '').trim().toLowerCase());

/** CSV reader: comma, semicolon or tab, quotes, line breaks inside quotes and the Excel byte mark. */
function readDelimited(text) {
    const source = String(text || '').replace(/^\uFEFF/, '');
    const firstLine = source.split(/\r?\n/).find(line => line.trim()) || '';
    const outsideQuotes = firstLine.replace(/"[^"]*"/g, '');
    const count = mark => outsideQuotes.split(mark).length - 1;
    const delimiter = [',', ';', '\t'].reduce((best, mark) => (count(mark) > count(best) ? mark : best), ',');
    const lines = [];
    let row = [], cell = '', quoted = false;
    const endCell = () => { row.push(cell.trim()); cell = ''; };
    const endRow = () => { endCell(); if (row.some(value => value !== '')) lines.push(row); row = []; };
    for (let i = 0; i < source.length; i++) {
        const char = source[i];
        if (quoted) {
            if (char === '"' && source[i + 1] === '"') { cell += '"'; i++; } else if (char === '"') quoted = false; else cell += char;
        } else if (char === '"') quoted = true;
        else if (char === delimiter) endCell();
        else if (char === '\n') endRow();
        else if (char !== '\r') cell += char;
    }
    if (cell || row.length) endRow();
    const headers = lines.length ? lines[0] : [];
    return { delimiter, headers, rows: lines.slice(1).map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? '']))) };
}

/** Headers that would make a column impossible to tell apart. */
function headerProblems(headers) {
    const seen = new Set(), repeated = new Set();
    for (const header of headers) { if (seen.has(header)) repeated.add(header); seen.add(header); }
    return { empty: headers.some(header => !header), repeated: [...repeated] };
}

/** "6,5" in the cells and no "6.5": the file writes decimals with a comma. */
function guessDecimal(rows) {
    let comma = 0, point = 0;
    for (const row of rows.slice(0, 500)) for (const value of Object.values(row)) {
        if (/^[<>]?\s*-?\d+,\d+$/.test(value)) comma++;
        if (/^[<>]?\s*-?\d+\.\d+$/.test(value)) point++;
    }
    return comma > point ? ',' : '.';
}

function parseValue(input, decimal) {
    const match = String(input ?? '').trim().match(/^(<=|>=|<|>|≤|≥)?\s*([+-]?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?)$/);
    if (!match || match[2].includes(decimal === ',' ? '.' : ',')) return null;
    const value = Number(match[2].replace(',', '.'));
    return Number.isFinite(value) ? { qualifier: (match[1] || '').replace('≤', '<=').replace('≥', '>='), value } : null;
}

// Mass per mass: "%" is recorded as a ratio in the unit list, with the same base (g/kg).
const kindOf = unit => (['RATIO', 'MASS_FRACTION'].includes(unit?.quantityKind) ? 'MASS_PER_MASS' : unit?.quantityKind);
/** Factor from the unit of the file to the unit of the analysis; null when they can't be converted. */
function unitFactor(from, to) {
    if (!from || !to) return null;
    if (from.code === to.code) return 1;
    if (from.quantityKind === 'DIMENSIONLESS') return null;   // pH units and other pure numbers are not the same thing
    if (!kindOf(from) || kindOf(from) !== kindOf(to) || !(from.factorToBase > 0) || !(to.factorToBase > 0)) return null;
    return from.factorToBase / to.factorToBase;
}

/** Exact calendar date, or only the year or the month, which is common in old records. */
function parseDate(input) {
    const text = String(input ?? '').trim();
    let year, month, day, match;
    if ((match = text.match(/^(\d{4})$/))) [, year] = match;
    else if ((match = text.match(/^(\d{4})-(\d{1,2})$/))) [, year, month] = match;
    else if ((match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ].*)?$/))) [, year, month, day] = match;
    else if ((match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) [, day, month, year] = match;
    else return null;
    const date = new Date(Date.UTC(Number(year), Number(month || 1) - 1, Number(day || 1)));
    if (Number(year) < 1900 || date > new Date() || date.getUTCMonth() !== Number(month || 1) - 1 || date.getUTCDate() !== Number(day || 1)) return null;
    return [year, month, day].filter(Boolean).map((part, index) => (index ? part.padStart(2, '0') : part)).join('-');
}

const UNIT_WORDS = new Set(['pct', 'percent', 'mg', 'g', 'kg', 'cmol', 'cmolc', 'meq', '100g', 'ds', 'ms', 'm', 'cm', 'us', 'ppm']);
const plainName = value => String(value || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(word => word && !UNIT_WORDS.has(word)).join('_');

const FIELD_NAMES = {
    latitude: ['lat', 'latitude', 'latitud', 'lat_dd'], longitude: ['lon', 'long', 'lng', 'longitude', 'longitud', 'lon_dd'],
    depthTop: ['depth_top', 'top', 'top_depth', 'upper_depth', 'depth_from', 'profundidad_superior', 'prof_sup'],
    depthBottom: ['depth_bottom', 'bottom', 'bottom_depth', 'lower_depth', 'depth_to', 'profundidad_inferior', 'prof_inf'],
    depthRange: ['depth', 'profundidad', 'profondeur', 'profundidade'],
    collectionDate: ['date', 'fecha', 'data', 'sampling_date', 'collection_date', 'fecha_muestreo', 'fecha_de_muestreo', 'year', 'año', 'ano'],
    siteName: ['site', 'site_name', 'sitio', 'location', 'localidad', 'village', 'plot', 'parcela', 'farm', 'finca']
};
const SAMPLE_NAMES = ['sample_id', 'sampleid', 'sample', 'sample_code', 'id', 'code', 'codigo', 'código', 'muestra', 'id_muestra', 'codigo_muestra', 'lab_id'];

/** Suggestions only for names that match exactly; the method only when the analysis has a single one. */
function suggest(headers, analyses, methods) {
    const used = new Set();
    const sampleIdColumn = SAMPLE_NAMES.map(name => headers.find(header => plainName(header) === name || header.toLowerCase() === name)).find(Boolean) || '';
    const fields = {};
    for (const [field, names] of Object.entries(FIELD_NAMES)) {
        const header = headers.find(candidate => candidate !== sampleIdColumn && !used.has(candidate) && names.includes(plainName(candidate)));
        if (header) { fields[field] = header; used.add(header); }
    }
    const columns = headers.map(column => {
        const name = plainName(column);
        const analysis = name && column !== sampleIdColumn && !used.has(column) &&
            analyses.find(row => plainName(row.code) === name || plainName(row.name) === name);
        const own = analysis ? methods.filter(method => method.analysisCode === analysis.code) : [];
        // The unit is suggested only when there is no other: old files often use another one (for example % instead of g/kg).
        return { column, analysisCode: analysis?.code || '', methodologyId: own.length === 1 ? own[0].id : '',
            unitCode: analysis?.fileUnits?.length === 1 ? analysis.fileUnits[0].code : '' };
    });
    return { sampleIdColumn, fields, columns };
}

const scopeOf = labId => ({ OR: [{ labId: null }, { labId }] });
async function catalogueFor(labId, db = prisma) {
    const [analyses, methods, units] = await Promise.all([
        db.analysis.findMany({ where: scopeOf(labId), select: { code: true, name: true, units: true, unitCode: true, status: true, validation: true }, orderBy: { name: 'asc' } }),
        db.methodology.findMany({ where: scopeOf(labId), select: { id: true, name: true, standard: true, analysisCode: true }, orderBy: { name: 'asc' } }),
        db.unit.findMany({ select: { code: true, display: true, quantityKind: true, factorToBase: true } })
    ]);
    const unitOf = new Map(units.map(unit => [unit.code, unit]));
    const withMethod = new Set(methods.map(method => method.analysisCode));
    const usable = analyses.filter(row => row.status !== 'inactive' && !NOT_ANALYSES.has(row.code) && unitOf.has(row.unitCode) &&
        withMethod.has(row.code) && !configurationIssues(row).length);
    return {
        analyses: usable.map(({ code, name, unitCode }) => ({ code, name, unitCode,
            fileUnits: units.filter(unit => unitFactor(unit, unitOf.get(unitCode)) !== null).map(unit => ({ code: unit.code, display: unit.display })) })),
        methods: methods.filter(method => usable.some(row => row.code === method.analysisCode))
    };
}

/** The former suggestions of the preview, kept for programs that use them. The method is left empty when there are several. */
async function suggestedMappings(headers, labId, db = prisma) {
    const [analyses, methods] = await Promise.all([db.analysis.findMany({ where: scopeOf(labId), select: { code: true, name: true, unitCode: true } }),
        db.methodology.findMany({ where: scopeOf(labId), select: { id: true, analysisCode: true } })]);
    return suggest(headers, analyses, methods).columns.map(row => ({ ...row, unitCode: analyses.find(analysis => analysis.code === row.analysisCode)?.unitCode || '' }));
}

const refuse = (code, message, details) => { throw new TransitionError(message, 422, code, details); };

/** Checks the chosen columns once: analysis, method and unit, and the limits of each analysis. */
async function resolveColumns(db, { labId, columnMappings, fieldColumns = {}, sampleIdColumn, headers }) {
    const used = [sampleIdColumn, ...Object.values(fieldColumns).filter(Boolean), ...columnMappings.map(map => map.column)];
    const twice = used.find((column, index) => used.indexOf(column) !== index);
    if (twice) refuse('IMPORT_COLUMN_TWICE', `Column '${twice}' is used twice.`, { column: twice });
    if (Object.keys(fieldColumns).some(field => !FIELDS.includes(field))) refuse('IMPORT_FIELD_UNKNOWN', 'Unknown sample data column.');
    const missing = headers && used.find(column => !headers.includes(column));
    if (missing) refuse('IMPORT_COLUMN_MISSING', `Column '${missing}' is not in the file.`, { column: missing });
    const units = new Map((await db.unit.findMany()).map(unit => [unit.code, unit]));
    const seen = new Set(), columns = [];
    for (const map of columnMappings) {
        const fail = (code, message) => refuse(code, `${map.column}: ${message}`, { column: map.column });
        if (seen.has(map.analysisCode)) fail('IMPORT_ANALYSIS_TWICE', 'another column already has this analysis.');
        seen.add(map.analysisCode);
        const analysis = await db.analysis.findUnique({ where: { code: map.analysisCode } });
        if (!analysis || (analysis.labId && analysis.labId !== labId) || NOT_ANALYSES.has(analysis.code) || configurationIssues(analysis).length) fail('IMPORT_ANALYSIS_UNAVAILABLE', 'this analysis is not available in the laboratory.');
        const method = await db.methodology.findUnique({ where: { id: map.methodologyId } });
        if (!isAvailable(method, analysis.code, labId)) fail('IMPORT_METHOD_UNAVAILABLE', 'this method does not belong to the analysis or the laboratory.');
        const factor = unitFactor(units.get(map.unitCode), units.get(analysis.unitCode));
        if (factor === null) fail('IMPORT_UNIT_MISMATCH', `the unit can't be converted to the unit of the analysis (${analysis.unitCode || '-'}).`);
        const limits = await resolveNumericValueRules(db, { labId, analysis, method, unit: analysis.unitCode });
        columns.push({ ...map, analysis, factor, targetUnit: analysis.unitCode, limits });
    }
    return columns;
}

/** Value for the result writer, in the unit of the analysis. A number is never read again as text. */
function convert(parsed, factor) {
    const value = factor === 1 ? parsed.value : Number((parsed.value * factor).toPrecision(12));
    if (!parsed.qualifier) return value;
    // Three decimals would look like a thousands separator to the parser; a final zero makes it clear.
    const text = String(value);
    return parsed.qualifier + (/\.\d{3}$/.test(text) ? `${text}0` : text);
}

/** One row of the file -> the sample to save, or the reasons it can't be saved. */
function readRow(row, { sampleIdColumn, fieldColumns = {}, columns, decimal }) {
    const errors = [], warnings = [], fail = (code, column, value) => errors.push({ code, ...(column && { column }), ...(value !== undefined && { value: String(value).slice(0, 60) }) });
    const originalId = String(row[sampleIdColumn] ?? '').trim();
    if (!originalId) fail('ID_REQUIRED', sampleIdColumn);
    else if (originalId.length > 120 || !/^[\p{L}\p{N}]/u.test(originalId) || /[\p{Cc}<>"]/u.test(originalId)) fail('ID_FORMAT', sampleIdColumn, originalId);

    const cell = field => (fieldColumns[field] && !isBlank(row[fieldColumns[field]]) ? String(row[fieldColumns[field]]).trim() : null);
    const number = field => {
        const text = cell(field);
        if (text === null) return null;
        // Coordinates often keep the point in files that use a decimal comma for the results.
        const parsed = parseValue(text, decimal) || parseValue(text, decimal === ',' ? '.' : ',');
        if (!parsed || parsed.qualifier) { fail('NUMBER_UNREADABLE', fieldColumns[field], text); return null; }
        return parsed.value;
    };
    const before = errors.length;
    const latitude = number('latitude'), longitude = number('longitude');
    if (errors.length === before && (latitude !== null || longitude !== null)) {
        if (latitude === null || longitude === null) fail('COORDINATES_INCOMPLETE');
        else if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) fail('COORDINATES_INVALID', null, `${latitude}, ${longitude}`);
    }
    let depthTopCm = number('depthTop'), depthBottomCm = number('depthBottom');
    const range = cell('depthRange');
    if (range !== null && depthTopCm === null && depthBottomCm === null) {
        const match = range.match(/^(\d+(?:[.,]\d+)?)\s*(?:-|–|—|a|to|à)\s*(\d+(?:[.,]\d+)?)\s*(?:cm)?$/i);
        if (match) [depthTopCm, depthBottomCm] = [match[1], match[2]].map(value => Number(value.replace(',', '.')));
        else fail('DEPTH_UNREADABLE', fieldColumns.depthRange, range);
    }
    if ((depthTopCm !== null && depthTopCm < 0) || (depthBottomCm !== null && depthBottomCm <= 0) || (depthTopCm !== null && depthBottomCm !== null && depthTopCm >= depthBottomCm)) {
        fail('DEPTH_INVALID', null, `${depthTopCm ?? ''}-${depthBottomCm ?? ''}`);
    }
    const dateText = cell('collectionDate'), collectionDate = dateText === null ? null : parseDate(dateText);
    if (dateText !== null && !collectionDate) fail('DATE_UNREADABLE', fieldColumns.collectionDate, dateText);

    const values = [];
    for (const column of columns) {
        const text = row[column.column];
        if (isBlank(text)) continue;
        const parsed = parseValue(text, decimal);
        if (!parsed) { fail('VALUE_UNREADABLE', column.column, text); continue; }
        if (parsed.value < 0 && !['mV', '°C'].includes(column.targetUnit)) { fail('VALUE_NEGATIVE', column.column, text); continue; }
        const value = convert(parsed, column.factor);
        const checked = validateNumericMethod(value, column.limits.rules, column.limits.numberFormat);
        if (checked.code) { fail('VALUE_UNREADABLE', column.column, text); continue; }
        if (!checked.isValid) warnings.push({ code: 'VALUE_OUT_OF_RANGE', column: column.column, value: String(text).slice(0, 60) });
        values.push({ analysisCode: column.analysisCode, methodologyId: column.methodologyId, value, unit: column.targetUnit,
            recorded: { column: column.column, value: String(text), unit: column.unitCode } });
    }
    if (!values.length && !errors.length) fail('NO_VALUES');
    return { originalId, latitude, longitude, depthTopCm, depthBottomCm, collectionDate, siteName: cell('siteName'), values, errors, warnings };
}

/** Reads every row and compares the codes with the rest of the file and with the samples in the LIMS. */
async function assessRows(db, { rows, importId = null, ...options }) {
    const samples = rows.map((row, index) => ({ row: Number(row.__row) || index + 2, ...readRow(row, options) }));
    const key = id => id.trim().toUpperCase();
    const times = new Map();
    for (const { originalId } of samples) if (originalId) times.set(key(originalId), (times.get(key(originalId)) || 0) + 1);
    const known = await require('./notInKoboService').samplesByIds(db, samples.map(sample => sample.originalId));
    // originalId -> row of the file, for the samples this same import already saved.
    const mine = new Map();
    if (importId) for (const sample of await db.sample.findMany({ where: { originalId: { in: samples.map(row => row.originalId) }, receptionData: { contains: `"importId":"${importId}"` } },
        select: { originalId: true, receptionData: true } })) mine.set(sample.originalId, JSON.parse(sample.receptionData).sourceRow);
    for (const sample of samples) {
        if (!sample.originalId) continue;
        if (times.get(key(sample.originalId)) > 1) sample.errors.push({ code: 'DUPLICATE_IN_FILE', value: sample.originalId });
        // The same import sent again (for example after a lost connection) is not a conflict.
        if (mine.get(sample.originalId) === sample.row) sample.alreadySaved = true;
        else if (known.get(key(sample.originalId))?.length) sample.errors.push({ code: 'ALREADY_IN_LIMS', value: sample.originalId });
    }
    return samples;
}

/** The project of the historical samples, when one is chosen. Its own registration rules apply. */
async function resolveImportProject(db, { projectCode, user, labId }) {
    if (!projectCode) return null;
    const policy = require('./projectPolicyService');
    const project = (await policy.resolveProject(projectCode, db))?.project;
    if (!project) refuse('IMPORT_PROJECT_NOT_FOUND', 'Project not found.');
    if (!policy.canImportProjectSamples(user, project, labId)) throw new TransitionError('You cannot import samples for this project.', 403, 'IMPORT_PROJECT_FORBIDDEN');
    if (!policy.canAdmitSample({ project, channel: 'MANIFEST', actor: user, labId }).allowed) {
        refuse('IMPORT_PROJECT_CLOSED', `Project ${project.code} does not accept samples from a file. Use another project, or none.`);
    }
    return project;
}

/**
 * Imported values that belong to no work order: Map(sampleId -> values), in the shape of the reported
 * values. Once an analysis is ordered in the LIMS, its own reviewed result is used instead.
 */
async function historicalValues(db, samples) {
    const found = new Map(), ids = samples.map(sample => sample.id);
    const ordered = new Set(samples.flatMap(sample => (sample.workItems || []).map(item => `${sample.id}|${item.analysis}`)));
    for (let i = 0; i < ids.length; i += 400) {
        const results = await db.result.findMany({ where: { sampleId: { in: ids.slice(i, i + 400) }, provenance: 'IMPORTED', isCurrent: true, attemptId: null },
            orderBy: [{ param: 'asc' }, { replicateNo: 'asc' }] });
        for (const result of results) {
            if (ordered.has(`${result.sampleId}|${result.param}`)) continue;
            const list = found.get(result.sampleId) || [];
            if (list.some(row => row.param === result.param)) continue;
            list.push({ id: result.id, selectionId: null, sampleId: result.sampleId, param: result.param, value: result.value, numericValue: result.numericValue,
                unit: result.unit, censoring: result.censoring, methodologyId: result.methodologyId, mode: 'IMPORTED', rule: 'IMPORTED', historical: true,
                provenance: 'IMPORTED', basis: result.basis, sourceResultIds: [result.id], attemptIds: [], batchIds: [], flags: [], isValid: result.isValid });
            found.set(result.sampleId, list);
        }
    }
    return found;
}

module.exports = { MAX_ROWS, MAX_SAVE_ROWS, readDelimited, headerProblems, guessDecimal, parseValue, unitFactor, parseDate, suggest,
    catalogueFor, suggestedMappings, resolveColumns, readRow, assessRows, resolveImportProject, historicalValues };
