<p align="center">
  <img src="docs/assets/argus-hero.png" alt="Argus — the all-seeing eye for Microsoft 365" width="640" />
</p>

<h1 align="center">Argus</h1>

<p align="center">
  <strong>The all-seeing eye for your Microsoft 365 tenant.</strong><br/>
  Self-hosted, Dockerized notification &amp; reporting for IT admins and security teams.
</p>

<p align="center">
  <img alt="Runtime" src="https://img.shields.io/badge/runtime-Bun%201.3-black" />
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-16-black" />
  <img alt="React" src="https://img.shields.io/badge/React-19-087ea4" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-3b82f6" />
</p>

<p align="center">
  <sub>Powered by</sub><br/>
  <a href="https://www.griffin31.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/griffin31-light.png"><img src="docs/assets/partners/griffin31-dark.png" alt="Griffin31" height="36"></picture></a> <strong>Griffin31</strong>
  &nbsp;&nbsp;×&nbsp;&nbsp;
  <a href="https://www.oncld.io/en/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/oncloud-light.svg"><img src="docs/assets/partners/oncloud-dark.svg" alt="Oncloud" height="24"></picture></a>
</p>

---

## What is Argus?

Argus replaces manual Microsoft Graph querying with **scheduled, automated reports** that
land in your inbox only when they matter. It connects to the Graph API with
**app-only permissions** (read reports plus `Mail.Send`; group writes are opt-in), runs report jobs on a schedule, applies
baseline anomaly detection and conditional logic, renders HTML email reports, and delivers
them from a single scoped shared mailbox.

The whole stack — UI, scheduler, database, and worker — runs on **two Docker Compose services** from the same image and volume: `argus` (`ARGUS_PROCESS_ROLE=web`) serves HTTPS, the UI and the API, and `argus-worker` (`bun run worker`) runs the cron scheduler and every report, automation and AI investigation run. Set `ARGUS_PROCESS_ROLE=all` on `argus` and drop the worker service for one-container mode (the default for `bun run dev`). The operational model is Jenkins-inspired: **Catalog → Jobs → Executions → Logs**.

> Named after Argus Panoptes, the hundred-eyed giant of Greek myth — the ever-watchful guardian.

---

## Run it with an AI agent

Hand this to any AI coding agent (Claude Code, Cursor, etc.) and it will bring Argus up:

```text
This repo is "Argus", a self-hosted Microsoft 365 reporting app (Bun + Next.js 16 + SQLite, Docker).
Read README.md, then run `./install.sh` for local dev or `./install.sh docker` for containers.
The ONLY required secret is ARGUS_MASTER_KEY — install.sh generates it into .env automatically.
When it's up, open http://localhost:8100 and create the admin account (username + password) on the sign-in page. `GET /api/health` returns the status without signing in. The Docker image serves HTTPS with a certificate it generates itself; see [INSTALL.md](./INSTALL.md#https).
```

---

## Quick start

One command — generates the vault key, installs, migrates, seeds, and serves:

```bash
./install.sh              # local prod (Bun)      → http://localhost:8100
./install.sh dev          # local isolated dev    → http://localhost:8101 (ARGUS_ENV=dev)
./install.sh docker       # containerized prod    → https://localhost:8100
./install.sh docker-dev   # containerized dev     → https://localhost:8101
```

Or pull prebuilt multi-arch images (`linux/amd64`, `linux/arm64`) from GHCR:
`ghcr.io/griffin31-public/argus:latest` (`main`) or `ghcr.io/griffin31-public/argus:dev` (`dev`).

<details>
<summary>Manual steps (if you'd rather not use the script)</summary>

```bash
bun install
export ARGUS_MASTER_KEY=$(openssl rand -hex 32)   # the one required secret
bun run db:migrate      # apply schema to the local SQLite database
bun run db:seed         # report templates + default integration
bun run dev             # http://localhost:8100
```
</details>

`ARGUS_MASTER_KEY` (64 hex chars = 32 bytes) is the **only** required environment variable.
Every other secret — Entra ID tenant/client/secret and the mailbox — is entered through the
UI and stored **AES-256-GCM-encrypted** in the database, never in `.env`.

See [`INSTALL.md`](INSTALL.md) for prerequisites, Docker details, and troubleshooting.

---

## How it works

Argus is a small set of cooperating services around an append-only SQLite store.

```mermaid
flowchart LR
  UI["Next.js UI<br/>Catalog · Jobs · Logs"] --> API["Route Handlers"]
  API --> DAO["Drizzle DAOs"]
  DAO --> DB[("SQLite + WAL<br/>indexed, tuned")]
  API --> SCHED["Cron Scheduler<br/>live reschedule on edit"]
  SCHED --> Q["Run Queue<br/>concurrency cap + per-job lock"]
  Q --> EXEC["Executor"]
  EXEC --> GRAPH["Graph Transport<br/>paginate · $select · retry"]
  GRAPH --> M365[("Microsoft Graph")]
  EXEC --> ENGINE["Report Engine<br/>baseline · conditions · template"]
  EXEC --> MAIL["Email dispatch<br/>sender mailbox"]
  EXEC --> HOOK["Webhooks<br/>on suppression"]
  EXEC --> DB
  VAULT["Encrypted Vault<br/>AES-256-GCM"] -. credentials .- GRAPH
  VAULT -. mailbox .- MAIL
```

### The execution pipeline

<p align="center">
  <img src="docs/assets/argus-pipeline.png" alt="Argus execution pipeline" width="760" />
</p>

Every run flows through the same five stages — fetch, analyze, decide, render, deliver:

```mermaid
sequenceDiagram
  autonumber
  participant Cron
  participant Queue
  participant Executor
  participant Graph
  participant Engine
  participant Mailbox
  participant DB
  Cron->>Queue: job fires (re-fetched fresh by id)
  Queue->>Executor: slot acquired (cap N · no self-overlap)
  Executor->>Graph: fetch (paginated · $select · retry/back-off)
  Graph-->>Executor: records
  Executor->>Engine: baseline (>2σ) + condition + template
  alt condition met
    Executor->>Mailbox: sendMail (HTML report)
  else suppressed
    Executor->>Executor: notify webhooks
  end
  Executor->>DB: execution + logs (single transaction)
```

---

## Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Bun 1.3 |
| Framework | Next.js 16 (App Router, React 19) |
| Language | TypeScript (strict) |
| Database | SQLite (`bun:sqlite`) + WAL, tuned pragmas, hot-path indexes |
| ORM | Drizzle ORM |
| Encryption | AES-256-GCM (Bun `crypto`) |
| UI | Custom design system + in-house SVG icon set (no component library) |
| Styling | Tailwind CSS |
| Scheduler | node-cron + bounded run queue |
| Graph API | `@microsoft/microsoft-graph-client` (pagination, `$select`, Retry-After) |
| Auth | Entra ID App-Only: X.509 Certificate (`RS256` `client_assertion`) or Client Secret |
| Email | Graph `sendMail` (existing or dedicated RBAC-scoped Shared Mailbox) |

---

## Features

- **One-click Microsoft 365 setup (`Quick Setup` | `Advanced`)** — Device Code auto-provisioning generates a local RSA-2048 X.509 certificate, registers the Entra ID app, grants the reporting permissions (15 read + `Mail.Send`; `Group.ReadWrite.All` only if you opt in to *Manage Entra groups*), auto-discovers tenant metadata, and verifies connectivity; `Advanced` exposes manual credentials, CA-safe `.cer` scripts, and sender mailbox configuration (existing directory mailbox or dedicated Shared Mailbox + Exchange RBAC script + test email send).
- **Managed recipient groups** (`Settings → Recipients`) — create or link Entra ID Security Groups (plus local lists), browse directory users/groups live, sync transitive members automatically on send, and attach groups to jobs or Global Settings.
- **26 built-in reports** across Identity, Security, Infrastructure, CSV usage reports, plus a Custom Manual Graph Query.
- **Live-reviewed report polish** for sign-in anomalies, dormant licensed users, inactive guests, SharePoint site usage, audit-log summary, service-principal sign-ins, user/service-principal risk detections, conditional-access failures, and Secure Score Trend.
- **Catalog discoverability** — search, category/maturity filters, permission-gap toggle, Preview/Baseline badges, and a detail drawer; Create job deep-links to `/jobs/new?report=<id>`.
- **One shared report template** — a single HTML / plain-text template renders every report (jobs can still pick an override), with Visual Composer + CodeMirror editor, grouped Variable Inspector, "Preview as" any report, dirty-state guard (`Cmd/Ctrl+S`), sandboxed preview, and version history.
- **Automations** (`/automations`) — catalog of 19 Microsoft 365 automations (Conditional Access guardrails, threat containment, licensing reclaim, governance, user & device lifecycle) run by a separate read-write Entra app. Policies start in read-only **Audit**, switch to **Enforce** explicitly, cap changes per run, snapshot before/after state, and support one-click **Roll back**; settings that need a security group can create it in one click. See [Automations guide](docs/04-Guides/automations.md).
- **Conditional execution & maintenance windows** — `always`, `count_gt`, `count_changed`, `anomaly` (>2σ), `new_items` (row-level history/diff), and `metric_delta`, plus recurring/one-off mute windows managed in Settings.
- **Per-job trend chart** — count-over-time SVG on execution detail across recent runs.
- **Suppressed-execution webhooks** with status-aware retry and full report HTML payloads.
- **Isolated dev/prod runtime** — `dev` (`:8101`, `argus-dev.db`) runs side-by-side with `main` (`:8100`, `argus.db`), backed by CI (`typecheck · lint · test · build`, Playwright E2E, Docker smoke) and multi-arch GHCR builds.

### Web and worker containers

`docker-compose.yml` runs two services from the same image and the same `argus-data` volume: `argus` (`ARGUS_PROCESS_ROLE=web`) serves HTTPS, the UI and the API and applies migrations at start; `argus-worker` (`bun run worker`) runs the cron scheduler, the daily maintenance, and every report, automation and AI investigation run. Runs are rows in the `run_queue` table: "Run now" and cron only add a row, and the worker claims it with a renewable lease (up to 3 attempts, 2 for AI investigations). To run everything in one process, set `ARGUS_PROCESS_ROLE: all` on `argus` and remove the `argus-worker` service — that is also the default for `bun run dev`. `GET /api/health` (signed in) shows queue depth and live workers.

### Backups and restore

Argus snapshots its whole SQLite database every day at 03:17 (Argus timezone) with `VACUUM INTO`, and before applying migrations on an upgrade. A snapshot missed while the host was off is taken shortly after the next start. Snapshots go to `backups/` next to the database (`/app/data/backups/` in Docker), mode 0600, and the newest 7 are kept (`ARGUS_BACKUP_KEEP`). `bun run db:backup` takes one now; `bun run db:backup --list` lists them.

A snapshot only restores with the same `ARGUS_MASTER_KEY` — keep it somewhere other than the server. To restore: stop Argus, replace the database file with the snapshot, delete any `argus.db-wal` and `argus.db-shm` next to it, and start Argus with the same master key.

For off-server copies, Settings → Backups can upload each snapshot to Amazon S3, S3-compatible storage (Cloudflare R2, Backblaze B2, Wasabi, MinIO) or Azure Blob Storage. Credentials live in the vault and are write-only: Argus never lists, reads or deletes remote objects. Copies are encrypted before upload with a key derived from `ARGUS_MASTER_KEY`.

### Forgot password

On the sign-in page, for password users an admin has allowed (**Users → Allow self-service password reset**, off by default): Argus emails an 8-digit code (once, 10 minutes, 5 tries), then asks for a new password. Needs a sender mailbox (**Settings → Integrations**). All sessions are signed out and a "password changed" email follows. Whoever controls that mailbox can reset the password; a restart cancels pending resets. **Until a sender mailbox is set up**, "Forgot password?" works for every active password account and writes the code to the Argus log instead (`docker logs argus 2>&1 | grep 'reset code'`), so only someone with host access can use it; `ARGUS_RESET_CODE_LOG=off` turns that off. If it isn't allowed, an admin sets a new password with `bun run auth:reset-password <username>` (or `docker exec argus bun run auth:reset-password <username>`).

### API tokens and `/api/v1`

Settings → API (admin) creates revocable tokens (`argus_pat_…`) with a role and an optional expiry. The token is shown once and only its hash is stored. Tokens work only on `/api/v1` — jobs, executions, runs, logs, incidents, catalog, templates, automations and investigations (25 operations) — never on `/api` and never on users, tokens, the vault or settings. `GET /api/v1/openapi.json` (or `bun run openapi`) returns the OpenAPI 3.1 spec built from the same Zod schemas the routes use. `ARGUS_ACCESS_KEY_MODE=off` turns off the derived machine key.

---

## Scripts

| Script | Purpose |
|--------|---------|
| `bun run dev` | Next.js dev server on `PORT` (default `8100`) |
| `bun run dev:isolated` | Isolated dev server (`ARGUS_ENV=dev`, port `8101`, `argus-dev.db`) |
| `bun run build` | Production build (`next build --webpack`) |
| `bun run start` | Serve production build on `PORT` (default `8100`) |
| `bun run start:dev` | Serve built app in isolated dev mode (`port 8101`) |
| `bun run typecheck` | TypeScript check (`tsc --noEmit`) |
| `bun run lint` | ESLint 9 check (`eslint src`) |
| `bun test tests/` | Unit + integration tests (`87` files, `821` tests) |
| `bun run e2e` | Full Playwright suite (VR snapshots + functional specs) |
| `bun run e2e:app` | Playwright functional specs (skips platform VR snapshots) |
| `bun run db:migrate` | Apply migrations |
| `bun run db:seed` | Seed default templates + integrations |
| `bun run db:generate` | Generate Drizzle migrations |

---

## Security

- **Reporting doesn't change your tenant** — the reporting app gets 15 read permissions plus `Mail.Send` to send its email; `Group.ReadWrite.All` is opt-in. Automations use a separate write-capable app (`microsoft365-automation`) that you connect explicitly, and AI investigations use a separate read-only app (`microsoft365-agents`). **Three dedicated Entra ID apps:** Reporting, Automation, AI Agents. Quick Setup grants `Mail.Send` for the reporting app; Advanced setup generates the Exchange Online RBAC-for-Applications script for a dedicated Shared Mailbox and a live verification send — Argus does not enforce one-mailbox sending.
- All credentials **encrypted at rest** with AES-256-GCM.
- `ARGUS_MASTER_KEY` is never logged or stored in the database. `install.sh` writes it to `.env`, so back up that file and restrict access to it.
- If `ARGUS_MASTER_KEY` is lost, encrypted credentials are **irrecoverable**.

---

## Documentation

| Doc | Contents |
|-----|----------|
| [`INSTALL.md`](INSTALL.md) | Install, Docker, troubleshooting |
| [`docs/INDEX.md`](docs/INDEX.md) | Documentation index |
| [`docs/01-Architecture/`](docs/01-Architecture/) | Architecture, services, DB, API, UI, security, testing |
| [`docs/04-Guides/SETUP.md`](docs/04-Guides/SETUP.md) | First-time setup |
| [`docs/04-Guides/report-catalog.md`](docs/04-Guides/report-catalog.md) | Report catalog / live-review tracker |
| [`DESIGN.md`](DESIGN.md) | Design system |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history |

---

## Status

Production build (`main` / `dev` parity): 26-report catalog with live-reviewed polish,
catalog search/filters/drawer, one-click Microsoft 365 Device Code + X.509 certificate setup
(`Quick Setup` | `Advanced`), sender mailbox setup + RBAC helper, managed Entra ID
recipient groups, maintenance windows + `metric_delta` alerting UI, row-level history &amp;
diff, per-job trend chart, upgraded template editor, isolated `dev`/`prod` Compose
containers, multi-arch GHCR builds, and full unit/integration + Playwright CI gates.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, checks, and how to open a pull request against `dev`.

## License

MIT. See [`LICENSE`](LICENSE).

## Powered by

Argus is powered by [Griffin31](https://www.griffin31.com/) and [Oncloud](https://www.oncld.io/en/).

<p>
  <a href="https://www.griffin31.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/griffin31-light.png"><img src="docs/assets/partners/griffin31-dark.png" alt="Griffin31" height="48"></picture></a>
  &nbsp;&nbsp;&nbsp;
  <a href="https://www.oncld.io/en/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/oncloud-light.svg"><img src="docs/assets/partners/oncloud-dark.svg" alt="Oncloud" height="32"></picture></a>
</p>

---

<p align="center"><sub>Powered by caffeine and questionable life choices.</sub></p>


## Set up AI Investigations

Under **Settings → AI**, accept the data handling notice once and add a model connection.
Argus verifies tool calling with synthetic input before saving a new connection or replacing
its settings. Save multiple connections, choose one default, and optionally pick another
connection when creating or editing an investigation. An explicit connection never falls
back to another provider. If you need a different provider or endpoint, add a new connection
and deliberately reassign any affected investigations. Older Argus versions cannot use
multiple connections; after adopting them, a downgrade will not run investigations.

The separate **Microsoft 365 AI Agents** app is configured under **Settings → Integrations**.
It has read-only Graph access and does not use the Reporting or Automation app credentials.
After the default model and the AI Agents app are verified, turn on Investigations and pick
a built-in investigation for your first manual run. Investigations send selected tenant data
to the chosen model endpoint; review its data handling before running one.
