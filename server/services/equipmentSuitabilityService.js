'use strict';
// Which instruments can do a job (UX-002, UX-009).
// A lab's own link list for the job (Equipment → linked analyses) always wins.
// Without one, the shipped default in shared/equipmentSuitability.json keeps a pH meter
// away from a spectral scan or an oven step. Unknown or older instrument types are not judged.
const table = require('../../shared/equipmentSuitability.json').jobs;
const { ASSET_TYPES } = require('../config/equipmentVocabulary');

const jobKey = code => (typeof code === 'string' && /^SPEC_/.test(code) ? 'SPECTRAL' : code);

function suitableTypes(code) {
    return table[jobKey(code)] || null;
}

function typeFitsJob(code, assetType) {
    const types = suitableTypes(code);
    if (!types || !ASSET_TYPES.includes(assetType)) return true;
    return types.includes(assetType);
}

/** The ids the lab has linked to this job, or null when it has not linked any. */
async function linkedEquipmentIds(db, labId, analysisCode) {
    if (!labId || !analysisCode) return null;
    const rows = await db.equipmentMethodEligibility.findMany({ where: { labId, analysisCode }, select: { eligibleEquipmentIds: true } });
    const ids = rows.flatMap(row => { try { const list = JSON.parse(row.eligibleEquipmentIds || '[]'); return Array.isArray(list) ? list : []; } catch (_) { return []; } });
    return ids.length ? new Set(ids) : null;
}

/** null when the instrument can do the job, otherwise a short reason code. */
async function equipmentUnsuitableReason(db, { labId, analysisCode, asset }) {
    const linked = await linkedEquipmentIds(db, labId, analysisCode);
    if (linked) return linked.has(asset.id) ? null : 'NOT_LINKED_TO_JOB';
    return typeFitsJob(analysisCode, asset.assetType) ? null : 'WRONG_INSTRUMENT_TYPE';
}

module.exports = { suitableTypes, typeFitsJob, linkedEquipmentIds, equipmentUnsuitableReason };
