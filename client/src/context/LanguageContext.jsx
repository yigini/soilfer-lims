import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import enTranslations from '../translations/en.json';
import frTranslations from '../translations/fr.json';
import esTranslations from '../translations/es.json';
import es419Translations from '../translations/es-419.json';
import ptTranslations from '../translations/pt.json';
import { resolveLocale, matchSupportedLocale, getLocaleMetadata } from '../lib/localeResolver';
import { formatMessage, parseLaboratoryNumber } from '../utils/messageFormatter';

const LanguageContext = createContext();

// --- Helpers ---------------------------------------------------------------
const flattenObject = (obj, prefix = '', out = {}) => {
    Object.entries(obj || {}).forEach(([k, v]) => {
        const key = prefix ? `${prefix}.${k}` : k;
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            flattenObject(v, key, out);
        } else {
            out[key] = v;
        }
    });
    return out;
};

const buildLocale = (nested) => ({
    nested,
    flat: flattenObject(nested)
});

const DEFAULT_TRANSLATIONS = {
    en: buildLocale(enTranslations),
    fr: buildLocale(frTranslations),
    es: buildLocale(esTranslations),
    'es-419': buildLocale(es419Translations),
    pt: buildLocale(ptTranslations)
};

const DEFAULT_LANG_LIST = [
    { code: 'en', name: 'English' },
    { code: 'es', name: 'Español' },
    { code: 'es-419', name: 'Español (América Latina)' },
    { code: 'fr', name: 'Français' },
    { code: 'pt', name: 'Português' }
];

const getInitialLocale = () => {
    const sessionOverride = typeof window !== 'undefined' ? sessionStorage.getItem('soilfer_locale_override') : null;
    const storedLocale = typeof window !== 'undefined' ? localStorage.getItem('locale') : null;
    return resolveLocale({
        sessionOverride,
        userPreference: storedLocale,
        acceptLanguage: typeof navigator !== 'undefined' ? navigator.language : null,
        fallbackLocale: 'en'
    });
};

function mergeLocales(entries) {
    const incoming = Object.fromEntries(entries.map(([code, dictionary]) => [
        resolveLocale({ rawInput: code }), flattenObject(dictionary)
    ]));
    const english = DEFAULT_TRANSLATIONS.en.flat;
    const merged = { ...DEFAULT_TRANSLATIONS };
    for (const [code, dictionary] of Object.entries(incoming)) {
        const base = DEFAULT_TRANSLATIONS[code];
        const overrides = Object.fromEntries(Object.entries(dictionary).filter(([key, value]) => {
            const bundled = base.flat[key];
            const hasBundledTranslation = code !== 'en' && typeof bundled === 'string' && bundled !== english[key];
            if (!hasBundledTranslation) return true;
            if (typeof value !== 'string' || !value.trim()) return false;
            const storedEnglish = incoming.en?.[key];
            const englishValues = [english[key], storedEnglish];
            return !englishValues.some(text => typeof text === 'string' && text.trim() === value.trim());
        }));
        merged[code] = { ...base, flat: { ...base.flat, ...overrides } };
    }
    return merged;
}

// --- Provider -------------------------------------------------------------
export const LanguageProvider = ({ children }) => {
    const [locale, setLocale] = useState(getInitialLocale);
    const [translations, setTranslations] = useState(DEFAULT_TRANSLATIONS);
    const [languageStatus, setLanguageStatus] = useState('loading');
    const [availableLanguages, setAvailableLanguages] = useState(DEFAULT_LANG_LIST);

    // Sync html attributes and axios header on locale change
    useEffect(() => {
        if (typeof document !== 'undefined') {
            document.documentElement.lang = locale;
            document.documentElement.dir = 'ltr';
        }
        if (typeof axios !== 'undefined' && axios.defaults) {
            axios.defaults.headers.common['X-App-Locale'] = locale;
        }
    }, [locale]);

    useEffect(() => {
        fetchLanguages();
    }, []);

    const fetchLanguages = async () => {
        setLanguageStatus('loading');
        const initialToken = localStorage.getItem('token');
        try {
            // Public bootstrap for pre-auth screens
            const res = await axios.get('/api/public/i18n/bootstrap', { timeout: 60000 });
            const { languages = [], translations: payload = {}, brandingDefaultLanguage } = res.data || {};

            if (languages.length > 0) {
                setAvailableLanguages(languages);
                const hasSessionOverride = typeof window !== 'undefined' && sessionStorage.getItem('soilfer_locale_override');
                const hasStoredLocale = typeof window !== 'undefined' && localStorage.getItem('locale');
                if (!hasSessionOverride && !hasStoredLocale && brandingDefaultLanguage) {
                    // A late default must not change a supported browser language mid-entry.
                    setLocale(resolveLocale({
                        acceptLanguage: matchSupportedLocale(navigator.language),
                        globalDefault: brandingDefaultLanguage
                    }));
                }
            }

            setTranslations(mergeLocales(Object.entries(payload)));
            setLanguageStatus('ready');
        } catch (e) {
            // A public request must never start an anonymous admin request or
            // inherit a session established while the catalogue was loading.
            if (!initialToken || initialToken !== localStorage.getItem('token')) {
                setLanguageStatus('failed');
                return;
            }
            try {
                const adminRes = await axios.get('/api/admin/languages');
                const langList = adminRes.data?.data || adminRes.data || [];
                if (langList.length > 0) {
                    setAvailableLanguages(langList.map(l => ({ code: l.code, name: l.name, isDefault: l.isDefault })));
                }
                setTranslations(mergeLocales(langList.map(l => [l.code, l.translations])));
                setLanguageStatus('ready');
            } catch (inner) {
                setLanguageStatus('failed');
                if (inner.response?.status !== 401) {
                    console.warn('Could not load languages from backend, using defaults', inner.message);
                }
            }
        }
    };

    const changeLanguage = useCallback((lang, options = {}) => {
        const canonical = resolveLocale({ rawInput: lang });
        if (typeof window !== 'undefined') {
            sessionStorage.setItem('soilfer_locale_override', canonical);
            localStorage.setItem('locale', canonical);
        }
        setLocale(canonical);
    }, []);

    const t = useMemo(() => {
        return (key, paramsOrFallback = {}, maybeFallback = null) => {
            let fallback = null;
            let params = {};

            if (typeof paramsOrFallback === 'string') {
                fallback = paramsOrFallback;
                if (typeof maybeFallback === 'object' && maybeFallback !== null) {
                    params = maybeFallback;
                }
            } else if (typeof paramsOrFallback === 'object' && paramsOrFallback !== null) {
                params = paramsOrFallback;
                if (typeof maybeFallback === 'string') {
                    fallback = maybeFallback;
                }
            }

            const current = resolveLocale({ rawInput: locale });
            const localePack = translations[current];
            const fallbackEsPack = current === 'es-419' ? translations['es'] : null;
            const fallbackEnPack = translations['en'];

            let foundVal = localePack?.flat?.[key];
            if ((foundVal === undefined || foundVal === null) && fallbackEsPack) {
                foundVal = fallbackEsPack?.flat?.[key];
            }
            if (foundVal === undefined || foundVal === null) {
                foundVal = fallbackEnPack?.flat?.[key];
            }

            if (foundVal !== undefined && foundVal !== null) {
                return formatMessage(foundVal, params, current);
            }

            if (fallback) {
                return formatMessage(fallback, params, current);
            }

            return key;
        };
    }, [locale, translations]);

    const localeMeta = useMemo(() => getLocaleMetadata(locale), [locale]);

    return (
        <LanguageContext.Provider value={{
            locale,
            t,
            changeLanguage,
            reloadLanguages: fetchLanguages,
            languageStatus,
            availableLanguages,
            parseNumber: parseLaboratoryNumber,
            localeMeta
        }}>
            {children}
        </LanguageContext.Provider>
    );
};

export const useLanguage = () => useContext(LanguageContext);
