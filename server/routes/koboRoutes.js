/**
 * Kobo Integration Routes
 */
const express = require('express');
const router = express.Router();
const koboController = require('../controllers/koboController');
const { verifyToken, checkPermission } = require('../middleware/authMiddleware');

router.use(verifyToken);

// Issue only references already recorded on an authorized sample.
router.get('/media/samples/:sampleId', koboController.getMediaUrls);

// Configuration endpoints (managers only for write)
router.get('/configs', checkPermission('MANAGE_ANALYSES'), koboController.getAllConfigs);
router.get('/config/:labId', koboController.getConfig);
router.put('/config/:labId', checkPermission('MANAGE_ANALYSES'), koboController.upsertConfig);

// Connection testing (managers only)
router.post('/test', checkPermission('MANAGE_ANALYSES'), koboController.testConnection);
router.get('/form-fields/:labId', checkPermission('MANAGE_ANALYSES'), koboController.getFormFields);

// #580: Kobo field records with ID checks, for reception and managers.
router.get('/field-check', checkPermission('RECEIVE_SAMPLE', { alternativePermission: 'MANAGE_ANALYSES' }), koboController.getFieldCheck);
router.post('/not-in-kobo/check-ids', checkPermission('RECEIVE_SAMPLE'), koboController.checkNotInKoboIds);
router.get('/field-check/summary', checkPermission('RECEIVE_SAMPLE', { alternativePermission: 'MANAGE_ANALYSES' }), koboController.getFieldCheckSummary);
router.get('/field-check/corrections.csv', checkPermission('RECEIVE_SAMPLE', { alternativePermission: 'MANAGE_ANALYSES' }), koboController.getFieldCorrectionsCsv);
router.post('/field-check/resolve', checkPermission('RECEIVE_SAMPLE'), koboController.resolveFieldRecord);
// Re-read from Kobo which depths were collected (D1 topsoil, D2 subsoil) for samples already imported.
router.post('/field-check/reread-kobo', checkPermission('RECEIVE_SAMPLE'), koboController.rereadFieldEvidence);

// Sync endpoints (managers only)
router.post('/sync-sample/:sampleId', checkPermission('MANAGE_ANALYSES'), koboController.syncSample);
router.post('/sync/:labId', checkPermission('MANAGE_ANALYSES'), koboController.syncLab);
router.post('/sync-all', checkPermission('MANAGE_ANALYSES'), koboController.syncAll);

// Image reads still require a valid sealed reference.
router.get('/media', koboController.proxyMedia);

module.exports = router;
