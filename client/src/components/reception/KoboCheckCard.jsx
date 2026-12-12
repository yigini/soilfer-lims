import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle, ChevronRight } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

// A visible way into Check Kobo records from Reception, with the number of Kobo records still to check.
// Flagged bags cannot be received, so this step comes before reception.
export default function KoboCheckCard({ projectCode = null, className = '' }) {
    const { t } = useLanguage();
    // One short request: the number of Kobo records to check in each project.
    const [{ projects, loaded }, setSummary] = useState({ projects: [], loaded: false });
    useEffect(() => {
        let cancelled = false;
        axios.get('/api/kobo/field-check/summary')
            .then(({ data }) => { if (!cancelled) setSummary({ projects: Array.isArray(data?.projects) ? data.projects : [], loaded: true }); })
            .catch(() => { if (!cancelled) setSummary({ projects: [], loaded: true }); });
        return () => { cancelled = true; };
    }, []);
    const list = projectCode ? projects.filter(p => p.projectCode === projectCode) : projects;
    if (loaded && list.length === 0) return null;
    const count = list.reduce((sum, p) => sum + (p.needsChecking || 0), 0);
    const target = list.length === 1 ? `/reception/field-check?project=${encodeURIComponent(list[0].projectCode)}` : '/reception/field-check';
    const pending = count > 0;
    return (
        <Link to={target} data-testid="kobo-check-card"
            className={`flex items-center gap-4 p-4 md:p-5 rounded-2xl border-2 shadow-sm transition-all hover:shadow-md text-left ${pending
                ? 'border-[var(--sf-danger)] bg-[var(--sf-danger-bg)]'
                : 'border-sf-divider bg-sf-surface'} ${className}`}>
            <div className={`shrink-0 p-3 rounded-xl ${pending ? 'bg-[var(--sf-danger)] text-white' : 'bg-[var(--sf-success-bg)] text-[var(--sf-success)]'}`}>
                {pending ? <AlertTriangle size={24} aria-hidden="true"/> : <CheckCircle size={24} aria-hidden="true"/>}
            </div>
            <div className="flex-1 min-w-0">
                <div className="text-base md:text-lg font-bold text-sf-text">{t('fieldCheck.cardTitle', 'Check Kobo records before the bags arrive')}</div>
                <div className={`text-sm ${pending ? 'text-[var(--sf-danger)] font-semibold' : 'text-sf-muted'}`}>
                    {!loaded ? t('common.loading', 'Loading…')
                        : pending ? t('fieldCheck.cardCount', { count }, `${count} Kobo records need checking. Flagged bags cannot be received until they are fixed.`)
                            : t('fieldCheck.cardClear', 'No Kobo record needs checking.')}
                </div>
            </div>
            <ChevronRight size={22} className="shrink-0 text-sf-muted" aria-hidden="true"/>
        </Link>
    );
}
