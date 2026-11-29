import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';

export function useLabReadiness(labId) {
    const [data, setData] = useState(null), [loading, setLoading] = useState(Boolean(labId)), [error, setError] = useState(false);
    const load = useCallback(async () => {
        if (!labId) return;
        setLoading(true);
        setError(false);
        try {
            const res = await axios.get(`/api/labs/${encodeURIComponent(labId)}/readiness`);
            setData(res.data);
        } catch {
            setError(true);
        } finally {
            setLoading(false);
        }
    }, [labId]);
    useEffect(() => { load(); }, [load]);
    return { data, loading, error, reload: load };
}

export function resultSentence(t, data) {
    if (data.result === 'READY') return t('setupReadiness.result.ready', 'Your lab is ready. Everything is set up.');
    if (data.result === 'READY_WITH_LATER') return t('setupReadiness.result.readyWithLater', { count: data.counts.later },
        'Your lab is ready. {count, plural, one {1 small thing} other {# small things}} to finish later.');
    return t('setupReadiness.result.almost', { count: data.counts.block },
        'Almost there. {count, plural, one {1 thing} other {# things}} to do before your first real sample.');
}
