#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# SoilFER-LIMS — one-line installer
#
# On this computer (testing or training), at http://localhost:3000:
#   ./install.sh --mode local
#
# On a remote Ubuntu server, with HTTPS, run from your own computer:
#   ./install.sh --mode global --server user@SERVER_IP[:SSH_PORT] --domain lims.example.org
#
# Update an existing server installation (backup first, rolls back if needed):
#   ./install.sh --update --server user@SERVER_IP[:SSH_PORT]
#
# The installer never deletes a database or a Docker volume. If it finds an
# existing installation it stops and explains how to update instead.
# Run ./install.sh --help for every option.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
umask 077
# Git Bash on Windows must not rewrite container paths such as /app/server.
export MSYS_NO_PATHCONV=1

DEFAULT_REPO="https://github.com/yigini/soilfer-lims.git"
SERVER_DIR="/opt/lims"
PROJECT="lims"
CONTAINER="soilfer-lims"
HEALTH_WAIT_SECONDS="${LIMS_HEALTH_WAIT_SECONDS:-1500}"

if [ -t 1 ]; then
    GREEN=$'\033[0;32m'; BLUE=$'\033[0;34m'; YELLOW=$'\033[1;33m'; RED=$'\033[0;31m'; BOLD=$'\033[1m'; NC=$'\033[0m'
else
    GREEN=""; BLUE=""; YELLOW=""; RED=""; BOLD=""; NC=""
fi

say()  { printf '%s\n' "$*"; }
step() { printf '\n%s==>%s %s\n' "$BLUE" "$NC" "$*"; }
ok()   { printf '%s✓%s %s\n' "$GREEN" "$NC" "$*"; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$NC" "$*" >&2; }
die()  { printf '%s✗ %s%s\n' "$RED" "$*" "$NC" >&2; exit 1; }

usage() {
    cat <<'EOF'
SoilFER-LIMS one-line installer

Usage:
  install.sh [--mode local|global] [options]                                   this computer
  install.sh [--mode local|global] --server user@HOST[:PORT] --domain NAME     remote server
  install.sh --update --server user@HOST[:PORT]                                update a server

Choices:
  --mode local|global   local  = one laboratory (first admin is LAB_MANAGER)
                        global = network of laboratories (first admin is SUPER_ADMIN)
                        If omitted, the installer asks (default: local).
  --server user@HOST[:PORT]
                        Install on that Ubuntu server over SSH. A non-root user
                        with sudo is fine. Without --server, the LIMS is
                        installed on this computer for testing or training.
  --domain NAME         Domain already pointed at the server, used for HTTPS.
                        Required with --server unless --no-tls.

Options:
  --email ADDRESS       Email for Let's Encrypt expiry notices (recommended).
  --no-tls              Server without a domain: plain HTTP on a local network.
                        For tests only, never for real laboratory data.
  --dir PATH            Install folder on this computer (default: the current
                        LIMS folder, or ./soilfer-lims).
  --backups             On this computer: also schedule a daily backup copy.
  --repo URL            Git repository to install from.
  --ref NAME            Release tag or branch (default: newest release tag).
  --update              Update an existing installation instead of installing.
  --yes                 Do not pause before starting.
  -h, --help            Show this help.
EOF
}

# ── Arguments ───────────────────────────────────────────────────────────────
MODE=""; SERVER=""; DOMAIN=""; EMAIL=""; NO_TLS=0; DIR=""; BACKUPS=0
REPO=""; REF=""; UPDATE=0; YES=0; ON_SERVER=0; SSH_PORTS=""
while [ $# -gt 0 ]; do
    case "$1" in
        --mode) MODE="${2:-}"; shift 2 ;;
        --mode=*) MODE="${1#*=}"; shift ;;
        --server) SERVER="${2:-}"; shift 2 ;;
        --server=*) SERVER="${1#*=}"; shift ;;
        --domain) DOMAIN="${2:-}"; shift 2 ;;
        --domain=*) DOMAIN="${1#*=}"; shift ;;
        --email) EMAIL="${2:-}"; shift 2 ;;
        --email=*) EMAIL="${1#*=}"; shift ;;
        --no-tls) NO_TLS=1; shift ;;
        --dir) DIR="${2:-}"; shift 2 ;;
        --dir=*) DIR="${1#*=}"; shift ;;
        --backups) BACKUPS=1; shift ;;
        --repo) REPO="${2:-}"; shift 2 ;;
        --repo=*) REPO="${1#*=}"; shift ;;
        --ref) REF="${2:-}"; shift 2 ;;
        --ref=*) REF="${1#*=}"; shift ;;
        --update) UPDATE=1; shift ;;
        --yes|-y) YES=1; shift ;;
        --on-server) ON_SERVER=1; shift ;;           # internal: runs on the server as root
        --ssh-ports) SSH_PORTS="${2:-}"; shift 2 ;;  # internal
        -h|--help) usage; exit 0 ;;
        *) usage >&2; die "Unknown option: $1" ;;
    esac
done
REPO="${REPO:-$DEFAULT_REPO}"

# ── Validation helpers (values reach shells, sed and config files) ─────────
valid_domain() { printf '%s' "$1" | grep -Eq '^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$'; }
valid_email()  { printf '%s' "$1" | grep -Eq '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'; }
valid_ref()    { printf '%s' "$1" | grep -Eq '^[A-Za-z0-9._/-]+$' && ! printf '%s' "$1" | grep -q '\.\.'; }
valid_repo()   { printf '%s' "$1" | grep -Eq '^(https://|git@)[A-Za-z0-9@:/._~-]+$'; }

ask_mode() {
    if [ -z "$MODE" ]; then
        if [ -t 0 ]; then
            say ""
            say "Which kind of installation?"
            say "  local  = one laboratory (default)"
            say "  global = a network of laboratories"
            printf 'Mode [local]: '
            read -r MODE || true
        fi
        MODE="${MODE:-local}"
    fi
    MODE="$(printf '%s' "$MODE" | tr '[:upper:]' '[:lower:]')"
    case "$MODE" in local|global) ;; *) die "Mode must be 'local' or 'global' (got '$MODE')." ;; esac
}

[ -z "$DOMAIN" ] || valid_domain "$DOMAIN" || die "This does not look like a domain name: $DOMAIN"
[ -z "$EMAIL" ] || valid_email "$EMAIL" || die "This does not look like an email address: $EMAIL"
[ -z "$REF" ] || valid_ref "$REF" || die "Invalid --ref: $REF"
valid_repo "$REPO" || die "Invalid --repo: $REPO"
[ -z "$SSH_PORTS" ] || printf '%s' "$SSH_PORTS" | grep -Eq '^[0-9]+( [0-9]+)*$' || die "Invalid SSH ports."

mode_label() { if [ "$1" = global ]; then say "global (network of laboratories, first admin is SUPER_ADMIN)"; else say "local (one laboratory, first admin is LAB_MANAGER)"; fi; }

pause_before_start() {
    [ "$YES" -eq 1 ] && return 0
    say ""
    printf 'Starting in 10 seconds. Press Ctrl+C to cancel. '
    local i
    for i in 10 9 8 7 6 5 4 3 2 1; do printf '%s ' "$i"; sleep 1; done
    say ""
}

random_hex() {
    if command -v openssl >/dev/null 2>&1; then openssl rand -hex "$1"
    else od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; fi
}

# set_env FILE KEY VALUE — replaces KEY=... or appends it.
set_env() {
    local file="$1" key="$2" value="$3" tmp
    tmp="$(mktemp "${file}.XXXXXX")"
    awk -v k="$key" -v v="$value" 'BEGIN{done=0}
        $0 ~ "^#? *"k"=" { if (!done) { print k"="v; done=1 }; next }
        { print }
        END { if (!done) print k"="v }' "$file" > "$tmp"
    chmod 600 "$tmp"
    mv "$tmp" "$file"
}

env_value() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | tail -1 || true; }

newest_release_tag() {
    git ls-remote --tags --refs "$REPO" 'v*' 2>/dev/null | sed 's#.*refs/tags/##' \
        | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1,1V -k2,2n -k3,3n | tail -1
}

# Wait for the container health check (first start creates the database and
# loads the catalogue, which can take several minutes).
wait_healthy() {
    local waited=0 status
    printf 'Waiting for the LIMS to start (first start can take several minutes) '
    while [ "$waited" -lt "$HEALTH_WAIT_SECONDS" ]; do
        status="$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$CONTAINER" 2>/dev/null || echo missing)"
        case "$status" in
            */healthy) say ""; return 0 ;;
            exited/*|dead/*|missing|restarting/*|*/unhealthy) say ""; return 1 ;;
        esac
        # The health check runs every 30 s; ask the app directly in between.
        if docker exec "$CONTAINER" wget -q -O /dev/null http://localhost:3000/api/health >/dev/null 2>&1; then
            say ""; return 0
        fi
        printf '.'
        sleep 10; waited=$((waited + 10))
    done
    say ""
    return 1
}

show_start_failure() {
    warn "The LIMS did not become healthy. Last log lines:"
    docker logs --tail 40 "$CONTAINER" 2>&1 | grep -v -i -E 'password|secret' >&2 || true
    die "Nothing was deleted. Fix the cause shown above, then start it again with: docker compose up -d"
}

# Prints the generated first-admin password once. The owner-only copy stays in
# the database volume (as the bootstrap designed it) until the operator removes it.
admin_password() {
    docker exec "$CONTAINER" sh -c 'for f in /app/server/prisma/.initial-admin-credentials/*.txt; do [ -f "$f" ] && head -n 1 "$f" && exit 0; done; exit 1' 2>/dev/null || true
}

# Releases older than the one that ships this installer lack the files it needs.
check_installer_support() {
    local dir="$1" missing=""
    for f in update.sh tools/deploy/lims-backup.sh deploy/nginx.http.conf; do
        [ -f "$dir/$f" ] || missing="$missing $f"
    done
    grep -q 'LIMS_NGINX_CONF' "$dir/docker-compose.nginx.yml" 2>/dev/null || missing="$missing docker-compose.nginx.yml(LIMS_NGINX_CONF)"
    if [ -n "$missing" ]; then
        die "Version ${REF:-in $dir} is older than the one-line installer (missing:$missing). Use a newer release with --ref, or the manual steps in docs/INSTALL.md."
    fi
}

# Until the LIMS has started for the first time, nothing holds data: if the
# installer stops before then, it removes only what it created in this run
# (its own fresh download, or the .env it wrote), so the same command can be
# run again. From the first start on, nothing is ever removed.
FRESH_CLONE=""
FRESH_ENV=""
cleanup_unstarted() {
    local rc=$?
    [ "$rc" -ne 0 ] || return 0
    if command -v docker >/dev/null 2>&1 && docker volume inspect "${PROJECT}_lims-data" >/dev/null 2>&1; then return 0; fi
    if [ -n "$FRESH_CLONE" ] && [ -d "$FRESH_CLONE/.git" ]; then
        cd / && rm -rf -- "$FRESH_CLONE"
        warn "Removed the unfinished download in $FRESH_CLONE (the LIMS had not started yet). You can run the same command again."
    elif [ -n "$FRESH_ENV" ] && [ -f "$FRESH_ENV" ]; then
        rm -f -- "$FRESH_ENV"
        warn "Removed the unfinished $FRESH_ENV (the LIMS had not started yet). You can run the same command again."
    fi
}
trap cleanup_unstarted EXIT

# Refuses to touch a host that already has a LIMS: no files are changed.
refuse_existing() {
    local dir="$1" existing_mode
    existing_mode="$(env_value "$dir/.env" DEPLOYMENT_MODE)"
    if [ -n "$existing_mode" ] && [ "$existing_mode" != "$MODE" ]; then
        die "This installation already runs in '$existing_mode' mode; it cannot be re-installed as '$MODE'. Moving from local to global is a migration, not a re-install. Nothing was changed."
    fi
    if [ -f "$dir/.env" ]; then
        die "A LIMS is already installed in $dir. Nothing was changed. To update it, run: install.sh --update$( [ -n "$SERVER" ] && printf ' --server %s' "$SERVER" ) (or see docs/UPGRADING.md)."
    fi
    if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
        if docker volume inspect "${PROJECT}_lims-data" >/dev/null 2>&1 || docker container inspect "$CONTAINER" >/dev/null 2>&1; then
            die "This computer already has a LIMS database or container ('${PROJECT}_lims-data' / '$CONTAINER'). Nothing was changed. Update it instead (docs/UPGRADING.md); the installer never removes existing data."
        fi
    fi
}

# ════════════════════════════════════════════════════════════════════════════
# Server side: runs on the server as root (sent there by the laptop side).
# ════════════════════════════════════════════════════════════════════════════
server_install() {
    [ "$(id -u)" -eq 0 ] || die "Server steps must run as root (sudo)."
    export DEBIAN_FRONTEND=noninteractive
    local scheme host
    if [ "$NO_TLS" -eq 1 ]; then scheme="http"; else scheme="https"; fi

    step "Checking the server"
    . /etc/os-release 2>/dev/null || true
    case "${ID:-}" in
        ubuntu) ok "${PRETTY_NAME:-Ubuntu}" ;;
        debian) warn "${PRETTY_NAME:-Debian}: not the tested system (Ubuntu), continuing." ;;
        *) die "Supported server system: Ubuntu 22.04 or newer (found ${PRETTY_NAME:-unknown})." ;;
    esac
    refuse_existing "$SERVER_DIR"
    [ ! -e "$SERVER_DIR" ] || die "$SERVER_DIR already exists. Nothing was changed. Move it away or update the installation there (docs/UPGRADING.md)."

    if [ "$NO_TLS" -eq 1 ]; then
        host="${DOMAIN:-$(hostname -I 2>/dev/null | awk '{print $1}')}"
        [ -n "$host" ] || die "Could not find the server address; pass --domain."
    else
        host="$DOMAIN"
        getent ahosts "$DOMAIN" >/dev/null 2>&1 || die "The domain $DOMAIN does not resolve yet. Point it at this server first. Nothing was changed."
    fi

    step "Installing Docker, Compose, Git and Certbot (if missing)"
    apt-get update -qq
    apt-get install -y -qq ca-certificates curl git openssl ufw cron >/dev/null
    [ "$NO_TLS" -eq 1 ] || apt-get install -y -qq certbot >/dev/null
    if ! docker compose version >/dev/null 2>&1; then
        if ! apt-get install -y -qq docker.io docker-compose-v2 >/dev/null 2>&1; then
            warn "Ubuntu's Docker packages are not available; using Docker's official installer."
            curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
            sh /tmp/get-docker.sh >/dev/null
            rm -f /tmp/get-docker.sh
        fi
    fi
    systemctl enable --now docker >/dev/null 2>&1 || true
    docker compose version >/dev/null 2>&1 || die "Docker Compose v2 could not be installed."
    ok "$(docker --version)"
    # Docker may have been installed just now: look for an existing LIMS again.
    refuse_existing "$SERVER_DIR"

    step "Firewall: allowing SSH, HTTP and HTTPS"
    local ports p
    ports="$SSH_PORTS $(ss -tlnpH 2>/dev/null | awk '/"sshd"/ {n=split($4,a,":"); print a[n]}' | sort -u | tr '\n' ' ')"
    ports="$(printf '%s\n' $ports 22 | grep -E '^[0-9]+$' | sort -un | tr '\n' ' ')"
    for p in $ports; do ufw allow "$p/tcp" >/dev/null; done
    ufw allow 80/tcp >/dev/null
    [ "$NO_TLS" -eq 1 ] || ufw allow 443/tcp >/dev/null
    if ufw status | grep -q 'Status: inactive'; then ufw --force enable >/dev/null; fi
    ok "Allowed SSH (${ports% }), 80$( [ "$NO_TLS" -eq 1 ] || printf ' and 443')"

    if [ "$NO_TLS" -eq 0 ]; then
        step "Getting the HTTPS certificate for $DOMAIN"
        if [ -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
            ok "A certificate for $DOMAIN already exists; using it."
        else
            if ss -tlnH 2>/dev/null | awk '{print $4}' | grep -Eq '(^|:)80$'; then
                die "Port 80 is already in use on this server. Free it first (the certificate request needs it). Nothing was installed."
            fi
            local mail_args=(--register-unsafely-without-email)
            [ -n "$EMAIL" ] && mail_args=(--email "$EMAIL")
            certbot certonly --standalone --non-interactive --agree-tos "${mail_args[@]}" -d "$DOMAIN" \
                || die "Let's Encrypt could not issue a certificate. Check that $DOMAIN points at this server and port 80 is reachable from the internet."
            ok "Certificate issued"
        fi
        install -d /etc/letsencrypt/renewal-hooks/pre /etc/letsencrypt/renewal-hooks/post
        printf '#!/bin/sh\ncd %s && docker compose stop nginx\n' "$SERVER_DIR" > /etc/letsencrypt/renewal-hooks/pre/lims-proxy
        printf '#!/bin/sh\ncd %s && docker compose start nginx\n' "$SERVER_DIR" > /etc/letsencrypt/renewal-hooks/post/lims-proxy
        chmod 755 /etc/letsencrypt/renewal-hooks/pre/lims-proxy /etc/letsencrypt/renewal-hooks/post/lims-proxy
        systemctl enable --now certbot.timer >/dev/null 2>&1 || systemctl enable --now snap.certbot.renew.timer >/dev/null 2>&1 || true
        ok "Renewal hooks saved (they briefly stop only the proxy)"
    fi

    step "Downloading SoilFER-LIMS to $SERVER_DIR"
    [ -n "$REF" ] || REF="$(newest_release_tag)"
    [ -n "$REF" ] || REF="main"
    git clone --quiet --branch "$REF" "$REPO" "$SERVER_DIR" 2>/dev/null \
        || die "Could not download $REPO ($REF)."
    FRESH_CLONE="$SERVER_DIR"
    check_installer_support "$SERVER_DIR"
    ok "Version $REF"
    cd "$SERVER_DIR"

    step "Writing the private configuration (.env)"
    write_env "$SERVER_DIR" "$scheme://$host" "docker-compose.yml:docker-compose.nginx.yml"
    if [ "$NO_TLS" -eq 1 ]; then
        cp deploy/nginx.http.conf deploy/nginx.site.conf
    else
        sed "s/lims\.example\.org/$DOMAIN/g" deploy/nginx.conf > deploy/nginx.site.conf
    fi
    chmod 644 deploy/nginx.site.conf
    ok ".env written with random secrets (readable by root only); proxy set up for $host"

    step "Building the LIMS (this takes a few minutes)"
    docker compose build lims || die "The build failed (see the messages above). Nothing had started yet."

    step "Starting"
    # From here on the database exists: nothing is removed if a step fails.
    FRESH_CLONE=""
    # 'up' waits for the health check before starting the proxy; on a slow first
    # start it may give up early, so wait here and then start the proxy again.
    # The proxy only receives traffic once the LIMS is healthy.
    docker compose up -d || true
    wait_healthy || show_start_failure
    ok "LIMS is healthy"
    local subnet
    subnet="$(docker network inspect "${PROJECT}_default" --format '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' | grep -v ':' | head -1)"
    [ -n "$subnet" ] || die "Could not read the Docker network range. Set TRUST_PROXY in $SERVER_DIR/.env by hand (docs/http-deployment-settings.md)."
    set_env .env TRUST_PROXY "loopback,$subnet"
    docker compose up -d >/dev/null 2>&1 || true
    wait_healthy || show_start_failure
    docker compose up -d >/dev/null 2>&1 || die "The LIMS is healthy but the proxy did not start: docker compose logs nginx"
    ok "Proxy trust limited to loopback and the LIMS network ($subnet)"
    if curl -fsS --max-time 20 "$scheme://$host/api/health" >/dev/null 2>&1; then
        ok "$scheme://$host answers"
    else
        warn "Could not reach $scheme://$host from the server itself (some networks block this). The installer checks again from your computer."
    fi

    if [ "$NO_TLS" -eq 0 ]; then
        step "Testing certificate renewal"
        if certbot renew --dry-run --cert-name "$DOMAIN" >/dev/null 2>&1; then ok "Renewal test passed"
        else warn "The renewal test failed. Check with: sudo certbot renew --dry-run"; fi
        docker compose start nginx >/dev/null 2>&1 || true
    fi

    step "Scheduling daily backups"
    install -d -m 700 /var/backups/soilfer-lims
    cat > /etc/cron.d/soilfer-lims-backup <<EOF
# SoilFER-LIMS: daily database backup, verified, copied out of Docker to /var/backups/soilfer-lims
30 2 * * * root $SERVER_DIR/tools/deploy/lims-backup.sh /var/backups/soilfer-lims >> /var/log/soilfer-lims-backup.log 2>&1
EOF
    chmod 644 /etc/cron.d/soilfer-lims-backup
    if tools/deploy/lims-backup.sh /var/backups/soilfer-lims >/dev/null 2>&1; then
        ok "First backup made and verified in /var/backups/soilfer-lims (daily at 02:30 server time)"
    else
        warn "The first backup test failed. Check: sudo $SERVER_DIR/tools/deploy/lims-backup.sh /var/backups/soilfer-lims"
    fi
    say "  These backups stay on this server. Copy them to another place regularly (docs/INSTALL.md, section 6)."

    finish_message "$scheme://$host" server
}

# ════════════════════════════════════════════════════════════════════════════
# Shared: .env and the end message
# ════════════════════════════════════════════════════════════════════════════
write_env() {
    local dir="$1" url="$2" compose_file="$3" origins
    [ -f "$dir/.env.example" ] || die "$dir does not look like a SoilFER-LIMS folder (.env.example missing)."
    cp "$dir/.env.example" "$dir/.env"
    chmod 600 "$dir/.env"
    origins=""
    case "$url" in https://*) origins="$url" ;; esac
    set_env "$dir/.env" JWT_SECRET "$(random_hex 64)"
    set_env "$dir/.env" DEPLOYMENT_MODE "$MODE"
    set_env "$dir/.env" BASE_URL "$url"
    set_env "$dir/.env" ALLOWED_ORIGINS "$origins"
    set_env "$dir/.env" TRUST_PROXY "loopback"
    set_env "$dir/.env" COMPOSE_PROJECT_NAME "$PROJECT"
    if [ -n "$compose_file" ]; then
        set_env "$dir/.env" COMPOSE_FILE "$compose_file"
        set_env "$dir/.env" LIMS_NGINX_CONF "./deploy/nginx.site.conf"
    fi
}

finish_message() {
    local url="$1" target="$2" password
    password="$(admin_password)"
    say ""
    say "${GREEN}${BOLD}SoilFER-LIMS is installed.${NC}"
    say ""
    say "  Address:   $url"
    say "  Mode:      $(mode_label "$MODE")"
    say "  Login:     admin"
    if [ -n "$password" ]; then
        say "  Password:  ${BOLD}$password${NC}"
        say ""
        say "  This one-time password is shown only now. Copy it to a safe place."
        say "  You must change it at first sign-in. A private copy stays on the"
        say "  $( [ "$target" = server ] && printf server || printf computer ) until you remove it after that first sign-in:"
        say "    docker exec $CONTAINER sh -c 'rm -f /app/server/prisma/.initial-admin-credentials/*.txt'"
    else
        warn "Could not read the first admin password. See docs/http-deployment-settings.md (Initial administrator password)."
    fi
    say ""
    say "  Next step: open the address and follow the setup wizard."
    if [ "$target" = local ]; then
        say ""
        say "${YELLOW}${BOLD}  Localhost is for testing and training, not for real laboratory data.${NC}"
        say "  It is reachable only from this computer, and backups depend on you."
    fi
    if [ "$NO_TLS" -eq 1 ] && [ "$target" = server ]; then
        say ""
        say "${YELLOW}${BOLD}  Plain HTTP (--no-tls) is for tests on a local network, not for real laboratory data.${NC}"
    fi
    say ""
}

# ════════════════════════════════════════════════════════════════════════════
# This computer (localhost)
# ════════════════════════════════════════════════════════════════════════════
local_install() {
    step "Checking Docker on this computer"
    if ! command -v docker >/dev/null 2>&1; then
        die "Docker is not installed. Install Docker Desktop (macOS/Windows: https://www.docker.com/products/docker-desktop/) or Docker Engine (Linux: https://docs.docker.com/engine/install/), then run this again."
    fi
    if ! docker info >/dev/null 2>&1; then
        case "$(uname -s)" in
            Darwin|MINGW*|MSYS*|CYGWIN*) die "Docker is installed but not running. Start Docker Desktop, wait until it says it is running, then run this again." ;;
            *) die "Docker is installed but not running (or you lack permission). Start it with 'sudo systemctl start docker', or add yourself to the docker group, then run this again." ;;
        esac
    fi
    docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing. Update Docker Desktop, or install the docker-compose-plugin package."
    ok "$(docker --version)"

    # Install folder: --dir, else the LIMS folder this script runs from, else ./soilfer-lims
    local here script_dir
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || true)"
    if [ -z "$DIR" ]; then
        if [ -n "$script_dir" ] && [ -f "$script_dir/docker-compose.yml" ] && [ -d "$script_dir/server" ]; then DIR="$script_dir"
        elif [ -f ./docker-compose.yml ] && [ -d ./server ]; then DIR="$(pwd)"
        else DIR="$(pwd)/soilfer-lims"; fi
    fi
    refuse_existing "$DIR"

    if [ ! -f "$DIR/docker-compose.yml" ]; then
        [ ! -e "$DIR" ] || [ -z "$(ls -A "$DIR" 2>/dev/null)" ] || die "$DIR exists and is not a SoilFER-LIMS folder. Choose another --dir."
        command -v git >/dev/null 2>&1 || die "Git is needed to download the LIMS: https://git-scm.com/downloads"
        step "Downloading SoilFER-LIMS to $DIR"
        [ -n "$REF" ] || REF="$(newest_release_tag)"
        [ -n "$REF" ] || REF="main"
        git clone --quiet --branch "$REF" "$REPO" "$DIR" || die "Could not download $REPO ($REF)."
        FRESH_CLONE="$DIR"
        check_installer_support "$DIR"
        ok "Version $REF"
    fi
    here="$DIR"
    cd "$here"

    step "Writing the private configuration (.env)"
    [ -n "$FRESH_CLONE" ] || FRESH_ENV="$here/.env"
    write_env "$here" "http://localhost:3000" ""
    ok ".env written with random secrets (owner-only)"

    step "Building the LIMS (this takes a few minutes)"
    docker compose build lims || die "The build failed (see the messages above). Nothing had started yet."
    step "Starting"
    FRESH_CLONE=""; FRESH_ENV=""
    docker compose up -d || true
    wait_healthy || show_start_failure
    if curl -fsS --max-time 20 http://localhost:3000/api/health >/dev/null 2>&1; then ok "http://localhost:3000 answers"
    else warn "The LIMS is healthy but http://localhost:3000 did not answer from this computer yet."; fi

    if [ "$BACKUPS" -eq 1 ]; then
        step "Backups"
        local dest="$here/backups"
        mkdir -p "$dest"
        if tools/deploy/lims-backup.sh "$dest" >/dev/null 2>&1; then ok "First backup made and verified in $dest"
        else warn "The backup test failed: tools/deploy/lims-backup.sh \"$dest\""; fi
        local has_cron=0
        case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *) command -v crontab >/dev/null 2>&1 && has_cron=1 ;; esac
        if [ "$has_cron" -eq 1 ]; then
            local line="30 12 * * * \"$here/tools/deploy/lims-backup.sh\" \"$dest\" >/dev/null 2>&1"
            ( crontab -l 2>/dev/null | grep -v 'tools/deploy/lims-backup.sh' || true; printf '%s\n' "$line" ) | crontab -
            ok "Daily backup copy scheduled at 12:30 (only while this computer is on)"
        else
            say "  Automatic scheduling is not available here. Run this when you want a backup:"
            say "    tools/deploy/lims-backup.sh \"$dest\""
        fi
        say "  Backups depend on you: keep a copy somewhere other than this computer."
    fi

    finish_message "http://localhost:3000" local
}

# ════════════════════════════════════════════════════════════════════════════
# Laptop side for --server: copies this script to the server and runs it there.
# ════════════════════════════════════════════════════════════════════════════
remote_run() {
    local target="$SERVER" user_host port
    if printf '%s' "$target" | grep -Eq ':[0-9]+$'; then port="${target##*:}"; user_host="${target%:*}"
    else port=22; user_host="$target"; fi
    printf '%s' "$user_host" | grep -Eq '^[A-Za-z0-9._-]+@[A-Za-z0-9.:-]+$' || die "--server must look like user@SERVER_IP or user@SERVER_IP:PORT"
    command -v ssh >/dev/null 2>&1 || die "ssh is needed on this computer."

    SSH_TARGET="$user_host"
    SSH_OPTS=(-p "$port" -o ServerAliveInterval=30)
    # Reuse one connection so the password (if any) is asked once. Windows ssh cannot.
    case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *) SSH_OPTS+=(-o ControlMaster=auto -o "ControlPath=${TMPDIR:-/tmp}/lims-ssh-$$" -o ControlPersist=15m) ;; esac
    trap 'ssh "${SSH_OPTS[@]}" -O exit "$SSH_TARGET" >/dev/null 2>&1 || true' EXIT
    local ssh_opts=("${SSH_OPTS[@]}")

    step "Connecting to $user_host (port $port)"
    ssh "${ssh_opts[@]}" "$user_host" true || die "Could not connect with SSH."
    local remote_file
    remote_file="$(ssh "${ssh_opts[@]}" "$user_host" 'umask 077; f=$(mktemp /tmp/soilfer-lims-install.XXXXXXXX) && cat > "$f" && printf "%s" "$f"' < "${BASH_SOURCE[0]}")" \
        || die "Could not copy the installer to the server."
    printf '%s' "$remote_file" | grep -Eq '^/tmp/soilfer-lims-install\.[A-Za-z0-9]{8}$' || die "Could not copy the installer to the server."
    ok "Connected"

    local args=(--on-server --ssh-ports "$port" --repo "$REPO" --yes)
    if [ "$UPDATE" -eq 1 ]; then args+=(--update)
    else
        args+=(--mode "$MODE")
        [ -z "$DOMAIN" ] || args+=(--domain "$DOMAIN")
        [ -z "$EMAIL" ] || args+=(--email "$EMAIL")
        [ "$NO_TLS" -eq 0 ] || args+=(--no-tls)
    fi
    [ -z "$REF" ] || args+=(--ref "$REF")
    # Every value was validated above, so plain quoting is safe here.
    local remote_cmd="bash $remote_file"
    local a; for a in "${args[@]}"; do remote_cmd+=" '$a'"; done
    local rc=0
    ssh -t "${ssh_opts[@]}" "$user_host" "if [ \"\$(id -u)\" -eq 0 ]; then $remote_cmd; else sudo $remote_cmd; fi; rc=\$?; rm -f $remote_file; exit \$rc" || rc=$?
    [ "$rc" -eq 0 ] || die "The server step stopped (exit $rc). Read the message above; the installer never deletes existing data."

    if [ "$UPDATE" -eq 0 ] && [ "$NO_TLS" -eq 0 ] && command -v curl >/dev/null 2>&1; then
        step "Checking https://$DOMAIN from this computer"
        if curl -fsS --max-time 30 "https://$DOMAIN/api/health" >/dev/null; then ok "https://$DOMAIN answers with a valid certificate"
        else warn "https://$DOMAIN did not answer from this computer. Check DNS and any firewall in front of the server."; fi
    fi
}

# ── Update on the server (delegates to update.sh in the installation) ─────
server_update() {
    [ "$(id -u)" -eq 0 ] || die "Server steps must run as root (sudo)."
    [ -x "$SERVER_DIR/update.sh" ] || die "No updatable installation at $SERVER_DIR (update.sh missing)."
    if [ -n "$REF" ]; then exec "$SERVER_DIR/update.sh" --ref "$REF"; else exec "$SERVER_DIR/update.sh"; fi
}

# ════════════════════════════════════════════════════════════════════════════
# Main
# ════════════════════════════════════════════════════════════════════════════
if [ "$ON_SERVER" -eq 1 ]; then
    if [ "$UPDATE" -eq 1 ]; then server_update; else ask_mode; server_install; fi
    exit 0
fi

if [ "$UPDATE" -eq 1 ]; then
    if [ -n "$SERVER" ]; then remote_run
    else
        here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
        if [ -n "$REF" ]; then exec "$here/update.sh" --ref "$REF"; else exec "$here/update.sh"; fi
    fi
    exit 0
fi

ask_mode
if [ -n "$SERVER" ]; then
    [ -n "$DOMAIN" ] || [ "$NO_TLS" -eq 1 ] || die "--domain is required with --server (or add --no-tls for a test server without a domain)."
fi
[ "$BACKUPS" -eq 0 ] || [ -z "$SERVER" ] || warn "--backups is for this computer; servers always get daily backups."

say ""
say "${BOLD}SoilFER-LIMS installer${NC}"
if [ -n "$SERVER" ]; then
    say "  Target:  server $SERVER"
    if [ "$NO_TLS" -eq 1 ]; then say "  Address: http://${DOMAIN:-<server address>} (plain HTTP, tests only)"
    else say "  Domain:  https://$DOMAIN"; fi
    say "  Folder:  $SERVER_DIR on the server"
else
    say "  Target:  this computer (testing and training)"
    say "  Address: http://localhost:3000"
fi
say "  Mode:    $(mode_label "$MODE")"
say "  The mode is fixed when the database is first created; changing it later is a migration."
pause_before_start

if [ -n "$SERVER" ]; then remote_run; else local_install; fi
