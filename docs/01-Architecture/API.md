# API

> **Location:** `src/app/api/` (one `route.ts` per path)
> **Pattern:** thin handlers → services/DAOs → `ok()` / `fail()`
> **External API:** `/api/v1/…` with an OpenAPI 3.1 description at `/api/v1/openapi.json`

The UI talks to `/api/*`. Scripts and integrations should use the versioned external API under
`/api/v1`, which is the stable, documented subset.

---

## Response format

Every handler answers in the same envelope (`src/lib/api.ts`).

```json
{ "success": true, "data": { "...": "..." }, "meta": { "total": 100 } }
```

```json
{ "success": false, "error": { "code": "ValidationError", "message": "Invalid job name", "fields": { "name": "Required" } } }
```

```typescript
import { ok, fail } from "@/lib/api";
return ok(data);            // 200
return ok(data, { total }); // with meta
return fail(err);           // maps an ArgusError to its HTTP status, anything else to 500
```

Stack traces, secrets and internal paths are never returned.

## Errors

Typed errors live in `src/lib/errors.ts`.

| Error | HTTP |
|---|---|
| `ValidationError` | 400 |
| `UnauthorizedError` | 401 |
| `ForbiddenError` | 403 |
| `NotFoundError` | 404 |
| `ConflictError` | 409 (for example, a run is already queued or running) |
| `VaultError` | 500 |
| `GraphAuthError`, `GraphApiError`, `DispatchError`, `AiProviderError` | 502 |
| `UnavailableError` | 503 (for example, no worker is running to pick up a queued run) |

The proxy also answers `403 PasswordChangeRequired` while a user still has a one-time password.

---

## Authentication and roles

`src/proxy.ts` checks every request before it reaches a handler.

- **Who can call:** a signed-in user (password or Microsoft session cookie), or a script with
  `Authorization: Bearer <access key>`. Public paths are the sign-in, first-run setup and
  forgot-password flows, `GET /api/auth/providers` and the minimal `GET /api/health`.
- **Roles:** `viewer` < `operator` < `admin` (`src/lib/auth/roles.ts`). Reads need viewer and writes
  need operator, unless a rule says otherwise. Admin only: users, API tokens, vault, backups,
  integration setup and every integration write, settings writes, AI settings writes, approving AI
  proposals, rolling back automation actions, one-click provisioning, and recipient-group writes.
  Switching an automation to Enforce is checked in the automation routes and needs admin.
- **API tokens** (`argus_pat_…`, created on Settings → API) carry their own role and expiry.
  They work **only** on `/api/v1/…`; the unversioned `/api/…` refuses them with 403.
- **Cross-site writes** (another site's page sending POST/PUT/PATCH/DELETE) are refused with 403.
- **Sign-in throttling:** repeated failures slow sign-in down per address instead of locking the
  account. There is no general API rate limit.

See [SECURITY.md](./SECURITY.md) for sessions, the setup code and the access key.

## External API (`/api/v1`)

`/api/v1/<path>` is forwarded to `/api/<path>`, but only for the operations listed in
`src/lib/openapi/operations.ts`; anything else is 404 or 405. Fetch the current list, with
request and response shapes, from `GET /api/v1/openapi.json`.

Long work is asynchronous. `POST /api/v1/agents/{id}/run` returns the run as soon as the worker
has started it (status `running`); poll `GET /api/v1/agents/runs/{runId}` until the status is
`success`, `failed` or `interrupted`.

---

## Endpoints

Generated from the route files on `dev`. Roles follow the rules above.

### Health & capabilities

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/health` | DB connection, WAL mode, vault status. |

### Sign-in, accounts and sessions

| Method | Path | What it does |
|---|---|---|
| `POST` | `/api/auth/email` | Change your own email; the current password is required. |
| `POST` | `/api/auth/forgot` | Public. Email a reset code if the account may reset itself. |
| `POST` | `/api/auth/forgot/reset` | Public. Set the new password; needs the verify step's cookie. |
| `POST` | `/api/auth/forgot/verify` | Public. Trade the emailed code for a one-time ticket cookie. |
| `POST` | `/api/auth/login` | Username + password → 12-hour session cookie. |
| `POST` | `/api/auth/logout` | Clear the session cookie. |
| `GET` | `/api/auth/me` | The signed-in identity and role (set by the proxy), plus display details. |
| `GET` | `/api/auth/microsoft/callback` | Public. Microsoft redirects here after sign-in. |
| `GET` | `/api/auth/microsoft/start` | Public. Begin "Sign in with Microsoft". |
| `POST` | `/api/auth/password` | Change the signed-in user's password. |
| `GET` | `/api/auth/providers` | Public. Which sign-in methods the login page should offer. |
| `POST` | `/api/auth/sessions/revoke` | Sign the current user out of every other browser and device. |
| `GET` | `/api/auth/setup` | Public. Does Argus still need its first account? |
| `POST` | `/api/auth/setup` | Create the first admin account and sign it in. |
| `GET` | `/api/users` | Every account (no password hashes). |
| `POST` | `/api/users` | Invite someone from Entra ID, or add a password account. |
| `PATCH` | `/api/users/{id}` | Role, disable/enable, self-service reset, email. |
| `DELETE` | `/api/users/{id}` | Remove an account. |
| `POST` | `/api/users/{id}/invite` | Email the invitation again. |
| `POST` | `/api/users/{id}/password` | Email the user a new one-time password. |
| `POST` | `/api/users/{id}/sessions/revoke` | Sign this user out of every browser and device. |

### API tokens

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/api-tokens` | Every API token (never the secret or its hash). |
| `POST` | `/api/api-tokens` | Create a token. |
| `DELETE` | `/api/api-tokens/{id}` | Revoke a token; it stops working on the next request. |

### Report catalog & jobs

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/baselines/{jobId}` | Baseline metrics + current stats for a job. |
| `GET` | `/api/catalog` | Available report plugins with metadata. |
| `POST` | `/api/catalog/quick-enable` | Create a scheduled job using plugin defaults. |
| `GET` | `/api/jobs` | List jobs with their latest execution summary. |
| `POST` | `/api/jobs` | Create a job. |
| `GET` | `/api/jobs/{id}` | One job. |
| `PUT` | `/api/jobs/{id}` | Update a job. |
| `DELETE` | `/api/jobs/{id}` | Delete a job and unschedule it. |
| `GET` | `/api/jobs/{id}/executions` | Execution history for a job. |
| `POST` | `/api/jobs/{id}/run` | Trigger an immediate execution. |
| `GET` | `/api/jobs/{id}/schedule-preview` | Next 5 run times. |
| `POST` | `/api/jobs/{id}/snooze` | Pause scheduled fires for N hours/days (auto-resumes). |
| `DELETE` | `/api/jobs/{id}/snooze` | Clear the snooze and resume immediately. |
| `POST` | `/api/jobs/{id}/test-send` | Email a rendered sample of this job to yourself. |
| `POST` | `/api/onboarding/starter-pack` | Idempotently create 4 recommended baseline jobs. |

### Run history & logs

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/alerts/incidents` | Recent failure-alert incidents and their notification attempts. |
| `GET` | `/api/executions/{id}` | Execution details plus its logs. |
| `GET` | `/api/executions/{id}/download` | Download the stored report as a rendered HTML file or the run's data as CSV (Content-Disposition attachment). |
| `GET` | `/api/executions/{id}/preview` | The generated HTML report (raw). |
| `GET` | `/api/logs` | Report and automation logs merged newest first, keyset-paginated. |
| `GET` | `/api/runs` | Report executions and automation runs merged newest first, keyset-paginated. |

### Automations

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/automations` | List all configured automation policies + latest run summary + recent runs. |
| `POST` | `/api/automations` | Create an automation policy (or deploy a curated solution pack in Audit mode). |
| `POST` | `/api/automations/actions/{actionId}/rollback` | Undo a previously applied Graph mutation using its snapshot rollbackPayload. |
| `GET` | `/api/automations/catalog` | List all built-in M365 automations, packs, and integration readiness. |
| `POST` | `/api/automations/provision` | Create (or reuse) the tenant object a catalog param needs. |
| `GET` | `/api/automations/runs/{runId}` | Inspect full run details, per-target pre/post JSON snapshots, and logs. |
| `GET` | `/api/automations/{id}` | Policy detail + catalog metadata + recent runs. |
| `PUT` | `/api/automations/{id}` | Update policy settings (mode, params, schedule, status, maxActionsPerRun). |
| `DELETE` | `/api/automations/{id}` | Delete policy and unschedule cron task. |
| `POST` | `/api/automations/{id}/run` | Trigger an immediate Audit (Dry-Run) or Enforce execution. |

### AI investigations

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/agents` | Investigations with their latest run, plus what the editor needs. |
| `POST` | `/api/agents` | Create an investigation, or `{ templateId }` to add a built-in one. |
| `GET` | `/api/agents/proposals` | Automations suggested by investigations. |
| `POST` | `/api/agents/proposals/{id}` | Approve (creates an Audit-mode automation) or reject. |
| `GET` | `/api/agents/runs/{runId}` | One run with its tool steps and suggested automations. |
| `GET` | `/api/agents/{id}` | The investigation and its recent runs. |
| `PUT` | `/api/agents/{id}` | Edit. |
| `DELETE` | `/api/agents/{id}` | Delete with its runs. |
| `POST` | `/api/agents/{id}/run` | Start an investigation now. |
| `GET` | `/api/ai` | AI investigations settings (never returns keys) and the provider catalog. |
| `PUT` | `/api/ai` | Save provider, model and (optionally) a new API key. |
| `GET` | `/api/ai/connections` | Saved AI model connections (never the keys). |
| `POST` | `/api/ai/connections` | Add, change or remove a model connection. |
| `POST` | `/api/ai/enable` | Turn AI investigations on (accepting the notice) or off. |
| `DELETE` | `/api/ai/key` | Forget the stored API key of one provider. |
| `POST` | `/api/ai/models` | Live model list from the provider. |
| `POST` | `/api/ai/notice` | Accept the experimental-feature notice, which unlocks provider setup. |
| `POST` | `/api/ai/test` | Send one tiny prompt to the saved model. |

### Templates

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/templates` | All email templates. |
| `POST` | `/api/templates` | Create a template. |
| `POST` | `/api/templates/preview` | Render a template body (html\|text) with fixture or live M365 data. |
| `POST` | `/api/templates/test-send` | Email current template draft with sample/live telemetry. |
| `GET` | `/api/templates/{id}` | One template. |
| `PUT` | `/api/templates/{id}` | Save a template (the previous version is kept). |
| `DELETE` | `/api/templates/{id}` | Delete a custom template. |
| `POST` | `/api/templates/{id}/reset` | Restore built-in defaults (snapshots prior version). |
| `GET` | `/api/templates/{id}/versions` | Prior snapshots, newest first. |
| `POST` | `/api/templates/{id}/versions/{versionId}/revert` | Restore a previous snapshot's content. |

### Recipients & directory

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/directory` | Search Entra directory for UI pickers. |
| `GET` | `/api/recipient-groups` | List all recipient groups with computed effective members. |
| `POST` | `/api/recipient-groups` | Create (Entra/linked/local) or bootstrap 3 standard groups. |
| `GET` | `/api/recipient-groups/{id}` | One recipient group with its members. |
| `PUT` | `/api/recipient-groups/{id}` | Rename or change a group. |
| `DELETE` | `/api/recipient-groups/{id}` | Delete a group. |
| `PUT` | `/api/recipient-groups/{id}/members` | Apply batched Entra user + static email additions/removals in one save. |
| `POST` | `/api/recipient-groups/{id}/members` | Add an Entra user or static email to a group. |
| `DELETE` | `/api/recipient-groups/{id}/members` | Remove an Entra user or static email from a group. |
| `POST` | `/api/recipient-groups/{id}/sync` | Live-sync members from Entra ID. |

### Integrations (Microsoft 365 apps, webhooks)

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/integrations` | All integrations with their webhook counts. |
| `GET` | `/api/integrations/{provider}/audit` | Recent privileged-action audit entries. |
| `GET` | `/api/integrations/{provider}/authorize` | Build the delegated admin authorization URL (the "Authorize" button opens it in a popup) and stash a CSRF state cookie. |
| `GET` | `/api/integrations/{provider}/authorize/callback` | The OAuth redirect target. |
| `GET` | `/api/integrations/{provider}/capabilities` | Opt-ins and last verified readiness per capability. |
| `PUT` | `/api/integrations/{provider}/capabilities` | Opt in/out of Entra group writes. |
| `GET` | `/api/integrations/{provider}/cert` | Read certificate metadata or download public .cer file. |
| `POST` | `/api/integrations/{provider}/cert` | Generate a new X.509 certificate locally & save private key to vault. |
| `POST` | `/api/integrations/{provider}/connect` | Mark connected, store config. |
| `GET` | `/api/integrations/{provider}/consent-url` | Admin-consent URL for Entra app permissions. |
| `POST` | `/api/integrations/{provider}/deploy/start` | Begin one-click Azure deployment. |
| `GET` | `/api/integrations/{provider}/deploy/{sessionId}` | Poll device-code login + provisioning steps. |
| `POST` | `/api/integrations/{provider}/disconnect` | Mark disconnected. |
| `POST` | `/api/integrations/{provider}/grant` | Programmatically grant missing Graph scopes. |
| `GET` | `/api/integrations/{provider}/mailboxes` | List candidate M365 mailboxes + setup script. |
| `POST` | `/api/integrations/{provider}/mailboxes` | Select existing, verify dedicated, or send test email. |
| `GET` | `/api/integrations/{provider}/required-permissions` | The Graph application permissions Argus requests, plus a copy-paste PowerShell snippet to grant them. |
| `POST` | `/api/integrations/{provider}/test` | Live Entra auth + permission check for either M365 integration. |
| `GET` | `/api/integrations/{provider}/webhooks` | List webhooks for an integration (creating the integration if absent). |
| `POST` | `/api/integrations/{provider}/webhooks` | Add a webhook URL to an integration. |
| `PUT` | `/api/integrations/{provider}/webhooks/{id}` | Change a webhook. |
| `DELETE` | `/api/integrations/{provider}/webhooks/{id}` | Remove a webhook. |
| `POST` | `/api/integrations/{provider}/webhooks/{id}/test` | Send a synthetic test payload to a single webhook. |

### Settings, maintenance windows & vault

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/maintenance-windows` | List all configured maintenance windows. |
| `POST` | `/api/maintenance-windows` | Create a recurring or one-off maintenance window. |
| `GET` | `/api/maintenance-windows/{id}` | Fetch a single maintenance window. |
| `PUT` | `/api/maintenance-windows/{id}` | Update or toggle a maintenance window. |
| `DELETE` | `/api/maintenance-windows/{id}` | Remove a maintenance window. |
| `GET` | `/api/settings` | General settings and the app version. |
| `PUT` | `/api/settings` | Save general settings. |
| `GET` | `/api/settings/permissions` | Current mailbox permission status. |
| `POST` | `/api/settings/permissions/remediate` | Re-validate after admin applied a fix. |
| `GET` | `/api/vault` | Which credentials are stored (values are never returned). |
| `PUT` | `/api/vault` | Upsert one or more credentials (encrypted server-side). |
| `POST` | `/api/vault/test` | Validate stored credentials. |

### Backups

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/backup` | Download jobs + templates + non-secret settings (no vault). |
| `POST` | `/api/backup` | Restore from a backup payload (validated before any write). |
| `GET` | `/api/db-backups` | Local snapshots and remote storage settings (no secrets). |
| `POST` | `/api/db-backups` | Take a snapshot now, and copy it off-server when remote storage is on. |
| `PUT` | `/api/db-backups/remote` | Save remote storage settings; new credentials go to the vault. |
| `DELETE` | `/api/db-backups/remote` | Stop uploading and delete the stored credentials. |
| `POST` | `/api/db-backups/remote/test` | Write a small test object with the saved settings. |

### External API

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/v1/openapi.json` | OpenAPI 3.1 description of the external API (any signed-in role). |

## Behaviour worth knowing

- **Runs go through the queue.** `POST /api/jobs/:id/run`, `POST /api/automations/:id/run` and
  `POST /api/agents/:id/run` add a row to `run_queue`; the worker runs it. A second run of the same
  target while one is queued or running gets `409`. With no worker running, the call returns `503`.
- **Delivery preflight.** Creating or activating a job returns `blockers` (`code`, `message`,
  `repairHref`). A job asked to be active that would email no one is saved as `disabled`.
  `deliveryMode: "none"` marks a job compute-only. `POST /api/jobs/:id/run` on a paused job runs as a
  diagnostic and sends no email.
- **Automations start in Audit.** `POST /api/automations` refuses `mode: "enforce"`. Switching to
  Enforce needs an admin, `confirmEnforce: true` and a finished Audit run of the current settings.
  Each applied action stores its rollback; actions without one are flagged `irreversible`.
- **Paging.** `/api/runs` and `/api/logs` are keyset-paginated: pass the returned `cursor`.

---

**See also:** [Services](./SERVICES.md) · [Database](./DATABASE.md) · [Security](./SECURITY.md) · [Architecture](./ARCHITECTURE.md)
