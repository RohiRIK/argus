# Database

> **Engine:** SQLite in WAL mode, through Drizzle ORM
> **Schema:** `src/db/schema.ts` (26 tables) · **DAOs:** `src/db/dao/` · **Migrations:** `drizzle/` (`0000`–`0030`)

The whole state of Argus is one SQLite file (`ARGUS_DB_PATH`, `/app/data/argus.db` in Docker).
The web process and the worker share it. Secrets in it are encrypted; see [SECURITY.md](./SECURITY.md).

---

## Tables

### Reports

| Table | Purpose | References |
|---|---|---|
| `jobs` | Scheduled report jobs: report, schedule, conditions, recipients, template. | templates |
| `executions` | One row per report run (status, trigger, delivery status, counts). | jobs |
| `logs` | Log lines of a report run. | executions |
| `execution_rows` | Snapshot of a run's result rows, keyed by row identity, for row-level diffs against the previous run. | executions, jobs |
| `baselines` | Metric history per job for anomaly (`metric_delta`) conditions. | jobs |
| `alert_incidents` | Failure-alert incidents: one per failure streak per job, with delivery attempts. | jobs |
| `templates` | Email templates (report and automation), built-in and custom. | — |
| `template_versions` | Previous versions of a template, for revert. | templates |
| `maintenance_windows` | Recurring or one-off periods when report email is muted. | — |
| `recipient_groups` | Recipient groups: Entra security groups, linked groups or local lists, expanded to email addresses at send time. | — |

### Automations

| Table | Purpose | References |
|---|---|---|
| `automation_policies` | Configured automations: catalog type, mode (`audit`/`enforce`), params, schedule, `maxActionsPerRun`. | — |
| `automation_runs` | One row per automation run (audit, enforce or rollback) with counts and summary. | automation_policies |
| `automation_actions` | Per-target planned or applied change: before/after snapshots, `rollbackPayload`, `irreversible`. | automation_policies, automation_runs |
| `automation_logs` | Log lines of an automation run. | automation_runs |

### AI investigations

| Table | Purpose | References |
|---|---|---|
| `agents` | AI investigations: instruction, allowed read-only tools, model, optional schedule. | — |
| `agent_runs` | One row per investigation run: status, findings, tool trace, model used. | agents |
| `agent_proposals` | Automations an investigation suggested; an admin approves one into an Audit-mode policy or rejects it. | agent_runs, agents |

### Run queue and workers

| Table | Purpose | References |
|---|---|---|
| `run_queue` | Durable queue of report, automation and investigation runs; the worker claims rows with a renewable lease. | — |
| `worker_heartbeats` | Liveness of worker processes, shown on the health page. | — |

### Accounts and access

| Table | Purpose | References |
|---|---|---|
| `users` | Accounts: username, email, role, auth source (password or Microsoft), argon2id hash, self-service reset flag. | — |
| `api_tokens` | API tokens for `/api/v1`: SHA-256 hash only, own role, optional expiry, revocation. | — |
| `audit` | Append-only log of privileged actions (grants, deploys, enforce runs, rollbacks, user changes). | — |

### Platform

| Table | Purpose | References |
|---|---|---|
| `vault` | AES-256-GCM encrypted credentials (client secrets, private keys, provider API keys, backup keys). | — |
| `integrations` | Integration records (Microsoft 365 reporting, automation and AI agents apps) and their config. | — |
| `webhooks` | Outgoing webhook targets per integration, with last delivery result. | integrations |
| `settings` | Singleton row of general settings: organization name, timezone, language, retention days, global recipients, sender, alert threshold. | — |

### Columns

Generated from `schema.ts`. Primary keys are app-generated UUID strings; timestamps are ISO-8601
UTC strings; JSON columns use `text({ mode: "json" })` with a typed `$type<T>()`.

- **`jobs`**: `id`, `name`, `description`, `report_type`, `params`, `schedule_type`, `schedule_preset`, `cron_expression`, `template_id`, `recipients`, `recipient_group_ids`, `conditional_rules`, `tags`, `status`, `delivery_mode`, `snoozed_until`, `created_at`, `updated_at`
- **`executions`**: `id`, `job_id`, `status`, `trigger`, `delivery_status`, `started_at`, `ended_at`, `records_processed`, `graph_api_latency_ms`, `error_message`, `output_html`, `email_sent`, `email_recipients`, `suppression_reason`, `baseline_snapshot`, `metrics_snapshot`, `webhook_delivered`, `webhook_error`, `created_at`
- **`logs`**: `id`, `execution_id`, `level`, `message`, `timestamp`
- **`execution_rows`**: `id`, `execution_id`, `job_id`, `row_key`, `row_data`, `created_at`
- **`baselines`**: `id`, `job_id`, `metric_name`, `metric_value`, `window_days`, `calculated_at`
- **`alert_incidents`**: `id`, `job_id`, `opened_at`, `closed_at`, `failure_count`, `last_execution_id`, `notify_status`, `notify_attempts`, `last_attempt_at`, `next_attempt_at`, `last_error`, `suppression_reason`
- **`templates`**: `id`, `name`, `report_type`, `subject`, `html_body`, `text_body`, `is_default`, `language`, `managed`, `source_hash`
- **`template_versions`**: `id`, `template_id`, `version`, `subject`, `html_body`, `text_body`, `created_at`
- **`maintenance_windows`**: `id`, `name`, `kind`, `day_of_week`, `start_minute`, `end_minute`, `starts_at`, `ends_at`, `enabled`, `created_at`, `updated_at`
- **`recipient_groups`**: `id`, `name`, `description`, `entra_group_id`, `entra_display_name`, `managed_by_argus`, `static_members`, `cached_entra_members`, `last_synced_at`, `last_sync_error`, `created_at`, `updated_at`
- **`automation_policies`**: `id`, `name`, `description`, `automation_type`, `mode`, `params`, `schedule_type`, `schedule_preset`, `cron_expression`, `recipients`, `recipient_group_ids`, `notify_on`, `max_actions_per_run`, `tags`, `status`, `snoozed_until`, `created_at`, `updated_at`
- **`automation_runs`**: `id`, `policy_id`, `mode`, `trigger`, `status`, `started_at`, `ended_at`, `evaluated_count`, `planned_count`, `applied_count`, `failed_count`, `graph_api_latency_ms`, `error_message`, `summary_text`, `output_html`, `email_sent`, `email_recipients`, `webhook_delivered`, `webhook_error`, `created_at`
- **`automation_actions`**: `id`, `run_id`, `policy_id`, `target_type`, `target_id`, `target_label`, `action_type`, `status`, `reason`, `before_state`, `after_state`, `rollback_payload`, `irreversible`, `error_message`, `created_at`
- **`automation_logs`**: `id`, `run_id`, `level`, `message`, `timestamp`
- **`agents`**: `id`, `name`, `description`, `template_id`, `instructions`, `model_connection_id`, `tools`, `report_ids`, `max_steps`, `schedule_type`, `schedule_preset`, `cron_expression`, `recipients`, `recipient_group_ids`, `notify_on`, `status`, `created_by`, `created_at`, `updated_at`
- **`agent_runs`**: `id`, `agent_id`, `trigger`, `triggered_by`, `status`, `provider`, `model`, `summary`, `findings`, `steps`, `input_tokens`, `output_tokens`, `error_message`, `email_sent`, `started_at`, `ended_at`
- **`agent_proposals`**: `id`, `run_id`, `agent_id`, `automation_type`, `params`, `reason`, `status`, `policy_id`, `decided_by`, `decided_at`, `created_at`
- **`run_queue`**: `id`, `kind`, `target_id`, `payload`, `status`, `priority`, `dedupe_key`, `attempts`, `max_attempts`, `available_at`, `lease_owner`, `lease_expires_at`, `result_id`, `last_error`, `error_code`, `created_at`, `started_at`, `finished_at`
- **`worker_heartbeats`**: `id`, `role`, `pid`, `hostname`, `started_at`, `seen_at`
- **`users`**: `id`, `username`, `password_hash`, `created_at`, `updated_at`, `last_login_at`, `role`, `disabled_at`, `auth_source`, `entra_oid`, `display_name`, `email`, `invited_at`, `must_change_password`, `sessions_revoked_at`, `self_reset_enabled`
- **`api_tokens`**: `id`, `name`, `prefix`, `token_hash`, `role`, `created_by`, `created_at`, `expires_at`, `last_used_at`, `revoked_at`, `revoked_by`
- **`audit`**: `id`, `action`, `provider`, `outcome`, `detail`, `created_at`
- **`vault`**: `id`, `key`, `value`, `iv`, `tag`, `updated_at`
- **`integrations`**: `id`, `provider`, `name`, `status`, `config`, `last_health_check`, `error_message`, `created_at`, `updated_at`
- **`webhooks`**: `id`, `integration_id`, `name`, `url`, `secret`, `include_full_html`, `payload_template`, `enabled`, `last_delivery_status`, `last_delivery_at`, `created_at`, `updated_at`
- **`settings`**: `id`, `master_key_hash`, `global_recipients`, `global_recipient_group_ids`, `admin_contacts`, `last_permission_check`, `permission_status`, `language`, `timezone`, `retention_days`, `from_address`, `reply_to`, `organization_display_name`, `missing_permissions`, `alert_threshold`, `suppress_empty_reports`

---

## Client (`src/db/client.ts`)

```typescript
getDb()     // singleton Drizzle instance
getRawDb()  // raw bun:sqlite connection (PRAGMAs, health probe)
closeDb()   // shutdown
```

PRAGMAs set on open:

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;       -- with WAL
PRAGMA mmap_size = 268435456;      -- 256 MiB
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -16000;        -- ~16 MiB
PRAGMA wal_autocheckpoint = 1000;
```

`bun:sqlite` and `drizzle-orm/bun-sqlite` are loaded with `createRequire()` at runtime so the Next.js
bundle never imports them. Never import them at the top level of bundled code.

Two processes write the same file (web and worker). Cross-process changes are noticed through
`PRAGMA data_version` (`dataVersionWatcher()` in `src/services/run-queue.ts`).

## DAOs (`src/db/dao/`)

Each DAO is a plain object (`jobsDao`, `automationActionsDao`, `runQueueDao`, …) with `findById`,
`create`, `update`, `delete` and table-specific queries. Multi-row writes that must land together
(a run's final status with its logs and actions) use one transaction, for example
`executionsDao.finalize()` and `automationRunsDao.finalize()`.

| File | Covers |
|---|---|
| `jobs.ts`, `executions.ts`, `execution-rows.ts`, `baselines.ts`, `alert-incidents.ts` | report jobs and runs |
| `templates.ts`, `maintenance-windows.ts`, `recipient-groups.ts` | email, muting and recipients |
| `automations.ts` | automation policies, runs, actions and logs |
| `agents.ts` | investigations, runs and proposals |
| `run-queue.ts` | run queue and worker heartbeats |
| `activity-runs.ts`, `activity-logs.ts` | merged report + automation history for `/activity` |
| `users.ts`, `api-tokens.ts`, `audit.ts` | accounts, tokens and the audit log |
| `integrations.ts`, `webhooks.ts`, `settings.ts` | platform records |

The vault has no DAO; `src/services/vault/` reads and writes it.

## Migrations

```bash
bun run db:generate   # write a migration from schema changes
bun run db:migrate    # apply pending migrations
bun run db:seed       # default templates and integration records
```

The Docker image runs `db:migrate` and `db:seed` on every start. Before applying any on an existing database, Argus takes a
snapshot (`backupBeforeMigrate()` in `src/db/migrate.ts`); a failed snapshot stops the upgrade.
After the SQL, `runMigrations()` runs the idempotent template-ownership backfill.

Recent migrations: `0025` AI investigations tables · `0026` AI model connections · `0027` run queue · `0029` `users.self_reset_enabled` ·
`0030` `automation_actions.irreversible`.

## Backups and retention

- A daily snapshot (`VACUUM INTO`) goes to `backups/` next to the database; the newest 7 are kept
  (`ARGUS_BACKUP_KEEP`). Off-server copies to S3-compatible storage or Azure Blob are optional and
  encrypted by default. Restore steps are in [INSTALL.md](../../INSTALL.md).
- After the snapshot, history older than Settings → Data retention is deleted (report runs, closed
  incidents, automation runs, investigation runs). The audit log keeps at least 365 days. Unfinished
  runs, the newest run of each job, rollback-able automation runs and investigations with a pending
  proposal are kept.

---

**See also:** [Services](./SERVICES.md) · [API](./API.md) · [Architecture](./ARCHITECTURE.md)
