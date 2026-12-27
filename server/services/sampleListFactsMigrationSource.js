const fs = require('node:fs'), path = require('node:path'), { createHash } = require('node:crypto');
const DIRECTORY = '20261227000100_sample_list_facts';
const SHA256 = '8a64f71a455fe577868a618e78a28902513d9cac09baf410727ed2ede0fbe9c6';
const TRIGGERS = 'CREATE TRIGGER', BACKFILL = '-- Existing samples, filled in once';
const mismatch = (message, cause) => Object.assign(new Error(message, cause && { cause }), { code: 'SAMPLE_LIST_FACTS_SOURCE_MISMATCH', statusCode: 409 });

/**
 * The reviewed SQL of the Samples page facts: schemaSql holds the tables and index (also made by
 * schema.prisma), guardsSql the triggers that keep them and the one-off fill of existing samples.
 */
function loadSampleListFactsMigrationSource() {
    const root = path.resolve(__dirname, '..', fs.existsSync('/.dockerenv') ? '.migrations-backup/sample-list-facts' : 'prisma/migrations', DIRECTORY);
    let bytes;
    try { bytes = fs.readFileSync(path.join(root, 'migration.sql')); }
    catch (cause) { throw mismatch('Samples page facts DDL is unavailable.', cause); }
    if (createHash('sha256').update(bytes).digest('hex') !== SHA256) throw mismatch('Samples page facts DDL differs.');
    const sql = bytes.toString('utf8'), triggers = sql.indexOf(TRIGGERS), backfill = sql.indexOf(BACKFILL);
    if (triggers < 0 || backfill < triggers) throw mismatch('Samples page facts boundaries differ.');
    return Object.freeze({ sql, schemaSql: sql.slice(0, triggers), guardsSql: sql.slice(triggers), sha256: SHA256 });
}
module.exports = { loadSampleListFactsMigrationSource };
