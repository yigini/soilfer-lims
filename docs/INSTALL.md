# Install SoilFER-LIMS

## One-line install

`install.sh` installs the LIMS with one command, the same way every time. Run it
from a copy of this repository on your own computer (macOS, Linux, or Windows
with Docker Desktop and Git Bash). Choose two things:

- **Mode**: `local` for one laboratory (the first `admin` is LAB_MANAGER), or
  `global` for a network of laboratories (the first `admin` is SUPER_ADMIN).
  If you leave it out, the installer asks; the default is `local`. The mode is
  fixed when the database is first created. Moving from `local` to `global`
  later is a migration, not a re-install.
- **Target**: a server (`--server`) or this computer (no `--server`).

| | On a server | On this computer |
|---|---|---|
| `--mode local` | A laboratory's real installation | Testing or training for one laboratory |
| `--mode global` | A national or regional installation | Testing or training for a network |

**On a server, with HTTPS.** Point the domain at the server first, then run:

```sh
./install.sh --mode local --server user@SERVER_IP --domain lims.example.org --email it@example.org
```

`user` can be a non-root account with sudo; add `:PORT` for a custom SSH port
(`user@SERVER_IP:2222`). On a fresh Ubuntu 22.04 or 24.04 server the installer:

1. shows the target, domain, mode and folder, and waits 10 seconds so you can cancel;
2. installs Docker, Compose, Git and Certbot if missing, and allows SSH, 80 and
   443 in the firewall (the SSH port in use stays open);
3. gets the Let's Encrypt certificate and saves renewal hooks that briefly stop
   only the proxy, then tests renewal;
4. downloads the newest release to `/opt/lims` (choose another with `--ref`);
5. writes `.env` (mode 600) with a random `JWT_SECRET`, the domain in `BASE_URL`
   and `ALLOWED_ORIGINS`, the mode, and `TRUST_PROXY` set to the LIMS Docker
   network only; writes the domain into `deploy/nginx.site.conf`;
6. builds and starts the containers, waits for the health check and checks HTTPS
   from the server and from your computer;
7. loads the standard analysis catalogue and interface languages (first start);
8. schedules a daily verified backup to `/var/backups/soilfer-lims` and makes the
   first one;
9. prints the address, the login `admin` and a one-time password. Change it at
   first sign-in, then open the address and follow the setup wizard.

`--no-tls` installs a test server without a domain, on plain HTTP. Use it only on
a local network for tests, never for real laboratory data.

**On this computer, for testing or training.** Start Docker Desktop (or Docker
Engine on Linux), then run:

```sh
./install.sh --mode local
```

The LIMS opens at `http://localhost:3000`, reachable only from this computer.
Firewall, HTTPS and scheduled backups are left out; add `--backups` to make a
backup now and schedule a daily copy into `./backups`. Localhost is for testing
and training, not for real laboratory data.

**It never wipes an installation.** If the target already has a LIMS (`.env`,
`/opt/lims`, the `lims_lims-data` volume or the `soilfer-lims` container), the
installer stops without changing anything and refuses a different mode. It never
runs `docker compose down -v` or removes volumes, and it prints no secret other
than the one-time admin password. A private copy of that password stays in the
database volume until you remove it after the first sign-in (the end message
shows the command).

**One-line update.** For an installation made by `install.sh`:

```sh
./install.sh --update --server user@SERVER_IP     # from your computer
sudo /opt/lims/update.sh                          # or on the server itself
```

It takes a verified backup and copies it out of Docker, moves to the newest
release (forward only), rebuilds, starts (database migrations run at start) and
waits for the health check. If the new version does not become healthy, it puts
back the previous version and restores the backup taken just before. Use
`--ref vX.Y.Z` for a chosen release. For a large or regulated installation, the
staged procedure in [UPGRADING.md](UPGRADING.md) adds a writer hold and rehearsal.

All options: `./install.sh --help`.

## Manual install (advanced)

The rest of this guide installs a new instance by hand on a dedicated Linux
server using Docker Compose and the shipped HTTPS proxy. For an existing
installation, follow [UPGRADING.md](UPGRADING.md) and preserve its configuration
and named volumes.

### 1. Prepare the server and TLS first

Use a supported Linux distribution, Docker Engine with Compose v2, Git and
Certbot. Follow [Docker's installation instructions](https://docs.docker.com/engine/install/)
and [Certbot's instructions](https://certbot.eff.org/instructions) for your OS.
Allow SSH for administration and public TCP 80/443 for the proxy. Keep port 3000
bound to loopback as shipped.

Plan for **2 GB RAM and at least 20 GB disk** to run a small installation; allow
more for uploaded files, database growth, retained images and backups. Use 4 GB
RAM or a separate build machine for building images. Keep more than 10 GB free
before upgrades. A multi-laboratory installation needs sizing for its workload.

Point your chosen domain at the server. In the examples below, replace
`lims.example.org` with that domain. On a fresh server with port 80 available,
obtain the certificate **before starting the application or NGINX**:

```sh
sudo certbot certonly --standalone -d lims.example.org
```

The certificate and key must exist at:

```text
/etc/letsencrypt/live/lims.example.org/fullchain.pem
/etc/letsencrypt/live/lims.example.org/privkey.pem
```

For a server that already hosts other sites, have its administrator configure the
existing TLS proxy instead of starting a second proxy on the same ports. Use the
same forwarding-header rules shown in [deploy/nginx.conf](../deploy/nginx.conf).

### 2. Download and configure

Clone the repository URL supplied for your distribution into `/opt/lims`:

```sh
git clone <repository-url> /opt/lims
cd /opt/lims
cp .env.example .env
chmod 600 .env
```

Edit `deploy/nginx.conf`: replace every `lims.example.org` occurrence, including
both certificate paths, with your domain. Its HTTP listener only redirects to
HTTPS; its TLS listener forwards HTTP and WebSocket traffic to `lims:3000`.
The Compose override mounts `/etc/letsencrypt` read-only into NGINX.

Edit `.env` before first startup:

```dotenv
DEPLOYMENT_MODE=local
BASE_URL=https://lims.example.org
ALLOWED_ORIGINS=https://lims.example.org
TRUST_PROXY=loopback
```

Choose `local` for one laboratory or `global` for a network of laboratories.
`BASE_URL` is the external HTTPS URL used for report links. `ALLOWED_ORIGINS`
accepts complete HTTPS origins separated by commas, without paths. Leave it empty
only when you intend same-origin browser use exclusively. Add any deliberately
supported additional browser origin explicitly.

Set a long random `JWT_SECRET` using your normal private configuration process,
or leave it blank for the container bootstrap to generate and persist one. Keep
it stable across updates. For the first administrator, either supply a private
`ADMIN_INITIAL_PASSWORD` or use the generated owner-only handoff described in
[HTTP deployment settings](http-deployment-settings.md#initial-administrator-password).
Never place either value in a command shared with other people or in a ticket.

### 3. Set proxy trust to the actual application network

The NGINX container connects from a Docker address, not loopback. Build and
create the containers without starting them, using a stable Compose project name:

```sh
docker compose -p lims -f docker-compose.yml -f docker-compose.nginx.yml build lims
docker compose -p lims -f docker-compose.yml -f docker-compose.nginx.yml create
docker network inspect lims_default --format '{{range .IPAM.Config}}{{println .Subnet}}{{end}}'
```

Add the displayed dedicated project subnet to `TRUST_PROXY`, alongside `loopback`,
in `.env`. Only the application and its trusted proxy should join this network.
Use the actual subnet; do not copy an example, trust every private network, use
`true`, or set an arbitrary hop count. If using a host-managed proxy instead,
configure its actual peer address as seen by the application. Recheck this setting
after any network recreation. See [proxy settings](http-deployment-settings.md).

### 4. Start and verify HTTPS

```sh
docker compose -p lims -f docker-compose.yml -f docker-compose.nginx.yml config --quiet
docker compose -p lims -f docker-compose.yml -f docker-compose.nginx.yml up -d
docker compose -p lims -f docker-compose.yml -f docker-compose.nginx.yml ps
curl --fail https://lims.example.org/api/health
```

Initial database setup can take several minutes. The proxy waits for the LIMS
health check. The public health response should report `status: ok`; it omits
version information by default. Verify HTTP redirects to HTTPS and that the
browser shows a valid certificate. To check the installed version privately:

```sh
docker exec soilfer-lims node -e "fetch('http://127.0.0.1:3000/api/health').then(async r => { const h = await r.json(); if (!r.ok || h.status !== 'ok') process.exit(1); console.log(h.version); }).catch(() => process.exit(1))"
```

Sign in as the initial administrator, complete the required password change, then
configure the laboratory and its staff. Set the installation's contact address in
Branding settings; contact links stay empty until the administrator supplies one.

A new database is initialized with the standard GLOSOLAN analysis catalogue,
including 176 analyses and 467 methodologies with their units and references.
Analysis bundles are configured by each laboratory. Before the first sample
reception, review the available analyses and create any bundles your laboratory
needs in **Admin Panel → Lab Configuration → Analyses & Methods**.

Startup stops if initial catalogue loading fails. Review the first startup error
before completing setup. Starting an existing installation leaves its catalogue
in place.

### 5. Configure certificate renewal

Standalone Certbot needs port 80 briefly during renewal. Save hooks that stop and
start **only the proxy**, using the same paths and project name as installation:

```sh
sudo install -d /etc/letsencrypt/renewal-hooks/pre /etc/letsencrypt/renewal-hooks/post
printf '%s\n' '#!/bin/sh' 'cd /opt/lims && docker compose -p lims -f docker-compose.yml -f docker-compose.nginx.yml stop nginx' | sudo tee /etc/letsencrypt/renewal-hooks/pre/lims-proxy >/dev/null
printf '%s\n' '#!/bin/sh' 'cd /opt/lims && docker compose -p lims -f docker-compose.yml -f docker-compose.nginx.yml start nginx' | sudo tee /etc/letsencrypt/renewal-hooks/post/lims-proxy >/dev/null
sudo chmod 755 /etc/letsencrypt/renewal-hooks/pre/lims-proxy /etc/letsencrypt/renewal-hooks/post/lims-proxy
sudo certbot renew --dry-run
```

Confirm that your Certbot installation's renewal timer is enabled. The rehearsal
briefly interrupts public access while leaving the LIMS container running. See
[Certbot renewal and hooks](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates).

### 6. Make and copy a backup off the server

The shipped Compose file persists the database, uploads and automated backups in
three named volumes. A backup volume on the same server is not an off-host copy.
Use the online SQLite backup tool; copying a live `dev.db` alone can lose WAL data.

```sh
docker exec -w /app/server soilfer-lims node scripts/backup_db.js
docker exec soilfer-lims ls /app/server/backups
```

Choose the new archive name from that listing, then verify and transfer it. Replace
`<archive>` and the destination with your organization's actual backup location:

```sh
docker exec -w /app/server soilfer-lims node scripts/verify_backup.js /app/server/backups/<archive>.db.gz
install -d -m 700 /srv/lims-backups
docker cp soilfer-lims:/app/server/backups/<archive>.db.gz /srv/lims-backups/
sha256sum /srv/lims-backups/<archive>.db.gz
scp /srv/lims-backups/<archive>.db.gz backup-user@backup.example.org:/srv/lims/
```

Verify the checksum on the receiving server and schedule this off-host transfer
with retention appropriate to your laboratory. Back up uploaded assets and private
configuration separately. Rehearse restoration into an isolated instance before
relying on the backup. Never remove named volumes during an ordinary update.
See [backups](book/src/maintenance/backups.md) and [UPGRADING.md](UPGRADING.md).
