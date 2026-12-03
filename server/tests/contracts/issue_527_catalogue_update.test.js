const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const catalogue = require('../../seeds/data/catalogue.json');
const displayNames = require('../../data/analysisDisplayNames.json');
const { installCatalogue527, MARKER, NEW_ANALYSES, NEW_METHODS_ON_EXISTING } = require('../../scripts/install_catalogue_527');

const directory = path.resolve(__dirname, '../.tmp');
const owned = [];
const analysis = code => catalogue.analyses.find(row => row.code === code);
const methodsOf = code => catalogue.methodologies.filter(row => row.analysisCode === code);
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function copyOfTestDatabase() {
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `issue527_${crypto.randomUUID()}.db`);
    owned.push(file);
    const source = new Database(process.env.DATABASE_PATH, { readonly: true, fileMustExist: true });
    try { await source.backup(file); } finally { source.close(); }
    return file;
}

// Put a copy back the way an installation from before #527 looks.
function ageCatalogue(file, extra = () => {}) {
    const db = new Database(file);
    try {
        db.pragma('foreign_keys = ON');
        db.transaction(() => {
            const newMethodIds = catalogue.methodologies
                .filter(row => (NEW_ANALYSES.includes(row.analysisCode) && row.id !== 'MEHLICH3_ZN') || NEW_METHODS_ON_EXISTING.includes(row.id))
                .map(row => row.id);
            for (const id of newMethodIds) db.prepare('DELETE FROM Methodology WHERE id = ?').run(id);
            db.prepare("UPDATE Methodology SET analysisCode = 'EXT_ZN', isDefault = 0 WHERE id = 'MEHLICH3_ZN'").run();
            for (const code of NEW_ANALYSES) db.prepare('DELETE FROM Analysis WHERE code = ?').run(code);
            db.prepare("UPDATE Analysis SET name = 'Soil pH (1:2.5 Water)', description = 'Soil pH (1:2.5 Water) standard determination' WHERE code = 'PH_H2O'").run();
            db.prepare("UPDATE Analysis SET status = 'active' WHERE code = 'totalCarbonateEquivalent'").run();
            db.prepare("UPDATE Methodology SET standard = 'ISO 10693:1995' WHERE id = 'ISO_10693_CALCIMETER'").run();
            db.prepare('DELETE FROM "_schema_migrations" WHERE id = ?').run(MARKER);
            extra(db);
        })();
    } finally { db.close(); }
    return file;
}

// Every statement below is literal SQL, so the workflow-write scanner can read it.
function read(file, query) {
    const db = new Database(file, { readonly: true });
    try { return query(db); } finally { db.close(); }
}

afterAll(() => {
    for (const file of owned) {
        if (path.dirname(file) !== directory || !path.basename(file).startsWith('issue527_')) throw Error('Unexpected owned fixture path');
        for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true });
    }
});

describe('#527 catalogue: names and SoilFER parameters in the shipped catalogue', () => {
    test('Soil pH (Water) keeps its code; the ratio stays in each method name', () => {
        expect(analysis('PH_H2O').name).toBe('Soil pH (Water)');
        expect(displayNames.PH_H2O).toBe('Soil pH (Water)');
        expect(methodsOf('PH_H2O').map(row => row.name)).toEqual(['GLOSOLAN Potentiometry (1:2.5 H₂O)', 'ISO 10390 Potentiometry (1:5 H₂O)']);
    });

    test('the new SoilFER properties are active, named and have methods', () => {
        const expected = {
            TOT_C: ['Total Carbon (TotC)', 'g/kg', 4], TOT_S: ['Total Sulfur (TotS)', 'g/kg', 3],
            EXT_AL_OX: ['Extractable Aluminum (Al, Oxalate)', 'g/kg', 3], EXT_FE_OX: ['Extractable Iron (Fe, Oxalate)', 'g/kg', 3],
            P_OXALATE: ['Extractable Phosphorus (P, Oxalate)', 'mg/kg', 3], EXT_ZN_M3: ['Extractable Zinc (Zn, Mehlich-3)', 'mg/kg', 1],
            EXT_NI: ['Extractable Nickel (Ni, DTPA)', 'mg/kg', 2], EXT_PB: ['Extractable Lead (Pb, DTPA)', 'mg/kg', 2],
            EXT_CD: ['Extractable Cadmium (Cd, DTPA)', 'mg/kg', 2]
        };
        expect(Object.keys(expected).sort()).toEqual([...NEW_ANALYSES].sort());
        for (const [code, [name, unit, methodCount]] of Object.entries(expected)) {
            const row = analysis(code);
            expect({ code, name: row.name, unit: row.unitCode, status: row.status, display: displayNames[code] })
                .toEqual({ code, name, unit, status: 'active', display: name });
            expect(row.validation.min).toBeLessThan(row.validation.max);
            expect(methodsOf(code)).toHaveLength(methodCount);
            expect(methodsOf(code).filter(row => row.isDefault)).toHaveLength(1);
        }
        // Each method id is used once in the whole catalogue.
        const ids = catalogue.methodologies.map(row => row.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    test('oxalate and DTPA stay separate properties, and zinc by Mehlich-3 left the DTPA property', () => {
        expect(analysis('EXT_FE').name).toBe('Extractable Iron (Fe, DTPA)');
        expect(methodsOf('EXT_FE_OX').every(row => row.name.includes('Oxalate'))).toBe(true);
        expect(methodsOf('EXT_ZN').every(row => row.name.includes('DTPA'))).toBe(true);
        expect(catalogue.methodologies.find(row => row.id === 'MEHLICH3_ZN').analysisCode).toBe('EXT_ZN_M3');
        for (const element of ['CU', 'FE', 'MN', 'ZN']) {
            expect(methodsOf(`EXT_${element}`).map(row => row.id)).toEqual([`ISO_14870_${element}`, `ISO_14870_${element}_ICP`, `ISO_14870_${element}_FAAS`]);
        }
    });

    test('each carbonate and total carbon property is offered once', () => {
        expect(analysis('totalCarbonateEquivalent').status).toBe('inactive');
        expect(analysis('carbonTotal').status).toBe('inactive');
        expect(methodsOf('CACO3').map(row => row.name)).toEqual([
            'ISO 10693 Bernard Calcimeter Volumetry', 'Standard Acid Neutralization Back-Titration',
            'GLOSOLAN Acid Dissolution (Excess HCl), NaOH Back-Titration', 'Pressure Calcimetry (HCl/FeCl₂, Sealed Vessel)', 'Gravimetric CO₂ Loss (3 M HCl)'
        ]);
        expect(catalogue.methodologies.find(row => row.id === 'ISO_10693_CALCIMETER').standard).toBe('ISO 10693:1995 / GLOSOLAN-SOP-04');
    });

    test('every startup brings existing installations up to date', () => {
        const entry = fs.readFileSync(path.resolve(__dirname, '../../../docker-entrypoint.sh'), 'utf8');
        expect(entry).toContain('node scripts/install_catalogue_527.js --db "${DATABASE_PATH:-$DB_FILE}" --apply');
        expect(entry.indexOf('install_catalogue_527')).toBeLessThan(entry.indexOf('exec node index.js'));
    });
});

describe('#527 catalogue update on an existing installation', () => {
    test('a catalogue that is already current is left byte for byte as it is', async () => {
        const file = await copyOfTestDatabase();
        const before = hash(file);
        expect(installCatalogue527({ dbPath: file, apply: true })).toMatchObject({ mode: 'NO_OP', state: 'COMPLETE' });
        expect(hash(file)).toBe(before);
    });

    test('an older catalogue gets the new properties once, with an audit trail, and a dry run changes nothing', async () => {
        const file = ageCatalogue(await copyOfTestDatabase());
        const before = hash(file);
        const dry = installCatalogue527({ dbPath: file });
        expect(dry).toMatchObject({ mode: 'DRY_RUN', state: 'PENDING', skipped: [] });
        expect(hash(file)).toBe(before);

        const applied = installCatalogue527({ dbPath: file, apply: true });
        expect(applied.mode).toBe('APPLIED');
        expect(applied.actions.map(action => action.kind)).toEqual(expect.arrayContaining(['ADD_ANALYSIS', 'ADD_METHOD', 'MOVE_METHOD', 'RENAME_PH', 'UPDATE_REFERENCE', 'HIDE_LEGACY']));
        const codes = read(file, db => NEW_ANALYSES.map(code => db.prepare('SELECT code, status FROM Analysis WHERE code = ?').get(code)).filter(Boolean));
        expect(codes.map(row => row.code).sort()).toEqual([...NEW_ANALYSES].sort());
        expect(codes.every(row => row.status === 'active')).toBe(true);
        for (const code of NEW_ANALYSES) {
            expect(read(file, db => db.prepare('SELECT id FROM Methodology WHERE analysisCode = ? ORDER BY id').all(code)).map(row => row.id).sort())
                .toEqual(methodsOf(code).map(row => row.id).sort());
        }
        expect(read(file, db => db.prepare("SELECT name, description FROM Analysis WHERE code = 'PH_H2O'").all())[0]).toEqual({ name: 'Soil pH (Water)', description: 'Soil pH (Water) standard determination' });
        expect(read(file, db => db.prepare("SELECT status FROM Analysis WHERE code = 'totalCarbonateEquivalent'").all())[0].status).toBe('inactive');
        expect(read(file, db => db.prepare("SELECT analysisCode FROM Methodology WHERE id = 'MEHLICH3_ZN'").all())[0].analysisCode).toBe('EXT_ZN_M3');
        expect(read(file, db => db.prepare("SELECT standard FROM Methodology WHERE id = 'ISO_10693_CALCIMETER'").all())[0].standard).toBe('ISO 10693:1995 / GLOSOLAN-SOP-04');
        expect(read(file, db => db.prepare("SELECT COUNT(*) n FROM AuditLog WHERE performedBy = 'system:issue-527'").all())[0].n).toBe(applied.actions.length);
        expect(read(file, db => db.prepare('SELECT id FROM "_schema_migrations" WHERE id = ?').all(MARKER))).toHaveLength(1);

        // Runs once: a later choice of the lab is not undone at the next restart.
        const db = new Database(file);
        try { db.prepare("UPDATE Analysis SET status = 'active' WHERE code = 'totalCarbonateEquivalent'").run(); } finally { db.close(); }
        const after = hash(file);
        expect(installCatalogue527({ dbPath: file, apply: true })).toMatchObject({ mode: 'NO_OP', state: 'COMPLETE' });
        expect(hash(file)).toBe(after);
    });

    test('a zinc method that is already in use stays where it is, and the new property gets its own copy', async () => {
        const file = ageCatalogue(await copyOfTestDatabase(), db => {
            const lab = db.prepare('SELECT id FROM Lab LIMIT 1').get();
            db.prepare("DELETE FROM LabMethodDefault WHERE labId = ? AND analysisCode = 'EXT_ZN'").run(lab.id);
            db.prepare("INSERT INTO LabMethodDefault (id, labId, analysisCode, methodologyId, updatedAt) VALUES (?, ?, 'EXT_ZN', 'MEHLICH3_ZN', ?)")
                .run(crypto.randomUUID(), lab.id, new Date().toISOString());
        });
        const applied = installCatalogue527({ dbPath: file, apply: true });
        expect(applied.actions.find(action => action.id === 'EXT_ZN_M3_MEHLICH3')).toMatchObject({ kind: 'COPY_METHOD', copyOf: 'MEHLICH3_ZN' });
        expect(read(file, db => db.prepare("SELECT analysisCode FROM Methodology WHERE id = 'MEHLICH3_ZN'").all())[0].analysisCode).toBe('EXT_ZN');
        expect(read(file, db => db.prepare("SELECT analysisCode, name, isDefault FROM Methodology WHERE id = 'EXT_ZN_M3_MEHLICH3'").all())[0])
            .toEqual({ analysisCode: 'EXT_ZN_M3', name: 'Mehlich-3 Multi-Element Micronutrient Zinc', isDefault: 1 });
    });

    test('a zinc method mapped to equipment (no foreign key) also counts as in use', async () => {
        const file = ageCatalogue(await copyOfTestDatabase(), db => {
            const lab = db.prepare('SELECT id FROM Lab LIMIT 1').get();
            db.prepare("INSERT INTO EquipmentMethodEligibility (id, labId, analysisCode, methodId, equipmentTypeRequired, isRequired) VALUES (?, ?, 'EXT_ZN', 'MEHLICH3_ZN', 'ICP', 1)")
                .run(crypto.randomUUID(), lab.id);
        });
        const applied = installCatalogue527({ dbPath: file, apply: true });
        expect(applied.actions.some(action => action.kind === 'MOVE_METHOD')).toBe(false);
        expect(applied.actions.find(action => action.id === 'EXT_ZN_M3_MEHLICH3')).toMatchObject({ kind: 'COPY_METHOD',
            keptBecause: [expect.objectContaining({ table: 'EquipmentMethodEligibility', column: 'methodId', rows: 1 })] });
        expect(read(file, db => db.prepare("SELECT analysisCode FROM Methodology WHERE id = 'MEHLICH3_ZN'").all())[0].analysisCode).toBe('EXT_ZN');
    });

    test('a pH name the lab chose itself, and a code it already uses, are left alone', async () => {
        const file = ageCatalogue(await copyOfTestDatabase(), db => {
            db.prepare("UPDATE Analysis SET name = 'pH in water (our SOP)' WHERE code = 'PH_H2O'").run();
            db.prepare("INSERT INTO Analysis (code, name, status) VALUES ('ext_ni', 'Our nickel', 'active')").run();
        });
        const applied = installCatalogue527({ dbPath: file, apply: true });
        expect(applied.actions.some(action => action.kind === 'RENAME_PH')).toBe(false);
        expect(applied.skipped).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'ADD_ANALYSIS', code: 'EXT_NI' })]));
        expect(read(file, db => db.prepare("SELECT name FROM Analysis WHERE code = 'PH_H2O'").all())[0].name).toBe('pH in water (our SOP)');
        expect(read(file, db => db.prepare("SELECT COUNT(*) n FROM Analysis WHERE UPPER(code) = 'EXT_NI'").all())[0].n).toBe(1);
        expect(read(file, db => db.prepare("SELECT COUNT(*) n FROM Methodology WHERE analysisCode = 'EXT_NI'").all())[0].n).toBe(0);
    });
});
