const crypto = require('crypto');
const prisma = require('../prisma');
const { createSample } = require('../services/sampleStateService');
const rules = require('../services/workflowStateRules');
const { hasPermission } = require('../config/roles');
const historical = require('../services/historicalImportService');

/** Parses a CSV (comma, semicolon or tab) into headers and rows. */
function parseCsv(csvText) {
    const { headers, rows } = historical.readDelimited(csvText);
    return { headers, rows };
}

const labIdOf = async (req, labId) => {
    const wanted = labId || req.user?.labId;
    const lab = typeof wanted === 'string' && wanted ? await prisma.lab.findFirst({ where: { OR: [{ id: wanted }, { code: wanted }] }, select: { id: true } }) : null;
    return lab?.id || null;
};

/**
 * POST /api/import/preview
 * Reads the whole CSV and suggests what each column is. Returns every row: the page sends them back
 * in parts, first to check them and then to save them.
 */
exports.previewCsv = async (req, res) => {
    const { csvText } = req.body;
    if (!csvText) {
        return res.status(400).json({ error: 'csvText is required.' });
    }

    try {
        const { headers, rows, delimiter } = historical.readDelimited(csvText);
        if (headers.length === 0) {
            return res.status(400).json({ error: 'No valid CSV headers found.' });
        }
        const problems = historical.headerProblems(headers);
        if (problems.empty || problems.repeated.length) {
            return res.status(422).json({ error: problems.empty ? 'Every column needs a name in the first row.' : `Column names are repeated: ${problems.repeated.join(', ')}`,
                code: problems.empty ? 'IMPORT_HEADER_EMPTY' : 'IMPORT_HEADER_REPEATED', columns: problems.repeated });
        }
        if (rows.length > historical.MAX_ROWS) {
            return res.status(413).json({ error: `Too many rows: ${rows.length} (at most ${historical.MAX_ROWS}).`, code: 'IMPORT_TOO_MANY_ROWS', count: rows.length, limit: historical.MAX_ROWS });
        }
        const labId = await labIdOf(req, req.body.labId);
        if (labId) rules.assertScope(req.user, { assignedLab: labId });
        const catalogue = await historical.catalogueFor(labId);
        res.json({
            headers, delimiter,
            decimal: historical.guessDecimal(rows),
            rows,
            previewRows: rows.slice(0, 10),
            totalRows: rows.length,
            ...catalogue,
            suggestedMappings: await historical.suggestedMappings(headers, labId),
            suggestions: historical.suggest(headers, catalogue.analyses, catalogue.methods)
        });
    } catch (error) {
        console.error('[previewCsv] Error:', error);
        const mapped = rules.mapStateError(error);
        res.status(mapped.statusCode || 500).json({ error: mapped.statusCode ? mapped.message : 'Failed to preview CSV', ...(mapped.code && { code: mapped.code }) });
    }
};

/**
 * Historical import with checks (`checked: true`), used by the import page.
 * `dryRun: true` only checks, for the whole file. Otherwise it saves the rows of one part: samples with
 * an error, or whose code already exists, are left out with the reason and never changed.
 */
async function importChecked(req, res) {
    const { sampleIdColumn, columnMappings, rows, fieldColumns = {}, decimal = '.', projectCode, dryRun = false } = req.body;
    const user = req.user, importId = String(req.body.importId || '');
    const fail = (status, code, error) => res.status(status).json({ error, code });
    const limit = dryRun ? historical.MAX_ROWS : historical.MAX_SAVE_ROWS;
    if (rows.length > limit) return fail(413, 'IMPORT_TOO_MANY_ROWS', `Too many rows in one request: ${rows.length} (at most ${limit}).`);
    if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return fail(400, 'IMPORT_ROWS_INVALID', 'Each row must be an object.');
    if (!['.', ','].includes(decimal)) return fail(400, 'IMPORT_DECIMAL_INVALID', 'Choose the decimal separator of the file.');
    if (!dryRun && !/^[A-Za-z0-9-]{8,64}$/.test(importId)) return fail(400, 'IMPORT_ID_REQUIRED', 'The import needs an identifier.');
    if (!hasPermission(user, 'RECEIVE_SAMPLE')) throw new rules.TransitionError('Historical import is not authorized.', 403, 'LEGACY_IMPORT_NOT_AUTHORIZED');
    const labId = await labIdOf(req, req.body.labId);
    if (!labId) throw new rules.TransitionError('Choose a laboratory for the import.', 400, 'IMPORT_LAB_REQUIRED');
    rules.assertScope(user, { assignedLab: labId });
    const importingActor = rules.actorName(user), sourceFile = String(req.body.sourceFile || '').slice(0, 200) || null;

    const read = async db => {
        const project = await historical.resolveImportProject(db, { projectCode, user, labId });
        const columns = await historical.resolveColumns(db, { labId, columnMappings, fieldColumns, sampleIdColumn });
        return { project, samples: await historical.assessRows(db, { rows, importId, sampleIdColumn, fieldColumns, columns, decimal }) };
    };
    const outcome = samples => ({
        rejected: samples.filter(sample => sample.errors.length).map(({ row, originalId, errors }) => ({ row, originalId, errors })),
        warnings: samples.filter(sample => !sample.errors.length && sample.warnings.length).map(({ row, originalId, warnings }) => ({ row, originalId, warnings }))
    });
    if (dryRun) {
        const { samples } = await read(prisma), good = samples.filter(sample => !sample.errors.length);
        return res.json({ success: true, dryRun: true, readySamples: good.length, readyResults: good.reduce((sum, sample) => sum + sample.values.length, 0),
            readyRows: good.map(sample => sample.row), ...outcome(samples) });
    }

    const now = new Date();
    const saved = await prisma.$transaction(async tx => {
        const { project, samples } = await read(tx);
        let importedSamples = 0, importedResults = 0;
        for (const sample of samples) {
            if (sample.errors.length || sample.alreadySaved) continue;
            const id = crypto.randomUUID();
            const { latitude, longitude, depthTopCm, depthBottomCm, collectionDate, siteName } = sample;
            await createSample({
                id, originalId: sample.originalId, status: 'APPROVED', assignedLab: labId,
                ...(project && { projectCode: project.code, projectId: project.id }),
                latitude, longitude, depthTopCm, depthBottomCm, siteName,
                ...(latitude !== null && { locationSource: 'CLIENT_MANIFEST' }),
                metadata: JSON.stringify({ origin: 'HISTORICAL', ...(collectionDate && { collectionDate }), ...(latitude !== null && { gpsX: longitude, gpsY: latitude }) }),
                receptionData: JSON.stringify({ isLegacy: true, importedAt: now, importedBy: importingActor, importId, sourceFile, sourceRow: sample.row,
                    // What the file said, before any change of unit.
                    recorded: sample.values.map(value => ({ analysisCode: value.analysisCode, ...value.recorded })) })
            }, 'system:legacy-import', { tx, context: 'legacy-import', importingUser: user });
            importedSamples++;
            for (const value of sample.values) {
                await require('../services/resultWriteService').writeResult(tx, {
                    sampleId: id, actor: user, source: 'legacy-import', now,
                    measurement: { param: value.analysisCode, value: value.value, unit: value.unit, methodologyId: value.methodologyId, replicateNo: 1 }
                });
                importedResults++;
            }
        }
        if (importedSamples) await tx.auditLog.create({ data: { id: crypto.randomUUID(), entity: 'LEGACY_IMPORT', entityId: importId, action: 'IMPORT_LEGACY_DATA',
            labId, performedBy: importingActor, timestamp: now,
            details: `Imported ${importedSamples} historical samples and ${importedResults} results with provenance IMPORTED${sourceFile ? ` from ${sourceFile}` : ''}` } });
        return { importedSamples, importedResults, alreadySaved: samples.filter(sample => sample.alreadySaved).length,
            alreadySavedResults: samples.reduce((sum, sample) => sum + (sample.alreadySaved ? sample.values.length : 0), 0), ...outcome(samples) };
    }, { timeout: 120000, maxWait: 15000 });
    res.json({ success: true, importId, ...saved });
}

/**
 * POST /api/import/execute
 * Strictly validates that EVERY mapped column has an analysis, a method, and a controlled unit.
 * Imports results with provenance: 'IMPORTED'.
 */
exports.executeImport = async (req, res) => {
    const { sampleIdColumn, labId, columnMappings, rows } = req.body;
    const user = req.user;

    if (!sampleIdColumn) {
        return res.status(400).json({ error: 'sampleIdColumn is required.' });
    }
    if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ error: 'No data rows provided for import.' });
    }
    if (!Array.isArray(columnMappings) || columnMappings.length === 0) {
        return res.status(400).json({
            error: 'A CSV cannot be imported without every column mapped to an analysis, a method and a controlled unit.'
        });
    }

    // 1. Validate mandatory mapping for every column
    for (const mapping of columnMappings) {
        if (!mapping.column) {
            return res.status(400).json({ error: 'Each mapping must specify a column name.' });
        }
        if (!mapping.analysisCode || !mapping.methodologyId || !mapping.unitCode) {
            return res.status(400).json({
                error: `A CSV cannot be imported without every column mapped to an analysis, a method and a controlled unit. Column '${mapping.column}' is missing required mapping.`
            });
        }
    }

    try {
        if (req.body.checked === true) return await importChecked(req, res);
        // Verify that mapped analyses, methods, and units exist in the system
        const analysisCodes = [...new Set(columnMappings.map(m => m.analysisCode))];
        const methodIds = [...new Set(columnMappings.map(m => m.methodologyId))];
        const unitCodes = [...new Set(columnMappings.map(m => m.unitCode))];

        const existingAnalyses = await prisma.analysis.findMany({
            where: { code: { in: analysisCodes } },
            select: { code: true }
        });
        const existingAnalysisCodes = new Set(existingAnalyses.map(a => a.code));

        for (const code of analysisCodes) {
            if (!existingAnalysisCodes.has(code)) {
                return res.status(400).json({
                    error: `A CSV cannot be imported without every column mapped to an analysis, a method and a controlled unit. Analysis code '${code}' does not exist in catalogue.`
                });
            }
        }

        const existingUnits = await prisma.unit.findMany({
            where: { code: { in: unitCodes } },
            select: { code: true }
        });
        const existingUnitCodes = new Set(existingUnits.map(u => u.code));

        for (const uCode of unitCodes) {
            if (!existingUnitCodes.has(uCode)) {
                return res.status(400).json({
                    error: `A CSV cannot be imported without every column mapped to an analysis, a method and a controlled unit. Unit code '${uCode}' does not exist in controlled units.`
                });
            }
        }

        const existingMethods = await prisma.methodology.findMany({
            where: { id: { in: methodIds } },
            select: { id: true }
        });
        const existingMethodIds = new Set(existingMethods.map(m => m.id));

        for (const mId of methodIds) {
            if (!existingMethodIds.has(mId)) {
                // Check if it exists in MethodReference
                const ref = await prisma.methodReference.findUnique({ where: { id: mId } });
                if (!ref) {
                    return res.status(400).json({
                        error: `A CSV cannot be imported without every column mapped to an analysis, a method and a controlled unit. Methodology ID '${mId}' does not exist.`
                    });
                }
            }
        }

        // 2. Perform import
        const targetLabId = labId || user?.labId;
        if (typeof targetLabId !== 'string' || !targetLabId.trim()) {
            throw new rules.TransitionError('Choose a laboratory for the import.', 400, 'IMPORT_LAB_REQUIRED');
        }
        if (!hasPermission(user, 'RECEIVE_SAMPLE')) {
            throw new rules.TransitionError('Historical import is not authorized.', 403, 'LEGACY_IMPORT_NOT_AUTHORIZED');
        }
        const importingActor = rules.actorName(user);
        rules.assertScope(user, { assignedLab: targetLabId });
        let importedSamplesCount = 0;
        let importedResultsCount = 0;
        const now = new Date();

        await prisma.$transaction(async tx => {
            if (!await tx.lab.findUnique({ where: { id: targetLabId } })) {
                throw new rules.TransitionError('Import laboratory not found.', 400, 'IMPORT_LAB_NOT_FOUND');
            }
            for (const row of rows) {
                const rawSampleId = row[sampleIdColumn];
                if (!rawSampleId) continue;

                const sampleCode = String(rawSampleId).trim();
                let sample = await tx.sample.findFirst({
                    where: { OR: [{ id: sampleCode }, { originalId: sampleCode }] }
                });

                if (!sample) {
                    sample = await createSample({
                            id: sampleCode,
                            originalId: sampleCode,
                            status: 'APPROVED',
                            labId: targetLabId,
                            assignedLab: targetLabId,
                            receptionData: JSON.stringify({
                                isLegacy: true,
                                importedAt: now,
                                importedBy: importingActor
                            })
                    }, 'system:legacy-import', { tx, context: 'legacy-import', importingUser: user });
                    importedSamplesCount++;
                }
                rules.assertScope(user, sample);

                // Create imported results for each mapped column
                for (const map of columnMappings) {
                    const cellVal = row[map.column];
                    if (cellVal === undefined || cellVal === null || String(cellVal).trim() === '') continue;

                    await require('../services/resultWriteService').writeResult(tx, {
                        sampleId: sample.id, actor: user, source: 'legacy-import', now,
                        measurement: { param: map.analysisCode, value: cellVal, unit: map.unitCode,
                            methodologyId: map.methodologyId, replicateNo: 1,
                            ...(Object.hasOwn(map, 'batchId') && { batchId: map.batchId }) }
                    });
                    importedResultsCount++;
                }
            }

            // Audit Log
            await tx.auditLog.create({
                data: {
                    id: crypto.randomUUID(),
                    entity: 'LEGACY_IMPORT',
                    entityId: `IMPORT-${Date.now()}`,
                    action: 'IMPORT_LEGACY_DATA',
                    details: `Imported ${importedSamplesCount} historical samples and ${importedResultsCount} results with provenance IMPORTED`,
                    performedBy: importingActor,
                    timestamp: now
                }
            });

        }, { timeout: 120000, maxWait: 15000 });

        res.json({
            success: true,
            message: `Successfully imported ${importedSamplesCount} samples and ${importedResultsCount} results.`,
            importedSamples: importedSamplesCount,
            importedResults: importedResultsCount
        });
    } catch (error) {
        console.error('[executeImport] Error:', error);
        const mapped = rules.mapStateError(error);
        res.status(mapped.statusCode || 500).json({ error: 'Failed to execute legacy import: ' + mapped.message,
            ...(mapped.code && { code: mapped.code }), ...(mapped.details?.column && { column: mapped.details.column }) });
    }
};

exports.parseCsv = parseCsv;
