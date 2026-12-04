const express = require('express');
const jwt = require('jsonwebtoken');

// Inject only the owned SQLite connection. Routes, token validation, scope,
// permissions and every QC service remain the actual application code.
async function withQcRunHttp(db, actor, exercise, { independentReview = true, reports = false, reviews = false, samples = false, repeatCommands = false, nonconformities = false, workbench = false, overrides = false, calculations = false } = {}) {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'qc-run-owned-http-contract-secret';
    try {
        await jest.isolateModulesAsync(async () => {
            jest.doMock('../../prisma', () => db);
            const token = jwt.sign({ id: actor.id || actor.username, tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: '10m' });
            const app = express();
            app.use(express.json());
            // #525: nobody reviews a result they recorded or submitted. When the
            // actor's own token reviews the actor's own work, the request is
            // re-signed for a second user of the same lab (a real user row and
            // token). Pass { independentReview: false } to test self-review itself.
            let reviewSwap = null;
            if (reviews && independentReview) app.use(async (req, res, next) => {
                try {
                    const match = req.method === 'POST' && req.headers.authorization === `Bearer ${token}` &&
                        req.path.match(/^\/api\/(?:work\/review\/bulk|work\/([^/]+)\/review|submissions\/([^/]+)\/review)$/);
                    if (match) {
                        const where = match[1] ? { id: match[1] } : match[2] ? { submissionId: match[2] }
                            : { id: { in: (req.body?.workItemIds || []).map(String) } };
                        const items = await db.workItem.findMany({ where });
                        const self = await db.user.findUnique({ where: { id: String(actor.id || actor.username) } });
                        const name = self?.username || actor.username;
                        const { reviewAuthors } = require('../../services/selfReviewService');
                        let own = false;
                        for (const item of items) if ((await reviewAuthors(db, item)).has(name)) { own = true; break; }
                        if (own) {
                            reviewSwap ||= await require('./independentReviewer').independentReviewerToken(db, token);
                            req.headers.authorization = `Bearer ${reviewSwap.token}`;
                        }
                    }
                    next();
                } catch (error) { next(error); }
            });
            app.use('/api/qc', require('../../routes/qcRoutes'));
            if (workbench) app.use('/api/workbench', require('../../routes/workbenchRoutes'));
            if (calculations) app.use('/api/calculation-templates', require('../../routes/calculationTemplateRoutes'));
            if (overrides) app.use('/api/result-overrides', require('../../routes/resultOverrideRoutes'));
            if (nonconformities) app.use('/api/nonconformities', require('../../routes/nonconformityRoutes'));
            if (samples) app.use('/api/samples', require('../../middleware/authMiddleware').verifyToken, require('../../routes/sampleRoutes'));
            if (repeatCommands) {
                app.use('/api/work-items', require('../../routes/workRepeatRoutes'));
                app.use('/api/attempts', require('../../routes/workAttemptRoutes'));
                app.use('/api/results', require('../../routes/resultsRoutes'));
            }
            if (reports) app.use('/api/reports', require('../../routes/reportRoutes'));
            if (reviews) {
                app.use('/api/work', require('../../routes/workRoutes'));
                app.use('/api/submissions', require('../../routes/submissionRoutes'));
            }
            await exercise(app, token);
        });
    } finally {
        jest.dontMock('../../prisma');
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    }
}
module.exports = { withQcRunHttp };
