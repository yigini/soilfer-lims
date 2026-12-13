import { useEffect, useState } from 'react';
import axios from 'axios';

// Lab names are unique, so people see the lab's name instead of its internal code (lab-gha01-…).
// One shared cache for the whole app: the lab directory is read once, and a lab missing from it
// (for example a paused lab) is looked up on its own, once.
const names = new Map();
const pending = new Set();
const listeners = new Set();
let directoryRequest = null;

const notify = () => listeners.forEach(listener => listener());

function loadDirectory() {
    if (!directoryRequest) {
        directoryRequest = axios.get('/api/labs/directory')
            .then(res => {
                for (const lab of (Array.isArray(res.data) ? res.data : [])) if (lab?.id && lab.name) names.set(lab.id, lab.name);
            })
            .catch(() => { directoryRequest = null; })
            .finally(notify);
    }
    return directoryRequest;
}

function loadOne(id) {
    if (!id || names.has(id) || pending.has(id)) return;
    pending.add(id);
    axios.get(`/api/labs/${encodeURIComponent(id)}`)
        .then(res => { if (res.data?.name) names.set(id, res.data.name); })
        .catch(() => { names.set(id, id); })
        .finally(() => { pending.delete(id); notify(); });
}

/** The lab's name for a lab id; the id itself while the name loads or when the lab is unknown. */
export function labNameOf(id) {
    if (!id) return id;
    return names.get(id) || id;
}

/** Re-renders when lab names arrive. Returns labName(id) and asks for any lab not known yet. */
export default function useLabNames() {
    const [, setVersion] = useState(0);
    useEffect(() => {
        const listener = () => setVersion(v => v + 1);
        listeners.add(listener);
        loadDirectory();
        return () => { listeners.delete(listener); };
    }, []);
    return id => {
        if (!id) return id;
        if (!names.has(id) && directoryRequest) directoryRequest.then(() => loadOne(id));
        return labNameOf(id);
    };
}

/** For tests: forget every cached name. */
export function resetLabNames() { names.clear(); pending.clear(); directoryRequest = null; }

/** The lab's name inside a page, for places that cannot call the hook themselves. */
export function LabName({ id, fallback = null }) {
    const labName = useLabNames();
    return labName(id) || fallback;
}
