import React, { useState, useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useLanguage } from '../context/LanguageContext';
import { useDialog } from '../context/DialogContext';
import { User, Lock, Bell, Mail, Shield, MapPin, Building2, Calendar, Sun } from 'lucide-react';
import axios from 'axios';
import { minimumPasswordLength } from '../lib/passwordPolicy';
import MessagingCenter from '../components/messaging/MessagingCenter';
import { ThemeGallery } from '../components/appearance/ThemeGallery';
import useLabNames from '../hooks/useLabNames';

const Profile = () => {
    const labName = useLabNames();
    const { user, logout, updateUserPreferences } = useAuth();
    const minPasswordLength = minimumPasswordLength(user);
    const { savedAppearance, setSavedAppearance } = useTheme();
    const { locale, changeLanguage, availableLanguages, t } = useLanguage();
    const { showDialog } = useDialog();
    const [searchParams] = useSearchParams();

    // Initialize tab from URL or default to 'overview'
    const initialTab = searchParams.get('tab') || 'overview';
    const [activeTab, setActiveTab] = useState(initialTab);

    // Appearance & Language State
    const [selectedPref, setSelectedPref] = useState(user?.themePreference || savedAppearance || 'light');
    const [selectedLang, setSelectedLang] = useState(user?.language || locale || 'en');
    const [savingPref, setSavingPref] = useState(false);
    const [appearanceStatus, setAppearanceStatus] = useState({ type: null, text: '' });
    const [savingLang, setSavingLang] = useState(false);
    const [languageStatus, setLanguageStatus] = useState({ type: null, text: '' });

    useEffect(() => {
        if (user?.language) {
            setSelectedLang(user.language);
        } else if (locale) {
            setSelectedLang(locale);
        }
    }, [user?.language, locale]);

    useEffect(() => {
        if (user?.themePreference) {
            setSelectedPref(user.themePreference);
        } else if (savedAppearance) {
            setSelectedPref(savedAppearance);
        }
    }, [user?.themePreference, savedAppearance]);

    const handleSaveAppearance = async () => {
        setSavingPref(true);
        setAppearanceStatus({ type: null, text: '' });
        try {
            const res = await axios.patch('/api/auth/preferences', {
                themePreference: selectedPref,
                language: selectedLang
            });
            const newPref = res.data?.data?.themePreference || selectedPref;
            const newLang = res.data?.data?.language || selectedLang;
            if (updateUserPreferences) {
                updateUserPreferences({ themePreference: newPref, language: newLang });
            }
            setSavedAppearance(newPref);
            if (changeLanguage) {
                changeLanguage(newLang);
            }
            setAppearanceStatus({
                type: 'success',
                text: t('appearance.savedSuccess', 'Preferences saved to your profile.')
            });
        } catch (err) {
            console.error('Failed to save preferences:', err);
            setAppearanceStatus({
                type: 'error',
                text: t('appearance.savedError', 'Could not save. Your preferences are unchanged.')
            });
        } finally {
            setSavingPref(false);
        }
    };

    const handleSaveLanguage = async () => {
        try {
            setSavingLang(true);
            setLanguageStatus({ type: null, text: '' });
            const res = await axios.patch('/api/auth/preferences', {
                language: selectedLang
            });
            const newLang = res.data?.data?.language || selectedLang;
            if (updateUserPreferences) {
                updateUserPreferences({ language: newLang });
            }
            if (changeLanguage) {
                changeLanguage(newLang);
            }
            setLanguageStatus({
                type: 'success',
                text: t('appearance.languageSavedSuccess', 'Language preference saved.')
            });
        } catch (err) {
            console.error('Failed to save language preference:', err);
            setLanguageStatus({
                type: 'error',
                text: t('appearance.languageSavedError', 'Could not save language preference.')
            });
        } finally {
            setSavingLang(false);
        }
    };

    useEffect(() => {
        const tab = searchParams.get('tab');
        if (tab) {
            setActiveTab(tab);
        }
    }, [searchParams]);

    // Password Change State
    const [passData, setPassData] = useState({ current: '', new: '', confirm: '' });
    const [loading, setLoading] = useState(false);

    const handlePasswordChange = async (e) => {
        e.preventDefault();
        if ([...passData.new].length < minPasswordLength) {
            showDialog({ title: t('common.error'), message: t('accountProfile.passwordTooShort', { count: minPasswordLength }), type: 'error' });
            return;
        }
        if (passData.new !== passData.confirm) {
            showDialog({ title: t('common.error'), message: t('accountProfile.passwordMismatch'), type: 'error' });
            return;
        }

        setLoading(true);
        try {
            await axios.post('/api/auth/change-password', {
                currentPassword: passData.current,
                newPassword: passData.new
            });
            showDialog({
                title: t('common.success'),
                message: t('accountProfile.passwordChanged'),
                type: 'success',
                confirmText: t('login.signin'),
                onConfirm: logout
            });
        } catch (err) {
            showDialog({
                title: t('common.error'),
                message: err.response?.data?.message || err.response?.data?.error || t('accountProfile.passwordFailed'),
                type: 'error'
            });
        } finally {
            setLoading(false);
        }
    };

    if (!user) return null;

    return (
        <div className="max-w-6xl mx-auto space-y-6">
            {/* Header Card */}
            <div className="card-base p-8 rounded-2xl shadow-sm border dark:border-gray-700 flex flex-col md:flex-row items-center gap-6">
                <div className="w-24 h-24 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-4xl font-bold text-white shadow-lg">
                    {user.name?.charAt(0) || 'U'}
                </div>
                <div className="flex-1 text-center md:text-left space-y-2">
                    <p className="text-sm font-medium text-sf-muted">{t('header.profile')}</p>
                    <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">{user.name}</h1>
                    <div className="flex flex-wrap items-center justify-center md:justify-start gap-3 text-sm text-gray-500 dark:text-gray-400">
                        <span className="flex items-center gap-1 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 px-3 py-1 rounded-full font-medium">
                            <Shield size={14} /> {user.role && t('roles.' + user.role, user.role)}
                        </span>
                        {user.labId && (
                            <span className="flex items-center gap-1">
                                <Building2 size={14} /> {labName(user.labId)}
                            </span>
                        )}
                        <span className="flex items-center gap-1">
                            <Mail size={14} /> {user.email || user.username}
                        </span>
                    </div>
                </div>
            </div>

            {/* Navigation Tabs */}
            <div className="flex border-b border-gray-200 dark:border-gray-700">
                <button
                    onClick={() => setActiveTab('overview')}
                    className={`flex items-center gap-2 px-6 py-4 border-b-2 transition-colors ${activeTab === 'overview'
                        ? 'border-blue-600 text-blue-600 font-medium'
                        : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300'
                        }`}
                >
                    <User size={18} /> {t('accountProfile.overview')}
                </button>
                <button
                    onClick={() => setActiveTab('security')}
                    className={`flex items-center gap-2 px-6 py-4 border-b-2 transition-colors ${activeTab === 'security'
                        ? 'border-blue-600 text-blue-600 font-medium'
                        : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300'
                        }`}
                >
                    <Lock size={18} /> {t('accountProfile.security')}
                </button>
                <button
                    onClick={() => setActiveTab('messaging')}
                    className={`flex items-center gap-2 px-6 py-4 border-b-2 transition-colors ${activeTab === 'messaging'
                        ? 'border-sf-primary text-sf-primary font-medium'
                        : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                >
                    <Mail size={18} /> {t('accountProfile.messaging')}
                </button>
                <button
                    onClick={() => setActiveTab('appearance')}
                    className={`flex items-center gap-2 px-6 py-4 border-b-2 transition-colors ${activeTab === 'appearance'
                        ? 'border-sf-primary text-sf-primary font-medium'
                        : 'border-transparent text-sf-muted hover:text-sf-text'
                        }`}
                >
                    <Sun size={18} /> {t('appearance.title', 'Appearance & Language')}
                </button>
            </div>

            {/* Content Area */}
            {activeTab === 'messaging' ? (
                <div className="animate-in fade-in slide-in-from-bottom-2 duration-300">
                    <MessagingCenter initialMessageId={searchParams.get('id')} />
                </div>
            ) : (
                <div className="card-base p-8 rounded-2xl shadow-sm border dark:border-gray-700 min-h-[400px]">

                    {/* OVERVIEW TAB */}
                    {activeTab === 'overview' && (
                        <div className="space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                <div className="space-y-4">
                                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white border-b pb-2">{t('accountProfile.accountDetails')}</h3>
                                    <div className="space-y-3">
                                        <div className="flex justify-between">
                                            <span className="text-gray-500">{t('accountProfile.username')}</span>
                                            <span className="font-medium text-gray-900 dark:text-gray-200">{user.username}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-gray-500">{t('accountProfile.fullName')}</span>
                                            <span className="font-medium text-gray-900 dark:text-gray-200">{user.name}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-gray-500">{t('accountProfile.email')}</span>
                                            <span className="font-medium text-gray-900 dark:text-gray-200">{user.email}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-gray-500">{t('accountProfile.memberSince')}</span>
                                            <span className="font-medium text-gray-900 dark:text-gray-200 flex items-center gap-1">
                                                <Calendar size={14} /> {new Date(user.createdAt || Date.now()).toLocaleDateString(locale)}
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                <div className="space-y-4">
                                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white border-b pb-2">{t('accountProfile.accessScope')}</h3>
                                    <div className="space-y-3">
                                        <div>
                                            <span className="text-gray-500 block mb-1">{t('accountProfile.assignedLab')}</span>
                                            <div className="flex items-center gap-2 p-3 bg-gray-50 dark:bg-gray-800 rounded-lg border border-gray-100 dark:border-gray-700">
                                                <Building2 className="text-gray-400" size={18} />
                                                <span className="font-medium">{labName(user.labId) || t('accountProfile.globalAccess')}</span>
                                            </div>
                                        </div>
                                        <div>
                                            <span className="text-gray-500 block mb-1">{t('accountProfile.countryAccess')}</span>
                                            <div className="flex flex-wrap gap-2">
                                                {user.countries && user.countries.length > 0 ? (
                                                    user.countries.map(c => (
                                                        <span key={c} className="px-3 py-1 bg-gray-100 dark:bg-gray-700 rounded-md text-sm font-medium">
                                                            {c}
                                                        </span>
                                                    ))
                                                ) : (
                                                    <span className="text-gray-400 italic">{t('accountProfile.noCountryRestrictions')}</span>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* SECURITY TAB */}
                    {activeTab === 'security' && (
                        <div className="max-w-md animate-in fade-in slide-in-from-bottom-2 duration-300">
                            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-6">{t('accountProfile.changePassword')}</h3>
                            <form onSubmit={handlePasswordChange} className="space-y-5">
                                <div className="space-y-2">
                                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">{t('accountProfile.currentPassword')}</label>
                                    <input
                                        type="password"
                                        value={passData.current}
                                        onChange={e => setPassData({ ...passData, current: e.target.value })}
                                        className="input-base w-full p-3 rounded-lg border dark:border-gray-600 focus:ring-2 focus:ring-blue-500"
                                        required
                                    />
                                </div>
                                <div className="space-y-2">
                                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">{t('accountProfile.newPassword')}</label>
                                    <input
                                        type="password"
                                        value={passData.new}
                                        onChange={e => setPassData({ ...passData, new: e.target.value })}
                                        className="input-base w-full p-3 rounded-lg border dark:border-gray-600 focus:ring-2 focus:ring-blue-500"
                                        placeholder={t('accountProfile.minPassword', { count: minPasswordLength })}
                                        required
                                    />
                                </div>
                                <div className="space-y-2">
                                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">{t('accountProfile.confirmPassword')}</label>
                                    <input
                                        type="password"
                                        value={passData.confirm}
                                        onChange={e => setPassData({ ...passData, confirm: e.target.value })}
                                        className="input-base w-full p-3 rounded-lg border dark:border-gray-600 focus:ring-2 focus:ring-blue-500"
                                        required
                                    />
                                </div>
                                <div className="pt-2">
                                    <button
                                        type="submit"
                                        disabled={loading}
                                        className={`px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium transition-all shadow-sm
                                            ${loading ? 'opacity-70 cursor-not-allowed' : ''}
                                        `}
                                    >
                                        {loading ? t('accountProfile.updating') : t('accountProfile.updatePassword')}
                                    </button>
                                </div>
                            </form>
                        </div>
                    )}

                    {/* APPEARANCE TAB */}
                    {activeTab === 'appearance' && (
                        <div className="space-y-8 max-w-4xl animate-in fade-in slide-in-from-bottom-2 duration-300">
                            <div>
                                <h3 className="text-xl font-bold text-sf-text mb-1">
                                    {t('appearance.profileHeading', 'Account appearance preference')}
                                </h3>
                                <p className="text-sm text-sf-muted">
                                    {t('appearance.profileDescription', 'Choose your personal theme and mode preference across all devices. Your saved choice overrides laboratory defaults.')}
                                </p>
                            </div>

                            {/* Sitewide Theme Gallery for Personal Preference */}
                            <ThemeGallery targetScope="personal" />

                            {/* Preferred Language Section */}
                            <div className="pt-6 border-t border-sf-divider space-y-4">
                                <div>
                                    <h4 className="text-base font-bold text-sf-text mb-1">
                                        {t('appearance.languageHeading', 'Preferred Language')}
                                    </h4>
                                    <p className="text-sm text-sf-muted">
                                        {t('appearance.languageDescription', 'Choose the language used across your session and default communications.')}
                                    </p>
                                </div>

                                {languageStatus.text && (
                                    <div
                                        role="status"
                                        className={`p-3.5 rounded-xl text-sm font-medium border ${
                                            languageStatus.type === 'success'
                                                ? 'bg-sf-success-bg text-sf-success border-sf-success/30'
                                                : 'bg-sf-danger-bg text-sf-danger border-sf-danger/30'
                                        }`}
                                    >
                                        {languageStatus.text}
                                    </div>
                                )}

                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                                    {(availableLanguages || [
                                        { code: 'en', name: 'English' },
                                        { code: 'es', name: 'Español' },
                                        { code: 'es-419', name: 'Español (América Latina)' },
                                        { code: 'fr', name: 'Français' },
                                        { code: 'pt', name: 'Português' }
                                    ]).map(l => (
                                        <label
                                            key={l.code}
                                            className={`flex items-center justify-between p-3 rounded-xl border-2 cursor-pointer transition-all ${
                                                selectedLang === l.code
                                                    ? 'border-sf-primary bg-sf-selected/40 shadow-sm'
                                                    : 'border-sf-divider bg-sf-surface hover:border-sf-control'
                                            }`}
                                        >
                                            <div className="flex items-center gap-2.5">
                                                <input
                                                    type="radio"
                                                    name="language-preference"
                                                    value={l.code}
                                                    checked={selectedLang === l.code}
                                                    onChange={() => {
                                                        setSelectedLang(l.code);
                                                        setLanguageStatus({ type: null, text: '' });
                                                    }}
                                                    className="accent-sf-primary w-4 h-4"
                                                />
                                                <span className="font-semibold text-sf-text text-sm">{l.name}</span>
                                            </div>
                                            <span className="font-mono text-xs text-sf-muted uppercase bg-sf-raised px-1.5 py-0.5 rounded">
                                                {l.code}
                                            </span>
                                        </label>
                                    ))}
                                </div>

                                <div className="pt-2 flex items-center gap-4">
                                    <button
                                        type="button"
                                        onClick={handleSaveLanguage}
                                        disabled={savingLang}
                                        className="btn-primary flex items-center gap-2"
                                    >
                                        {savingLang ? (
                                            t('appearance.saving', 'Saving language...')
                                        ) : (
                                            t('appearance.saveLanguageButton', 'Save language preference')
                                        )}
                                    </button>
                                    {selectedLang !== (user?.language || locale) && (
                                        <span className="text-xs text-sf-muted">
                                            {t('accountProfile.unsavedLanguage')}
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default Profile;
