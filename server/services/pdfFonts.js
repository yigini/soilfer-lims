'use strict';
// UX-007: PDFKit's built-in Helvetica only knows Latin-1, so H₂O, NaHCO₃ or Ca²⁺ came out garbled
// on certificates. DejaVu Sans Condensed (free licence, see assets/fonts/DejaVu-LICENSE.txt) has the
// subscript and superscript characters and is about as wide as Helvetica, so layouts keep their size.
// PDFKit embeds only the characters used, so the PDFs stay small.
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'assets', 'fonts');
const FILES = {
    regular: ['LimsSans', 'DejaVuSansCondensed.ttf', 'Helvetica'],
    bold: ['LimsSans-Bold', 'DejaVuSansCondensed-Bold.ttf', 'Helvetica-Bold'],
    italic: ['LimsSans-Italic', 'DejaVuSansCondensed-Oblique.ttf', 'Helvetica-Oblique']
};
const available = Object.values(FILES).every(([, file]) => fs.existsSync(path.join(DIR, file)));

// Font names to pass to doc.font(). If the font files are missing, the built-in fonts are used.
const FONTS = Object.fromEntries(Object.entries(FILES).map(([key, [name, , fallback]]) => [key, available ? name : fallback]));

function registerPdfFonts(doc) {
    if (!available) return doc;
    for (const [name, file] of Object.values(FILES)) doc.registerFont(name, path.join(DIR, file));
    doc.font(FONTS.regular);
    return doc;
}

module.exports = { FONTS, registerPdfFonts, fontsEmbedded: available };
