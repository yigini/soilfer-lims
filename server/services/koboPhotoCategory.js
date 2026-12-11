'use strict';

// Which kind of photo a Kobo attachment is, from its question path (question_xpath).
// Shared by the Kobo sync and Check Kobo records, so a photo stored before a rule
// changed is read with the same rule as a new one.

// Question names that hold the photo of the labelled bags (the "bag photo").
// Matched on the question's own name, not on the groups around it.
const BAG_PHOTO_NAMES = [
    /^photo_sample/, /^foto_muestra/,
    /top_sub_labels?$/, /bags?(_|$)/, /(^|_)bolsas?(_|$)/,
    /(^|_)labels?(_|$)/, /(^|_)etiquetas?(_|$)/, /(^|_)barcode_photo/
];

const lastName = question => String(question || '').split('/').pop().toLowerCase();

/** True when the question is the bag photo: the project's own question when set, otherwise a known name. */
function isBagPhotoQuestion(question, bagPhotoQuestion = null) {
    if (!question) return false;
    const name = lastName(question);
    if (bagPhotoQuestion) {
        const wanted = lastName(bagPhotoQuestion);
        return name === wanted || String(question).toLowerCase() === String(bagPhotoQuestion).toLowerCase();
    }
    return BAG_PHOTO_NAMES.some(pattern => pattern.test(name));
}

function categorizePhoto(xpath, bagPhotoQuestion = null) {
    if (!xpath) return 'other';
    const x = xpath.toLowerCase();
    if (isBagPhotoQuestion(xpath, bagPhotoQuestion)) return 'sample';
    if (x.includes('photo_north') || x.includes('foto_norte')) return 'north';
    if (x.includes('photo_south') || x.includes('foto_sur')) return 'south';
    if (x.includes('photo_east') || x.includes('foto_este')) return 'east';
    if (x.includes('photo_west') || x.includes('foto_oeste')) return 'west';
    if (x.includes('photo_soil') || x.includes('foto_suelo')) return 'soil';
    if (x.includes('photo_sample') || x.includes('foto_muestra')) return 'sample';
    if (x.includes('participant_signature') || x.includes('firma_participante')) return 'participant_signature';
    if (x.includes('surveyor_signature') || x.includes('firma_encuestador')) return 'surveyor_signature';
    if (x.includes('photo') || x.includes('foto') || x.includes('image') || x.includes('picture')) return 'site_photo';
    if (x.includes('signature') || x.includes('firma')) return 'signature';
    return 'other';
}

module.exports = { categorizePhoto, isBagPhotoQuestion };
