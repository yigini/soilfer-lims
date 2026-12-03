// Simple mode: the reference sample reading and the advice beside each result.
// The service decides who may do what and refuses a laboratory on the full version.
const express = require('express');
const router = express.Router();
const { checkPermission } = require('../middleware/authMiddleware');
const simpleReference = require('../services/simpleReferenceService');

const answer = handler => async (req, res) => {
    try { res.json(await handler(req)); }
    catch (error) {
        if (!error.statusCode) console.error('[reference sample]', error);
        res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'That could not be done.',
            code: error.code || 'REFERENCE_SAMPLE_FAILED', ...(error.field && { field: error.field }) });
    }
};

router.get('/reference', checkPermission('VIEW_SAMPLES'), answer(req => simpleReference.view(req.user)));
router.post('/reference', checkPermission('ENTER_RESULTS'), answer(async req => {
    const saved = await simpleReference.record(req.user, req.body || {});
    // Colleagues see the new reading at once. Only laboratory, analysis and day travel.
    try {
        require('../wsServer').broadcastToLab(req.user.labId, 'WORKITEM_UPDATE', { updatedBy: req.user.username,
            action: 'REFERENCE_SAMPLE_RECORDED', analysis: saved.analysis, day: saved.day });
    } catch (wsErr) { console.error('[WS] Failed to broadcast WORKITEM_UPDATE (reference sample):', wsErr); }
    return saved;
}));
router.get('/advice/:sampleId', checkPermission('VIEW_SAMPLES'), answer(req => simpleReference.advice(req.user, req.params.sampleId)));

module.exports = router;
