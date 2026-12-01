
import React, { useState } from 'react';
import axios from 'axios';
import { minimumPasswordLength } from '../lib/passwordPolicy';
import { useAuth } from '../context/AuthContext';
import { Lock, CheckCircle, AlertCircle } from 'lucide-react';
import { useDialog } from '../context/DialogContext';
import { useLanguage } from '../context/LanguageContext';

const ForcePasswordChangeModal = () => {
    const { user, logout } = useAuth();
    const { t } = useLanguage();
    const minPasswordLength = minimumPasswordLength(user);
    const { showDialog } = useDialog();

    // Safety check - if no user or no flag, don't render (though parent should handle strict conditional)
    if (!user || !user.mustChangePassword) return null;

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');

        if ([...newPassword].length < minPasswordLength) {
            setError(t('passwordChange.tooShort', { count: minPasswordLength }, 'Your new password needs at least {count} characters.'));
            return;
        }

        if (newPassword !== confirmPassword) {
            setError(t('passwordChange.mismatch', 'The two new passwords are not the same.'));
            return;
        }

        setLoading(true);
        try {
            await axios.post('/api/auth/change-password', {
                currentPassword,
                newPassword
            });

            showDialog({
                title: t('passwordChange.doneTitle', 'Password Changed'),
                message: t('passwordChange.doneBody', 'Your new password is saved. Please sign in again with it.'),
                type: 'success',
                confirmText: t('passwordChange.signInAgain', 'Log In Again'),
                onConfirm: () => {
                    logout(); // Force re-login with clean state
                }
            });

        } catch (err) {
            setError(err.response?.data?.message || err.response?.data?.error || t('passwordChange.failed', 'Your password was not changed. Please check and try again.'));
            setLoading(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-md flex items-center justify-center z-[9999] p-4 animate-in fade-in duration-300">
            <div className="bg-sf-surface rounded-3xl shadow-2xl w-full max-w-md overflow-hidden transform animate-in zoom-in-95 duration-300 border border-sf-divider">

                {/* Header */}
                <div className="bg-gradient-to-br from-emerald-800 to-green-950 p-8 text-center relative overflow-hidden">
                    <div className="absolute top-0 right-0 -mr-8 -mt-8 w-32 h-32 bg-white/5 rounded-full blur-2xl"></div>
                    <div className="w-20 h-20 bg-white/10 rounded-full flex items-center justify-center mx-auto mb-4 backdrop-blur-md border border-white/20 shadow-xl">
                        <Lock className="text-white" size={40} />
                    </div>
                    <h2 className="text-3xl font-black text-white mb-2 leading-tight">{t('passwordChange.title', 'Security Update Required')}</h2>
                    <p className="text-emerald-100/80 text-sm font-medium">
                        {t('passwordChange.why', 'The password you just signed in with was only for getting started. Choose your own password to continue. Only you should know it.')}
                    </p>
                </div>

                <div className="p-8">
                    {error && (
                        <div className="mb-6 p-4 bg-rose-500/10 border-l-4 border-rose-500 rounded-r-xl flex items-start gap-3 shadow-sm">
                            <AlertCircle className="text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" size={18} />
                            <p className="text-sm text-rose-700 dark:text-rose-300 font-bold">{error}</p>
                        </div>
                    )}

                    <form onSubmit={handleSubmit} className="space-y-6">
                        <div className="space-y-2">
                            <label className="text-xs font-black uppercase tracking-wider text-sf-muted ml-1">{t('passwordChange.current', 'Current Temporary Password')}</label>
                            <input
                                type="password"
                                value={currentPassword}
                                onChange={e => setCurrentPassword(e.target.value)}
                                className="w-full p-4 bg-sf-canvas border-2 border-sf-divider focus:border-sf-primary focus:ring-4 focus:ring-sf-primary/10 rounded-2xl outline-none transition-all font-semibold text-sf-text placeholder:text-sf-muted"
                                placeholder={t('passwordChange.currentHint', 'Enter temp password')}
                                required
                            />
                        </div>

                        <div className="space-y-2">
                            <label className="text-xs font-black uppercase tracking-wider text-sf-muted ml-1">{t('passwordChange.new', 'New Private Password')}</label>
                            <input
                                type="password"
                                value={newPassword}
                                onChange={e => setNewPassword(e.target.value)}
                                className="w-full p-4 bg-sf-canvas border-2 border-sf-divider focus:border-sf-primary focus:ring-4 focus:ring-sf-primary/10 rounded-2xl outline-none transition-all font-semibold text-sf-text placeholder:text-sf-muted"
                                placeholder={t('passwordChange.newHint', { count: minPasswordLength }, 'Min. {count} characters')}
                                required
                            />
                        </div>

                        <div className="space-y-2">
                            <label className="text-xs font-black uppercase tracking-wider text-sf-muted ml-1">{t('passwordChange.confirm', 'Confirm New Password')}</label>
                            <input
                                type="password"
                                value={confirmPassword}
                                onChange={e => setConfirmPassword(e.target.value)}
                                className="w-full p-4 bg-sf-canvas border-2 border-sf-divider focus:border-sf-primary focus:ring-4 focus:ring-sf-primary/10 rounded-2xl outline-none transition-all font-semibold text-sf-text placeholder:text-sf-muted"
                                placeholder={t('passwordChange.confirmHint', 'Repeat new password')}
                                required
                            />
                        </div>

                        <button
                            type="submit"
                            disabled={loading}
                            className={`w-full py-4 px-4 bg-sf-primary hover:bg-sf-primary-hover text-sf-on-primary rounded-2xl font-black text-lg shadow-xl shadow-sf-primary/20 transition-all transform hover:-translate-y-0.5 active:translate-y-0
                                ${loading ? 'opacity-75 cursor-not-allowed' : ''}
                            `}
                        >
                            {loading ? t('passwordChange.saving', 'Securing Account...') : t('passwordChange.save', 'Update & Access System')}
                        </button>
                    </form>

                    <button
                        onClick={logout}
                        className="w-full mt-6 py-2 text-sm font-bold text-sf-muted hover:text-sf-text transition-colors"
                    >
                        {t('passwordChange.signOut', 'Cancel & Sign Out')}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ForcePasswordChangeModal;
