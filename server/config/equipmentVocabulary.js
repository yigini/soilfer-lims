'use strict';
// One list of instrument types and service statuses for the Register form, the import and readiness.
const schema = require('../../shared/importColumns.json');
const { matchEnum } = require('../utils/enumMatch');

const ASSET_TYPES = schema.assetTypes;
const CRITICALITIES = schema.criticalities;
const CRITICALITY_ALIASES = schema.criticalityAliases || {};

const normaliseAssetType = value => matchEnum(value, ASSET_TYPES);
const normaliseCriticality = value => matchEnum(value, CRITICALITIES, CRITICALITY_ALIASES);
// Older rows may hold STANDARD (once offered by the Register form). Read them as NON_CRITICAL so the
// lab's equipment.unconfiguredReadiness rule applies to them; unknown values are left as they are.
const readinessCriticality = value => normaliseCriticality(value) || value;

module.exports = { ASSET_TYPES, CRITICALITIES, CRITICALITY_ALIASES, normaliseAssetType, normaliseCriticality, readinessCriticality };
