// One reading of a sample's field data for the Field Data card, the metadata editor
// and the label (#552, #554, #555). Stored entries are { value, source, ... }; older
// records hold bare values. Each field lists the keys it has been saved under,
// most specific first: walk-in intake saves samplingDetails keys (date, purpose,
// district, areaVillage...), the editor and imports use the longer names.
export const FIELD_KEYS = Object.freeze({
    collectionDate: ['date', 'collectionDate', 'samplingDate', 'collection_date', 'sampling_date'],
    organization: ['submitterOrganization', 'organization'],
    submitterName: ['submitterName'],
    submitterPhone: ['submitterPhone'],
    submitterEmail: ['submitterEmail'],
    siteName: ['siteName'],
    locationDescription: ['location', 'locationDescription'],
    district: ['district', 'admin1'],
    areaVillage: ['areaVillage', 'admin2', 'village'],
    landmark: ['landmark'],
    captureMethod: ['captureMethod', 'locationSource', 'locationCaptureMethod'],
    depthType: ['depthType'],
    depthTop: ['depthTopCm', 'depthTop', 'depthMin'],
    depthBottom: ['depthBottomCm', 'depthBottom', 'depthMax'],
    samplingPurpose: ['purpose', 'samplingPurpose'],
    isComposite: ['isComposite', 'composite'],
    numberOfSubsamples: ['numberOfSubsamples', 'subsamples'],
    managementPractices: ['management', 'managementPractices']
});

export function parseFieldMetadata(raw) {
    if (!raw) return {};
    if (typeof raw === 'string') {
        try { const parsed = JSON.parse(raw); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; }
        catch { return {}; }
    }
    return typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

const present = value => value !== null && value !== undefined && value !== '';
export const entryValue = entry => (entry && typeof entry === 'object' && !Array.isArray(entry) && Object.hasOwn(entry, 'value')) ? entry.value : entry;

// { key, value, source } for the first key that holds a value; {} when none does.
export function fieldEntry(meta, field) {
    const keys = FIELD_KEYS[field] || [field];
    for (const key of keys) {
        const entry = meta?.[key];
        const value = entryValue(entry);
        if (present(value)) return { key, value, source: entry && typeof entry === 'object' ? entry.source : undefined };
    }
    // The canonical location object intake also keeps.
    const canonical = entryValue(meta?.locationCanonical);
    const fromCanonical = { district: 'admin1', areaVillage: 'admin2', siteName: 'siteName', landmark: 'landmark',
        locationDescription: 'locationDescription', captureMethod: 'locationCaptureMethod' }[field];
    if (canonical && fromCanonical && present(canonical[fromCanonical])) return { key: null, value: canonical[fromCanonical], source: meta.locationCanonical?.source };
    return {};
}

export const fieldValue = (meta, field) => fieldEntry(meta, field).value;

// The keys an edited field is written back to: every key it is already saved under,
// so each screen that reads one of them sees the edit; the editor's own name otherwise.
export function writeKeys(meta, field) {
    const keys = (FIELD_KEYS[field] || [field]).filter(key => Object.hasOwn(meta || {}, key));
    return keys.length ? keys : [field];
}

// Booleans saved by intake (true/false) or by the editor ('true'/'false').
export function booleanChoice(value) {
    if (value === true || value === 'true' || value === 'yes' || value === 'Yes') return 'true';
    if (value === false || value === 'false' || value === 'no' || value === 'No') return 'false';
    return '';
}

// The composite answer: a field entry when there is one; otherwise the profile
// reference (COMPOSITE) or the answer kept with the intake record. Intake keeps
// isComposite out of field data, so without this the editor opened unselected.
export function compositeAnswer(sample, meta = parseFieldMetadata(sample?.fieldMetadata)) {
    const direct = booleanChoice(fieldValue(meta, 'isComposite'));
    if (direct) return direct;
    if (meta?.profileReference?.relation === 'COMPOSITE') return 'true';
    const reception = parseFieldMetadata(sample?.receptionData);
    return booleanChoice(reception?.samplingDetails?.isComposite ?? reception?.samplingDetails?.composite);
}
