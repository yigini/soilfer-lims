/**
 * The filters of the Samples page (view, status, projects, labs, countries, search, held,
 * Kobo check), turned into a Prisma where clause. Used by the list (GET /api/samples) and by
 * its CSV export, so the export holds exactly the samples the list shows.
 *
 * `query` takes the list's query parameters; each filter is a comma-separated string
 * (status: "PROCESSING,SUBMITTED_PARTIAL", labs: "<lab id>", ...).
 */
const lifecycleStage = require('./sampleLifecycleStage');
const sampleHolds = require('./sampleHoldService');
const sampleFacts = require('./sampleListFacts');

const asList = value => {
    if (value === undefined || value === null || value === '') return '';
    if (Array.isArray(value)) return value.join(',');
    if (typeof value === 'object') return Object.keys(value).filter(key => value[key]).join(',');
    return String(value);
};

// Above this many withheld samples the list filters them with the metadata text search again
// (a long "not in" list would pass SQLite's limit on query parameters).
const MAX_WITHHELD_IDS = 5000;

// The pass is kept until the samples change. With the Samples page facts installed
// (sampleListFacts.js) the key is the facts version plus the state of the open holds, so writes to
// other tables (a Kobo sync's lastSyncAt, audit logs) keep it. Without them, data_version moves when
// another connection writes and total_changes() when this one does (the app writes through one
// connection), so any write at all starts a new pass. An hour without one also does, as a safety net.
let scanCache = null;
const SCAN_MAX_AGE_MS = 60 * 60 * 1000;
function clearScanCache() { scanCache = null; }

async function scanSamples(prisma) {
    const useFacts = await sampleFacts.factsReady(prisma);
    const [version] = useFacts
        ? await prisma.$queryRawUnsafe(`SELECT (SELECT "value" FROM "SampleListFactCounter" WHERE id = 'samples') AS v,
            (SELECT count(*) || ':' || ifnull(sum("resolvedAt" IS NULL), 0) || ':' || ifnull(max("raisedAt"), '') || ':' || ifnull(max("resolvedAt"), '')
             FROM "SampleHold") AS c`)
        : await prisma.$queryRawUnsafe('SELECT (SELECT data_version FROM pragma_data_version) AS v, total_changes() AS c');
    const key = `${useFacts ? 'facts' : 'db'}:${version.v}:${version.c}`;
    if (scanCache && scanCache.key === key && Date.now() - scanCache.at < SCAN_MAX_AGE_MS) return scanCache.result;
    const result = useFacts ? await readFacts(prisma) : await readSamples(prisma);
    scanCache = { key, at: Date.now(), result };
    return result;
}

function collect(rows) {
    const heldIds = [], withheldIds = [], order = new Map();
    rows.forEach((row, index) => {
        order.set(row.id, index);
        if (Number(row.held)) heldIds.push(row.id);
        if (Number(row.withheld)) withheldIds.push(row.id);
    });
    return { heldIds, withheldIds, order };
}

/**
 * One pass over every sample: which are held, which Expected samples are withheld (Kobo record On hold /
 * Not approved), and the order of last change. The list's counts and groups then filter on sample IDs
 * and never read the large metadata columns again: each read of those columns is a pass over the whole
 * table, and the list used to make about nine of them (26-27 Dec 2026: 14-44 s on 41,500 samples).
 */
async function readSamples(prisma) {
    const kvs = require('./koboValidationSync');
    return collect(await prisma.$queryRawUnsafe(`SELECT s."id" AS id,
        CASE WHEN ${sampleHolds.heldSql('s')} THEN 1 ELSE 0 END AS held,
        CASE WHEN s."status" = 'EXPECTED' AND s."metadata" LIKE '%"${kvs.WITHHELD_KEY}"%' THEN 1 ELSE 0 END AS withheld
        FROM "Sample" s ORDER BY s."updatedAt" DESC, s."id"`));
}

/**
 * The same pass from the Samples page facts: the triggers keep legacyHeld (heldSql without the
 * SampleHold table) and withheld for each sample, so only the small table and the open holds are read.
 */
async function readFacts(prisma) {
    return collect(await prisma.$queryRawUnsafe(`SELECT f."sampleId" AS id,
        CASE WHEN f."legacyHeld" = 1 OR EXISTS (SELECT 1 FROM "SampleHold" hold WHERE hold."sampleId" = f."sampleId" AND hold."resolvedAt" IS NULL)
            THEN 1 ELSE 0 END AS held,
        f."withheld" AS withheld
        FROM "SampleListFact" f WHERE f."deleted" = 0 ORDER BY f."updatedAt" DESC, f."sampleId"`));
}

/**
 * `options.scan` (the samples list): read the large columns once, in scanSamples, and filter the
 * withheld samples by ID. The CSV export keeps the plain text filter.
 */
async function build(prisma, user, query = {}, options = {}) {
    const scan = options.scan ? await scanSamples(prisma) : null;
    const qView = query.view;
    const qStatus = asList(query.status);
    const qSearch = query.search;
    const qOriginalId = query.originalId;
    const qProjects = asList(query.projects || query.project || query.projectId);
    const qLabs = asList(query.labs || query.lab || query.labId || query.assignedLab);
    const qCountries = asList(query.countries || query.country);

    // --- 1. BUILD BASE WHERE CLAUSE ---
    const scopeGuard = require('../utils/scopeGuard');

    // Base lab-scoped query
    let baseWhere = scopeGuard.buildScopedWhere(user, {}, {
        entityType: 'Sample',
        labField: 'labId',
        altLabField: 'assignedLab'
    });

    // Lab filter - explicit override (supports labs, lab, labId, assignedLab)
    if (qLabs) {
        const list = qLabs.split(',').map(s => s.trim());
        if (!baseWhere.AND) baseWhere.AND = [];
        baseWhere.AND.push({
            OR: [
                { assignedLab: { in: list } },
                { labId: { in: list } }
            ]
        });
    }

    // Project filter (supports projects, project, projectId)
    if (qProjects) {
        const list = qProjects.split(',').map(s => s.trim());
        if (!baseWhere.AND) baseWhere.AND = [];
        baseWhere.AND.push({
            OR: [
                { projectCode: { in: list } },
                { projectId: { in: list } }
            ]
        });
    }

    // Country filter (supports countries, country)
    if (qCountries) {
        const list = qCountries.split(',').map(s => s.trim());
        baseWhere.country = { in: list };
    }

    // Original ID exact match
    if (qOriginalId) {
        baseWhere.originalId = qOriginalId;
    }

    // Search by originalId OR labId
    // SECURITY FIX: Wrap in AND to preserve scope guard OR conditions
    if (qSearch && qSearch.trim()) {
        const term = qSearch.trim();
        if (!baseWhere.AND) baseWhere.AND = [];
        baseWhere.AND.push({
            OR: [
                { originalId: { contains: term } },
                { labId: { contains: term } }
            ]
        });
    }

    // Expected samples withheld because their Kobo record is On hold / Not approved only show in the registry.
    if (qView !== 'registry') {
        const withheldFilter = !scan || scan.withheldIds.length > MAX_WITHHELD_IDS
            ? require('./koboValidationSync').notWithheldWhere()
            : scan.withheldIds.length ? { id: { notIn: scan.withheldIds } } : null;
        if (withheldFilter) baseWhere.AND = [...(baseWhere.AND || []), withheldFilter];
    }

    let where = { ...baseWhere };

    // Operational Views vs Status Separation (#120)
    // Canonical operational views:
    // - 'daily': Physically received & active lab samples (RECEIVED, ACCEPTED, PROCESSING, etc.)
    // - 'expected': Field records awaiting reception (EXPECTED, COLLECTED)
    // - 'registry': Full field registry across all lifecycle stages
    // Explicit status filter overrides view.
    const ACTIVE_LAB_STATUSES = [
        'RECEIVED', 'ACCEPTED', 'PROCESSING',
        'SUBMITTED_PARTIAL'
    ];
    const EXPECTED_STATUSES = ['EXPECTED', 'COLLECTED'];

    if (qStatus) {
        // ACCEPTED samples with work started count as "Ongoing" on the samples page.
        where.AND = [...(where.AND || []), lifecycleStage.statusFilterWhere(qStatus.split(','))];
    } else if (qView === 'daily') {
        where.status = { in: ACTIVE_LAB_STATUSES };
    } else if (qView === 'expected') {
        where.status = { in: EXPECTED_STATUSES };
    } else if (qView === 'registry') {
        // Full registry: expose all statuses without filtering
    } else {
        // Default when neither status nor view is specified:
        // Auto-hide uncollected EXPECTED samples (never sampled in field)
        where.NOT = {
            AND: [
                { status: 'EXPECTED' },
                { fieldMetadata: null },
                { metadata: null }
            ]
        };
    }

    // #574: samples with an open hold (for example duplicate Kobo IDs) are counted, can be
    // filtered on their own, and come first in attention order. heldSql also reads the old
    // Kobo marker in metadata, so it agrees with the "held" flag on each row.
    const heldIds = scan ? scan.heldIds
        : (await prisma.$queryRawUnsafe(`SELECT s."id" AS id FROM "Sample" s WHERE ${sampleHolds.heldSql('s')}`)).map(row => row.id);
    const heldOnly = ['1', 'true', 'yes'].includes(String(query.held || '').toLowerCase());
    const heldCountWhere = { AND: [where, { id: { in: heldIds } }] };
    if (heldOnly) where = heldCountWhere;
    // Samples whose Kobo record still needs checking before reception (Check Kobo records).
    let koboCheckIds = [];
    try { koboCheckIds = await require('./fieldRecordCheckService').sampleIdsNeedingCheck(prisma); }
    catch (error) { console.error('[SAMPLES] Kobo check flags unavailable:', error.message); }
    const koboCheckOnly = ['1', 'true', 'yes'].includes(String(query.koboCheck || '').toLowerCase());
    const koboCheckCountWhere = { AND: [where, { id: { in: koboCheckIds } }] };
    if (koboCheckOnly) where = koboCheckCountWhere;


    return { baseWhere, where, heldIds, koboCheckIds, heldCountWhere, koboCheckCountWhere, order: scan ? scan.order : null };
}

module.exports = { build, asList, scanSamples, readSamples, readFacts, clearScanCache, MAX_WITHHELD_IDS };
