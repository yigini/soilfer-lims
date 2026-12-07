#!/usr/bin/env bash
# SoilFER-LIMS — make a verified database backup and copy it out of Docker.
#
# Usage: tools/deploy/lims-backup.sh DESTINATION_FOLDER [KEEP_DAYS]
#
# 1. Takes an online SQLite backup inside the running container (scripts/backup_db.js).
# 2. Verifies it (scripts/verify_backup.js: integrity check and core tables).
# 3. Copies it to DESTINATION_FOLDER with a .sha256 checksum.
# 4. Removes only this script's own copies older than KEEP_DAYS (default 30).
# Prints the copied file's path. Exits non-zero if any step fails.
# install.sh schedules this daily on servers (/etc/cron.d/soilfer-lims-backup).
set -euo pipefail
umask 077
export MSYS_NO_PATHCONV=1

DEST="${1:?Usage: lims-backup.sh DESTINATION_FOLDER [KEEP_DAYS]}"
KEEP_DAYS="${2:-30}"
CONTAINER="${LIMS_CONTAINER:-soilfer-lims}"
case "$KEEP_DAYS" in ''|*[!0-9]*) echo "KEEP_DAYS must be a number" >&2; exit 2 ;; esac

mkdir -p "$DEST"
echo "[$(date -u +%FT%TZ)] backup start"
docker exec -w /app/server "$CONTAINER" node scripts/backup_db.js >/dev/null
latest="$(docker exec "$CONTAINER" sh -c 'ls -t /app/server/backups/soilfer_lims_backup_*.db.gz 2>/dev/null | head -n 1')"
[ -n "$latest" ] || { echo "No backup file was produced." >&2; exit 1; }
docker exec -w /app/server "$CONTAINER" node scripts/verify_backup.js "$latest" >/dev/null \
    || { echo "Backup verification failed: $latest" >&2; exit 1; }

name="$(basename "$latest")"
docker cp "$CONTAINER:$latest" "$DEST/$name.part" >/dev/null
mv "$DEST/$name.part" "$DEST/$name"
chmod 600 "$DEST/$name"
if command -v sha256sum >/dev/null 2>&1; then
    (cd "$DEST" && sha256sum "$name" > "$name.sha256")
elif command -v shasum >/dev/null 2>&1; then
    (cd "$DEST" && shasum -a 256 "$name" > "$name.sha256")
fi

find "$DEST" -maxdepth 1 -type f \( -name 'soilfer_lims_backup_*.db.gz' -o -name 'soilfer_lims_backup_*.db.gz.sha256' \) \
    -mtime +"$KEEP_DAYS" -exec rm -f {} + 2>/dev/null || true

echo "[$(date -u +%FT%TZ)] backup verified and copied: $DEST/$name"
echo "$DEST/$name"
