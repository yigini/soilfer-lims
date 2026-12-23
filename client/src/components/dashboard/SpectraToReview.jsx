import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { Activity, ArrowRight } from 'lucide-react';

const SHOWN = 8;

/** Samples whose spectra wait for the manager's decision, above the submissions to review. */
export default function SpectraToReview({ labId = '', total, refreshKey, t }) {
    const [rows, setRows] = useState([]);

    useEffect(() => {
        let current = true;
        axios.get('/api/dashboard/queues/manager.spectra', { params: { pageSize: SHOWN, ...(labId && { labId }) } })
            .then(res => { if (current) setRows(res.data.rows || []); })
            .catch(error => console.error('Spectra to review failed to load', error));
        return () => { current = false; };
    }, [labId, total, refreshKey]);

    return (
        <section aria-label={t('dashboard.metrics.managerSpectra')} className="mb-6 rounded-xl border border-sf-divider bg-sf-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <Activity size={20} className="shrink-0 text-sf-emerald" />
                    <div>
                        <h2 className="text-sm font-bold text-sf-text">{t('spectralReview.title', { count: total })}</h2>
                        <p className="text-xs text-sf-muted">{t('spectralReview.help')}</p>
                    </div>
                </div>
                <Link to="/spectral-library?status=TO_REVIEW"
                    className="inline-flex items-center gap-1 rounded-lg bg-sf-primary px-3 py-2 text-xs font-semibold text-white">
                    {t('spectralReview.openAll')} <ArrowRight size={12} />
                </Link>
            </div>
            <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                {rows.map(row => (
                    <li key={row.key}>
                        <Link to={row.route} className="block rounded-lg border border-sf-divider px-3 py-2 transition-colors hover:border-sf-emerald">
                            <span className="block text-sm font-bold text-sf-text">{row.title}</span>
                            <span className="block text-xs text-sf-muted">
                                {row.count} {t('dashboard.units.spectra', { count: row.count })} · {t('dashboard.workQueue.context.spectraBy', { uploadedBy: row.uploadedBy })}
                            </span>
                        </Link>
                    </li>
                ))}
            </ul>
        </section>
    );
}
