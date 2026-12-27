const Database = require('better-sqlite3');
const { readSnapshot } = require('../../scripts/readiness_snapshot.cjs');

test('readiness captures the full multilingual Help snapshot and trailing receipts', () => {
    // Exercise the real child process pipe against the suite's seeded database.
    const snapshot = readSnapshot(process.execPath, ['-e', `
        const Database = require('better-sqlite3');
        const db = new Database(process.argv[1], { readonly: true, fileMustExist: true });
        const rows = db.prepare('SELECT * FROM HelpLocaleRevision ORDER BY rowid').all();
        const receipts = db.prepare('SELECT * FROM _schema_migrations ORDER BY id').all();
        db.close();
        console.log(JSON.stringify({ rows, receipts }));
    `, process.env.DATABASE_PATH]);
    const db = new Database(process.env.DATABASE_PATH, { readonly: true, fileMustExist: true });
    try {
        expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeGreaterThan(1024 * 1024);
        expect(snapshot.rows).toEqual(db.prepare('SELECT * FROM HelpLocaleRevision ORDER BY rowid').all());
        expect(snapshot.receipts).toEqual(db.prepare('SELECT * FROM _schema_migrations ORDER BY id').all());
    } finally { db.close(); }
});

test('readiness rejects failed commands and truncated evidence', () => {
    expect(() => readSnapshot(process.execPath, ['-e', "console.log('{}'); process.exitCode = 1"])).toThrow();
    expect(() => readSnapshot(process.execPath, ['-e', "console.log('{')"])).toThrow(SyntaxError);
});
