'use strict';

// #479 faster start: the entrypoint skips its installers only when the same
// installer code already finished on the same database schema.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const SCRIPT = path.join(__dirname, '../../scripts/startup_installers_stamp.js');
const ENTRYPOINT = path.join(__dirname, '../../../docker-entrypoint.sh');

describe('#479 start-up installers stamp', () => {
    let dir, dbPath, stamp;
    const saved = {};
    const ENV = ['LIMS_ENTRYPOINT', 'LIMS_FULL_STARTUP_CHECKS', 'QC_RUN_PLAN_SHA256', 'DEPLOYMENT_MODE'];

    beforeEach(() => {
        for (const key of ENV) { saved[key] = process.env[key]; delete process.env[key]; }
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lims-479-'));
        dbPath = path.join(dir, 'dev.db');
        const db = new Database(dbPath);
        db.exec('CREATE TABLE "Note" (id TEXT PRIMARY KEY); CREATE TABLE "_schema_migrations" (id TEXT PRIMARY KEY, details TEXT);');
        db.prepare('INSERT INTO "_schema_migrations" (id, details) VALUES (?, ?)').run('a_marker', '{}');
        db.close();
        process.env.LIMS_ENTRYPOINT = ENTRYPOINT;
        jest.resetModules();
        stamp = require(SCRIPT);
    });

    afterEach(() => {
        for (const key of ENV) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('runs everything when no finished run was recorded', () => {
        expect(stamp.check(dbPath)).toEqual({ skip: false, reason: 'no record of a finished run' });
    });

    test('skips after a recorded run with the same code and database', () => {
        stamp.record(dbPath);
        expect(fs.statSync(stamp.stampPath(dbPath)).mode & 0o777).toBe(0o600);
        expect(stamp.check(dbPath).skip).toBe(true);
    });

    test('data rows alone do not force a full run', () => {
        stamp.record(dbPath);
        const db = new Database(dbPath);
        db.prepare('INSERT INTO "Note" (id) VALUES (?)').run('N-1');
        db.close();
        expect(stamp.check(dbPath).skip).toBe(true);
    });

    test('a schema change runs everything again', () => {
        stamp.record(dbPath);
        const db = new Database(dbPath);
        db.exec('CREATE INDEX "Note_extra" ON "Note"(id)');
        db.close();
        expect(stamp.check(dbPath)).toEqual({ skip: false, reason: 'database schema or markers changed' });
    });

    test('a changed or removed installer marker runs everything again', () => {
        stamp.record(dbPath);
        const db = new Database(dbPath);
        db.prepare('DELETE FROM "_schema_migrations" WHERE id = ?').run('a_marker');
        db.close();
        expect(stamp.check(dbPath).reason).toBe('database schema or markers changed');
    });

    test('changed installer code runs everything again', () => {
        stamp.record(dbPath);
        const changed = path.join(dir, 'docker-entrypoint.sh');
        fs.writeFileSync(changed, `${fs.readFileSync(ENTRYPOINT, 'utf8')}\n# changed\n`);
        process.env.LIMS_ENTRYPOINT = changed;
        expect(stamp.check(dbPath)).toEqual({ skip: false, reason: 'installer code changed' });
    });

    test('every installer the entrypoint runs and its local modules are part of the code fingerprint', () => {
        const before = stamp.codeFingerprint();
        const entry = fs.readFileSync(ENTRYPOINT, 'utf8');
        const scripts = [...new Set(entry.match(/scripts\/[\w.-]+\.js/g))];
        expect(scripts).toEqual(expect.arrayContaining(['scripts/install_catalogue_527.js', 'scripts/install_signin_protection.js', 'scripts/startup_installers_stamp.js']));
        // A module two levels down: install_sample_holds -> ../services/sampleHoldMigrationSource.
        const deep = path.join(__dirname, '../../services/sampleHoldMigrationSource.js');
        const original = fs.readFileSync(deep);
        try {
            fs.writeFileSync(deep, Buffer.concat([original, Buffer.from('\n// changed\n')]));
            expect(stamp.codeFingerprint()).not.toBe(before);
        } finally { fs.writeFileSync(deep, original); }
        expect(stamp.codeFingerprint()).toBe(before);
    });

    test('a different QC backfill approval runs everything again', () => {
        stamp.record(dbPath);
        process.env.QC_RUN_PLAN_SHA256 = 'a'.repeat(64);
        expect(stamp.check(dbPath).reason).toBe('start-up settings changed');
    });

    test('LIMS_FULL_STARTUP_CHECKS=1 always runs everything', () => {
        stamp.record(dbPath);
        process.env.LIMS_FULL_STARTUP_CHECKS = '1';
        expect(stamp.check(dbPath).skip).toBe(false);
    });

    test('an unreadable record runs everything, and clear removes it', () => {
        fs.writeFileSync(stamp.stampPath(dbPath), '{not json');
        expect(stamp.check(dbPath).reason).toBe('the record of the last run is unreadable');
        stamp.clear(dbPath);
        expect(fs.existsSync(stamp.stampPath(dbPath))).toBe(false);
    });

    test('the entrypoint records only after every installer succeeded and never on the skip path', () => {
        const entry = fs.readFileSync(ENTRYPOINT, 'utf8');
        const check = entry.indexOf('startup_installers_stamp.js check');
        const clear = entry.indexOf('startup_installers_stamp.js clear');
        const run = entry.indexOf('    run_startup_installers\n');
        const record = entry.indexOf('startup_installers_stamp.js record');
        const start = entry.indexOf('exec node index.js');
        expect(entry).toMatch(/^set -e$/m);
        expect(check).toBeGreaterThan(entry.indexOf('run_startup_installers() {'));
        expect([check, clear, run, record, start].every((pos, i, all) => pos > -1 && (i === 0 || pos > all[i - 1]))).toBe(true);
        expect(entry).toMatch(/ALLOW_PRISMA_DB_PUSH" != "true" \] && \[ "\$ALLOW_AUTO_SEED" != "true"/);
        // The read-only readiness gate must pass before anything is skipped.
        const gate = entry.indexOf('LIMS_STARTUP_READINESS_ONLY=1 node index.js');
        const skip = entry.indexOf('SKIP_INSTALLERS=1\n');
        expect(gate).toBeGreaterThan(check);
        expect(skip).toBeGreaterThan(gate);
        expect(skip).toBeLessThan(clear);
        const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
        const exit = index.indexOf("if (process.env.LIMS_STARTUP_READINESS_ONLY === '1') process.exit(0);");
        expect(exit).toBeGreaterThan(index.indexOf('assertSignInStartupReady'));
        expect(exit).toBeLessThan(index.indexOf("require('./app')"));
    });
});
