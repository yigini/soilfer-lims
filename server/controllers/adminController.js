const prisma = require('../prisma');
const translationService = require('../services/TranslationService');
const { withPublicSupportDefaults } = require('../config/publicSupport');

// Initialize default settings if needed (best done in a script, but we'll keep logic here for now)
const ensureSettings = async () => {
    try {
        const settings = await prisma.systemSetting.findUnique({ where: { id: 'global' } });
        if (!settings) {
            await prisma.systemSetting.create({
                data: {
                    id: 'global',
                    branding: JSON.stringify({
                        title: 'SoilFER LIMS',
                        colors: {
                            primary: '#2563EB',
                            secondary: '#111827',
                            accent: '#D97706'
                        },
                        logoUrl: '/assets/img/logo-light.png'
                    })
                }
            });
        }
    } catch (e) {
        console.error('Settings init error:', e);
    }
};

// Call once on load? Or lazy load.
// We'll lazy load in getSettings.

exports.getSettings = async (req, res) => {
    try {
        let settings = { branding: {}, id: 'global' };

        // A platform administrator setting up one laboratory (the setup wizard) names it;
        // nobody else can read another laboratory's branding this way.
        const actingLabId = req.user?.role === 'SUPER_ADMIN' && !req.user.labId && typeof req.query?.labId === 'string' && req.query.labId
            ? req.query.labId : null;
        const settingsLabId = actingLabId || req.user?.labId || null;

        // Context-aware settings fetching
        if (settingsLabId) {
            // Fetch Lab Settings if user belongs to a lab
            const lab = await prisma.lab.findUnique({
                where: { id: settingsLabId },
                select: { branding: true, settings: true }
            });

            if (lab && lab.branding) {
                settings.branding = JSON.parse(lab.branding);
                settings.description = 'Lab Specific Settings';
            } else {
                // Fallback to global
                const globalSettings = await prisma.systemSetting.findUnique({ where: { id: 'global' } });
                if (globalSettings && globalSettings.branding) {
                    settings.branding = JSON.parse(globalSettings.branding);
                }
            }
        } else {
            // Super Admin or Global Context
            const globalSettings = await prisma.systemSetting.findUnique({ where: { id: 'global' } });
            if (!globalSettings) {
                await ensureSettings();
                const newGlobal = await prisma.systemSetting.findUnique({ where: { id: 'global' } });
                settings.branding = newGlobal.branding ? JSON.parse(newGlobal.branding) : {};
            } else {
                settings.branding = globalSettings.branding ? JSON.parse(globalSettings.branding) : {};
            }
        }

        settings.branding = withPublicSupportDefaults(settings.branding);
        res.success('SETTINGS_FETCHED', 'Settings fetched successfully', null, 200, settings);
    } catch (error) {
        console.error("Get Settings Error:", error);
        res.error(500, 'SETTINGS_FETCH_FAILED', 'Failed to fetch settings');
    }
};

exports.updateBranding = async (req, res) => {
    const { title, colors, logoUrl, tagline, organization, contactEmail, defaultLanguage, dateFormat, footerText, cesiumToken } = req.body;

    // Construct branding object
    const newBranding = {
        title,
        colors,
        logoUrl,
        tagline,
        organization,
        contactEmail,
        defaultLanguage,
        dateFormat,
        footerText,
        cesiumToken
    };

    try {
        // A platform administrator setting up one laboratory (the setup wizard) names it,
        // so that lab's logo is never written into the branding every lab shares.
        const actingLabId = req.user.role === 'SUPER_ADMIN' && !req.user.labId && typeof req.body.labId === 'string' && req.body.labId
            ? req.body.labId : null;
        if (actingLabId && !await prisma.lab.findUnique({ where: { id: actingLabId }, select: { id: true } })) {
            return res.error(404, 'LAB_NOT_FOUND', 'Laboratory not found');
        }
        const brandingLabId = actingLabId || req.user.labId;
        if (brandingLabId) {
            // Update Lab Specific Branding
            await prisma.lab.update({
                where: { id: brandingLabId },
                data: {
                    branding: JSON.stringify(newBranding)
                }
            });

            // Note: Staff personal preferences are preserved; default applies only when user preference is not set.

            res.success('BRANDING_UPDATED', 'Lab branding and default language updated');

        } else if (req.user.role === 'SUPER_ADMIN') {
            // Update Global Branding
            await prisma.systemSetting.upsert({
                where: { id: 'global' },
                create: {
                    id: 'global',
                    branding: JSON.stringify(newBranding)
                },
                update: {
                    branding: JSON.stringify(newBranding)
                }
            });

            // Keep default language in sync with languages table
            if (defaultLanguage) {
                const code = String(defaultLanguage);
                await prisma.language.updateMany({ data: { isDefault: false } });
                await prisma.language.updateMany({ where: { code }, data: { isDefault: true } });
            }
            res.success('BRANDING_UPDATED', 'Global branding updated');
        } else {
            res.error(403, 'AUTH_FORBIDDEN', 'Not authorized to update branding');
        }
    } catch (error) {
        console.error("Update Branding Error:", error);
        res.error(500, 'BRANDING_UPDATE_FAILED', 'Failed to update settings');
    }
};

exports.getAuditLogs = async (req, res) => {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip = (page - 1) * limit;
    const user = req.user;

    try {
        const where = {};
        if (user && user.role !== 'SUPER_ADMIN') {
            if (user.labId) {
                where.OR = [
                    { labId: user.labId },
                    { sampleId: { in: await prisma.sample.findMany({ where: { assignedLab: user.labId }, select: { id: true } }).then(samples => samples.map(s => s.id)) } }
                ];
            } else {
                // Non-lab staff see nothing or scoped by country (complex, skipping for now)
                where.performedBy = user.username;
            }
        }

        const [logs, total] = await Promise.all([
            prisma.auditLog.findMany({
                where,
                skip,
                take: limit,
                orderBy: { timestamp: 'desc' }
            }),
            prisma.auditLog.count({ where })
        ]);

        const mappedLogs = logs.map(log => ({
            ...log,
            user: log.performedBy || 'System',
            time: log.timestamp,
            details: log.details || (log.entity ? `${log.entity} ${log.entityId || ''}` : '-')
        }));

        res.success('LOGS_FETCHED', 'Audit logs fetched', null, 200, {
            data: mappedLogs,
            meta: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit)
            }
        });
    } catch (error) {
        console.error("Audit Logs Error:", error);
        res.error(500, 'LOGS_FETCH_FAILED', 'Failed to fetch logs');
    }
};

exports.getLanguages = async (req, res) => {
    try {
        const langs = await prisma.language.findMany();
        const parsed = langs.map(l => ({
            ...l,
            translations: typeof l.translations === 'string' ? JSON.parse(l.translations) : l.translations
        }));
        res.success('LANGUAGES_FETCHED', 'Languages fetched', null, 200, parsed);
    } catch (error) {
        res.error(500, 'LANGUAGES_FETCH_FAILED', 'Failed to fetch languages');
    }
};

exports.createLanguage = async (req, res) => {
    const { code, name } = req.body;
    if (!code || !name) return res.error(400, 'VALIDATION_ERROR', 'Code and Name required');

    if (req.user.role !== 'SUPER_ADMIN') {
        return res.error(403, 'ACTION_FORBIDDEN', 'Only Super Administrators can create global platform languages');
    }

    try {
        const existing = await prisma.language.findUnique({ where: { code } });
        if (existing) return res.error(400, 'DUPLICATE_ENTRY', 'Language code already exists');

        const newLang = await prisma.language.create({
            data: {
                code,
                name,
                isDefault: false,
                translations: JSON.stringify({})
            }
        });
        res.success('LANGUAGE_CREATED', 'Language created', null, 200, newLang);
    } catch (error) {
        res.error(500, 'LANGUAGE_CREATE_FAILED', 'Failed to create language');
    }
};

exports.deleteLanguage = async (req, res) => {
    const { code } = req.params;

    if (req.user.role !== 'SUPER_ADMIN') {
        return res.error(403, 'ACTION_FORBIDDEN', 'Only Super Administrators can delete platform languages');
    }

    const PROTECTED_LOCALES = ['en', 'es', 'es-419', 'fr', 'pt'];
    if (PROTECTED_LOCALES.includes(code.toLowerCase())) {
        return res.status(400).json({ error: 'CORE_LOCALE_PROTECTED', message: `Cannot delete core platform locale '${code}'` });
    }

    try {
        const lang = await prisma.language.findUnique({ where: { code } });
        if (!lang) return res.error(404, 'NOT_FOUND', 'Language not found');
        if (lang.isDefault) return res.error(400, 'ACTION_FORBIDDEN', 'Cannot delete default language');

        await prisma.language.delete({ where: { code } });
        res.success('LANGUAGE_DELETED', 'Deleted');
    } catch (error) {
        res.error(500, 'LANGUAGE_DELETE_FAILED', 'Failed to delete language');
    }
};

exports.setDefaultLanguage = async (req, res) => {
    const { code } = req.params;
    const user = req.user;

    try {
        const lang = await prisma.language.findUnique({ where: { code } });
        if (!lang) return res.status(404).json({ error: 'Language not found' });

        // Lab Manager Context: Update Lab Branding
        if (user && user.labId) {
            const lab = await prisma.lab.findFirst({
                where: { OR: [{ id: user.labId }, { code: user.labId }] }
            });
            if (!lab) return res.error(404, 'LAB_NOT_FOUND', 'Lab not found');

            let branding = {};
            try {
                branding = lab.branding ? JSON.parse(lab.branding) : {};
            } catch (e) {
                console.warn(`[setDefaultLanguage] Invalid branding JSON for lab ${user.labId}, resetting.`);
                branding = {};
            }

            branding.defaultLanguage = code;

            await prisma.lab.update({
                where: { id: lab.id },
                data: { branding: JSON.stringify(branding) }
            });

            // Note: Staff personal preferences are preserved; default applies only when user preference is not set.

            return res.success('LAB_DEFAULT_UPDATED', 'Lab default language updated', null, 200, { scope: 'LAB' });
        }

        // Global Context: Super Admin only
        if (user && user.role === 'SUPER_ADMIN') {
            await prisma.$transaction([
                prisma.language.updateMany({ data: { isDefault: false } }),
                prisma.language.update({ where: { code }, data: { isDefault: true } })
            ]);

            // Sync branding defaultLanguage
            try {
                const settings = await prisma.systemSetting.findUnique({ where: { id: 'global' } });
                const branding = settings?.branding ? JSON.parse(settings.branding) : {};
                branding.defaultLanguage = code;
                await prisma.systemSetting.upsert({
                    where: { id: 'global' },
                    create: { id: 'global', branding: JSON.stringify(branding) },
                    update: { branding: JSON.stringify(branding) }
                });
            } catch (e) {
                console.warn('[setDefaultLanguage] branding sync failed', e.message);
            }

            return res.success('GLOBAL_DEFAULT_UPDATED', 'Global default language updated', null, 200, { scope: 'GLOBAL' });
        }

        return res.error(403, 'AUTH_FORBIDDEN', 'Not authorized to change default language');

    } catch (error) {
        console.error("Set Default Language Error:", error);
        res.error(500, 'SET_DEFAULT_FAILED', 'Failed to set default language', { details: error.message });
    }
};

exports.updateLanguage = async (req, res) => {
    const { code } = req.params;
    const { translations, scope } = req.body;
    const user = req.user;

    try {
        const requestedScope = (scope || (user.role === 'SUPER_ADMIN' ? 'global' : 'lab')).toLowerCase();

        // Enforce global versus own-lab rights on the server
        if (requestedScope === 'global' && user.role !== 'SUPER_ADMIN') {
            return res.error(403, 'AUTH_FORBIDDEN', 'Only Super Administrators can publish global translations');
        }

        const isLabScope = requestedScope === 'lab';

        if (isLabScope) {
            if (!user.labId) {
                return res.error(400, 'VALIDATION_ERROR', 'User has no associated laboratory for lab-scoped translations');
            }
            const lab = await prisma.lab.findFirst({
                where: { OR: [{ id: user.labId }, { code: user.labId }] }
            });
            if (!lab) return res.error(404, 'LAB_NOT_FOUND', 'Laboratory not found');

            let branding = {};
            try {
                branding = lab.branding ? JSON.parse(lab.branding) : {};
            } catch (e) {
                branding = {};
            }
            if (!branding.translations) branding.translations = {};
            branding.translations[code] = {
                ...(branding.translations[code] || {}),
                ...(translations || {})
            };

            await prisma.lab.update({
                where: { id: lab.id },
                data: { branding: JSON.stringify(branding) }
            });

            translationService.invalidateCache();
            return res.success('TRANSLATIONS_UPDATED', 'Lab translations updated', null, 200, { scope: 'LAB' });
        }

        // Global scope (Super Admin)
        const lang = await prisma.language.findUnique({ where: { code } });
        if (!lang) return res.error(404, 'NOT_FOUND', 'Language not found');

        let existing = {};
        try {
            existing = lang.translations ? JSON.parse(lang.translations) : {};
        } catch (e) {
            existing = {};
        }

        const merged = { ...existing, ...(translations || {}) };

        await prisma.language.update({
            where: { code },
            data: { translations: JSON.stringify(merged) }
        });

        // Invalidate cache if needed
        translationService.invalidateCache();

        res.success('TRANSLATIONS_UPDATED', 'Global translations updated', null, 200, { scope: 'GLOBAL' });
    } catch (error) {
        console.error("Update Language Error:", error);
        res.error(500, 'TRANSLATION_UPDATE_FAILED', 'Failed to update translations');
    }
};

exports.getLanguageCatalog = async (req, res) => {
    const { code } = req.params;
    try {
        const target = req.query.labId || req.user?.labId;
        let labId = null;
        if (target) {
            const lab = await prisma.lab.findFirst({ where: { OR: [{ id: target }, { code: target }] } });
            if (!lab) return res.status(404).json({ error: 'Laboratory not found.' });
            const actorLab = req.user?.labId ? await prisma.lab.findFirst({
                where: { OR: [{ id: req.user.labId }, { code: req.user.labId }] }, select: { id: true }
            }) : null;
            if (!require('../utils/scopeGuard').canAccessEntity({ ...req.user, labId: actorLab?.id || req.user?.labId },
                { assignedLab: lab.id, country: lab.country })) {
                return res.status(403).json({ error: 'Forbidden' });
            }
            labId = lab.id;
        }
        const catalog = await translationService.getCatalog(code, labId);
        res.success('CATALOG_FETCHED', 'Catalog fetched', null, 200, catalog);
    } catch (error) {
        console.error('Get Catalog Error:', error);
        res.error(500, 'CATALOG_FETCH_FAILED', 'Failed to fetch translation catalog');
    }
};
