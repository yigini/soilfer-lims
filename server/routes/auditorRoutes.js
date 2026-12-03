// Simple mode: the auditor's OK before a report can be made.
// The service decides who may do what and refuses a laboratory on the full version.
const express = require('express');
const router = express.Router();
const { checkPermission } = require('../middleware/authMiddleware');
const auditorRelease = require('../services/auditorReleaseService');

const answer = handler => async (req, res) => {
    try { res.json(await handler(req)); }
    catch (error) {
        if (!error.statusCode) console.error('[auditor OK]', error);
        res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'That could not be done.',
            code: error.code || 'AUDITOR_RELEASE_FAILED' });
    }
};

router.get('/release', checkPermission('VIEW_SAMPLES'), answer(req => auditorRelease.view(req.user)));
router.post('/release', checkPermission('VIEW_SAMPLES'), answer(async req => {
    const outcome = await auditorRelease.decide(req.user, req.body || {});
    if (outcome.decided.length) {
        try {
            require('../wsServer').broadcastToLab(req.user.labId, 'SAMPLE_UPDATE', { sampleIds: outcome.decided, updatedBy: req.user.username,
                action: outcome.decision === 'OK' ? 'AUDITOR_OK' : 'AUDITOR_NO', count: outcome.decided.length });
        } catch (wsErr) { console.error('[WS] Failed to broadcast SAMPLE_UPDATE (auditor OK):', wsErr); }
    }
    return outcome;
}));

module.exports = router;
