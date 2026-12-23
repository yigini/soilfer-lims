/**
 * ReportContent — Customer-facing soil analysis report.
 * 
 * This is a PRINT-FIRST document. No dark mode.
 * Think: "What does the farmer receive from the lab?"
 * Designed by a lab manager with 30 years of soil analysis experience.
 *
 * Sections:
 *  1. Lab letterhead (logo, name, address, contact)
 *  2. Report reference (report number, date, sample ID, project)
 *  3. Client info (who requested the analysis)
 *  4. Sample description (what was received, when, from where)
 *  5. Results table (Parameter | Result | Unit | Rating | Reference | Method)
 *  6. Summary of findings & recommendations
 *  7. Methodology footnotes
 *  8. Signature block (auto-signed by lab manager)
 *  9. Disclaimer & footer
 */
import React from 'react';
import { formatReportedValue } from '@lims/reported-value-format';
import './ReportContent.css';

// Visual indicator for agronomic rating tiers returned by server
const LEVEL_INDICATOR = {
    critical: { symbol: '▼▼', color: '#dc2626', label: 'Critical' },
    attention: { symbol: '!', color: '#d97706', label: 'Attention' },
    low: { symbol: '▼', color: '#d97706', label: 'Low' },
    adequate: { symbol: '●', color: '#059669', label: 'Adequate' },
    optimal: { symbol: '●', color: '#059669', label: 'Optimal' },
    high: { symbol: '▲', color: '#d97706', label: 'High' },
};

function formatResultValue(val, decimals, param) {
    if (val === null || val === undefined || val === '') return '—';
    const strVal = String(val).trim();
    if (/^[<>]/.test(strVal)) return strVal; // Preserves censored strings e.g. "<0.005"

    const normalized = strVal.replace(',', '.');
    const num = parseFloat(normalized);
    if (isNaN(num)) return strVal;

    let prec = decimals;
    if (prec === undefined || prec === null) {
        const p = (param || '').toUpperCase();
        if (p.includes('PH')) prec = 1;
        else if (['SAND', 'SILT', 'CLAY'].includes(p)) prec = 1;
        else if (['ZN', 'CU', 'MN', 'FE', 'B', 'MO'].some(t => p.includes(t))) prec = 3;
        else prec = 2;
    }

    return num.toFixed(prec);
}

function toScalar(v, fallback = '—') {
    if (v === null || v === undefined || v === '') return fallback;
    if (typeof v === 'object') {
        if ('value' in v) return toScalar(v.value, fallback);
        if ('label' in v) return toScalar(v.label, fallback);
        if ('name' in v) return toScalar(v.name, fallback);
        return fallback;
    }
    return String(v);
}

// ─── Main Component ──────────────────────────────────────

const ReportContent = ({ data, publication = {}, withdrawalBanner }) => {
    if (!data) return <div style={{ textAlign: 'center', color: '#999', padding: '80px 0' }}>No report content available</div>;

    const { sample, client, project, lab, labBranding, resultGroups, locationData, fieldMetadata, receptionData, signedBy, methodologies, generated, reportNumber } = data;

    const safeGroups = Array.isArray(resultGroups)
        ? resultGroups
        : (resultGroups && typeof resultGroups === 'object')
            ? Object.values(resultGroups)
            : [];

    // Render server-provided interpretations (single engine)
    const allInterpreted = safeGroups.flatMap(g =>
        (g.items || []).map(item => {
            const serverInterp = item.interpretation;
            let interp = null;
            if (serverInterp && serverInterp.rating && serverInterp.rating !== 'NOT_ASSESSED') {
                const r = serverInterp.rating;
                const level = (r === 'VERY_LOW' || r === 'VERY_HIGH') ? 'critical' : (r === 'LOW' || r === 'HIGH') ? 'attention' : 'optimal';
                interp = {
                    label: serverInterp.label || r,
                    level,
                    advice: serverInterp.advisory || null
                };
            }
            return {
                ...item,
                categoryName: toScalar(g.categoryName, 'General Analyses'),
                interp
            };
        })
    );
    const recommendations = allInterpreted.filter(i => i.interp && (i.interp.level === 'critical' || i.interp.level === 'attention') && i.interp.advice);

    // Check if any result has a method
    const hasMethodColumn = allInterpreted.some(i => i.method || i.standard);

    const reportDate = generated?.at ? new Date(generated.at) : new Date();
    // #478: version 2 certificates carry their own frozen wording in the report's
    // language. Older versions keep the English they were issued with.
    const v2 = data.presentation?.version === 2 ? data.presentation : null;
    const T = (key, english) => v2?.text?.[key] ?? english;
    const fmtDate = (d) => d ? new Date(d).toLocaleDateString(v2 && v2.locale !== 'en' ? v2.locale : 'en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

    // Location data (prefer structured locationData, fallback to raw)
    // This marker is frozen at NEW issue time. Historical versions keep their
    // original presentation, including wording that newer issues correct.
    const presentation = [1, 2].includes(data.presentation?.version) ? data.presentation : null;
    const loc = presentation?.location || locationData || {};
    const displayedMethods = presentation?.methods || methodologies;
    const approvalPasses = presentation ? presentation.approvalPasses || [] : sample?.episodes || [];

    return (
        <div className="report-document">
            {publication.status === 'WITHDRAWN' && (
                <p role="status" data-testid="report-withdrawal-banner" style={{color:'#b91c1c',fontWeight:700}}>
                    {withdrawalBanner || `Withdrawn pending amendment ${publication.withdrawal?.amendmentId || '—'}`}
                </p>
            )}

            {data.amendment?.statement && (
                // #211: frozen at generation; the view never recomputes it.
                <p role="note" data-testid="report-amendment-statement" style={{color:'#b45309',fontWeight:700}}>
                    {data.amendment.statement}
                    {data.amendment.removed?.length > 0 && <span style={{display:'block',fontWeight:400}}>
                        {data.amendment.removed.map(row => [row.name, row.basis, [row.value, row.unit].filter(Boolean).join(' ')].filter(Boolean).join(' ')).join('; ')}
                    </span>}
                </p>
            )}

            {/* ═══════════════════════════════════════════════════
                1. LAB LETTERHEAD
            ═══════════════════════════════════════════════════ */}
            <header className="report-header">
                <div className="report-header-left">
                    {labBranding?.logoUrl && (
                        <img src={labBranding.logoUrl} alt="" className="report-logo" />
                    )}
                    <div>
                        <h1 className="report-lab-name">{toScalar(lab?.name, T('laboratory', 'Soil Analysis Laboratory'))}</h1>
                        {lab?.address && (
                            <p className="report-lab-detail">{[lab.address, lab.city, lab.country].filter(Boolean).map(x => toScalar(x)).join(', ')}</p>
                        )}
                        <p className="report-lab-detail">
                            {[lab?.phone, lab?.email, lab?.website].filter(Boolean).map(x => toScalar(x)).join(' · ')}
                        </p>
                    </div>
                </div>
                <div className="report-header-right">
                    <div className="report-title-badge">{T('soilAnalysisReport', 'SOIL ANALYSIS REPORT')}</div>
                    {v2?.accreditation?.claim && (
                        <div data-testid="report-accreditation-badge" style={{ marginTop: 6, border: '1.5px solid #1e3a8a', color: '#1e3a8a', borderRadius: 4,
                            padding: '3px 8px', fontSize: '8pt', fontWeight: 700, textAlign: 'center' }}>
                            {v2.accreditation.badge}<div style={{ fontWeight: 400 }}>{v2.accreditation.reference}</div>
                        </div>
                    )}
                    {reportNumber && (
                        <div className="report-number">{toScalar(reportNumber)}</div>
                    )}
                </div>
            </header>

            {/* ═══════════════════════════════════════════════════
                2. REPORT REFERENCE
            ═══════════════════════════════════════════════════ */}
            <table className="report-ref-table">
                <tbody>
                    <tr>
                        <td className="ref-label">{T('reportNo', 'Report No.')}</td>
                        <td className="ref-value ref-mono">{toScalar(reportNumber)}</td>
                        <td className="ref-label">{T('reportDate', 'Report Date')}</td>
                        <td className="ref-value">{fmtDate(reportDate)}</td>
                    </tr>
                    <tr>
                        <td className="ref-label">{T('laboratoryId', 'Laboratory ID')}</td>
                        <td className="ref-value ref-mono">{toScalar(sample?.labId || sample?.originalId)}</td>
                        <td className="ref-label">{T('sampleReceived', 'Sample Received')}</td>
                        <td className="ref-value">{fmtDate(v2?.dates?.receipt || sample?.receptionDate)}</td>
                    </tr>
                    <tr>
                        <td className="ref-label">{T('project', 'Project')}</td>
                        <td className="ref-value">{project ? `${toScalar(project.name)} (${toScalar(project.code)})` : '—'}</td>
                        <td className="ref-label">{T('country', 'Country')}</td>
                        <td className="ref-value">{toScalar(loc.country || sample?.countryName)}</td>
                    </tr>
                    {v2 && (
                        <tr>
                            <td className="ref-label">{v2.text.analysisDates}</td>
                            <td className="ref-value">{v2.dates.analysisText}</td>
                            <td className="ref-label">{v2.text.samplingDate}</td>
                            <td className="ref-value">{v2.sampling.dateText}</td>
                        </tr>
                    )}
                </tbody>
            </table>

            {/* ═══════════════════════════════════════════════════
                3. CLIENT INFORMATION
            ═══════════════════════════════════════════════════ */}
            <section className="report-section">
                <h2 className="report-section-title">{T('clientInformation', 'Client Information')}</h2>
                <table className="report-info-table">
                    <tbody>
                        <tr>
                            <td className="info-label">{T('name', 'Name')}</td>
                            <td className="info-value">{toScalar(client?.fullName)}</td>
                            <td className="info-label">{T('phone', 'Phone')}</td>
                            <td className="info-value">{toScalar(client?.phone)}</td>
                        </tr>
                        <tr>
                            <td className="info-label">{T('email', 'Email')}</td>
                            <td className="info-value">{toScalar(client?.email)}</td>
                            <td className="info-label">{T('organization', 'Organization')}</td>
                            <td className="info-value">{toScalar(client?.organization || project?.client)}</td>
                        </tr>
                        {client?.address && (
                            <tr>
                                <td className="info-label">{T('address', 'Address')}</td>
                                <td className="info-value" colSpan={3}>{toScalar(client.address)}</td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </section>

            {/* ═══════════════════════════════════════════════════
                4. SAMPLE DESCRIPTION
            ═══════════════════════════════════════════════════ */}
            <section className="report-section">
                <h2 className="report-section-title">{T('sampleDescription', 'Sample Description')}</h2>
                {v2 && <p data-testid="report-sampling-source" style={{ fontSize: '8pt', color: '#4b5563', margin: '0 0 6px' }}>{v2.sampling.note}</p>}
                <table className="report-info-table">
                    <tbody>
                        <tr>
                            <td className="info-label">{T('landUse', 'Land Use')}</td>
                            <td className="info-value">{toScalar(loc.landUse || fieldMetadata?.land_use || fieldMetadata?.landUse)}</td>
                            <td className="info-label">{T('cropType', 'Crop Type')}</td>
                            <td className="info-value">{toScalar(loc.cropType || fieldMetadata?.crop_type || fieldMetadata?.cropType)}</td>
                        </tr>
                        <tr>
                            <td className="info-label">{T('soilDepth', 'Soil Depth')}</td>
                            <td className="info-value">{toScalar(loc.soilDepth || fieldMetadata?.soilDepth || fieldMetadata?.soil_depth, v2 ? v2.sampling.depthText : '—')}</td>
                            <td className="info-label">{T('fieldTexture', 'Soil Texture')}</td>
                            <td className="info-value">{toScalar(loc.soilTexture || fieldMetadata?.soilTexture || fieldMetadata?.soil_texture)}</td>
                        </tr>
                        <tr>
                            <td className="info-label">{T('gpsCoordinates', 'GPS Coordinates')}</td>
                            <td className="info-value">
                                {loc.gpsLat && loc.gpsLng && !isNaN(Number(loc.gpsLat)) && !isNaN(Number(loc.gpsLng))
                                    ? `${Number(loc.gpsLat).toFixed(5)}°, ${Number(loc.gpsLng).toFixed(5)}°${loc.altitude ? ` (${toScalar(loc.altitude)} m a.s.l.)` : ''}`
                                    : '—'}
                            </td>
                            <td className="info-label">{T('districtRegion', 'District / Region')}</td>
                            <td className="info-value">
                                {[loc.district, loc.village, loc.region].filter(Boolean).map(x => toScalar(x)).join(', ') || '—'}
                            </td>
                        </tr>
                        {loc.locationDescription && (
                            <tr>
                                <td className="info-label">{T('location', 'Location')}</td>
                                <td className="info-value" colSpan={3}>{toScalar(loc.locationDescription)}</td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </section>

            {/* ═══════════════════════════════════════════════════
                5. ANALYSIS RESULTS (CERTIFICATE OF ANALYSIS)
            ═══════════════════════════════════════════════════ */}
            <section className="report-section">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <h2 className="report-section-title" style={{ margin: 0 }}>{T('certificateOfAnalysis', 'Certificate of Analysis')}</h2>
                    <span style={{ fontSize: 11, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>
                        {presentation ? presentation.measurementsHeading : 'Analytical Measurements (ISO/IEC 17025)'}
                    </span>
                </div>

                {safeGroups.length > 0 ? (
                    safeGroups.map((group, idx) => (
                        <div key={idx} className="report-results-group">
                            <h3 className="report-category-title">{toScalar(presentation?.groupNames[idx] || group.categoryName, 'Analytical Parameters')}</h3>
                            <table className="report-results-table">
                                <thead>
                                    <tr>
                                        <th style={{ width: v2?.showUncertainty ? '28%' : '32%' }}>{T('parameter', 'Parameter')}</th>
                                        <th style={{ width: v2?.showUncertainty ? '24%' : '28%' }}>{T('methodStandard', 'Method / Standard')}</th>
                                        <th style={{ width: v2?.showUncertainty ? '16%' : '20%', textAlign: 'right' }}>{T('result', 'Result')}</th>
                                        <th style={{ width: v2?.showUncertainty ? '12%' : '20%' }}>{T('unit', 'Unit')}</th>
                                        {v2?.showUncertainty && <th style={{ width: '20%' }}>{v2.text.uncertainty}</th>}
                                    </tr>
                                </thead>
                                <tbody>
                                    {(group.items || []).map((item, i) => {
                                        return (
                                            <tr key={i}>
                                                <td className="param-name">
                                                    {item.amendmentChange === 'CHANGED' ? '† ' : item.amendmentChange === 'ADDED' ? '‡ ' : ''}
                                                    {toScalar(item.name || item.param)}
                                                    {v2 && item.accreditationMark ? ` ${item.accreditationMark}` : null}
                                                    {presentation && item.flags?.length > 0 && <div style={{fontSize:'8pt',fontWeight:400,color:'#4b5563'}}>
                                                        {presentation.resultFlagsLabel}: {(v2 ? item.certificateFlags || item.flags : item.flags).join(', ')}
                                                    </div>}
                                                    {item.provenance && item.provenance !== 'MEASURED' && (
                                                        <span style={{
                                                            marginLeft: 8,
                                                            fontSize: '9px',
                                                            textTransform: 'uppercase',
                                                            letterSpacing: '0.04em',
                                                            padding: '1px 6px',
                                                            borderRadius: 4,
                                                            background: item.provenance === 'DERIVED' ? '#f3f4f6' : (item.provenance === 'PREDICTED' ? '#e0f2fe' : '#fef3c7'),
                                                            color: item.provenance === 'DERIVED' ? '#374151' : (item.provenance === 'PREDICTED' ? '#0369a1' : '#92400e'),
                                                            border: '1px solid currentColor',
                                                            fontWeight: 600,
                                                            display: 'inline-block'
                                                        }}>
                                                            {item.provenance === 'DERIVED' ? T('calculated', 'Calculated') : (item.provenance === 'PREDICTED' ? T('predicted', 'Predicted') : T('imported', 'Imported'))}
                                                        </span>
                                                    )}
                                                </td>
                                                <td className="param-method">{presentation ? item.certificateMethodText || presentation.methodNotRecorded : toScalar(item.standard || item.method, 'Standard Laboratory Method')}</td>
                                                <td className="param-value">
                                                    {item.reportedValueSelectionId ? formatReportedValue(item) : formatResultValue(item.value, item.decimalPlaces, item.param)}
                                                </td>
                                                <td className="param-unit">{toScalar(item.unit, '—')}</td>
                                                {v2?.showUncertainty && <td className="param-unit">{item.certificateUncertaintyText || '—'}</td>}
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                            {v2?.texture && (group.items || []).some(item => item.param === 'CLAY') && (
                                <div data-testid="report-texture-class" style={{ fontSize: '9pt', margin: '4px 0 0', color: '#1f2937' }}>
                                    {v2.texture.usda && <div><strong>{v2.texture.usda}</strong></div>}
                                    {v2.texture.fao && <div><strong>{v2.texture.fao}</strong></div>}
                                    {v2.texture.note && <div style={{ fontSize: '8pt', color: '#4b5563' }}>{v2.texture.note}</div>}
                                </div>
                            )}
                        </div>
                    ))
                ) : v2?.spectroscopy ? null : (
                    <p className="report-empty">{T('noResults', 'No analysis results are available for this sample.')}</p>
                )}
                {v2?.accreditation?.claim && (
                    <p data-testid="report-accreditation-statement" style={{ fontSize: '8pt', color: '#374151', marginTop: 8 }}>
                        {v2.accreditation.statement}{v2.accreditation.legend ? ` ${v2.accreditation.legend}` : ''}
                    </p>
                )}
            </section>

            {/* Spectra have no value to print: the section says what was recorded and approved. */}
            {v2?.spectroscopy && (
                <section className="report-section" data-testid="report-spectroscopy">
                    <h2 className="report-section-title">{v2.spectroscopy.heading}</h2>
                    <table className="report-results-table">
                        <thead>
                            <tr>{v2.spectroscopy.columns.map(column => <th key={column}>{column}</th>)}</tr>
                        </thead>
                        <tbody>
                            {v2.spectroscopy.rows.map((row, i) => (
                                <tr key={i}>
                                    <td className="param-name">{row.name}<div style={{ fontSize: '8pt', fontWeight: 400, color: '#4b5563' }}>{row.method}</div></td>
                                    {row.cells.map((cell, j) => <td key={j}>{cell}</td>)}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <p style={{ fontSize: '8pt', color: '#4b5563', margin: '4px 0 0' }}>{v2.spectroscopy.note}</p>
                </section>
            )}

            {/* ═══════════════════════════════════════════════════
                6. SUMMARY & RECOMMENDATIONS
            ═══════════════════════════════════════════════════ */}
            {v2 && v2.opinion.length > 0 && (
                <section className="report-section" data-testid="report-opinion">
                    <h2 className="report-section-title">{v2.text.opinionHeading}</h2>
                    <div className="report-recommendations">
                        {v2.opinion.map((row, i) => (
                            <div key={i} className="recommendation-item">
                                <div className="rec-header"><strong>{row.name}</strong><span className="rec-level">{row.label}</span></div>
                                {row.advice && <p className="rec-advice">{row.advice}</p>}
                            </div>
                        ))}
                    </div>
                </section>
            )}
            {!v2 && recommendations.length > 0 && (
                <section className="report-section">
                    <h2 className="report-section-title">Summary of Findings &amp; Recommendations</h2>
                    <div className="report-recommendations">
                        {recommendations.map((item, i) => (
                            <div key={i} className={`recommendation-item ${item.interp.level === 'critical' ? 'rec-critical' : 'rec-attention'}`}>
                                <div className="rec-header">
                                    <strong>{item.name}</strong>
                                    <span className="rec-level" style={{ color: LEVEL_INDICATOR[item.interp.level]?.color }}>
                                        {item.interp.label}
                                    </span>
                                </div>
                                <p className="rec-advice">{item.interp.advice}</p>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {/* ═══════════════════════════════════════════════════
                7. METHODOLOGY FOOTNOTES
            ═══════════════════════════════════════════════════ */}
            {displayedMethods && displayedMethods.length > 0 && (
                <section className="report-section report-methods-section">
                    <h2 className="report-section-title">{T('analyticalMethods', 'Analytical Methods')}</h2>
                    <table className="report-methods-table">
                        <thead>
                            <tr>
                                <th>{T('parameter', 'Parameter')}</th>
                                <th>{T('method', 'Method')}</th>
                                <th>{T('standard', 'Standard')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {displayedMethods.map((m, i) => (
                                <tr key={i}>
                                    <td>{m.paramName}</td>
                                    <td>{m.method}</td>
                                    <td>{m.standard || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}

            {/* ═══════════════════════════════════════════════════
                8. FOOTER: SIGNATURE, APPROVAL, DISCLAIMER
            ═══════════════════════════════════════════════════ */}
            <footer className="report-footer-section">
                {v2 && (
                    <div className="report-methodology-note" data-testid="report-deviations">
                        <strong>{v2.text.deviations}:</strong> {v2.deviations.length ? v2.deviations.join('; ') : v2.text.noneRecorded}
                    </div>
                )}
                <div className="report-methodology-note">
                    <strong>{v2 ? `${v2.text.generalNote}:` : 'General Note:'}</strong> {presentation ? [presentation.qcStatement, presentation.basisStatement].filter(Boolean).join(' ') : <>{data.qcStatement || (data.qcWarnings?.length ? data.qcWarningStatement : 'All analyses were performed according to standard laboratory protocols.')}
                    Results are reported on an air-dry fine-earth (&lt;2 mm) basis unless otherwise indicated.</>}
                </div>

                {/* Approval Trail (SD-17: Separated Episodes on Certificate) */}
                {approvalPasses.length > 1 ? (
                    <div className="report-approval-trail space-y-1.5 my-2 p-2.5 bg-gray-50 rounded border border-gray-200">
                        <div className="font-bold text-xs text-gray-800 uppercase tracking-wider">{presentation ? presentation.approvalPassesTitle : 'Analytical Approval Passes:'}</div>
                        {approvalPasses.map(ep => (
                            <div key={ep.episodeNumber} className="text-xs text-gray-700 flex justify-between">
                                <span className="font-semibold">{ep.label}:</span>
                                <span>
                                    {presentation ? ep.text : ep.approvedAt ? `Approved by ${ep.approvedBy || 'Manager'} on ${fmtDate(ep.approvedAt)}` : 'In Progress / Current Pass'}
                                </span>
                            </div>
                        ))}
                    </div>
                ) : sample?.approvedBy ? (
                    <div className="report-approval-trail">
                        <span className="approval-label">{v2 ? `${v2.text.resultsApproved}:` : 'Results Approved:'}</span>
                        <span className="approval-value">{presentation ? presentation.approvalName : sample.approvedBy}{sample.approvedAt ? ` — ${fmtDate(sample.approvedAt)}` : ''}</span>
                    </div>
                ) : null}

                {/* Signature Block */}
                <div className="report-signature-block">
                    <div className="signature-column">
                        <div className="signature-signed-area">
                            <div className="signature-name">{presentation ? presentation.approvalName : signedBy?.name || 'Laboratory Manager'}</div>
                            <div className="signature-esign">{`✓ ${T('electronicallySigned', 'Electronically Signed')}`}</div>
                        </div>
                        <div className="signature-rule"></div>
                        <div className="signature-title">{presentation ? presentation.approvalRole : signedBy?.title || 'Laboratory Manager'}</div>
                    </div>
                    <div className="signature-column">
                        <div className="signature-signed-area">
                            <div className="signature-date-value">{fmtDate(signedBy?.date || reportDate)}</div>
                        </div>
                        <div className="signature-rule"></div>
                        <div className="signature-title">{T('date', 'Date')}</div>
                    </div>
                </div>

                <div className="report-disclaimer">
                    {v2 ? <p>{v2.text.disclaimer}</p> : <p>
                        This report relates only to the sample(s) tested. Results should not be used as the sole basis for
                        soil management decisions. For site-specific recommendations, consult a qualified agronomist.
                    </p>}
                    <p>
                        {lab?.name && `© ${new Date().getFullYear()} ${lab.name}. `}
                        {T('confidential', 'This report is confidential and intended for the named recipient only.')}
                    </p>
                </div>

                <div className="report-generation-info">
                    {`${T('generatedOn', 'Report generated on')} `}{fmtDate(reportDate)} · {lab?.name || 'Laboratory'} · SoilFER LIMS v{presentation ? presentation.appVersion : generated?.version || '1.0'}
                </div>
            </footer>
        </div>
    );
};

export default ReportContent;
