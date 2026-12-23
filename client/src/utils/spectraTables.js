// Tables of approved spectra from /api/data-results?format=spectra, one row per spectrum.
const cell = value => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// The Excel sheets keep the chemistry in its own sheets; the CSV has both in each row.
export function spectraTable(payload, group, { chemistry = false } = {}) {
    const extra = chemistry ? group.chemistryColumns : [];
    return [
        [...payload.sampleColumns, ...payload.scanColumns, ...extra.map(column => column.label), ...group.axis],
        ...group.rows.map(row => [
            ...payload.sampleColumns.map(column => row.sample[column] ?? ''), ...payload.scanColumns.map(column => row.scan[column] ?? ''),
            ...extra.map(column => row.chemistry[column.key] ?? ''), ...row.spectrum.map(value => value ?? '')
        ])
    ];
}

export const spectraCsv = (payload, group) => spectraTable(payload, group, { chemistry: true }).map(row => row.map(cell).join(',')).join('\r\n');
