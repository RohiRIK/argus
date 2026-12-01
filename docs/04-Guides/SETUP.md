# Argus — Initial Setup Guide

> **Last updated:** 2026-11-29

First-time setup: create the first admin account, connect Microsoft 365, and verify delivery.
Argus connects through **three dedicated Entra apps**, and they never share credentials — each has its own vault keys, token cache and Graph client (`src/services/graph/entra-apps.ts`):

| App | Provider | Purpose |
|-----|----------|---------|
| Reporting (`Argus M365`) | `microsoft365` | Read-only reports and jobs |
| Automation (`Argus M365 Automation`) | `microsoft365-automation` | Read-write automation apply and rollback |
| AI Agents (`Argus M365 AI Agents`) | `microsoft365-agents` | Read-only Graph for AI investigations |

You need a Microsoft 365 tenant where you are a **Global Administrator**, and a host with [Bun](https://bun.sh) or Docker.

## Before you connect: create the first admin

On first run Argus has no accounts. `GET /api/auth/setup` reports whether setup is still needed, and announces the one-time setup code to the Argus log (`src/services/auth/accounts.ts`, `announceSetupCode`).

1. Run Argus:

```bash
bun install
export ARGUS_MASTER_KEY=$(openssl rand -hex 32)   # 64 hex chars — the ONLY required secret
bun run db:migrate      # create the local SQLite database
bun run db:seed         # seed report templates
bun run dev             # → http://localhost:8100   (prod: bun run start)
```

`ARGUS_MASTER_KEY` encrypts all stored credentials (AES-256-GCM). It is never logged or stored in the database; `install.sh` writes it to `.env`, so back up that file and restrict access to it. **If lost, stored credentials are irrecoverable.**

2. Copy the setup code from the Argus log.
3. `POST /api/auth/setup` — username, password, setup code, optional email. Success creates the first admin account and signs it in (`src/app/api/auth/setup/route.ts`).
4. Confirm `GET http://localhost:8100/api/health` → `{"status":"healthy"}`.

Optional env (`.env.schema`): `ARGUS_DB_PATH` (SQLite file location; defaults to `./data/argus.db`), `ARGUS_MAX_CONCURRENT_RUNS` (default 4).

Shortcut: `./install.sh` (local) or `./install.sh docker` does install + key + migrate + seed + serve.

## Connect Microsoft 365

Open **Settings → Integrations**. Each card is its own integration: **Reporting**, **Automation**, **AI Agents**.

### Quick Setup (recommended)

On a card, click **Deploy to Microsoft 365**:

1. Copy the device code, open `microsoft.com/devicelogin`, and sign in as your M365 Global Admin.
2. Argus discovers the tenant, creates the dedicated Entra app registration and service principal, generates a self-signed X.509 certificate (private key never leaves Argus; encrypted in the vault), grants the Graph scopes, and verifies live authentication.
3. The scope mode defaults to **all catalog scopes on create** and **active-policy scopes on upgrade** (`src/services/graph/automation-provisioner.ts`, `defaultScopeMode`). On upgrade Argus only adds to the app's existing permissions and never removes any.

### Advanced

Use **Advanced** when Conditional Access blocks device login or you prefer to register the Entra app manually:

1. Save Tenant ID and Client ID (certificate mode: tenantId + clientId; secret mode: plus clientSecret) — encrypted at rest.
2. Certificate: generate a local self-signed X.509 in Argus and download `.cer`, or upload your own. Register it on the Entra app (Azure CLI / PowerShell scripts shown in the card).
3. **Grant permissions** — **Authorize** (admin consent; declares and grants the scopes) or run the one-time script from **One-time setup**. Click **Re-validate** until permissions show granted.
4. **Sender mailbox** — pick an existing M365 mailbox or create a dedicated shared mailbox with the Exchange Online PowerShell script (scopes `Mail.Send` to that mailbox via Exchange RBAC), verify it, then **Send test email**.

Reports are emailed via Graph `sendMail` from the configured sender (Settings → From address, otherwise the integration mailbox). Test Connection shows the sender it will use; it must match that mailbox.

## AI investigations (optional, locked until accepted)

AI setup is disabled by default. On **Settings → AI** (integration `microsoft365-agents`):

1. Read the experimental-feature notice and accept it (`POST /api/ai/notice`; admin only). The notice unlocks provider setup — until the current notice is accepted, saving a provider throws (`src/services/ai/config.ts`, `assertNoticeAccepted`).
2. Save a provider and model (providers include Anthropic, OpenAI, Google Gemini, Azure OpenAI, OpenRouter, Ollama, NVIDIA NIM, Kilo Gateway, Groq, Mistral, xAI, DeepSeek, Together AI, Fireworks AI, Cerebras, and any OpenAI-compatible endpoint; the settings page renders the full list — `src/services/ai/providers.ts`, `AI_PROVIDERS`). Hosted providers require an API key, stored in the vault per provider; Ollama and custom endpoints usually run without one.
3. Test the Microsoft 365 AI Agents connection (read-only Graph GETs through the dedicated agents app), then **Turn on AI investigations**.
4. Open **/agents** and choose one of the six built-in investigations from the Catalog.

Review the provider's data handling first: https://argus.griffin31.com/disclaimer#ai ("Data handling", shown on the AI setup card). Findings can be wrong; suggested changes require admin approval and the Audit → Enforce flow.

See `docs/04-Guides/ai-investigations.md`.

## Forgot password

Password reset is available only for local accounts an admin has opted in per user (`selfResetEnabled`), and only when the account has an email address — reset email is sent from the configured sender mailbox (`src/services/auth/password-reset.ts`, `eligible`). Flow: request code (8 digits, valid 10 minutes) → verify code → complete reset. The reply is the same for every username, and the current password keeps working until the reset completes.

Without a sender mailbox (a fresh install), the code is written to the Argus log instead, for any active local account (`resetChannel` in the same file): `docker logs argus 2>&1 | grep 'reset code'`. `ARGUS_RESET_CODE_LOG=off` disables it; `ARGUS_CONTAINER_NAME` sets the container name the sign-in page shows.

## Verify it works

1. **Settings → Integrations → Test Connection** → green (auth OK, permissions granted, mailbox configured).
2. **Catalog** → pick a report → **Create job** → **Run** → confirm it fetched data and, when conditions met, sent email.
3. Optional: a job's **Test-send** emails a `[TEST]` sample to your admin contacts.

Backups and restore are documented in [`../../INSTALL.md`](../../INSTALL.md) — do not duplicate them here.

## Troubleshooting

- **`AADSTS50011` redirect mismatch** on Authorize → the callback URI doesn't match the app's origin. Register the exact `<origin>/api/integrations/microsoft365/authorize/callback` (scheme + host + port).
- **"Consent pending — can't read grants yet"** after saving creds → normal before granting; run the Authorize step or the one-time script.
- **All permissions still show missing after "Grant admin consent"** → that button only consents *already-declared* permissions. Use **Authorize** or the one-time script, which declare them first.
- **Auth fails (not permissions)** → re-check Tenant ID / Client ID / Client Secret; the secret **Value** (not the secret ID), and that it hasn't expired.
- **Email not sending** → confirm the sender mailbox exists and `Mail.Send` is granted; the mailbox must be a real mailbox in the tenant. Test Connection shows the sender it will use.
- **A security or Conditional Access report returns 403** → `SecurityAlert.Read.All`, `Policy.Read.ConditionalAccess` or `CustomSecAttributeAuditLogs.Read.All` isn't granted yet. Run **Authorize** once and **Re-validate**.
- **"Directory writes are off" when creating an Entra group** → the integration card's group writes are opt-in; turn them on and grant consent again.
- **Lost `ARGUS_MASTER_KEY`** → stored credentials can't be decrypted; set a new key and re-enter credentials.

## See also

- `docs/04-Guides/automations.md` — automation catalog, Audit vs Enforce, rollback
- `docs/04-Guides/ai-investigations.md` — AI investigations
- `docs/04-Guides/report-catalog.md` — built-in reports (generated with `bun run docs:catalog`)
