const express = require('express');
const router = express.Router();
const compression = require('compression');
const publicI18nController = require('../controllers/publicI18nController');

router.get('/i18n/bootstrap', compression(), publicI18nController.bootstrap);
router.get('/branding', publicI18nController.getPublicBranding);

// The sign-in page asks whether this is a brand-new installation, so it can explain the first sign-in.
router.get('/first-run', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        res.json(await require('../services/firstRunService').firstRunState());
    } catch {
        res.json({ firstRun: false });
    }
});

module.exports = router;
