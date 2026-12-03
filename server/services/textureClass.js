// #478: soil texture class from approved sand, silt and clay.
// USDA: Soil Survey Manual (2017), 12 classes.
// FAO: Guidelines for soil description (FAO 2006), Figure 4: the same class
// boundaries plus Heavy clay (HC) above 60 % clay.
// There is no default class: fractions that match no rule stay unclassified.

const USDA_NAMES = Object.freeze({ S: 'Sand', LS: 'Loamy sand', SL: 'Sandy loam', L: 'Loam', SiL: 'Silt loam', Si: 'Silt',
    SCL: 'Sandy clay loam', CL: 'Clay loam', SiCL: 'Silty clay loam', SC: 'Sandy clay', SiC: 'Silty clay', C: 'Clay', HC: 'Heavy clay' });

function usdaCode(sand, silt, clay) {
    if (silt + 1.5 * clay < 15) return 'S';
    if (silt + 2 * clay < 30) return 'LS';
    if ((clay >= 7 && clay < 20 && sand > 52) || (clay < 7 && silt < 50)) return 'SL';
    if (clay >= 7 && clay < 27 && silt >= 28 && silt < 50 && sand <= 52) return 'L';
    if ((silt >= 50 && clay >= 12 && clay < 27) || (silt >= 50 && silt < 80 && clay < 12)) return 'SiL';
    if (silt >= 80 && clay < 12) return 'Si';
    if (clay >= 20 && clay < 35 && silt < 28 && sand > 45) return 'SCL';
    if (clay >= 27 && clay < 40 && sand > 20 && sand <= 45) return 'CL';
    if (clay >= 27 && clay < 40 && sand <= 20) return 'SiCL';
    if (clay >= 35 && sand > 45) return 'SC';
    if (clay >= 40 && silt >= 40) return 'SiC';
    if (clay >= 40 && sand <= 45 && silt < 40) return 'C';
    return null;
}

function faoCode(sand, silt, clay) {
    const code = usdaCode(sand, silt, clay);
    return code === 'C' && clay > 60 ? 'HC' : code;
}

// Values in g/kg are converted to percent; any other unit is not classified.
function percent(value, unit) {
    const text = String(unit || '').trim().toLowerCase().replace(/\s+/g, '');
    if (['%', 'percent', 'pct', '%w/w', 'g/100g'].includes(text)) return value;
    if (['g/kg', 'gkg-1', 'g.kg-1', 'gkg⁻¹', 'g·kg⁻¹'].includes(text)) return value / 10;
    return null;
}

/**
 * fractions: { SAND: {value, unit}, SILT: {...}, CLAY: {...} } of approved, uncensored values.
 * tolerancePct: the lab's closure tolerance. Inside it the fractions are rescaled to 100 %.
 */
function classifyTexture(fractions, tolerancePct) {
    const values = ['SAND', 'SILT', 'CLAY'].map(param => {
        const row = fractions?.[param];
        const value = row && typeof row.value === 'number' && Number.isFinite(row.value) ? percent(row.value, row.unit) : null;
        return value != null && value >= 0 && value <= 100 ? value : null;
    });
    if (values.some(value => value == null)) return { state: 'INCOMPLETE' };
    const sum = values.reduce((a, b) => a + b, 0);
    const tolerance = typeof tolerancePct === 'number' && Number.isFinite(tolerancePct) && tolerancePct >= 0 ? tolerancePct : 2;
    const sumPct = Number(sum.toFixed(2));
    if (!(sum > 0) || Math.abs(100 - sum) > tolerance + 1e-9) return { state: 'SUM_OUT_OF_RANGE', sumPct, tolerancePct: tolerance };
    const [sand, silt, clay] = values.map(value => value * 100 / sum);
    const usda = usdaCode(sand, silt, clay), fao = faoCode(sand, silt, clay);
    if (!usda) return { state: 'UNCLASSIFIED', sumPct, tolerancePct: tolerance };
    return { state: 'CLASSIFIED', sumPct, tolerancePct: tolerance, rescaled: Math.abs(100 - sum) > 1e-9,
        usda: { code: usda, name: USDA_NAMES[usda] }, fao: { code: fao, name: USDA_NAMES[fao] } };
}

module.exports = { classifyTexture, usdaCode, faoCode, USDA_NAMES };
