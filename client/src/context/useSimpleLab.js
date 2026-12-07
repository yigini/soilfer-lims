import { useLabMode } from './LabModeContext';

// True when the signed-in laboratory runs the simple version.
export default function useSimpleLab() {
    return Boolean(useLabMode()?.simple);
}
