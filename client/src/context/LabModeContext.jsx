import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { useAuth } from './AuthContext';

// Which version the signed-in person's laboratory works with. The answer is the
// laboratory's own `workflow.mode` policy, read from the server; nothing is kept
// in the browser, so a change by the manager reaches everyone on their next page.
const ADVANCED = { mode: 'ADVANCED', simple: false, canSwitch: false, loaded: false };
const LabModeContext = createContext({ ...ADVANCED, reload: () => Promise.resolve() });

// Other screens (the setup wizard, the Policies page) say when they changed it.
export const LAB_MODE_CHANGED = 'lims:lab-mode-changed';
export function announceLabModeChange() {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(LAB_MODE_CHANGED));
}

export function LabModeProvider({ children }) {
    const { user } = useAuth();
    // No mode request while a password change is pending: the server refuses it (#479).
    const labId = user?.mustChangePassword ? null : (user?.labId || null);
    const [state, setState] = useState(ADVANCED);
    const reload = useCallback(async () => {
        // People who belong to no laboratory (network administrators) always see every module.
        if (!labId) { setState(ADVANCED); return; }
        try {
            const res = await axios.get(`/api/labs/${encodeURIComponent(labId)}/mode`);
            const mode = res.data?.mode === 'SIMPLE' ? 'SIMPLE' : 'ADVANCED';
            setState({ mode, simple: mode === 'SIMPLE', canSwitch: Boolean(res.data?.canSwitch), loaded: true });
        } catch {
            // When the answer cannot be read, nothing is hidden.
            setState(ADVANCED);
        }
    }, [labId]);
    useEffect(() => { reload(); }, [reload]);
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        window.addEventListener(LAB_MODE_CHANGED, reload);
        return () => window.removeEventListener(LAB_MODE_CHANGED, reload);
    }, [reload]);
    const value = useMemo(() => ({ ...state, reload }), [state, reload]);
    return <LabModeContext.Provider value={value}>{children}</LabModeContext.Provider>;
}

export function useLabMode() {
    return useContext(LabModeContext);
}
