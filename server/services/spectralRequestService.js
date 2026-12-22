// #542: a sample spectrum belongs to a requested spectroscopy analysis.
// Pure helpers shared by the spectral preview, the two upload paths and linking.
const { hasPermission } = require('../config/roles');

const OPEN_EXCLUDED = ['COMPLETED', 'ACCEPTED', 'SUBMITTED', 'WAIVED', 'CANCELLED'];
const NOT_REQUESTED_STATES = ['CANCELLED', 'WAIVED'];
// Analysis code added when a manager keeps a scan that nobody requested.
const DEFAULT_ANALYSIS = { NIR: 'SPEC_VIS_NIR', MIR: 'SPEC_MIR' };
const MODALITY_LABEL = { NIR: 'Vis-NIR', MIR: 'MIR' };

function normalModality(modality) {
    const value = String(modality || 'NIR').toUpperCase();
    return value === 'MIR' || value === 'FTIR' ? 'MIR' : 'NIR';
}

// Same matching the upload paths used before #542, kept in one place.
function analysisMatches(analysis, modality) {
    const code = String(analysis || '').toUpperCase();
    if (normalModality(modality) === 'MIR') return code === 'SPEC_MIR' || code === 'SPEC_FTIR' || code.includes('MIR') || code.includes('FTIR');
    return code === 'SPEC_VIS_NIR' || code === 'SPEC_NIR' || code.includes('NIR') || code.includes('VIS-NIR') || code.includes('SPECTRA');
}

// requested: the sample has a live (not cancelled/waived) work item for the
// modality. openItem: the one an upload can attach to (not yet closed).
function findRequest(workItems, modality) {
    const items = (workItems || []).filter(item => item.duplicateOf == null && analysisMatches(item.analysis, modality));
    const live = items.filter(item => !NOT_REQUESTED_STATES.includes(item.status));
    return { requested: live.length > 0, openItem: live.find(item => !OPEN_EXCLUDED.includes(item.status)) || null };
}

function notRequestedMessage(modality) {
    return `Spectroscopy (${MODALITY_LABEL[normalModality(modality)]}) is not requested for this sample.`;
}

function canKeepUnrequested(user) {
    return hasPermission(user, 'EDIT_ANALYSES');
}

function suppliedReason(...candidates) {
    return candidates.find(value => typeof value === 'string' && value.trim())?.trim() || null;
}

function parseMetadata(scan) {
    try {
        const value = scan?.metadata ? JSON.parse(scan.metadata) : {};
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (_) { return {}; }
}

function isUnrequested(scan) {
    return Boolean(parseMetadata(scan).notRequested);
}

module.exports = { DEFAULT_ANALYSIS, normalModality, analysisMatches, findRequest, notRequestedMessage,
    canKeepUnrequested, suppliedReason, parseMetadata, isUnrequested };

// A manager keeps a scan nobody requested: the matching analysis is added to
// the sample's order in the same transaction, with the reason on record.
async function addRequestedAnalysis(tx, sample, modality, user, reason) {
    const code = DEFAULT_ANALYSIS[normalModality(modality)];
    const fresh = await tx.sample.findUnique({ where: { id: sample.id } }) || sample;
    let current = [];
    try { current = JSON.parse(fresh.requiredAnalyses || '[]'); } catch (_) { current = []; }
    if (!Array.isArray(current)) current = [];
    const { reviseAnalyses } = require('./orderService');
    await reviseAnalyses(sample.id, { analyses: [...new Set([...current, code])],
        reason: `Spectrum uploaded without a request: ${reason}` }, user, { tx });
    return code;
}

module.exports.addRequestedAnalysis = addRequestedAnalysis;

// The lab manager hears about every refused unrequested scan (one bell per upload).
async function notifyRefused(db, user, refused) {
    if (!refused.length || !user?.labId) return;
    const managers = await db.user.findMany({ where: { labId: user.labId, role: 'LAB_MANAGER', isActive: true }, select: { id: true } });
    if (!managers.length) return;
    const { createNotification } = require('../controllers/notificationController');
    const samples = [...new Set(refused.map(row => row.sampleDisplayId))];
    const link = refused.length === 1 || samples.length === 1 ? `/samples/${refused[0].sampleId}` : '/spectral-library';
    // An approved sample only takes new analyses through an order amendment.
    const approved = [...new Set((await db.sample.findMany({ where: { id: { in: refused.map(row => row.sampleId) }, status: 'APPROVED' }, select: { id: true } }))
        .map(row => refused.find(item => item.sampleId === row.id).sampleDisplayId))];
    const advice = [
        ...(approved.length < samples.length ? ['If the scan is wanted, add the analysis or upload it yourself with a reason.'] : []),
        ...(approved.length ? [`Already approved: ${approved.slice(0, 10).join(', ')}${approved.length > 10 ? ` and ${approved.length - 10} more` : ''}. `
            + 'To add spectroscopy to an approved sample, request an order amendment from its More actions menu.'] : [])
    ].join(' ');
    const message = `${user.username} tried to upload ${refused.length} spectrum file(s) for ${samples.slice(0, 10).join(', ')}`
        + `${samples.length > 10 ? ` and ${samples.length - 10} more` : ''}, but spectroscopy is not requested for `
        + `${samples.length === 1 ? 'this sample' : 'these samples'}. Nothing was saved. ${advice}`;
    for (const manager of managers) {
        await createNotification(manager.id, 'WARNING', 'Spectrum not requested', message, link, { senderId: user.id });
    }
}

module.exports.notifyRefused = notifyRefused;

// Per-lab setting (default on). Off: an unrequested scan is saved and waits unlinked.
const SETTING = 'spectral.refuseUnrequested';
function refusalChecker(db) {
    const cache = new Map();
    return async sample => {
        const labId = sample?.assignedLab || sample?.labId || null;
        if (!cache.has(labId)) {
            cache.set(labId, require('./policyService').get(labId, SETTING, { db }).then(value => value !== false).catch(() => true));
        }
        return cache.get(labId);
    };
}

module.exports.refusalChecker = refusalChecker;
