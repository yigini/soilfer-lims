const express = require('express');
const router = express.Router();
const workItemController = require('../controllers/workItemController');
const { verifyToken, checkPermission } = require('../middleware/authMiddleware');

router.use(verifyToken);

// Get my work / managerial view
router.get('/', workItemController.getWorkItems);
router.get('/eligible-assignees', checkPermission('ASSIGN_WORK'), workItemController.getEligibleAssignees);

// Simple mode: the shared workbench. The manager passes work, any analyst takes it,
// and taking it locks it to that analyst. The service refuses a laboratory on the full version.
const sharedWorkbench = require('../services/sharedWorkbenchService');
const shared = handler => async (req, res) => {
    try { res.json(await handler(req)); }
    catch (error) {
        if (!error.statusCode) console.error('[shared workbench]', error);
        res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'The shared workbench could not do that.',
            code: error.code || 'SHARED_WORKBENCH_FAILED', ...(error.takenBy !== undefined && { takenBy: error.takenBy }) });
    }
};
// Colleagues in the same laboratory see a pass, a take or a put-back at once. Only that
// laboratory is told, and a failed push never undoes the change that was already saved.
const tellLab = (req, action, count = 1) => {
    try {
        require('../wsServer').broadcastToLab(req.user.labId, 'WORKITEM_UPDATE', { sampleIds: [], updatedBy: req.user.username, action, count });
    } catch (wsErr) { console.error('[WS] Failed to broadcast WORKITEM_UPDATE (shared workbench):', wsErr); }
};
router.get('/shared', shared(req => sharedWorkbench.view(req.user)));
router.post('/shared/pass', checkPermission('ASSIGN_WORK'), shared(async req => {
    const outcome = await sharedWorkbench.pass(req.user, req.body?.workItemIds);
    if (outcome.passed.length) tellLab(req, 'PASSED_TO_WORKBENCH', outcome.passed.length);
    return outcome;
}));
router.post('/:id/take', checkPermission('ENTER_RESULTS'), shared(async req => {
    const item = await sharedWorkbench.take(req.user, req.params.id);
    tellLab(req, 'TAKEN_FROM_WORKBENCH');
    return { success: true, id: item.id, status: item.status, takenBy: item.assignedTo };
}));
router.post('/:id/put-back', checkPermission('CHANGE_STATUS'), shared(async req => {
    const item = await sharedWorkbench.putBack(req.user, req.params.id, req.body?.reason);
    tellLab(req, 'PUT_BACK_ON_WORKBENCH');
    return { success: true, id: item.id, status: item.status };
}));

// Manager assigns work (batch)
router.post('/assign', checkPermission('ASSIGN_WORK'), workItemController.assignWork);

// Manager assigns single work item
router.post('/:id/assign', checkPermission('ASSIGN_WORK'), workItemController.assignSingle);

// Manager reassigns work item
router.post('/:id/reassign', checkPermission('ASSIGN_WORK'), workItemController.reassignWork);

// Technician updates status/result
router.put('/:id/status', checkPermission('CHANGE_STATUS'), workItemController.updateWorkItemStatus);

// Technician starts work (SD-05)
router.post('/:id/start', checkPermission('CHANGE_STATUS'), workItemController.startWork);
router.post('/:id/repeats', checkPermission('MANAGE_WORK_ATTEMPTS'), require('../controllers/workRepeatController').requestRepeat);

// Manager Reviews (Bulk)
router.post('/review/bulk', checkPermission('APPROVE_RESULTS'), workItemController.reviewWorkItemsBulk);

// Manager Reviews (Approve/Reject)
router.post('/:id/review', checkPermission('APPROVE_RESULTS'), workItemController.reviewWorkItem);

const reportedValues = require('../controllers/reportedValueController');
router.get('/:id/reported-value', checkPermission('APPROVE_RESULTS'), reportedValues.inspect);
router.post('/:id/reported-value/preview', checkPermission('APPROVE_RESULTS'), reportedValues.preview);
router.post('/:id/reported-value', checkPermission('APPROVE_RESULTS'), reportedValues.select);

module.exports = router;
