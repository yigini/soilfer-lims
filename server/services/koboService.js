/**
 * KoboToolbox API Service
 * Handles direct integration with Kobo forms for field sample data collection
 */
const axios = require('axios');

class KoboService {
    /**
     * Helper for resilient HTTP GET requests with exponential backoff retry.
     */
    async _requestWithRetry(url, options, maxRetries = 3) {
        let attempt = 0;
        while (attempt < maxRetries) {
            try {
                return await axios.get(url, { ...options, timeout: options.timeout || 30000 });
            } catch (err) {
                attempt++;
                const status = err.response?.status;
                const isTransient = !status || status >= 500 || status === 429;
                if (attempt >= maxRetries || !isTransient) {
                    throw err;
                }
                const backoffMs = Math.min(1000 * Math.pow(2, attempt - 1), 8000);
                console.warn(`[KOBO] Transient error on attempt ${attempt}/${maxRetries}. Retrying in ${backoffMs}ms.`);
                await new Promise(resolve => setTimeout(resolve, backoffMs));
            }
        }
    }

    /**
     * Fetch submissions from a Kobo form with pagination and timeout
     * @param {string} serverUrl - Kobo server URL (e.g., https://kf.kobotoolbox.org)
     * @param {string} formId - Kobo asset UID
     * @param {string} apiToken - API token for authentication
     * @param {string} since - Optional: Only fetch submissions after this ID
     * @returns {Promise<Array>} Array of submissions
     */
    async fetchSubmissions(serverUrl, formId, apiToken, since = null) {
        try {
            const url = `${serverUrl}/api/v2/assets/${formId}/data.json`;
            const PAGE_SIZE = 1000;
            let start = 0;
            let allSubmissions = [];
            let hasMore = true;

            while (hasMore) {
                const params = {
                    limit: PAGE_SIZE,
                    start: start
                };
                if (since) {
                    params.query = JSON.stringify({ _id: { $gt: parseInt(since) } });
                }

                const response = await this._requestWithRetry(url, {
                    headers: { 'Authorization': `Token ${apiToken}` },
                    params,
                    timeout: 30000
                });

                const results = response.data.results || [];
                allSubmissions = allSubmissions.concat(results);

                if (results.length < PAGE_SIZE || !response.data.next) {
                    hasMore = false;
                } else {
                    start += PAGE_SIZE;
                }
            }

            console.log(`[KOBO] Total ${allSubmissions.length} submissions fetched from form ${formId}`);
            return allSubmissions;
        } catch (error) {
            console.error('[KOBO] Error fetching submissions.');
            throw new Error(`Failed to fetch Kobo submissions: ${error.response?.data?.detail || error.message}`);
        }
    }

    /**
     * Every submission of a form with only its id and "Validation" status (light, paginated).
     * @returns {Promise<Array<{_id:number,_validation_status:object}>>}
     */
    async fetchValidationIndex(serverUrl, formId, apiToken) {
        const url = `${serverUrl}/api/v2/assets/${formId}/data.json`;
        const PAGE_SIZE = 5000;
        let start = 0;
        const rows = [];
        for (;;) {
            const response = await this._requestWithRetry(url, {
                headers: { 'Authorization': `Token ${apiToken}` },
                params: { limit: PAGE_SIZE, start, fields: JSON.stringify(['_id', '_validation_status', '_uuid']) },
                timeout: 60000
            });
            const results = response.data.results || [];
            rows.push(...results);
            // A server may cap the page below PAGE_SIZE: only `next` says whether the form has more rows.
            if (!results.length || !response.data.next) break;
            start += results.length;
        }
        return rows;
    }

    /** Full submissions for the given ids (in chunks). */
    async fetchSubmissionsByIds(serverUrl, formId, apiToken, ids) {
        const url = `${serverUrl}/api/v2/assets/${formId}/data.json`;
        const out = [];
        for (let i = 0; i < ids.length; i += 200) {
            const chunk = ids.slice(i, i + 200).map(Number);
            const response = await this._requestWithRetry(url, {
                headers: { 'Authorization': `Token ${apiToken}` },
                params: { limit: 1000, query: JSON.stringify({ _id: { $in: chunk } }) },
                timeout: 30000
            });
            out.push(...(response.data.results || []));
        }
        return out;
    }

    /**
     * Test connection to Kobo API
     * @param {string} serverUrl - Kobo server URL
     * @param {string} formId - Kobo asset UID
     * @param {string} apiToken - API token
     * @returns {Promise<{success: boolean, formName?: string, submissionCount?: number, error?: string}>}
     */
    async testConnection(serverUrl, formId, apiToken) {
        return require('./koboConnectionTest').testKoboConnection(serverUrl, formId, apiToken);
    }

    /**
     * Get form field structure for mapping
     * @param {string} serverUrl - Kobo server URL
     * @param {string} formId - Kobo asset UID
     * @param {string} apiToken - API token
     * @returns {Promise<Array>} Array of field definitions
     */
    async getFormFields(serverUrl, formId, apiToken) {
        try {
            const url = `${serverUrl}/api/v2/assets/${formId}/`;

            const response = await axios.get(url, {
                headers: {
                    'Authorization': `Token ${apiToken}`
                }
            });

            const content = response.data.content || {};
            const survey = content.survey || [];

            const fields = survey
                .filter(item => item.type !== 'begin_group' && item.type !== 'end_group')
                .map(item => ({
                    name: item.name || item.$autoname,
                    type: item.type,
                    label: item.label?.[0] || item.name
                }));

            return fields;
        } catch (error) {
            console.error('[KOBO] Error getting form fields.');
            throw new Error(`Failed to get form fields: ${error.message}`);
        }
    }

    /**
     * Get nested value from object using path notation
     * e.g., "soilFER_collect/soil_description_sampling/Site_identification/site_id"
     */
    getNestedValue(obj, path) {
        if (!path) return undefined;

        // Try direct key first
        if (obj[path] !== undefined) return obj[path];

        // Try nested path with /
        const parts = path.split('/');
        let value = obj;
        for (const part of parts) {
            if (value === undefined || value === null) return undefined;
            value = value[part];
        }
        return value;
    }

    /**
     * Find value in submission by checking multiple possible field paths
     */
    _findValueExact(submission, keys, possiblePaths) {
        for (const path of possiblePaths) {
            for (const key of keys) {
                if (key === path || key.endsWith('/' + path)) {
                    const val = submission[key];
                    if (val !== undefined && val !== null && val !== '') return val;
                }
            }
        }
        return undefined;
    }

    findValue(submission, possiblePaths) {
        const keys = Object.keys(submission);
        const exact = this._findValueExact(submission, keys, possiblePaths);
        if (exact !== undefined) return exact;
        // Forms often differ only in letter case (barcode_D1, Site_ID): match those
        // too, but only after no exact match was found for any of the names.
        for (const path of possiblePaths) {
            const lower = String(path).toLowerCase();
            for (const key of keys) {
                const k = key.toLowerCase();
                if (k === lower || k.endsWith('/' + lower)) {
                    const val = submission[key];
                    if (val !== undefined && val !== null && val !== '') {
                        return val;
                    }
                }
            }
        }
        return undefined;
    }

    /**
     * Transform Kobo submission to LIMS sample format
     * Handles nested Kobo field paths automatically
     */
    transformSubmission(submission, fieldMapping, labId) {
        const profileSource = require('./koboProfileService');
        profileSource.validateMapping(fieldMapping);
        // Find values using flexible path matching
        const findField = (fieldNames) => {
            for (const name of fieldNames) {
                const value = this.findValue(submission, [name]);
                if (value !== undefined) return value;
            }
            return '';
        };

        // Extract key fields handling nested paths
        const sitePath = fieldMapping?.profileReference?.sitePath;
        const siteId = sitePath ? require('./profileIdentityService').scalar(profileSource.exactValue(submission, sitePath), 255, true) : require('./profileIdentityService').scalar(findField(['site_id', 'codigo_sitio']), 255, true) ?? '';
        const barcodeD1 = String(findField(['barcode_d1', 'codigo_barras_p1', 'barcode_d1_scan']) || '').trim();
        const barcodeD2 = String(findField(['barcode_d2', 'codigo_barras_p2', 'barcode_d2_scan']) || '').trim();
        const samplingSucceeded = String(findField(['sampling_succeeded', 'muestreo_exitoso']) || '').toLowerCase() === 'yes';
        const d1Text = String(findField(['d1_text', 'd1_texto']) || '').trim();
        const d2Text = String(findField(['d2_text', 'd2_texto']) || '').trim();

        // Get coordinates from _geolocation or geopoint field
        let lat = null, lng = null;
        if (submission._geolocation && Array.isArray(submission._geolocation)) {
            lat = profileSource.optionalNumber(submission._geolocation[0], -90, 90);
            lng = profileSource.optionalNumber(submission._geolocation[1], -180, 180);
        } else {
            const geopoint = findField(['geopoint', 'gps']);
            if (geopoint && typeof geopoint === 'string') {
                const parts = geopoint.split(' ');
                lat = profileSource.optionalNumber(parts[0], -90, 90);
                lng = profileSource.optionalNumber(parts[1], -180, 180);
            }
        }

        // Collection date
        const profileEvidence = profileSource.extractEvidence(submission, fieldMapping, siteId);
        const collectedAt = profileEvidence.collectedAt;
        // Comparison-only legacy facts: do not turn interview/submission dates or missing GPS into source observations.
        const legacyFingerprintFacts = {lat: lat ?? 0, lng: lng ?? 0, collected_at: submission.today || submission.start || submission._submission_time || null};

        // Validate sample ID
        const isValidSampleId = (id) => {
            if (!id || id.length < 3) return false;
            if (id.startsWith('http://') || id.startsWith('https://')) return false;
            if (id.includes('.org') || id.includes('.com') || id.includes('.net')) return false;
            // Skip numeric-only IDs like "1", "2" (test data)
            if (/^\d+$/.test(id) && id.length < 5) return false;
            return true;
        };

        // Determine sample IDs - use barcode if valid, otherwise fallback to site_id + suffix.
        // D1 is always the topsoil sample (topsoil barcode field), D2 always the subsoil sample
        // (subsoil barcode field). The depth comes from the field the barcode was read from.
        let sampleIdD1 = isValidSampleId(barcodeD1) ? barcodeD1 : null;
        let sampleIdD2 = isValidSampleId(barcodeD2) ? barcodeD2 : null;
        const evidence = this.depthEvidence(submission, { barcodeD1: sampleIdD1, barcodeD2: sampleIdD2, d1Text, d2Text, samplingSucceeded });

        // A made-up ID (<site>_D1 / <site>_D2) only for a bag the form says was collected but has no barcode.
        // "Sampling succeeded" alone is not evidence of a subsoil sample: many sites only have topsoil.
        if (!sampleIdD1 && siteId && evidence.D1.collected) {
            sampleIdD1 = `${siteId}_D1`;
        }
        if (!sampleIdD2 && siteId && evidence.D2.collected) {
            sampleIdD2 = `${siteId}_D2`;
        }

        // Validate fallback IDs
        if (!isValidSampleId(sampleIdD1)) sampleIdD1 = null;
        if (!isValidSampleId(sampleIdD2)) sampleIdD2 = null;

        const samples = [];
        const baseData = {
            site_id: siteId,
            lat: lat,
            lng: lng,
            collected_at: collectedAt,
            kobo_submission_id: submission._id,
            kobo_uuid: submission._uuid,
            submission_time: submission._submission_time,
            labId: labId,
            attachments: submission._attachments || [],
            raw_data: submission,  // Store ALL Kobo data
            legacyFingerprintFacts
        };

        if (sampleIdD1) {
            samples.push({
                ...baseData,
                original_id: sampleIdD1,
                depth: 'D1',
                depthEvidence: evidence.D1,
                profileEvidence: profileSource.extractEvidence(submission, fieldMapping, siteId, 'D1')
            });
        }

        if (sampleIdD2) {
            samples.push({
                ...baseData,
                original_id: sampleIdD2,
                depth: 'D2',
                depthEvidence: evidence.D2,
                profileEvidence: profileSource.extractEvidence(submission, fieldMapping, siteId, 'D2')
            });
        }

        return samples;
    }

    /**
     * Evidence, per depth, that the field team collected a sample (D1 = topsoil, D2 = subsoil).
     * A depth counts as collected when the submission has its barcode, its depth label
     * (d1_text / d2_text), or an explicit "yes" to a "can you collect a SUBSOIL sample" question.
     * For topsoil, "sampling succeeded = yes" also counts: every sampled site has a topsoil sample.
     * Returns { D1: {...}, D2: {...} } with collected (boolean) and the facts it was decided from.
     */
    depthEvidence(submission, known = {}) {
        const findField = names => { for (const n of names) { const v = this.findValue(submission || {}, [n]); if (v !== undefined) return v; } return ''; };
        const barcodeD1 = known.barcodeD1 !== undefined ? known.barcodeD1 : String(findField(['barcode_d1', 'codigo_barras_p1', 'barcode_d1_scan']) || '').trim();
        const barcodeD2 = known.barcodeD2 !== undefined ? known.barcodeD2 : String(findField(['barcode_d2', 'codigo_barras_p2', 'barcode_d2_scan']) || '').trim();
        const d1Text = known.d1Text !== undefined ? known.d1Text : String(findField(['d1_text', 'd1_texto']) || '').trim();
        const d2Text = known.d2Text !== undefined ? known.d2Text : String(findField(['d2_text', 'd2_texto']) || '').trim();
        const samplingSucceeded = known.samplingSucceeded !== undefined ? known.samplingSucceeded
            : String(findField(['sampling_succeeded', 'muestreo_exitoso']) || '').toLowerCase() === 'yes';
        // "Can you collect a SUBSOIL sample at <location>?" answers, whatever the location suffix.
        const answers = [];
        for (const [key, value] of Object.entries(submission || {})) {
            const name = key.split('/').pop().toLowerCase();
            if (!/^(subsoil|subsuelo)(_|$)/.test(name)) continue;
            const answer = String(value == null ? '' : value).trim().toLowerCase();
            if (['yes', 'si', 'sí', 'oui', 'sim', 'true', '1'].includes(answer)) answers.push('yes');
            else if (['no', 'non', 'não', 'nao', 'false', '0'].includes(answer)) answers.push('no');
        }
        const subsoilAnswer = answers.includes('yes') ? 'yes' : (answers.length ? 'no' : null);
        return {
            D1: {
                collected: Boolean(barcodeD1 || d1Text || samplingSucceeded),
                barcode: Boolean(barcodeD1), depthLabel: Boolean(d1Text), collectedAnswer: samplingSucceeded ? 'yes' : null
            },
            D2: {
                collected: Boolean(barcodeD2 || d2Text || subsoilAnswer === 'yes'),
                barcode: Boolean(barcodeD2), depthLabel: Boolean(d2Text), collectedAnswer: subsoilAnswer
            }
        };
    }
}

module.exports = new KoboService();
