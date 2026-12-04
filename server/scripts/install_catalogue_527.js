#!/usr/bin/env node
'use strict';

// #527 (catalogue part only): bring an existing installation's analysis catalogue
// up to the checked-in catalogue for the SoilFER parameters and the pH name.
// New installations already get all of this from seeds/data/catalogue.json.
//
// Additive and guarded. It never renames an analysis code, never deletes a row,
// and never touches a name or reference a lab has changed itself:
// - adds the missing SoilFER properties and methods (only when the code or id is free);
// - renames PH_H2O to "Soil pH (Water)" only while it still has the old shipped name;
// - points the ISO 10693 calcimeter method at GLOSOLAN-SOP-04 only while it still has the old shipped reference;
// - hides the duplicate legacy totalCarbonateEquivalent (%) property (inactive, so recorded results keep it);
// - moves the Mehlich-3 zinc method to its own property only when nothing uses it yet;
//   if something does, it stays where it is and the new property gets its own copy.
// Runs once: a _schema_migrations marker records what it did, so a later choice
// by the lab (for example switching the legacy property back on) is never undone.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const Database = require('better-sqlite3');

const MARKER = '527_catalogue_soilfer_parameters';
const ACTOR = 'system:issue-527';
const NEW_ANALYSES = Object.freeze(['TOT_C', 'TOT_S', 'EXT_AL_OX', 'EXT_FE_OX', 'P_OXALATE', 'EXT_ZN_M3', 'EXT_NI', 'EXT_PB', 'EXT_CD']);
const NEW_METHODS_ON_EXISTING = Object.freeze([
    'CACO3_GLOSOLAN_BACKTITR', 'CACO3_PRESSURE_CALCIM', 'CACO3_GRAV_CO2_LOSS',
    'ISO_14870_CU_ICP', 'ISO_14870_CU_FAAS', 'ISO_14870_FE_ICP', 'ISO_14870_FE_FAAS',
    'ISO_14870_MN_ICP', 'ISO_14870_MN_FAAS', 'ISO_14870_ZN_ICP', 'ISO_14870_ZN_FAAS'
]);
const PH_OLD = Object.freeze({ name: 'Soil pH (1:2.5 Water)', description: 'Soil pH (1:2.5 Water) standard determination' });
const CALCIMETER = Object.freeze({ id: 'ISO_10693_CALCIMETER', oldStandard: 'ISO 10693:1995' });
const MEHLICH_ZN = Object.freeze({ id: 'MEHLICH3_ZN', from: 'EXT_ZN', to: 'EXT_ZN_M3', copyId: 'EXT_ZN_M3_MEHLICH3' });
const LEGACY_CARBONATE = 'totalCarbonateEquivalent';

const fail = (code, message, details = []) => Object.assign(new Error(message), { code, details });

function loadCatalogue() {
    const catalogue = JSON.parse(fs.readFileSync(path.join(__dirname, '../seeds/data/catalogue.json'), 'utf8'));
    const analyses = new Map(catalogue.analyses.map(row => [row.code, row]));
    const methods = new Map(catalogue.methodologies.map(row => [row.id, row]));
    const categories = new Map(catalogue.categories.map(row => [row.id, row]));
    for (const code of NEW_ANALYSES) if (!analyses.has(code)) throw fail('CATALOGUE_527_SOURCE_MISMATCH', `Checked-in catalogue lacks ${code}.`);
    for (const id of NEW_METHODS_ON_EXISTING) if (!methods.has(id)) throw fail('CATALOGUE_527_SOURCE_MISMATCH', `Checked-in catalogue lacks method ${id}.`);
    return { analyses, methods, categories };
}

function requireSchema(db) {
    const required = {
        Analysis: ['code', 'name', 'description', 'categoryId', 'units', 'unitCode', 'matrix', 'module', 'isGlobal', 'status', 'validation', 'decimalPlaces'],
        Methodology: ['id', 'analysisCode', 'name', 'standard', 'referenceId', 'isDefault', 'createdAt', 'updatedAt'],
        AnalysisCategory: ['id', 'name'], Unit: ['code'], MethodReference: ['id'],
        AuditLog: ['id', 'entity', 'entityId', 'action', 'details', 'performedBy', 'timestamp', 'analysisCode', 'before', 'after']
    };
    const missing = [];
    for (const [table, columns] of Object.entries(required)) {
        const actual = new Set(db.pragma(`table_info("${table}")`).map(row => row.name));
        for (const column of columns) if (!actual.has(column)) missing.push(`${table}.${column}`);
    }
    if (missing.length) throw fail('CATALOGUE_527_SCHEMA_MISMATCH', 'Install the prior application schema first.', missing);
}

// Every place that can point at a methodology row, found from the live schema: foreign keys, and
// methodologyId / methodId columns (EquipmentMethodEligibility and MethodRequirement have no foreign key).
function methodologyUses(db, methodologyId) {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name);
    const uses = [];
    for (const table of tables) {
        if (table === 'Methodology') continue;
        const columns = new Set(db.pragma(`foreign_key_list("${table}")`).filter(fk => fk.table === 'Methodology').map(fk => fk.from));
        for (const column of db.pragma(`table_info("${table}")`)) if (column.name === 'methodologyId' || column.name === 'methodId') columns.add(column.name);
        for (const column of columns) {
            const n = db.prepare(`SELECT COUNT(*) n FROM "${table}" WHERE "${column}" = ?`).get(methodologyId).n;
            if (n) uses.push({ table, column, rows: n });
        }
    }
    return uses;
}

function markerTable(db) {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='_schema_migrations'").get());
}

function plan(db, source) {
    requireSchema(db);
    const analysisCount = db.prepare('SELECT COUNT(*) n FROM Analysis').get().n;
    if (!analysisCount) return { state: 'CATALOGUE_NOT_LOADED', actions: [], skipped: [] };
    if (markerTable(db) && db.prepare('SELECT 1 FROM "_schema_migrations" WHERE id = ?').get(MARKER)) return { state: 'COMPLETE', actions: [], skipped: [] };

    const analysis = code => db.prepare('SELECT * FROM Analysis WHERE code = ?').get(code);
    // A catalogue that already has every new property was seeded from the current file (or updated by hand):
    // leave it exactly as it is, so a restart never rewrites a lab's own later choices.
    if (NEW_ANALYSES.every(code => analysis(code))) return { state: 'COMPLETE', actions: [], skipped: [] };
    const analysisLike = code => db.prepare('SELECT code FROM Analysis WHERE UPPER(code) = UPPER(?)').get(code);
    const method = id => db.prepare('SELECT * FROM Methodology WHERE id = ?').get(id);
    const actions = [], skipped = [];

    for (const code of NEW_ANALYSES) {
        const taken = analysisLike(code);
        if (!taken) actions.push({ kind: 'ADD_ANALYSIS', code });
        else if (taken.code !== code) skipped.push({ kind: 'ADD_ANALYSIS', code, reason: `code already used by ${taken.code}` });
    }
    const willHave = code => Boolean(analysis(code)) || actions.some(a => a.kind === 'ADD_ANALYSIS' && a.code === code);

    // The Mehlich-3 zinc method: move it only when nothing has used it yet.
    const zinc = method(MEHLICH_ZN.id);
    if (zinc && zinc.analysisCode === MEHLICH_ZN.from && willHave(MEHLICH_ZN.to)) {
        const uses = methodologyUses(db, MEHLICH_ZN.id);
        if (!uses.length) actions.push({ kind: 'MOVE_METHOD', id: MEHLICH_ZN.id, from: MEHLICH_ZN.from, to: MEHLICH_ZN.to });
        else if (!method(MEHLICH_ZN.copyId)) actions.push({ kind: 'COPY_METHOD', id: MEHLICH_ZN.copyId, copyOf: MEHLICH_ZN.id, to: MEHLICH_ZN.to, keptBecause: uses });
    } else if (!zinc && willHave(MEHLICH_ZN.to)) {
        actions.push({ kind: 'ADD_METHOD', id: MEHLICH_ZN.id, analysisCode: MEHLICH_ZN.to });
    }

    const wanted = [...source.methods.values()].filter(row => (NEW_ANALYSES.includes(row.analysisCode) && row.id !== MEHLICH_ZN.id) || NEW_METHODS_ON_EXISTING.includes(row.id));
    for (const row of wanted) {
        if (method(row.id)) continue;
        if (!willHave(row.analysisCode) || (analysisLike(row.analysisCode) && !analysis(row.analysisCode))) {
            skipped.push({ kind: 'ADD_METHOD', id: row.id, reason: `property ${row.analysisCode} is not available` });
            continue;
        }
        actions.push({ kind: 'ADD_METHOD', id: row.id, analysisCode: row.analysisCode });
    }

    const ph = analysis('PH_H2O');
    if (ph && ph.name === PH_OLD.name) actions.push({ kind: 'RENAME_PH', code: 'PH_H2O', before: ph.name, after: source.analyses.get('PH_H2O').name });
    const calcimeter = method(CALCIMETER.id);
    const calcimeterStandard = source.methods.get(CALCIMETER.id)?.standard;
    if (calcimeter && calcimeter.standard === CALCIMETER.oldStandard && calcimeterStandard && calcimeterStandard !== calcimeter.standard) {
        actions.push({ kind: 'UPDATE_REFERENCE', id: CALCIMETER.id, before: calcimeter.standard, after: calcimeterStandard });
    }
    const legacy = analysis(LEGACY_CARBONATE);
    if (legacy && legacy.status === 'active') actions.push({ kind: 'HIDE_LEGACY', code: LEGACY_CARBONATE, replacedBy: 'CACO3' });

    return { state: 'PENDING', actions, skipped };
}

function apply(db, source, planned) {
    const now = new Date().toISOString().replace('Z', '+00:00'); // Same text form Prisma writes.
    const unitOrNull = code => (code && db.prepare('SELECT 1 FROM Unit WHERE code = ?').get(code) ? code : null);
    const referenceOrNull = id => (id && db.prepare('SELECT 1 FROM MethodReference WHERE id = ?').get(id) ? id : null);
    const ensureCategory = id => {
        if (!id) return null;
        if (db.prepare('SELECT 1 FROM AnalysisCategory WHERE id = ?').get(id)) return id;
        const category = source.categories.get(id);
        if (!category) return null;
        db.prepare('INSERT INTO AnalysisCategory (id, name) VALUES (?, ?)').run(category.id, category.name);
        return id;
    };
    const insertMethod = (row, overrides = {}) => {
        const data = { ...row, ...overrides };
        db.prepare(`INSERT INTO Methodology (id, analysisCode, name, standard, referenceId, isDefault, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(data.id, data.analysisCode, data.name, data.standard || null,
            referenceOrNull(data.referenceId), data.isDefault ? 1 : 0, now, now);
    };
    const audit = (entity, entityId, action, details, analysisCode, before = null, after = null) => db.prepare(`INSERT INTO AuditLog
        (id, entity, entityId, action, details, performedBy, timestamp, analysisCode, before, after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), entity, entityId, action, JSON.stringify({ issue: 527, ...details }), ACTOR, now, analysisCode,
            before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after));

    for (const action of planned.actions) {
        if (action.kind === 'ADD_ANALYSIS') {
            const row = source.analyses.get(action.code);
            db.prepare(`INSERT INTO Analysis (code, name, description, categoryId, units, unitCode, matrix, module, isGlobal, status, validation, decimalPlaces)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`).run(row.code, row.name, row.description || null, ensureCategory(row.categoryId),
                row.units || null, unitOrNull(row.unitCode), row.matrix || 'SOIL', row.module || 'FERTILITY', row.status || 'active',
                row.validation ? JSON.stringify(row.validation) : null, row.decimalPlaces ?? 2);
            audit('Analysis', row.code, 'CREATE', { kind: action.kind, name: row.name }, row.code, null, { name: row.name, units: row.units });
        } else if (action.kind === 'ADD_METHOD') {
            const row = source.methods.get(action.id);
            insertMethod(row, { analysisCode: action.analysisCode });
            audit('Methodology', row.id, 'CREATE', { kind: action.kind, name: row.name }, action.analysisCode);
        } else if (action.kind === 'MOVE_METHOD') {
            db.prepare('UPDATE Methodology SET analysisCode = ?, isDefault = 1, updatedAt = ? WHERE id = ? AND analysisCode = ?').run(action.to, now, action.id, action.from);
            audit('Methodology', action.id, 'UPDATE', { kind: action.kind }, action.to, { analysisCode: action.from }, { analysisCode: action.to });
        } else if (action.kind === 'COPY_METHOD') {
            const original = db.prepare('SELECT * FROM Methodology WHERE id = ?').get(action.copyOf);
            insertMethod({ id: action.id, analysisCode: action.to, name: original.name, standard: original.standard, referenceId: original.referenceId, isDefault: true });
            audit('Methodology', action.id, 'CREATE', { kind: action.kind, copyOf: action.copyOf, keptBecause: action.keptBecause }, action.to);
        } else if (action.kind === 'RENAME_PH') {
            const row = source.analyses.get(action.code);
            db.prepare('UPDATE Analysis SET name = ?, description = CASE WHEN description = ? THEN ? ELSE description END WHERE code = ? AND name = ?')
                .run(row.name, PH_OLD.description, row.description, action.code, PH_OLD.name);
            audit('Analysis', action.code, 'UPDATE', { kind: action.kind }, action.code, { name: action.before }, { name: action.after });
        } else if (action.kind === 'UPDATE_REFERENCE') {
            db.prepare('UPDATE Methodology SET standard = ?, updatedAt = ? WHERE id = ? AND standard = ?').run(action.after, now, action.id, action.before);
            audit('Methodology', action.id, 'UPDATE', { kind: action.kind }, 'CACO3', { standard: action.before }, { standard: action.after });
        } else if (action.kind === 'HIDE_LEGACY') {
            db.prepare("UPDATE Analysis SET status = 'inactive' WHERE code = ? AND status = 'active'").run(action.code);
            audit('Analysis', action.code, 'UPDATE', { kind: action.kind, replacedBy: action.replacedBy }, action.code, { status: 'active' }, { status: 'inactive' });
        }
    }
    db.exec(`CREATE TABLE IF NOT EXISTS "_schema_migrations" (
        "id" TEXT PRIMARY KEY NOT NULL,
        "appliedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "details" TEXT
    );`);
    db.prepare('INSERT INTO "_schema_migrations" (id, details) VALUES (?, ?)').run(MARKER,
        JSON.stringify({ actions: planned.actions.map(({ kind, code, id }) => ({ kind, code, id })), skipped: planned.skipped }));
}

function installCatalogue527({ dbPath, apply: shouldApply = false } = {}) {
    if (typeof dbPath !== 'string' || !dbPath.trim()) throw fail('CATALOGUE_527_DATABASE_REQUIRED', 'An explicit database path is required.');
    const target = path.resolve(dbPath);
    const source = loadCatalogue();
    const reader = new Database(target, { readonly: true, fileMustExist: true });
    let planned;
    try { planned = plan(reader, source); } finally { reader.close(); }
    if (!shouldApply || planned.state !== 'PENDING') {
        return { mode: shouldApply ? 'NO_OP' : 'DRY_RUN', ...planned };
    }
    const db = new Database(target, { fileMustExist: true, timeout: 5000 });
    try {
        db.pragma('foreign_keys = ON');
        return db.transaction(() => {
            const locked = plan(db, source);
            if (locked.state !== 'PENDING') return { mode: 'NO_OP', ...locked };
            apply(db, source, locked);
            if (db.pragma('foreign_key_check').length) throw fail('CATALOGUE_527_INTEGRITY_REFUSED', 'Catalogue update broke a link.');
            return { mode: 'APPLIED', ...locked, totalChanges: db.prepare('SELECT total_changes() n').get().n };
        }).immediate();
    } finally { db.close(); }
}

function parseArguments(args) {
    const options = { dbPath: process.env.DATABASE_PATH || path.resolve(__dirname, '../prisma/dev.db'), apply: false };
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--apply') options.apply = true;
        else if (arg === '--dry-run') options.apply = false;
        else if (arg === '--db' && args[index + 1] && !args[index + 1].startsWith('--')) options.dbPath = args[++index];
        else throw fail('CATALOGUE_527_ARGUMENT_INVALID', `Unknown or incomplete argument: ${arg}`);
    }
    return options;
}

if (require.main === module) {
    try {
        const outcome = installCatalogue527(parseArguments(process.argv.slice(2)));
        process.stdout.write(`${JSON.stringify({ mode: outcome.mode, state: outcome.state, actions: outcome.actions.length, skipped: outcome.skipped })}\n`);
    } catch (error) {
        process.stderr.write(`${JSON.stringify({ error: error.code || 'CATALOGUE_527_REFUSED', message: error.message, details: error.details || [] })}\n`);
        process.exitCode = 1;
    }
}

module.exports = { installCatalogue527, parseArguments, MARKER, NEW_ANALYSES, NEW_METHODS_ON_EXISTING };
