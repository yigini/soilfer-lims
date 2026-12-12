#!/usr/bin/env node
'use strict';

// #479 faster start: remember that the start-up installers in docker-entrypoint.sh
// already finished on this database with this exact installer code.
//
// Each installer opens the database, runs whole-database integrity and foreign-key
// checks and compares the schema, so on a production-sized database a plain
// restart spends minutes re-confirming work that is already done. After a full
// run succeeds, the entrypoint records a stamp next to the database. On the next
// start the installers are skipped only when all of these are unchanged:
//   - the installer code: the entrypoint, every script it runs, every local module
//     those scripts load, the migration SQL and seed data they read, and the
//     installed server dependencies (package-lock without its own version);
//   - the database state the installers produce: every table, index, trigger and
//     view definition, and every _schema_migrations marker row;
//   - the start-up settings the installers read (QC_RUN_PLAN_SHA256, DEPLOYMENT_MODE).
// Anything else (a new release that touches an installer, a restored backup with
// a different schema, a missing or unreadable stamp) runs every installer again.
// The server's own start-up readiness checks (index.js) still run every time.
// Set LIMS_FULL_STARTUP_CHECKS=1 to force a full run.
//
// Usage: startup_installers_stamp.js check|record|clear --db <path>
// check exits 0 when the installers may be skipped and 10 when they must run.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const SERVER_DIR = path.resolve(__dirname, '..');
const STAMP_VERSION = 1;
const ENV_KEYS = Object.freeze(['QC_RUN_PLAN_SHA256', 'DEPLOYMENT_MODE']);
const RUN_FULL = 10;

function entrypointPath() {
    const candidates = [process.env.LIMS_ENTRYPOINT, '/app/docker-entrypoint.sh', path.join(SERVER_DIR, '..', 'docker-entrypoint.sh')];
    const found = candidates.find(file => file && fs.existsSync(file));
    if (!found) throw new Error('docker-entrypoint.sh not found');
    return found;
}

// Local modules only (./ and ../), followed through every require.
function localRequires(file, seen) {
    if (seen.has(file)) return;
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
        let resolved;
        try { resolved = require.resolve(path.resolve(path.dirname(file), match[1])); }
        // Generated code (the Prisma client) is built from prisma/schema.prisma, which is hashed below.
        catch { seen.add(`unresolved:${path.relative(SERVER_DIR, path.resolve(path.dirname(file), match[1]))}`); continue; }
        if (!resolved.split(path.sep).includes('node_modules')) localRequires(resolved, seen);
    }
}

function filesUnder(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true, recursive: true })
        .filter(entry => entry.isFile())
        .map(entry => path.join(entry.parentPath ?? entry.path, entry.name));
}

function codeFingerprint() {
    const entrypoint = entrypointPath();
    const scripts = [...new Set(fs.readFileSync(entrypoint, 'utf8').match(/scripts\/[\w.-]+\.js/g) || [])];
    const modules = new Set();
    for (const script of scripts) localRequires(path.join(SERVER_DIR, script), modules);
    // Data files the installers read at run time.
    const data = [
        ...filesUnder(path.join(SERVER_DIR, 'prisma', 'migrations')),
        ...filesUnder(path.join(SERVER_DIR, '.migrations-backup')),
        ...filesUnder(path.join(SERVER_DIR, 'seeds')),
        path.join(SERVER_DIR, 'prisma', 'schema.prisma'),
        path.join(SERVER_DIR, '.schema-backup', 'schema.prisma')
    ].filter(file => fs.existsSync(file));
    const hash = createHash('sha256');
    hash.update(`entrypoint\0${fs.readFileSync(entrypoint)}\0`);
    for (const file of [...new Set([...modules, ...data])].sort()) {
        if (file.startsWith('unresolved:')) { hash.update(`${file}\0`); continue; }
        hash.update(`${path.relative(SERVER_DIR, file)}\0`).update(fs.readFileSync(file)).update('\0');
    }
    const lockFile = path.join(SERVER_DIR, 'package-lock.json');
    if (fs.existsSync(lockFile)) {
        const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        hash.update(`dependencies\0${JSON.stringify(Object.entries(lock.packages || {}).filter(([key]) => key !== ''))}\0`);
    }
    return hash.digest('hex');
}

function databaseFingerprint(dbPath) {
    const Database = require('better-sqlite3');
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
        const hash = createHash('sha256');
        const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
        hash.update(JSON.stringify(objects));
        if (objects.some(row => row.type === 'table' && row.name === '_schema_migrations')) {
            hash.update(JSON.stringify(db.prepare('SELECT * FROM "_schema_migrations" ORDER BY id').all()));
        }
        return hash.digest('hex');
    } finally { db.close(); }
}

function currentStamp(dbPath) {
    return {
        version: STAMP_VERSION,
        code: codeFingerprint(),
        database: databaseFingerprint(dbPath),
        settings: Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key] || '']))
    };
}

const stampPath = dbPath => `${dbPath}.startup-installers.json`;

function check(dbPath) {
    if (process.env.LIMS_FULL_STARTUP_CHECKS === '1') return { skip: false, reason: 'LIMS_FULL_STARTUP_CHECKS=1' };
    if (!fs.existsSync(dbPath)) return { skip: false, reason: 'no database yet' };
    if (!fs.existsSync(stampPath(dbPath))) return { skip: false, reason: 'no record of a finished run' };
    let saved;
    try { saved = JSON.parse(fs.readFileSync(stampPath(dbPath), 'utf8')); }
    catch { return { skip: false, reason: 'the record of the last run is unreadable' }; }
    const now = currentStamp(dbPath);
    if (saved.version !== now.version) return { skip: false, reason: 'the record format changed' };
    if (saved.code !== now.code) return { skip: false, reason: 'installer code changed' };
    if (saved.database !== now.database) return { skip: false, reason: 'database schema or markers changed' };
    if (JSON.stringify(saved.settings) !== JSON.stringify(now.settings)) return { skip: false, reason: 'start-up settings changed' };
    return { skip: true, reason: 'installers already complete for this code and database' };
}

function record(dbPath) {
    const stamp = { ...currentStamp(dbPath), recordedAt: new Date().toISOString() };
    const target = stampPath(dbPath);
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(stamp, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, target);
    return stamp;
}

function clear(dbPath) {
    fs.rmSync(stampPath(dbPath), { force: true });
}

module.exports = { check, record, clear, codeFingerprint, databaseFingerprint, stampPath, RUN_FULL };

if (require.main === module) {
    const [command] = process.argv.slice(2);
    const dbIndex = process.argv.indexOf('--db');
    const dbPath = path.resolve(dbIndex > -1 ? process.argv[dbIndex + 1] : (process.env.DATABASE_PATH || 'prisma/dev.db'));
    try {
        if (command === 'check') {
            const result = check(dbPath);
            console.log(JSON.stringify({ event: 'STARTUP_INSTALLERS_CHECK', skip: result.skip, reason: result.reason }));
            process.exit(result.skip ? 0 : RUN_FULL);
        } else if (command === 'record') {
            record(dbPath);
            console.log(JSON.stringify({ event: 'STARTUP_INSTALLERS_RECORDED' }));
        } else if (command === 'clear') {
            clear(dbPath);
        } else {
            console.error('Usage: startup_installers_stamp.js check|record|clear --db <path>');
            process.exit(2);
        }
    } catch (error) {
        // Never let the shortcut stop a start: when in doubt, run everything.
        console.log(JSON.stringify({ event: 'STARTUP_INSTALLERS_CHECK', skip: false, reason: `check failed: ${error.message}` }));
        process.exit(command === 'check' ? RUN_FULL : 0);
    }
}
