# Architecture

> **What Argus is:** a self-hosted Microsoft 365 reporting and remediation app. Scheduled reports
> email your team when your rules match; audit-first automations fix what they find, with rollback;
> AI investigations (experimental) look into the tenant with read-only tools.
> **Stack:** Bun 1.3 · Next.js 16 (App Router, React 19, `--webpack`) · TypeScript 5.6 strict ·
> SQLite (WAL) + Drizzle ORM 0.36 · node-cron · Vercel AI SDK for model providers

---

## Processes

One image, two processes, one SQLite file.

```
                       HTTPS :8100 (self-signed or your certificate)
                                   │
┌──────────────────────────────────▼───────────────────────────────┐
│ argus  (ARGUS_PROCESS_ROLE=web)                                  │
│   scripts/container-start.ts: TLS front → next start on          │
│   127.0.0.1:8180 (ARGUS_INTERNAL_PORT)                           │
│   src/proxy.ts: sign-in, roles, CSRF, /api/v1 mapping            │
│   pages + /api/* handlers: enqueue runs, read history            │
└──────────────────────────────────┬───────────────────────────────┘
                                   │ shared volume /app/data
                       ┌───────────▼───────────┐
                       │ SQLite (WAL)          │  run_queue, history,
                       │ argus.db + backups/   │  vault (encrypted), …
                       └───────────▲───────────┘
┌──────────────────────────────────┴───────────────────────────────┐
│ argus-worker  (ARGUS_PROCESS_ROLE=worker, `bun run worker`)      │
│   scheduler (node-cron): jobs, automation policies,              │
│   investigations, daily backup + retention                       │
│   worker: claims run_queue rows with a 30 s renewable lease      │
│   executor / automation engine / agent runner → Microsoft Graph  │
└──────────────────────────────────────────────────────────────────┘
```

- `docker-compose.yml` runs both services from `ghcr.io/griffin31-public/argus`. The web container applies
  migrations on start; the worker starts after the web container is healthy.
- `ARGUS_PROCESS_ROLE=all` (the default outside Compose) runs the scheduler and worker inside the
  web process, for a single container.
- A web-only process never runs cron or claims runs. If no worker is alive, a "Run now" call answers
  `503` after a short wait instead of hanging.
- A worker that dies loses its lease; the row is queued again. An Enforce run that had already
  started writing is not replayed: it is recorded as interrupted and its policy is disabled.
- Each process notices the other's writes through `PRAGMA data_version`.

## Three Microsoft Entra apps

Argus does not use one app for everything. Each app has its own credentials in the vault and its
own token cache.

| App | Used by | Graph permissions |
|---|---|---|
| **Reporting** (`microsoft365`) | reports, recipient groups, sending email | the read scopes of the report catalog plus `Mail.Send`; `Group.ReadWrite.All` only after the opt-in to manage Entra groups |
| **Automation** (`microsoft365-automation`) | automation policies | the read and write scopes of the automation catalog. A new app gets every catalog scope; an upgrade adds the scopes of active policies |
| **AI Agents** (`microsoft365-agents`) | AI investigations | read-only scopes, never a write scope |

Each app is set up on its own page (`/settings/integrations/reporting`, `/automation`, `/ai-agents`):
a one-click deploy with a device-code sign-in, or the Advanced path with your own app registration.

---

## Pipelines

### Report run

```
schedule fires (worker) or "Run now" (web) → run_queue row
  → worker claims it → executor (src/services/executor.ts)
     1. fetch rows from Graph (retry with backoff on 429/5xx)
     2. load the baseline and the previous run's rows
     3. evaluate the condition: always · count_gt · count_changed · anomaly · new_items · metric_delta
     4. render the template
     5. deliver: email through Graph sendMail to recipients and recipient groups
        (muted during a maintenance window), and webhooks
     6. store the execution, logs, row snapshot and baseline
```

A run whose condition does not match is recorded as suppressed, not failed. Repeated failures open
an alert incident and notify the admin contacts.

### Automation run

```
plan()   read-only: a guard refuses any write → planned actions
  → circuit breaker: more enforceable actions than maxActionsPerRun halts the run
  → Audit:   store the actions as "planned", change nothing
  → Enforce: per action, journal an "unconfirmed" intent → apply() → record applied/failed
             with afterState and rollbackPayload
rollback: replay one action's rollbackPayload as its own "rollback" run
```

Report-only findings are never applied. An action with no rollback is stored as `irreversible`
and labelled in the UI. See [automations.md](../04-Guides/automations.md).

### AI investigation run

```
schedule or "Run now" → run_queue → agent runner (src/services/agents/)
  → the model from Settings → AI, with read-only tools:
     run a report · Graph GET through the AI Agents app · suggest an automation
  → findings + tool trace stored in agent_runs → email (same sender, recipients, maintenance windows)
  → a suggested automation becomes an agent_proposals row; an admin approves it into an Audit-mode policy
```

---

## Source layout

```
src/
├── app/          Next.js pages and /api route handlers (thin)
├── components/   client components, in-house SVG icons
├── config/       Zod env parser, master-key file loader
├── db/           schema, client, migration runner, seed, DAOs
├── lib/          errors, API helpers, auth (roles, sessions), OpenAPI operations, validation
├── proxy.ts      request gate: auth, roles, CSRF, /api/v1
└── services/
    ├── reports/          26 report plugins + registry
    ├── report-engine/    conditions, baselines, diff, templates
    ├── automations/      19 automations, engine, contract, provisioning
    ├── agents/, ai/      investigations, model providers and connections
    ├── graph/            Entra app clients, one-click provisioners, permissions, groups, mailboxes
    ├── dispatch/         email, webhooks, failure alerts
    ├── auth/             accounts, Entra sign-in, API tokens, password reset
    ├── vault/            AES-256-GCM encryption
    ├── backup-remote/    off-server backup copies
    ├── tls/              certificate + HTTPS front
    └── executor, scheduler, run-queue, worker, db-backup, retention, …
scripts/          container start, worker, db backup, plugin tooling, docs generation
drizzle/          SQLite migrations 0000–0030
tests/            bun test suites · e2e/ Playwright specs
```

---

## Security in one paragraph

Every request passes `src/proxy.ts`: a session cookie (password or Microsoft sign-in), the access key
for scripts, or an API token on `/api/v1`. Roles are admin, operator and viewer. Credentials are
encrypted in the vault with a key derived from `ARGUS_MASTER_KEY` (or `ARGUS_MASTER_KEY_FILE`), which
is never stored in the database. The container runs non-root with a read-only root filesystem and no
Linux capabilities. Details in [SECURITY.md](./SECURITY.md).

## Deployment

- Images: `ghcr.io/griffin31-public/argus:<version>` and `:latest` from `main`, `:dev` from `dev`, for
  `linux/amd64` and `linux/arm64`.
- Install, upgrade, backup and restore: [INSTALL.md](../../INSTALL.md).
- First run: open `https://<host>:8100`, create the first admin with the setup code printed in the
  container log, then connect Microsoft 365 on Settings → Integrations. See
  [SETUP.md](../04-Guides/SETUP.md).

## Diagrams

### Components

```mermaid
flowchart LR
  UI["Next.js UI<br/>Catalog · Jobs · Logs"] --> API["Route Handlers"]
  API --> DAO["Drizzle DAOs"]
  DAO --> DB[("SQLite + WAL")]
  API --> SCHED["Cron Scheduler<br/>live reschedule on edit"]
  SCHED --> Q["Run Queue (worker)<br/>lease · retry · per-job lock"]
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

### Report run, step by step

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

**See also:** [API](./API.md) · [Database](./DATABASE.md) · [Services](./SERVICES.md) · [Security](./SECURITY.md) · [UI](./UI.md) · [Testing](./TESTING.md)
