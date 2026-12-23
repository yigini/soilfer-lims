const parameterNames = require('../data/analysisDisplayNames.json');
const appVersion = require('../package.json').version;
const { iso } = require('./reportContentEvidence');
const { displayUncertainty } = require('./reportContentDisplay');
const locales = ['en', 'es', 'es-419', 'fr', 'pt'];
const scalar = value => value && typeof value === 'object' ? scalar(value.label ?? value.name ?? value.value) : value == null ? '' : String(value);

// Called only while creating a NEW immutable report. Rendering never calls
// this function, consults current profiles, or upgrades a historical snapshot.
function freezeCertificatePresentation(content, { approvalPassEvidence = [], auditorRelease = null } = {}) {
    const locale = locales.includes(content.meta?.locale) ? content.meta.locale : 'en';
    const dictionary = require(`../locales/${locale}.json`), labels = dictionary.resultReports;
    const groups = content.resultGroups || [], items = groups.flatMap(group => group.items || []);
    const names = new Map(items.map(item => [item.param,
        item.name && item.name !== item.param ? item.name : parameterNames[item.param] || labels.unnamedParameter]));
    const methods = [], missing = [];
    for (const item of items) {
        const rows = item.executedMethods?.length ? item.executedMethods : [{ method: item.method, methodVersion: item.methodVersion, standard: item.standard }];
        const known = row => typeof row.method === 'string' && row.method.trim() && row.methodVersion != null;
        if (rows.some(row => !known(row))) missing.push({ param: item.param, name: names.get(item.param) });
        item.certificateMethodText = [...new Set(rows.map(row => known(row) ? row.method : labels.methodNotRecorded))].join('; ');
        for (const row of rows) methods.push({ ...row, param: item.param, paramName: names.get(item.param),
            method: known(row) ? row.method : labels.methodNotRecorded });
    }
    const uniqueMissing = [...new Map(missing.map(row => [row.param, row])).values()];
    const sentence = (key, codes) => labels[key].replace('{{parameters}}', [...new Set(codes.map(code => names.get(code) || parameterNames[code] || labels.unnamedParameter))].join(', '));
    const qc = content.evidence?.qc, sentences = [];
    if (qc?.withinLimits) sentences.push(labels.qcWithinLimits);
    else if (qc?.deviations?.length) {
        const buckets = new Map();
        for (const row of qc.deviations) {
            const key = row.qcStatus === 'NO_BATCH' ? 'qcNoBatchFor'
                : row.qcStatus === 'NOT_REQUIRED' ? 'qcNotRequiredFor'
                    : ['EVIDENCE_INCOMPLETE', 'NOT_RECORDED'].includes(row.qcStatus) ? 'qcIncompleteFor'
                        : ['FAIL', 'QC_FAIL', 'REJECT', 'REPEAT', 'REPEAT_ORDERED'].includes(row.qcStatus) ? 'qcFailedFor'
                            : ['WARN', 'QC_WARN', 'PROCEED_WITH_WARNING'].includes(row.qcStatus) ? 'qcWarningsFor' : 'qcExceptionFor';
            buckets.set(key, [...(buckets.get(key) || []), row.analysisCode]);
        }
        for (const [key, codes] of buckets) sentences.push(sentence(key, codes));
    } else sentences.push(labels.qcNotRecorded);
    if (qc?.reviewedCorrections?.length) sentences.push(sentence('qcCorrectionFor', qc.reviewedCorrections.map(row => row.analysisCode)));
    if (qc?.calibrationBracketRepeats?.length) sentences.push(sentence('qcOutsideRepeatFor', qc.calibrationBracketRepeats.map(row => row.analysisCode)));
    // Simple version only: say on the certificate whether the laboratory's auditor checked it.
    // A laboratory that switched the auditor step off issues certificates marked as not audited.
    let auditorCheck = null;
    if (auditorRelease?.simple) {
        const answer = auditorRelease.answer || null, date = answer ? iso(answer.decidedAt) : null;
        auditorCheck = auditorRelease.stepOff
            ? { status: 'NOT_AUDITED', text: labels.auditorNotAudited }
            : { status: 'AUDITED', by: answer?.decidedBy || null, name: answer?.decidedByName || null, date,
                text: labels.auditorChecked.replace('{{name}}', answer?.decidedByName || labels.nameNotRecorded).replace('{{date}}', date ? date.slice(0, 10) : labels.notRecorded) };
        sentences.unshift(auditorCheck.text);
    }
    const signed = content.signedBy || {}, issuer = content.publication?.issuer || {};
    const recordedName = person => {
        const name = scalar(person.name).trim();
        return name && name !== scalar(person.username).trim() ? name : null;
    };
    const fullName = person => recordedName(person) || labels.nameNotRecorded;
    const approvalPasses = (content.sample?.episodes || []).map(episode => {
        const date = iso(episode.approvedAt);
        const retained = approvalPassEvidence.find(row => row.episodeNumber === episode.episodeNumber &&
            row.username === episode.approvedBy && iso(row.date) === date);
        const matchingSignature = episode.approvedBy === signed.username && date && date === iso(signed.date);
        const name = fullName(retained || (matchingSignature ? signed : {}));
        return { episodeNumber: episode.episodeNumber, label: scalar(episode.label), name, date,
            text: date ? labels.approvalPassRecorded.replace('{{name}}', name).replace('{{date}}', date.slice(0, 10)) : labels.approvalPassPending };
    });
    const nameWarnings = [
        ...(!recordedName(signed) ? [{ code: 'REPORT_SIGNATORY_NAME_NOT_RECORDED', severity: 'WARNING', signature: 'approver', message: labels.signatoryNameMissingWarning }] : []),
        ...(!recordedName(issuer) ? [{ code: 'REPORT_ISSUER_NAME_NOT_RECORDED', severity: 'WARNING', signature: 'issuer', message: labels.issuerNameMissingWarning }] : [])
    ];
    const location = { ...(content.locationData || {}) };
    const fm = content.fieldMetadata || {}, rd = content.receptionData || {};
    const entered = {
        country: [fm.country, rd.country], district: [fm.district, rd.district], village: [fm.village, rd.village],
        region: [fm.region, fm.province, rd.region, rd.province],
        locationDescription: [fm.locationDescription, fm.location_description, rd.locationDescription]
    };
    for (const [key, candidates] of Object.entries(entered)) {
        const label = candidates.map(scalar).find(text => text !== '');
        if (label != null) location[key] = label;
    }
    const extras = certificateExtras(content, { labels, dictionary, items, names, uniqueMissing, sentence });
    const spectroscopy = require('./reportSpectroscopy').present(content.spectroscopy, { labels, names: parameterNames, accreditationClaimed: extras.accreditation.claim });
    content.presentation = {
        version: 2, locale, appVersion, methodNotRecorded: labels.methodNotRecorded, ...(auditorCheck && { auditorCheck }),
        measurementsHeading: extras.measurementsHeading, resultFlagsLabel: labels.certificateResultFlags,
        approvalPassesTitle: labels.approvalPassesTitle, approvalPasses,
        methods: [...new Map(methods.map(row => [JSON.stringify(row), row])).values()],
        warnings: [...(uniqueMissing.length && !extras.blocking.length ? [{ code: 'REPORT_METHOD_NOT_RECORDED', severity: 'WARNING', parameters: uniqueMissing,
            message: sentence('methodsMissingWarning', uniqueMissing.map(row => row.param)) }] : []), ...nameWarnings, ...extras.warnings],
        blocking: extras.blocking, text: extras.text, header: extras.header, accreditation: extras.accreditation,
        showUncertainty: extras.showUncertainty, texture: extras.texture, dates: extras.dates, sampling: extras.sampling,
        deviations: extras.deviations, opinion: extras.opinion, ...(spectroscopy && { spectroscopy }),
        qcStatement: sentences.join(' '), basisStatement: content.basisStatement || labels.certificateDefaultBasis,
        approvalName: fullName(signed), approvalRole: dictionary.roles[signed.title] || labels.notRecorded,
        issuerName: fullName(issuer), issuerRole: dictionary.roles[issuer.role] || labels.notRecorded,
        location, locationLabel: labels.certificateLocation,
        locationText: [location.district, location.village, location.region, location.country].filter(Boolean).map(scalar).join(', ') || labels.notRecorded,
        groupNames: groups.map(group => group.items?.length && group.items.every(item => ['SAND', 'SILT', 'CLAY'].includes(item.param))
            ? labels.certificateParticleSize : group.categoryName)
    };
    return content.presentation;
}
// #478: client-facing extras for presentation version 2. Everything is frozen here
// in the report's language; renderers only print what this returns.
function certificateExtras(content, { labels, dictionary, items, names, uniqueMissing, sentence }) {
    const text = labels.certificate, extras = content.certificateExtras || {};
    const fill = (template, values) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{{${key}}}`, value), template);
    const day = value => iso(value)?.slice(0, 10) || null;
    const accreditationIn = extras.accreditation || { claim: false, state: 'NOT_ACCREDITED' };
    const claim = accreditationIn.claim === true;
    const mixed = claim && items.some(item => item.accredited !== true);
    for (const item of items) item.accreditationMark = mixed && item.accredited !== true ? text.notAccreditedMark : '';
    const accreditation = { state: accreditationIn.state, claim,
        ...(claim && { badge: text.accreditationBadge, reference: scalar(accreditationIn.reference),
            statement: fill(text.accreditationStatement, { reference: scalar(accreditationIn.reference) }),
            legend: mixed ? `${text.notAccreditedMark} ${text.notAccreditedLegend}` : null }) };
    // Client wording for result flags; a flag without wording is shown as recorded.
    for (const item of items) item.certificateFlags = (item.flags || []).map(flag => labels.resultFlags[flag] || flag);
    const showUncertainty = items.some(item => item.uncertainty?.state === 'EXPANDED');
    for (const item of items) if (showUncertainty) item.certificateUncertaintyText = displayUncertainty(item, labels);
    const t = extras.texture;
    const classNames = labels.textureClasses;
    const texture = !t ? null : t.state === 'CLASSIFIED' ? { state: t.state,
        usda: `${text.textureUsda}: ${classNames[t.usda.code] || t.usda.name}`,
        fao: `${text.textureFao}: ${classNames[t.fao.code] || t.fao.name}`,
        note: t.rescaled ? fill(text.textureRescaled, { sum: String(t.sumPct) }) : null }
        : { state: t.state, note: t.state === 'SUM_OUT_OF_RANGE' ? fill(text.textureSumOutOfRange, { sum: String(t.sumPct), tolerance: String(t.tolerancePct) })
            : t.state === 'UNCLASSIFIED' ? text.textureUnclassified : text.textureIncomplete };
    const evidence = content.sample?.reportEvidence || {};
    const start = day(evidence.analysisStart), end = day(evidence.analysisEnd);
    const dates = { receipt: day(evidence.receiptDate || content.sample?.receptionDate), analysisStart: start, analysisEnd: end,
        receiptText: day(evidence.receiptDate || content.sample?.receptionDate) || labels.notRecorded,
        analysisText: start ? (start === end || !end ? start : `${start} – ${end}`) : labels.notRecorded };
    const sampling = extras.sampling || {};
    const depth = sampling.depthTopCm != null && sampling.depthBottomCm != null ? `${sampling.depthTopCm}–${sampling.depthBottomCm} cm` : null;
    const deviations = [...(evidence.intakeNonconformities || [])].map(scalar).filter(Boolean);
    const opinion = items.filter(item => item.reportedMode !== 'NOT_REPORTABLE' && item.interpretation?.label)
        .map(item => ({ param: item.param, name: names.get(item.param), label: scalar(item.interpretation.label),
            advice: item.interpretation.advisory ? scalar(item.interpretation.advisory) : null }));
    const blocking = uniqueMissing.length && (extras.missingMethod || 'BLOCK') === 'BLOCK'
        ? [{ code: 'REPORT_METHOD_REQUIRED', severity: 'BLOCKING', parameters: uniqueMissing,
            message: sentence('methodsMissingBlocking', uniqueMissing.map(row => row.param)) }] : [];
    const noBatch = (content.evidence?.qc?.deviations || []).filter(row => row.qcStatus === 'NO_BATCH').map(row => row.analysisCode);
    const warnings = [
        ...(noBatch.length ? [{ code: 'REPORT_QC_BATCH_MISSING', severity: 'WARNING',
            parameters: [...new Set(noBatch)].map(param => ({ param, name: names.get(param) || parameterNames[param] || labels.unnamedParameter })),
            message: sentence('qcBatchMissingWarning', noBatch) }] : []),
        ...(accreditationIn.state === 'REFERENCE_MISSING' ? [{ code: 'REPORT_ACCREDITATION_REFERENCE_MISSING', severity: 'WARNING', message: text.accreditationReferenceMissing }] : []),
        ...(accreditationIn.state === 'MIXED_NOT_CONFIRMED' ? [{ code: 'REPORT_ACCREDITATION_MARK_LEFT_OUT', severity: 'WARNING', message: text.accreditationMarkLeftOut }] : [])
    ];
    const lab = content.lab || {}, branding = content.labBranding || {};
    return {
        text, accreditation, showUncertainty, texture, dates, deviations, opinion, blocking, warnings,
        measurementsHeading: claim ? text.measurementsAccredited : text.measurements,
        header: { title: scalar(lab.name) || text.laboratory, subtitle: scalar(branding.organization) || scalar(branding.tagline) || null },
        sampling: { byLab: sampling.byLab === true, note: sampling.byLab === true ? text.samplingByLab : text.samplingClientSupplied,
            date: sampling.date || null, dateText: sampling.date || labels.notRecorded, depthText: depth || labels.notRecorded }
    };
}
module.exports = { freezeCertificatePresentation };
