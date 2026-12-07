// #567: an analysis can be found by its code (PH_H2O) or by its name (Soil pH),
// whatever the case, surrounding spaces, or the use of spaces, hyphens and underscores.
const plain = value => String(value ?? '').toLowerCase().trim();
const squashed = value => plain(value).replace(/[\s_-]+/g, '');

export function analysisMatches(analysis, query, displayName) {
    const wanted = plain(query);
    if (!wanted) return false;
    const tight = squashed(query);
    return [analysis?.code, analysis?.name, displayName].some(field =>
        field && (plain(field).includes(wanted) || (tight && squashed(field).includes(tight))));
}

export default analysisMatches;
