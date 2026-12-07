'use strict';

const actionPolicyService = require('../services/actionPolicyService');
const projectMembershipService = require('../services/projectMembershipService');
const { ROLES, ALL_ROLES, PERMISSIONS } = require('../config/roles');

/**
 * Access & Governance Controller
 * Exposes server-authoritative role catalogues, capabilities, and discrepancy audits.
 */

/**
 * GET /api/access/assignable-roles?labId=...
 * Returns the exact subset of roles the authenticated actor can assign.
 */
exports.getAssignableRoles = async (req, res) => {
    try {
        const actor = req.user;
        const targetLabId = req.query.labId || actor.labId || null;
        if (actor.role === 'LAB_MANAGER' && targetLabId !== actor.labId) {
            return res.status(403).json({ error: 'Role assignment is outside your laboratory scope.' });
        }

        const catalogue = actionPolicyService.getAssignableRolesCatalogue(actor, targetLabId);
        // #560 (YY, 7 Dec 2026): a simple-version laboratory offers only its three jobs.
        const labMode = require('../services/labModeService');
        if (targetLabId && await labMode.isSimple(targetLabId).catch(() => false)) {
            const jobs = Object.values(labMode.SIMPLE_ROLES);
            const reason = 'The simple version has three jobs: manager, analyst and auditor.';
            catalogue.unmanageableRoles = [...catalogue.unmanageableRoles,
                ...catalogue.assignableRoles.filter(r => !jobs.includes(r.key)).map(r => ({ ...r, isManageable: false, reason }))];
            catalogue.assignableRoles = catalogue.assignableRoles.filter(r => jobs.includes(r.key));
        }

        res.json({
            actorRole: actor.role,
            targetLabId,
            assignableRoles: catalogue.assignableRoles,
            unmanageableRoles: catalogue.unmanageableRoles
        });
    } catch (err) {
        console.error('[AccessController] getAssignableRoles error:', err);
        res.status(500).json({ error: 'Failed to resolve assignable roles' });
    }
};

/**
 * GET /api/access/capabilities
 * Returns canonical role capabilities and permission matrix.
 */
exports.getCapabilities = async (req, res) => {
    try {
        const rolesSummary = Object.values(ROLES).map(r => ({
            key: r.key,
            displayName: r.displayName,
            description: r.description
        }));

        res.json({
            roles: rolesSummary,
            permissions: Object.keys(PERMISSIONS)
        });
    } catch (err) {
        console.error('[AccessController] getCapabilities error:', err);
        res.status(500).json({ error: 'Failed to fetch capabilities' });
    }
};

/**
 * GET /api/access/project-membership-report
 * Read-only audit comparing Project.labId, ProjectLab, assignedLabIds, and countries.
 */
exports.getProjectMembershipReport = async (req, res) => {
    try {
        const report = await projectMembershipService.getDiscrepancyReport(undefined, { actor: req.user });
        res.json(report);
    } catch (err) {
        console.error('[AccessController] getProjectMembershipReport error:', err);
        res.status(500).json({ error: 'Failed to generate project membership discrepancy report' });
    }
};
