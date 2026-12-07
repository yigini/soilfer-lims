#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# SoilFER-LIMS — one-line update for an installation made by install.sh
#
# On the server, in the installation folder:
#   sudo /opt/lims/update.sh                 newest release (or newest commit of the branch)
#   sudo /opt/lims/update.sh --ref v1.22.0   a chosen release
# From your own computer:
#   ./install.sh --update --server user@SERVER_IP[:SSH_PORT]
#
# Steps: verified backup copied out of Docker -> download the new version
# (fast-forward only, never a downgrade) -> rebuild -> start (database
# migrations run at start) -> health check. If the new version does not become
# healthy, it puts back the previous version and the backup taken just before.
# It never runs 'docker compose down -v' and never deletes a volume.
# For the full staged procedure (writer hold, rehearsal) see docs/UPGRADING.md.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
umask 077
export MSYS_NO_PATHCONV=1

CONTAINER="soilfer-lims"
HEALTH_WAIT_SECONDS="${LIMS_HEALTH_WAIT_SECONDS:-1500}"
if [ -t 1 ]; then
    GREEN=$'\033[0;32m'; BLUE=$'\033[0;34m'; YELLOW=$'\033[1;33m'; RED=$'\033[0;31m'; NC=$'\033[0m'
else GREEN=""; BLUE=""; YELLOW=""; RED=""; NC=""; fi
step() { printf '\n%s==>%s %s\n' "$BLUE" "$NC" "$*"; }
ok()   { printf '%s✓%s %s\n' "$GREEN" "$NC" "$*"; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$NC" "$*" >&2; }
die()  { printf '%s✗ %s%s\n' "$RED" "$*" "$NC" >&2; exit 1; }

REF=""
while [ $# -gt 0 ]; do
    case "$1" in
        --ref) REF="${2:-}"; shift 2 ;;
        --ref=*) REF="${1#*=}"; shift ;;
        -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
        *) die "Unknown option: $1" ;;
    esac
done
if [ -n "$REF" ]; then
    printf '%s' "$REF" | grep -Eq '^[A-Za-z0-9._/-]+$' && ! printf '%s' "$REF" | grep -q '\.\.' || die "Invalid --ref: $REF"
fi

cd "$(dirname "${BASH_SOURCE[0]}")"
HERE="$(pwd)"
[ -f .env ] || die "No .env in $HERE: this is not an installed LIMS folder."
command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 || die "Docker is not running (or you need sudo)."
IMAGE_TAG="$(sed -n 's/^LIMS_IMAGE_TAG=//p' .env | tail -1)"
IMAGE="soilfer-lims:${IMAGE_TAG:-latest}"
if [ "$(id -u)" -eq 0 ] && [ -d /var/backups ]; then BACKUP_DIR="/var/backups/soilfer-lims"; else BACKUP_DIR="$HERE/backups"; fi

wait_healthy() {
    local waited=0 status
    while [ "$waited" -lt "$HEALTH_WAIT_SECONDS" ]; do
        status="$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$CONTAINER" 2>/dev/null || echo missing)"
        case "$status" in */healthy) return 0 ;; exited/*|dead/*|missing|restarting/*|*/unhealthy) return 1 ;; esac
        if docker exec "$CONTAINER" wget -q -O /dev/null http://localhost:3000/api/health >/dev/null 2>&1; then return 0; fi
        sleep 10; waited=$((waited + 10))
    done
    return 1
}
app_version() {
    docker exec "$CONTAINER" node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>r.json()).then(h=>console.log(h.version||'?')).catch(()=>console.log('?'))" 2>/dev/null || echo "?"
}

step "Checking the installation"
[ -z "$(git status --porcelain --untracked-files=no)" ] \
    || die "Files in $HERE were changed by hand (git status). Nothing was updated. Keep local settings in .env only."
wait_healthy || die "The LIMS is not healthy right now. Nothing was updated: fix it first (docker compose logs lims)."
OLD_COMMIT="$(git rev-parse HEAD)"
OLD_VERSION="$(app_version)"
ok "Running version $OLD_VERSION ($(git describe --tags --always))"

step "Finding the new version"
git fetch --quiet --tags --force origin
BRANCH="$(git symbolic-ref --quiet --short HEAD || true)"
if [ -n "$REF" ]; then
    TARGET="$(git rev-parse --verify --quiet "refs/tags/$REF^{commit}" || git rev-parse --verify --quiet "origin/$REF^{commit}" || true)"
    [ -n "$TARGET" ] || die "Version '$REF' was not found."
elif [ -n "$BRANCH" ]; then
    TARGET="$(git rev-parse "origin/$BRANCH")"; REF="$BRANCH"
else
    REF="$(git tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1,1V -k2,2n -k3,3n | tail -1)"
    [ -n "$REF" ] || die "No release tag found."
    TARGET="$(git rev-parse "refs/tags/$REF^{commit}")"
fi
if [ "$TARGET" = "$OLD_COMMIT" ]; then ok "Already up to date ($REF)."; exit 0; fi
git merge-base --is-ancestor "$OLD_COMMIT" "$TARGET" \
    || die "'$REF' is not newer than the installed version (no downgrades, no rewritten history). Nothing was updated."
ok "Updating to $REF"

step "Backing up the database"
BACKUP_PATH="$(tools/deploy/lims-backup.sh "$BACKUP_DIR" | tail -1)" || die "The backup failed. Nothing was updated."
BACKUP_NAME="$(basename "$BACKUP_PATH")"
ok "Verified backup: $BACKUP_PATH"

step "Downloading and building $REF"
docker image inspect "$IMAGE" >/dev/null 2>&1 && docker tag "$IMAGE" soilfer-lims:rollback
if [ -n "$BRANCH" ] && [ "$REF" = "$BRANCH" ]; then git merge --quiet --ff-only "$TARGET"
else git checkout --quiet "$TARGET"; fi
if ! docker compose build lims; then
    git checkout --quiet "${BRANCH:-$OLD_COMMIT}"; [ -z "$BRANCH" ] || git reset --quiet --keep "$OLD_COMMIT"
    die "The build failed. The running LIMS was not touched and the files are back at the previous version."
fi

step "Starting the new version (database migrations run now)"
docker compose up -d || true
if wait_healthy; then
    docker compose up -d >/dev/null 2>&1 || true
    ok "Updated: $OLD_VERSION -> $(app_version)"
    say_backup="$BACKUP_PATH"
    printf '\nBackup taken before the update: %s\n' "$say_backup"
    exit 0
fi

warn "The new version did not become healthy. Rolling back to $OLD_VERSION."
docker logs --tail 40 "$CONTAINER" 2>&1 | grep -v -i -E 'password|secret' >&2 || true
docker compose stop >/dev/null 2>&1 || true
if [ -n "$BRANCH" ]; then git reset --quiet --keep "$OLD_COMMIT"; else git checkout --quiet "$OLD_COMMIT"; fi
docker image inspect soilfer-lims:rollback >/dev/null 2>&1 || die "No previous image to roll back to. Backup: $BACKUP_PATH (restore with docs/UPGRADING.md)."
docker tag soilfer-lims:rollback "$IMAGE"
# The backup is also inside the backups volume, so the previous image can restore it in place.
docker compose run --rm --no-deps -T lims node scripts/restore_db.js "/app/server/backups/$BACKUP_NAME" \
    || die "Automatic restore failed. The LIMS is stopped. Backup: $BACKUP_PATH (restore with docs/UPGRADING.md)."
docker compose up -d --no-build || true
wait_healthy || die "Rolled back but the LIMS is still not healthy. Backup: $BACKUP_PATH. See docs/UPGRADING.md."
docker compose up -d --no-build >/dev/null 2>&1 || true
die "Update to $REF failed and was rolled back: version $(app_version) is running again with the database from before the update."
