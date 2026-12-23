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

const asList = value => {
    if (value === undefined || value === null || value === '') return '';
    if (Array.isArray(value)) return value.join(',');
    if (typeof value === 'object') return Object.keys(value).filter(key => value[key]).join(',');
    return String(value);
};

async function build(prisma, user, query = {}) {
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
    if (qView !== 'registry') baseWhere.AND = [...(baseWhere.AND || []), require('./koboValidationSync').notWithheldWhere()];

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
    const heldIds = (await prisma.$queryRawUnsafe(`SELECT s."id" AS id FROM "Sample" s WHERE ${sampleHolds.heldSql('s')}`)).map(row => row.id);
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


    return { baseWhere, where, heldIds, koboCheckIds, heldCountWhere, koboCheckCountWhere };
}

module.exports = { build, asList };
