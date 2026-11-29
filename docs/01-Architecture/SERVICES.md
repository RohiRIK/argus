# Services

> **Location:** `src/services/`. All business logic lives here; API routes are thin wrappers.

Services take their dependencies (Graph transport, email transport, clock) as optional arguments,
so tests inject fakes and production uses the live implementations (`live…`).

---

## Map

| Area | Files | What it does |
|---|---|---|
| Reports | `reports/` | 26 report plugins (`registry.generated.ts`), each a `ReportDefinition` with metadata, required Graph scopes and a `fetch()`; `plugin-contract.ts` is the CI contract |
| Report engine | `report-engine/` | conditions (`conditions.ts`), baselines, row diff, template rendering and the managed default templates |
| Executor | `executor.ts` | one report run: fetch → baseline → condition → render → deliver → store |
| Automations | `automations/` | 19 automations in `catalog/`, `engine.ts` (plan, circuit breaker, enforce, rollback), `contract.ts`, `provision.ts`, `safety.ts` |
| AI investigations | `agents/`, `ai/` | `agents/runner.ts` runs one investigation with read-only tools (`tools.ts`); `ai/` holds providers, model connections and live model lists |
| Run queue | `run-queue.ts` | enqueue a run (one queued or running per target), wait for its result, detect writes from the other process |
| Worker | `worker.ts` | claims queued rows with a 30-second lease renewed every 10 seconds, runs them within the concurrency caps, retries lost runs with backoff |
| Scheduler | `scheduler.ts` | node-cron for jobs, automation policies and investigations; a fire only enqueues. Runs where `ARGUS_PROCESS_ROLE` is `worker` or `all` |
| Graph | `graph/` | token and client per Entra app (`entra-app-client.ts`), one-click provisioners, permission grants, groups, mailboxes, Exchange setup |
| Dispatch | `dispatch/` | email through Graph `sendMail` with retry, webhooks with retry and an outbound-URL guard, failure-alert incidents |
| Auth | `auth/` | password accounts (argon2id), Microsoft sign-in, API tokens, password reset by email |
| Vault | `vault/` | AES-256-GCM encryption of every stored credential |
| Backups | `maintenance.ts`, `db-backup.ts`, `backup-remote/`, `retention.ts`, `backup.ts` | daily snapshot, off-server copies, history pruning, and the settings export/import |
| TLS | `tls/` | self-signed or provided certificate and the HTTPS front in the container |

---

## Reports

Each report is a plugin with an id, category, metadata, the Graph application permissions it needs
and a `fetch(transport, params)` that returns rows. `bun run plugin:validate` and the contract test
check every plugin. The catalog page and [report-catalog.md](../04-Guides/report-catalog.md) are
generated from the registry (`bun run docs:catalog`).

Conditions decide whether a run emails anyone: `always`, `count_gt`, `count_changed`, `anomaly`
(baseline deviation), `new_items` (rows not in the previous run) and `metric_delta`.

## Automations

An automation is an `AutomationDefinition` (`automations/types.ts`):

- `plan(transport, params)` is read-only. The engine wraps the transport in a guard that throws on
  any write.
- `apply(transport, action, params)` makes one change and returns `afterState` and a
  `rollbackPayload` (one Graph request that undoes it).
- The contract (`contract.ts`, run in CI) checks metadata, permissions, params and plan behaviour.
  A planned change without a rollback must set `irreversible: true`.

The engine (`engine.ts`) runs Audit or Enforce, enforces `maxActionsPerRun`, journals every
Enforce action before the Graph call, and `rollbackAutomationAction()` replays one stored rollback.

`provision.ts` creates the security group a param needs ("Create the group for me"). It reuses a
group with the catalog name, or the one Argus created before, so repeated clicks make one group.

## AI investigations

`agents/runner.ts` gives the model a fixed set of tools: run a report, a Graph `GET` through the
read-only AI Agents app, and suggest an automation. The run stores findings and every tool step.
`agents/deliver.ts` emails the result. A suggested automation is stored as a proposal; nothing is
created until an admin approves it, and then only as an Audit-mode policy.

Model access goes through the Vercel AI SDK (`ai/model.ts`). Connections, keys and the default model
are managed in `ai/connections.ts`; keys live in the vault. AI setup stays locked until an admin
accepts the experimental notice.

## Run queue and worker

- `enqueueJobRun`, `enqueueAutomationRun`, `enqueueAgentRun` insert a `run_queue` row. A second
  request for the same target while one is queued or running is refused.
- `waitForRun(id, { until })` waits for `"result"` (the history row exists) or `"done"`.
- The worker claims rows with a lease. If a worker dies, the lease expires and the row is queued
  again, unless it was an Enforce run that had reached its write phase: that run is recorded as
  interrupted and its policy is disabled, so a change is never applied twice.
- Caps: `ARGUS_MAX_CONCURRENT_RUNS` (default 4) and `ARGUS_MAX_CONCURRENT_AGENTS` (default 1).

## Graph

`entra-app-client.ts` builds a client per Entra app (reporting, automation, AI agents) with its own
vault keys, certificate or secret auth (`RS256` client assertion), token cache, transport, and
connection test. The Graph client follows `@odata.nextLink`, retries 429 and 5xx with backoff, parses
CSV usage reports, and turns 403s into messages that name the missing permission.

`provisioner.ts` and `automation-provisioner.ts` run the one-click deploy: device-code sign-in,
create or upgrade the app, upload a certificate, grant the permissions, verify. For the automation
app a new app gets every catalog scope by default and an upgrade adds the active policies' scopes
(`defaultScopeMode()`).

## Dispatch

- **Email:** `email.ts` sends through Graph `sendMail` from the configured sender, with retry.
- **Webhooks:** `webhook.ts` posts to each enabled webhook with retry (408, 429, 5xx, honouring
  `Retry-After`). Every URL passes `src/lib/outbound-url.ts`, which refuses loopback, private,
  link-local and cloud-metadata addresses unless listed in `ARGUS_ALLOWED_PRIVATE_HOSTS`.
- **Failure alerts:** `incidents.ts` opens an incident when a job fails the threshold number of times
  in a row, emails the admin contacts, retries delivery, and closes it when the job recovers.

## Vault

`vaultService.set/get/has` encrypt and decrypt with AES-256-GCM, a fresh IV per value, keyed from
`ARGUS_MASTER_KEY`. Values are never returned by the API; changing an app's credentials clears that
app's cached token.

## Backups and retention

- `maintenance.ts` schedules the daily job at 03:17 (Argus timezone). `db-backup.ts` takes the
  `VACUUM INTO` snapshot, also before migrations on an upgrade. Keeps the newest `ARGUS_BACKUP_KEEP` (7). `bun run db:backup` takes one now.
- `backup-remote/`: uploads each snapshot to S3-compatible storage or Azure Blob, encrypted by
  default with a key derived from the master key. Write-only: Argus never lists, reads or deletes
  remote objects.
- `retention.ts`: `pruneHistory()` deletes history older than the retention setting after the
  snapshot, keeping anything still needed (unfinished runs, the newest run per job, rollback-able
  automation runs, investigations with a pending proposal).
- `backup.ts`: the JSON export/import of jobs, templates and non-secret settings (`/api/backup`).

---

## Conventions

- Throw typed `ArgusError`s (`src/lib/errors.ts`); routes turn them into HTTP statuses.
- Inject dependencies for tests instead of mocking modules.
- New report: add a plugin and run `bun run plugin:validate`. New automation: add a definition to
  `automations/catalog/`, register it, and make the contract and smoke tests pass.

---

**See also:** [Architecture](./ARCHITECTURE.md) · [API](./API.md) · [Database](./DATABASE.md) · [Testing](./TESTING.md)
