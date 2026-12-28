/**
 * Samples page facts (27 Dec 2026): the small SampleListFact table that database triggers keep for
 * every sample (scripts/install_sample_list_facts.js). Each insert, update or delete of a sample gives
 * its row a new version from SampleListFactCounter, so readers learn what changed without reading the
 * large metadata columns. Code that uses the table falls back to its old path when it is not installed.
 */
const TRIGGERS = ['SampleListFact_sample_insert', 'SampleListFact_sample_update', 'SampleListFact_sample_delete'];
const MARKER = 'sample_list_facts';
const RECHECK_MS = 60 * 1000;

let installed = null, checkedAt = 0;

/** True when the triggers and the installer's receipt are in place (otherwise the facts may be stale). */
async function factsReady(prisma) {
    if (installed) return true;
    if (installed === false && Date.now() - checkedAt < RECHECK_MS) return false;
    try {
        const [row] = await prisma.$queryRawUnsafe(`SELECT
            (SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'Sample' AND name IN (${TRIGGERS.map(() => '?').join(',')})) AS triggers,
            (SELECT count(*) FROM "_schema_migrations" WHERE id = ?) AS marker,
            (SELECT count(*) FROM "SampleListFactCounter" WHERE id = 'samples') AS counter`, ...TRIGGERS, MARKER);
        installed = Number(row.triggers) === TRIGGERS.length && Number(row.marker) === 1 && Number(row.counter) === 1;
    } catch {
        installed = false;
    }
    checkedAt = Date.now();
    return installed;
}

/** The newest version given to any sample: it moves on every insert, update or delete of a sample. */
async function currentVersion(prisma) {
    const [row] = await prisma.$queryRawUnsafe(`SELECT "value" AS v FROM "SampleListFactCounter" WHERE id = 'samples'`);
    return Number(row.v);
}

/** Samples changed since `version`: [{ id, deleted }]. */
async function changedSince(prisma, version) {
    const rows = await prisma.$queryRawUnsafe(`SELECT "sampleId" AS id, "deleted" AS deleted FROM "SampleListFact" WHERE "version" > ?`, version);
    return rows.map(row => ({ id: row.id, deleted: Number(row.deleted) === 1 }));
}

function resetFactsReady() { installed = null; checkedAt = 0; }

module.exports = { factsReady, currentVersion, changedSince, resetFactsReady, TRIGGERS, MARKER };
