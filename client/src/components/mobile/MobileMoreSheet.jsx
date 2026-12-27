import React from 'react';
import { Link } from 'react-router-dom';
import {
    X,
    User,
    LogOut,
    Cloud,
    FileSpreadsheet,
    FileText,
    Settings,
    Package,
    Monitor,
    Activity,
    Beaker,
    ClipboardList,
    ShieldAlert,
    Table,
    Info,
    HelpCircle,
    ChevronRight,
    FileEdit
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useLabMode } from '../../context/LabModeContext';
import { buildNavItems } from '../../navigationConfig';
import { useLanguage } from '../../context/LanguageContext';
import { useSync } from '../../context/SyncContext';
import { LanguageSwitcher } from '../LanguageSwitcher';
import { ThemeToggle } from '../ThemeToggle';
import clsx from 'clsx';
import useLabNames from '../../hooks/useLabNames';

export const MobileMoreSheet = ({ isOpen, onClose }) => {
    const labName = useLabNames();
    const { user, logout, hasPermission } = useAuth();
    const { t } = useLanguage();
    const { openSyncCentre, pendingCount, conflictCount, isOnline } = useSync();
    const { simple } = useLabMode() || {};

    if (!isOpen) return null;

    // Dashboard and Samples are always in the bottom bar. The rest of the
    // laboratory menu follows the desktop's role and version rules.
    const items = buildNavItems(user, t, {
        Package, ClipboardList, Beaker, ShieldAlert, FileText, Activity, Monitor,
        FileSpreadsheet, Table, User, Settings, Info
    }, { simple }).filter(item => item.path !== '/' && item.path !== '/samples');
    const canEditHelp = items.some(item => item.path === '/admin') && hasPermission('HELP_EDIT_LAB');

    const handleLogout = () => {
        onClose();
        logout();
    };

    const handleOpenSync = () => {
        onClose();
        openSyncCentre();
    };

    return (
        <div className="fixed inset-0 z-50 flex md:hidden">
            {/* Backdrop */}
            <div
                className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity animate-fadeIn"
                onClick={onClose}
            />

            {/* Slide-over Sheet */}
            <div className="relative ml-auto w-full max-w-sm h-full bg-sf-surface border-l border-sf-divider flex flex-col shadow-2xl overflow-hidden z-10 animate-slideLeft">
                {/* Header: User Profile Card */}
                <div className="p-4 border-b border-sf-divider bg-sf-canvas">
                    <div className="flex items-center justify-between mb-3">
                        <span className="text-xs font-bold uppercase tracking-wider text-sf-muted">
                            Laboratory Navigation
                        </span>
                        <button
                            onClick={onClose}
                            className="p-1.5 rounded-lg text-sf-muted hover:text-sf-text hover:bg-sf-hover"
                            aria-label="Close menu"
                        >
                            <X size={20} />
                        </button>
                    </div>

                    <div className="flex items-center gap-3 p-3 rounded-xl bg-sf-surface border border-sf-divider">
                        <div className="w-10 h-10 rounded-full bg-sf-primary/10 text-sf-primary flex items-center justify-center font-bold text-sm">
                            {user?.name?.[0]?.toUpperCase() || user?.username?.[0]?.toUpperCase() || 'U'}
                        </div>
                        <div className="flex-1 min-w-0">
                            <div className="font-bold text-sm text-sf-text truncate">
                                {user?.name || user?.username}
                            </div>
                            <div className="text-xs text-sf-muted truncate">
                                {user?.role} {user?.labId ? `• ${labName(user.labId)}` : ''}
                            </div>
                        </div>
                    </div>
                </div>

                {/* Quick Sync Centre Action Card */}
                <div className="p-4 border-b border-sf-divider bg-sf-inset">
                    <button
                        onClick={handleOpenSync}
                        className="w-full flex items-center justify-between p-3 rounded-xl border border-sf-divider bg-sf-surface hover:bg-sf-hover transition-colors text-left"
                    >
                        <div className="flex items-center gap-2.5">
                            <div className={clsx(
                                "p-2 rounded-lg",
                                conflictCount > 0 ? "bg-amber-500/15 text-amber-600" : "bg-sf-primary/10 text-sf-primary"
                            )}>
                                <Cloud size={18} />
                            </div>
                            <div>
                                <div className="text-xs font-bold text-sf-text">Offline & Sync Centre</div>
                                <div className="text-[11px] text-sf-muted">
                                    {conflictCount > 0
                                        ? `${conflictCount} conflict needing review`
                                        : pendingCount > 0
                                            ? `${pendingCount} items waiting to sync`
                                            : isOnline ? 'All work synchronized' : 'Offline Mode active'}
                                </div>
                            </div>
                        </div>
                        <ChevronRight size={16} className="text-sf-muted" />
                    </button>
                </div>

                {/* Permitted Links Scrollable Area */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    <nav className="space-y-1">
                        {items.map(({ path, icon: Icon, label }) => (
                            <Link
                                key={path}
                                to={path}
                                onClick={onClose}
                                data-testid={`mobile-link-${path.split('?')[0].slice(1)}`}
                                className="flex items-center gap-3 min-h-11 px-3 py-2.5 rounded-lg text-sm text-sf-text hover:bg-sf-hover font-medium"
                            >
                                <Icon size={18} className="shrink-0 text-sf-muted" aria-hidden="true" />
                                <span>{label}</span>
                            </Link>
                        ))}
                        {canEditHelp && (
                            <Link
                                to="/admin/help"
                                onClick={onClose}
                                className="flex items-center gap-3 min-h-11 px-3 py-2.5 rounded-lg text-sm text-sf-text hover:bg-sf-hover font-medium"
                            >
                                <FileEdit size={18} className="shrink-0 text-sf-muted" aria-hidden="true" />
                                <span>{t('help.openArticleEditor', 'Open Article & Revision Editor')}</span>
                            </Link>
                        )}
                    </nav>

                    {/* Section: Info & Tech Stack */}
                    <div className="space-y-1">
                        <div className="px-2 text-[10px] font-black uppercase tracking-wider text-sf-muted">
                            {t('help.help', 'Help & Guidance')}
                        </div>
                        <Link
                            to="/help"
                            onClick={onClose}
                            className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-sf-text hover:bg-sf-hover font-medium"
                        >
                            <HelpCircle size={18} className="text-sf-primary" />
                            <span>{t('help.centre', 'Help Centre')}</span>
                        </Link>
                        <Link
                            to="/help/faq"
                            onClick={onClose}
                            className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-sf-text hover:bg-sf-hover font-medium"
                        >
                            <HelpCircle size={18} className="text-sf-muted" />
                            <span>{t('help.faq', 'Common Questions (FAQs)')}</span>
                        </Link>
                    </div>
                </div>

                {/* Footer Controls: Language, Theme, Profile & Logout */}
                <div className="p-4 border-t border-sf-divider bg-sf-canvas space-y-3">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <LanguageSwitcher />
                            <ThemeToggle />
                        </div>
                        <Link
                            to="/profile"
                            onClick={onClose}
                            className="text-xs font-bold text-sf-primary hover:underline"
                        >
                            {t('nav.profile', 'My Profile')}
                        </Link>
                    </div>

                    <button
                        onClick={handleLogout}
                        className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 font-bold text-xs hover:bg-rose-500/20 transition-colors"
                    >
                        <LogOut size={16} />
                        <span>{t('nav.logout', 'Sign Out')}</span>
                    </button>
                </div>
            </div>
        </div>
    );
};
