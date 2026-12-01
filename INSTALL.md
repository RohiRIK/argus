# Installing Argus

Argus runs locally under Bun or on two Docker Compose services (`argus` web, `argus-worker`, x86_64 and ARM64). Both local and Docker flows are driven by the one-command installer.

```bash
./install.sh              # local prod (Bun)      → http://localhost:8100
./install.sh dev          # local isolated dev    → http://localhost:8101 (ARGUS_ENV=dev)
./install.sh docker       # containerized prod    → https://localhost:8100
./install.sh docker-dev   # containerized dev     → https://localhost:8101
```

The installer is idempotent — re-running it is safe.

---

## For an AI agent

```text
This repo is "Argus", a self-hosted Microsoft 365 reporting app (Bun + Next.js 16 + SQLite, two Compose services: web + worker).
Read README.md, then run `./install.sh` for prod or `./install.sh dev` for an isolated dev instance (`http://localhost:8101`, `./data/argus-dev.db`).
For containers run `./install.sh docker` or `./install.sh docker-dev`.
The ONLY required secret is ARGUS_MASTER_KEY — install.sh generates it into .env automatically.
When it's up, confirm GET /api/health returns {"status":"healthy"}.
```

---

## Prerequisites

| Mode | Needs |
|------|-------|
| Local | [Bun](https://bun.sh) 1.3+, `openssl` |
| Docker | Docker (with Compose), `openssl` |

---

## The master key

`ARGUS_MASTER_KEY` is the **only** required secret: 32 bytes as 64 hex characters. It encrypts the credential vault (AES-256-GCM). `install.sh` generates one into `.env` on first run and reuses it after.

To make one yourself:

```bash
export ARGUS_MASTER_KEY=$(openssl rand -hex 32)
```

> ⚠️ If the key is lost, every stored credential becomes **irrecoverable**, and database
> snapshots can't be restored with their credentials. Back up `.env` somewhere other than the server.

All other secrets (Entra ID tenant/client IDs, private key / secret, mailbox address) are configured in **Settings → Integrations** and stored encrypted in SQLite — never in `.env`.

---

## Manual install (local)

```bash
bun install
export ARGUS_MASTER_KEY=$(openssl rand -hex 32)
bun run db:migrate      # apply schema + indexes to ./data/argus.db
bun run db:seed         # 26 default report templates + integration record
bun run dev             # prod port → http://localhost:8100
# or side-by-side isolated dev:
bun run dev:isolated    # ARGUS_ENV=dev, PORT=8101, ARGUS_DB_PATH=./data/argus-dev.db
```

## Manual install (Docker)

Prebuilt multi-arch images (`linux/amd64`, `linux/arm64`) are published to GHCR as `ghcr.io/griffin31-public/argus:latest` (`main`), `ghcr.io/griffin31-public/argus:dev` (`dev`), and version tags `v*`.

```bash
export ARGUS_MASTER_KEY=$(openssl rand -hex 32)
docker compose up --build -d                        # prod (port 8100, argus-data)
docker compose -f docker-compose.dev.yml up -d      # isolated dev (port 8101, argus-dev-data)
```

The container serves **HTTPS only** (see [HTTPS](#https) below). Health check:

```bash
docker cp argus:/app/data/tls/cert.pem ./argus-cert.pem   # the container's own certificate
curl -s --cacert ./argus-cert.pem https://localhost:8100/api/health
# Anonymous: {"success":true,"data":{"status":"healthy","timestamp":"..."}}

# Full detail needs a signed-in session, or the machine key for scripts:
ARGUS_KEY=$(docker exec argus bun run --silent auth:access-key)
curl -s --cacert ./argus-cert.pem \
  -H "Authorization: Bearer $ARGUS_KEY" \
  https://localhost:8100/api/health
```

---

## HTTPS

The container terminates TLS itself; no reverse proxy is needed. Next.js listens on
`127.0.0.1:8180` inside the container only, and a small Bun HTTPS front on port `8100`
forwards to it.

- **First boot:** Argus generates a self-signed certificate (RSA-2048, 397 days) for
  `localhost`, `127.0.0.1`, `::1` and any names in `ARGUS_TLS_HOSTNAMES`, and keeps it in
  the data volume (`/app/data/tls/`). The private key is stored AES-256-GCM encrypted
  with `ARGUS_MASTER_KEY`. The SHA-256 fingerprint is printed in `docker logs argus`.
- **Renewal:** regenerated automatically at boot when it is within 30 days of expiry,
  when `ARGUS_TLS_HOSTNAMES` changes, or when the master key changes.
- **Browser warning:** expected for a self-signed certificate. Compare the fingerprint
  with the one in the logs once, or import `/app/data/tls/cert.pem` into your trust store.
- **Your own certificate:** mount the files and set `ARGUS_TLS_CERT_FILE` and
  `ARGUS_TLS_KEY_FILE` (see the comment in `docker-compose.yml`). Argus then also sends HSTS.
- **Reach it by name or IP:** add them, e.g. `ARGUS_TLS_HOSTNAMES=argus.lan,192.168.1.20`,
  then `docker compose up -d` to regenerate.
- `ARGUS_TLS=off` serves plain HTTP on port `8100` (local experiments only).

Local Bun runs (`./install.sh`, `bun run dev`) stay on plain `http://localhost`.

---

## Container hardening

`docker-compose.yml` runs the container with a **read-only root filesystem** (only the
data volume, `/tmp` and Next's cache are writable), **no Linux capabilities**
(`cap_drop: [ALL]`), `no-new-privileges`, a memory limit (`ARGUS_MEM_LIMIT`, default `2g`)
and `pids_limit: 512`. The image holds production dependencies only, and Bun is pinned to
the same version as CI (`.bun-version`).

**Master key as a Docker secret.** With `ARGUS_MASTER_KEY` in the environment, anyone who
can run `docker inspect` sees it. To keep it out of the container config, put it in a file
and point `ARGUS_MASTER_KEY_FILE` at it:

```bash
mkdir -p secrets && (umask 077; openssl rand -hex 32 > secrets/argus_master_key)
sudo chown 1000:1000 secrets/argus_master_key   # the container's bun user
```

Then in `docker-compose.yml` delete the `ARGUS_MASTER_KEY:` line and uncomment
`ARGUS_MASTER_KEY_FILE` and the two `secrets:` blocks. Moving an existing install? Write the
**same** key into the file, or the vault can't be decrypted. Setting both variables is an
error. `docker exec argus bun run auth:access-key` keeps working, because it reads the file.

**Ollama on the Docker host.** Inside the container `localhost` is the container itself,
so the default Ollama URL in **Settings → AI** is `http://host.docker.internal:11434/v1`
(Compose maps that name to the host). Ollama must listen on an address the container can
reach, e.g. `OLLAMA_HOST=0.0.0.0`.

---

## Access and exposure

Every page and API route requires signing in with a **username and password**, except
the sign-in page and a minimal `/api/health` (status only).

- **First run:** open Argus and create the admin account on the sign-in page. It asks for
  the **setup code** that Argus prints in its log, so a stranger who reaches a fresh install
  first can't claim it:

  ```bash
  docker logs argus 2>&1 | grep "setup code"   # or: docker exec argus bun run auth:setup-code
  bun run auth:setup-code                       # local install
  ```

  The code only works while no account exists.
- **Sessions** last 12 hours. Change your password under **Settings → Account**.
- **Wrong passwords slow down sign-in** instead of locking the account: after 3 failures
  from one address for a username, each try waits longer (1 s, 2 s, 4 s … up to 15 minutes).
  An address that fails 20 times across usernames is slowed the same way, and one username
  failing from many addresses waits at most 30 seconds. A correct sign-in from another
  address still works, so nobody can lock the admin out on purpose.
- **Writes from other sites are refused:** a POST/PUT/PATCH/DELETE that a browser sends
  from another site (a different `Origin`) gets 403, so a page elsewhere can't act with
  your session.
- **Outgoing URLs:** webhooks can't target loopback, private, link-local or cloud metadata
  addresses (`169.254.169.254`). To allow an internal receiver such as n8n, list its host in
  `ARGUS_ALLOWED_PRIVATE_HOSTS`. AI model servers (Ollama, LM Studio) may be on your LAN,
  but not on link-local addresses.
- **Forgot password on the sign-in page:** for password users with an email whom an admin
  allowed (**Users → Allow self-service password reset**, off by default). Needs a sender
  mailbox (**Settings → Integrations**). Argus emails an 8-digit code (to the recovery email if one is set; once, 10 minutes,
  5 tries; 5 requests per hour per username, 20 per address), then asks for a new password.
  Whoever controls that mailbox can reset the password. A restart cancels pending resets.
  **Before a sender mailbox is set up**, every active password account can use it: the code
  is written to the Argus log (`docker logs argus 2>&1 | grep 'reset code'`) instead of
  emailed. `ARGUS_RESET_CODE_LOG=off` turns that off. If your container is not named `argus`,
  set `ARGUS_CONTAINER_NAME` so the sign-in page shows the right commands.
- **Forgot the password:** on the host, set a new random password (it also creates the
  account if it doesn't exist):

```bash
bun run auth:reset-password admin                    # local install
docker exec argus bun run auth:reset-password admin  # Docker prod container; substitute the dev container name for the dev stack
```

Passwords are stored as argon2id hashes. Scripts and CI can still call the API with
`Authorization: Bearer $(bun run --silent auth:access-key)` (a machine key derived from
`ARGUS_MASTER_KEY`); it is not needed for normal use. Changing the master key signs everyone out.

Docker Compose publishes HTTPS on **all interfaces** (`ARGUS_BIND=0.0.0.0`), so other
machines can reach `https://<host>:8100` directly. Set `ARGUS_BIND=127.0.0.1` to keep it on
this machine only. `ARGUS_AUTH_MODE=off` removes the gate and is only for a host nobody
else can reach.

---

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `ARGUS_MASTER_KEY` | — (required) | Vault encryption key (64 hex chars) |
| `ARGUS_MASTER_KEY_FILE` | — | Read the key from this file instead (Docker secret); not together with `ARGUS_MASTER_KEY` |
| `PORT` | `8100` | HTTP port (`8101` for `dev:isolated` / `start:dev`) |
| `ARGUS_ENV` | `production` | Runtime label (`production` \| `staging` \| `dev`) shown in `/api/health` & sidebar badge |
| `ARGUS_DB_PATH` | `./data/argus.db` | SQLite file path |
| `ARGUS_BACKUP_DIR` | `backups/` next to the DB | Where database snapshots are written |
| `ARGUS_BACKUP_KEEP` | `7` | Daily snapshots to keep (pre-migration and manual: 3 each) |
| `ARGUS_MAX_CONCURRENT_RUNS` | `4` | Max reports and automations running at once |
| `ARGUS_MAX_CONCURRENT_AGENTS` | `1` | Max AI investigations running at once (separate from the reports' limit) |
| `ARGUS_PROCESS_ROLE` | `all` | `all` = web + scheduler + run worker in one process; `web` = UI/API only; `worker` = scheduler + runs only (`bun run worker`) |
| `ARGUS_AUTH_MODE` | `access-key` | Sign-in required (username + password); `off` only on an unreachable host |
| `ARGUS_BIND` | `0.0.0.0` | Docker Compose only: host interface the port is published on |
| `ARGUS_TLS` | `on` | Container: HTTPS on `PORT` (`off` = plain HTTP) |
| `ARGUS_TLS_HOSTNAMES` | — | Extra names/IPs for the self-signed certificate (comma separated) |
| `ARGUS_TLS_CERT_FILE` / `ARGUS_TLS_KEY_FILE` | — | Your own PEM certificate and key (both or neither) |
| `ARGUS_INTERNAL_PORT` | `8180` | Container: loopback port of the app behind the HTTPS front |
| `ARGUS_MEM_LIMIT` | `2g` | Docker Compose only: container memory limit |
| `ARGUS_OLLAMA_URL` | `http://localhost:11434/v1` (image: `http://host.docker.internal:11434/v1`) | Default Ollama server URL in Settings → AI |

---

## Web and worker containers

`docker-compose.yml` runs two services from the same image and the same `argus-data`
volume:

- **`argus`** (`ARGUS_PROCESS_ROLE=web`): HTTPS, the UI and the API. It applies
  migrations at start.
- **`argus-worker`** (`bun run worker`, `ARGUS_PROCESS_ROLE=worker`): the cron scheduler,
  the daily maintenance, and every report, automation and AI investigation run.

Runs go through a `run_queue` table in the database. "Run now" and cron only add a row,
and the worker claims it with a 30-second lease that it keeps renewing. If the worker
stops or restarts in the middle of a run, the lease runs out and the run is queued again
(up to 3 attempts, 2 for AI investigations), except after an Enforce run enters
its Microsoft Graph write phase. That run is never automatically retried. Argus
marks it *interrupted* and disables the policy. Before re-enabling, review the
run in **Automations**, verify any *unconfirmed* actions directly in Microsoft 365,
and decide whether to keep or roll back each confirmed change. Audit can still be
run manually while the policy is disabled. A UI deploy therefore never kills a run, and a long investigation never
slows the interface. "Run now" is picked up ahead of a backlog of scheduled runs. Each
cron boundary is queued once, and if the worker was down at fire time (for example a
deploy at 07:59), the missed run is queued when it starts again, as long as the fire was
within the last hour and nothing ran since. Job and schedule edits made in the UI reach the worker within 15
seconds. `GET /api/health` (signed in) shows the queue depth and the live workers.

To run everything in one container instead, set `ARGUS_PROCESS_ROLE: all` on `argus`
and remove the `argus-worker` service. That is also the default for `bun run dev`,
`bun run start` and a plain `docker run`.

---

## Backups and history retention

Argus snapshots its whole database every day at **03:17** (Argus timezone) with SQLite
`VACUUM INTO`, and again before applying migrations on an upgrade. If the host was off at
03:17, the missed snapshot is taken two minutes after the next start. Snapshots land in
`backups/` next to the database (in Docker: inside the `argus-data` volume, at
`/app/data/backups/`), as `argus-<UTC time>-<daily|pre-migrate|manual>.db`, readable only
by the Argus user. The newest 7 daily snapshots are kept (`ARGUS_BACKUP_KEEP`).

```bash
docker exec argus bun run db:backup          # take one now
docker exec argus bun run db:backup --list   # list snapshots
docker cp argus:/app/data/backups ./argus-backups   # copy them off the host
```

A snapshot in the same volume does not survive losing the volume or the disk. Turn on an
**off-server copy** (below), copy `backups/` elsewhere yourself, or point `ARGUS_BACKUP_DIR`
at a mounted backup location.
Vault values inside a snapshot are still encrypted, so a snapshot only restores with the
**same `ARGUS_MASTER_KEY`**: keep the key somewhere other than the server.

**Restore:** stop Argus, replace the database file with the snapshot, delete any
`argus.db-wal` and `argus.db-shm` next to it, and start Argus with the same master key.

### Off-server copy (S3, S3-compatible, Azure Blob)

**Settings → Backups → Off-server copy** uploads each snapshot (daily and *Back up now*) to
storage you own. You create the storage and a credential on the provider's side; Argus
stores that credential encrypted in its vault and uses it only to **write** new objects. It
never lists, reads or deletes, so the credential can be write-only and a compromised Argus
can't wipe your backups. Expire old copies with the provider's lifecycle rules.

| Storage | On the provider's side | In Argus |
|---------|------------------------|----------|
| Amazon S3 | A bucket (versioning on) and an IAM user/role whose policy allows only `s3:PutObject` on `arn:aws:s3:::BUCKET/PREFIX*`; create an access key | Bucket, region, access key ID, secret access key |
| S3-compatible (Cloudflare R2, Backblaze B2, Wasabi, MinIO…) | A bucket and an access key that can write objects to it | Endpoint URL, bucket, region (`auto` for R2), access key ID, secret |
| Azure Blob Storage | A storage account and container; on the container, a SAS token with only **Create** + **Write** and an expiry you will renew | Container URL and SAS token (or the Blob SAS URL in one field) |

Copies are **encrypted before upload** by default (AES-256-GCM, key derived from
`ARGUS_MASTER_KEY`), so the provider never sees the data. They are named
`<prefix>argus-<time>-<kind>.db.enc`. To restore one: download it, then
`bun run db:backup --decrypt argus-….db.enc argus.db` on a machine with the same master key,
and follow the restore steps above. **Save and test** writes a small
`argus-connection-test.txt` to check the settings. Every upload is in the audit log
(`backup.remote_upload`), and a failed one shows on the Backups page.

### History retention

Right after the snapshot, history older than **Settings → Data retention** (default 90 days) is
deleted: report runs and their logs, closed alert incidents, automation runs and AI
investigation runs. The audit log is kept at least 365 days. Never deleted: unfinished
runs, the newest run of each job, automation runs that still hold a change you can roll
back, and investigations with a proposal waiting for approval. Each pass is recorded in the
audit log (`maintenance.backup`, `maintenance.retention`).

---

## First-run configuration

1. Open **`http://localhost:8100`** (local Bun) or **`https://localhost:8100`** (Docker; `8101` for isolated dev) and create the admin account (username + password) on first visit.
2. Go to **Settings → Integrations** and click **Set up** on the **Microsoft 365 Reporting** card. (If it’s already configured, the card shows **Manage**.) Click **Deploy to Microsoft 365**, complete Microsoft Device Login, and Argus generates an RSA-2048 X.509 certificate, creates the Entra App Registration, grants the reporting app's Graph permissions (15 read + `Mail.Send`; `Group.ReadWrite.All` only if you opt in), and verifies connectivity automatically.
3. **Optional — dedicated sender mailbox:** expand **Advanced settings** on the Microsoft 365 Reporting page to select an existing M365 mailbox or generate the Exchange Online Shared Mailbox + RBAC-for-Applications PowerShell script (`argus@yourdomain.com`), then send a verification email.
4. **Settings → Recipients:** click **Create standard groups (3)** or create/link Entra ID Security Groups and attach them to jobs or Global Settings.
5. **Catalog / Dashboard:** deploy the 4 starter reports from the onboarding card or pick any of the 26 catalog reports to schedule a job.

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `/api/health` 500 `no such table: vault` | Run `bun run db:migrate && bun run db:seed` (the installer does this). |
| `docker compose down` errors about `ARGUS_MASTER_KEY` | Export `ARGUS_MASTER_KEY` first (`export ARGUS_MASTER_KEY=$(grep ^ARGUS_MASTER_KEY= .env \| cut -d= -f2)`). |
| Device Login blocked by Conditional Access | Open **Settings → Integrations → Microsoft 365 Reporting** (**Set up** or **Manage**), expand **Advanced settings**, generate the local certificate, upload the public `.cer` with the `az CLI` / `PowerShell` snippet, and enter Client ID / Tenant ID manually. |
| Forgot the password | Use **Forgot password?** on the sign-in page if it is allowed for you; otherwise `docker exec argus bun run auth:reset-password <username>` (local: `bun run auth:reset-password <username>`) prints a new password. |
| "Wrong setup code" on first run | Use the code from `docker logs argus` or `docker exec argus bun run auth:setup-code`. It changes if `ARGUS_MASTER_KEY` changes. |
| "Too many failed attempts" | Wait the time shown, or sign in from another device; an admin can also reset the password. |
| Webhook or AI URL "is not allowed" | The host is on a private or link-local address. For an internal webhook receiver, add it to `ARGUS_ALLOWED_PRIVATE_HOSTS`. |
| Can't reach Argus from another machine | Use `https://` (plain HTTP is refused), check `ARGUS_BIND` is not `127.0.0.1`, and add the name/IP to `ARGUS_TLS_HOSTNAMES`. |
| Browser says the certificate is not trusted | Expected for the self-signed certificate. Check the fingerprint in `docker logs argus`, or use your own with `ARGUS_TLS_CERT_FILE`/`ARGUS_TLS_KEY_FILE`. |
| Port 8100 in use | Set `PORT`, run `bun run dev:isolated` (`8101`), or stop the other process. |
| Credentials won't decrypt after a key change | The master key must match the one used to encrypt; restore the original `.env`. |

---

Powered by caffeine and questionable life choices.
