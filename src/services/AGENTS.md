# Services — Business Logic

## Overview

5 submodules + 3 top-level orchestrators. All backend logic lives here — never in API routes (those are thin wrappers).

## Modules

| Module | Files | Purpose |
|--------|-------|---------|
| `dispatch/` | email.ts, webhook.ts | Email delivery via Graph sendMail, webhook dispatch with retry |
| `graph/` | auth.ts, client.ts, connection-test.ts | Microsoft Graph API transport: auth, pagination, retry |
| `report-engine/` | baseline.ts, conditions.ts, default-template.ts, template.ts | Baseline anomaly, condition evaluation, HTML template rendering |
| `reports/` | registry.ts, catalog.ts, catalog-extra.ts, sign-in-anomalies.ts, types.ts | 12 report implementations + custom query |
| `vault/` | vault.ts, crypto.ts | AES-256-GCM encryption, read/write/delete |

## Top-Level Services

| File | Role |
|------|------|
| `executor.ts` | Orchestrates run pipeline: fetch → baseline → condition → render → deliver |
| `scheduler.ts` | node-cron management, live add/replace/remove, `syncSchedules()` for a separate worker; cron fires only enqueue |
| `run-queue.ts` | Durable queue API: enqueue a job/automation/agent run (`run_queue` row, one per target), wait for its result |
| `worker.ts` | Claims queued rows with a lease, runs them under the report and investigation caps, retries lost runs |

## Conventions

- Entry exports: `{name}Service` (e.g., `vaultService`), `live{Name}` for production singletons
- Report registry: reports register via `registerReport()` — `listReports()` scans them
- Graph transport: `GraphTransport` interface with live + test implementations
- Executor accepts `ExecutorDeps` for test injection of transport/email/clock
- All errors propagate typed ArgusErrors; zero `console.log`
