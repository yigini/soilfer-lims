import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Link, Navigate } from 'react-router-dom';
import { ClipboardCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useLabReadiness, resultSentence } from './useLabReadiness';
import { setupLaterChosen, NO_LAB } from './setupLater';

// Shown on a manager's dashboard until their lab has nothing left to set up.
// While something still blocks a first real sample, the manager is taken
// straight to the wizard, unless they chose "I'll do this later" this session
// or the lab is already open (it pressed "Open the lab" or holds a sample).
export default function SetupProgressCard() {
    const { user, hasPermission } = useAuth();
    const { t } = useLanguage();
    const canSee = ['LAB_MANAGER', 'SUPER_ADMIN'].includes(user?.role) && Boolean(user?.labId) && hasPermission('MANAGE_BRANDING');
    const { data } = useLabReadiness(canSee ? user.labId : null);
    // A platform administrator on a new network has no laboratory at all yet.
    // Setup is where the first one is made, so they are taken there once per session.
    const platformAdmin = user?.role === 'SUPER_ADMIN' && !user?.labId;
    const [labCount, setLabCount] = useState(null);
    useEffect(() => {
        if (!platformAdmin) return undefined;
        let current = true;
        axios.get('/api/labs').then(res => { if (current && Array.isArray(res.data)) setLabCount(res.data.length); }).catch(() => {});
        return () => { current = false; };
    }, [platformAdmin]);
    if (platformAdmin && labCount === 0 && !setupLaterChosen(NO_LAB)) return <Navigate to="/setup/wizard" replace />;
    if (!canSee || !data || data.result === 'READY') return null;
    const almost = data.result === 'ALMOST';
    if (almost && !data.opened && !setupLaterChosen(user.labId)) return <Navigate to="/setup/wizard" replace />;
    return (
        <section aria-labelledby="setup-progress-title"
            className={`border rounded-lg p-4 flex flex-col sm:flex-row sm:items-center gap-3 ${almost ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-emerald-300 bg-emerald-50 text-emerald-900'}`}>
            <ClipboardCheck size={24} className="shrink-0" aria-hidden="true" />
            <div className="flex-1 min-w-0">
                <h2 id="setup-progress-title" className="font-semibold">
                    {almost ? t('setupReadiness.card.titleAlmost', 'Finish setting up your lab') : t('setupReadiness.card.titleLater', 'A few things to finish later')}
                </h2>
                <p className="text-sm">{resultSentence(t, data)}</p>
            </div>
            <Link to="/setup/wizard" className="shrink-0 inline-flex justify-center rounded-md bg-white/80 border border-current px-3 py-1.5 text-sm font-semibold hover:bg-white">
                {t('setupReadiness.card.open', 'Continue setup')}
            </Link>
        </section>
    );
}
