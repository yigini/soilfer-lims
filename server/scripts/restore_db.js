const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const Database = require('better-sqlite3');
const { verifyBackup } = require('./verify_backup');

/**
 * Restores a SoilFER-LIMS SQLite database from a backup file (.db or .db.gz).
 *
 * Procedure (wave 1 #5: the live database is never touched until the new one
 * has passed every check, and it is put back if the swap fails):
 * 1. Verifies the backup archive integrity.
 * 2. Unpacks it to a staging file next to the target.
 * 3. Checks the staged copy (integrity, foreign keys) and rotates its data
 *    exchange epoch, all before the live database changes.
 * 4. Snapshots the live database and its WAL/SHM files.
 * 5. Swaps the staged copy into place. If anything fails, the snapshot is put back.
 *
 * @param {string} backupPath Path to the source .db or .db.gz backup file
 * @param {string} [customTargetPath] Optional destination DB path
 * @returns {Promise<{ success: boolean, preRestoreBackup?: string, targetPath: string, error?: string }>}
 */
const SIDECARS = ['-wal', '-shm'];

function checkStagedDatabase(stagingPath, targetDbPath) {
    const db = new Database(stagingPath, { fileMustExist: true });
    try {
        const integrity = db.pragma('integrity_check');
        const isOk = Array.isArray(integrity) && integrity.length > 0 && integrity[0].integrity_check === 'ok';
        if (!isOk) throw new Error(`Integrity check failed on the staged copy of ${targetDbPath}`);
        const fkCheck = db.pragma('foreign_key_check');
        if (Array.isArray(fkCheck) && fkCheck.length > 0) {
            throw new Error(`Foreign key check failed on the staged copy of ${targetDbPath}: ${JSON.stringify(fkCheck)}`);
        }
        // Invalidate the data exchange epoch if exchange tables are present (Issue #140 / NSIS runbook R5/R10)
        let epochRotated = false;
        const hasExchangeMeta = db.prepare("SELECT count(*) as count FROM sqlite_master WHERE type='table' AND name='_exchange_meta'").get();
        if (hasExchangeMeta && hasExchangeMeta.count > 0) {
            process.env.DATABASE_PATH = targetDbPath;
            const { rotateEpoch, ensureTriggers } = require('../services/exchangeStateService');
            try {
                const result = rotateEpoch(db, 'STOPPED_WRITER_RESTORE');
                ensureTriggers(db);
                epochRotated = true;
                console.log(`[RESTORE] Rotated data exchange epoch to invalidate prior cursors: ${result.currentEpoch}`);
            } catch (epochErr) {
                throw new Error(`Data exchange epoch rotation failed: ${epochErr.message}`);
            }
        }
        // Fold any WAL writes into the staged file so it is complete on its own.
        if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() === 'wal') db.pragma('wal_checkpoint(TRUNCATE)');
        return { epochRotated };
    } finally {
        db.close();
    }
}

function removeFile(file) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
}

async function restoreBackup(backupPath, customTargetPath) {
    if (!backupPath) {
        throw new Error('No backup archive path provided.');
    }

    const resolvedBackup = path.resolve(backupPath);
    const targetDbPath = customTargetPath
        ? path.resolve(customTargetPath)
        : (process.env.DATABASE_PATH ? path.resolve(process.env.DATABASE_PATH) : path.resolve(__dirname, '..', 'prisma', 'dev.db'));

    console.log(`[RESTORE] Initiating restore from: ${resolvedBackup}`);
    console.log(`[RESTORE] Target database path: ${targetDbPath}`);

    // 1. Verify backup integrity prior to restore
    console.log(`[RESTORE] Verifying source backup integrity...`);
    const preCheck = await verifyBackup(resolvedBackup);
    if (!preCheck.valid) {
        throw new Error(`Source backup failed integrity check: ${preCheck.error}`);
    }
    console.log(`[RESTORE] Source backup is valid. Users: ${preCheck.tables.userCount}, Samples: ${preCheck.tables.sampleCount}`);

    const targetDir = path.dirname(targetDbPath);
    if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
    }

    // 2-3. Unpack and check a staging copy. The live database is untouched so far.
    const stagingPath = `${targetDbPath}.staging_${Date.now()}`;
    let epochRotated = false;
    try {
        if (resolvedBackup.endsWith('.gz')) {
            await pipeline(fs.createReadStream(resolvedBackup), zlib.createGunzip(), fs.createWriteStream(stagingPath));
        } else {
            fs.copyFileSync(resolvedBackup, stagingPath);
        }
        const stagingCheck = await verifyBackup(stagingPath);
        if (!stagingCheck.valid) {
            throw new Error(`Staged restoration file corrupted: ${stagingCheck.error}`);
        }
        ({ epochRotated } = checkStagedDatabase(stagingPath, targetDbPath));
    } catch (err) {
        for (const file of [stagingPath, ...SIDECARS.map(suffix => stagingPath + suffix)]) {
            try { removeFile(file); } catch (_) {}
        }
        console.error(`[RESTORE] ERROR: Restoration failed before the live database was touched: ${err.message}`);
        throw err;
    }

    // 4. Snapshot the live database and its sidecars.
    let preRestoreBackup = null;
    const snapshots = [];
    if (fs.existsSync(targetDbPath)) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        preRestoreBackup = `${targetDbPath}.pre_restore_${timestamp}.bak`;
        console.log(`[RESTORE] Creating safety snapshot of current database: ${preRestoreBackup}`);
        fs.copyFileSync(targetDbPath, preRestoreBackup);
        snapshots.push([targetDbPath, preRestoreBackup]);
        for (const suffix of SIDECARS) {
            const live = targetDbPath + suffix;
            if (!fs.existsSync(live)) continue;
            const copy = `${targetDbPath}.pre_restore_${timestamp}${suffix.replace('-', '.')}.bak`;
            console.log(`[RESTORE] Preserving safety snapshot of ${suffix.slice(1).toUpperCase()} file: ${copy}`);
            fs.copyFileSync(live, copy);
            snapshots.push([live, copy]);
        }
    }

    // 5. Swap the checked copy into place; put the original back if anything fails.
    try {
        for (const suffix of SIDECARS) removeFile(targetDbPath + suffix);
        fs.renameSync(stagingPath, targetDbPath);
        const db = new Database(targetDbPath, { fileMustExist: true });
        try {
            const integrity = db.pragma('integrity_check');
            if (!(Array.isArray(integrity) && integrity[0]?.integrity_check === 'ok')) {
                throw new Error(`Post-restore integrity check failed on ${targetDbPath}`);
            }
        } finally {
            db.close();
        }
    } catch (err) {
        console.error(`[RESTORE] ERROR: Swap failed, putting the original database back: ${err.message}`);
        try {
            removeFile(stagingPath);
            for (const suffix of SIDECARS) removeFile(targetDbPath + suffix);
            if (snapshots.length) for (const [live, copy] of snapshots) fs.copyFileSync(copy, live);
            else removeFile(targetDbPath);
        } catch (rollbackErr) {
            console.error(`[RESTORE] CRITICAL: Could not put the original back. Snapshot: ${preRestoreBackup}. ${rollbackErr.message}`);
        }
        throw err;
    }

    console.log(`[RESTORE] SUCCESS: Database successfully restored to ${targetDbPath}`);
    return {
        success: true,
        preRestoreBackup,
        targetPath: targetDbPath,
        epochRotated
    };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    if (args.length === 0) {
        console.error('Usage: node scripts/restore_db.js <path-to-backup.db.gz|path-to-backup.db> [--target <target-db-path>]');
        process.exit(1);
    }

    const backupFile = args[0];
    let targetFile = null;
    const targetIdx = args.indexOf('--target');
    if (targetIdx !== -1 && args[targetIdx + 1]) {
        targetFile = args[targetIdx + 1];
    }

    restoreBackup(backupFile, targetFile)
        .then(() => {
            process.exit(0);
        })
        .catch(err => {
            console.error(`[RESTORE] Failed: ${err.message}`);
            process.exit(1);
        });
}

module.exports = { restoreBackup };
