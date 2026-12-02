# AI Investigations Guide

> **Last updated:** 2026-11-29

AI investigations let an agent read your Microsoft 365 tenant through Argus, write up findings, and suggest automations — nothing changes until an admin approves it.

## 1. Turn it on

AI is off by default and stays locked until an admin accepts the experimental-feature notice:

1. Open **Settings → Integrations → AI Agents** (integration `microsoft365-agents`) or **Settings → AI**.
2. Read the notice: investigations can send selected Microsoft 365 data — including users, sign-ins, devices and report results — to your selected model provider. Use an endpoint you control if tenant data must stay on your infrastructure.
3. Tick the acknowledgement and **Accept and continue** (`POST /api/ai/notice`; admin only). Until the current notice is accepted, saving a provider throws (`src/services/ai/config.ts`, `assertNoticeAccepted`).
4. Save a provider and model, test the connection, then **Turn on AI investigations**.
5. Open **/agents** and choose one of the six built-in investigations from the Catalog.

Review the provider's data handling first: https://argus.griffin31.com/disclaimer#ai ("Data handling", shown on the AI setup card).

## 2. Providers

The model connection lives on the `ai` integration row; credentials are scoped to individual connections (`src/services/ai/config.ts`, `src/services/ai/connections.ts`). Providers (`src/services/ai/providers.ts`) include Anthropic, OpenAI, Google Gemini, Azure OpenAI (your own deployment; endpoint and deployment name), OpenRouter, Ollama (local; API key optional), NVIDIA NIM, Kilo Gateway, Groq, Mistral, xAI, DeepSeek, Together AI, Fireworks AI, Cerebras, and any OpenAI-compatible endpoint (LM Studio, vLLM, LiteLLM). The settings page renders the full list (`AI_PROVIDERS`).

Hosted providers require an API key, stored in the vault per provider. Ollama and custom endpoints usually run without one.

## 3. What an investigation can do — and what it cannot

Tools (`src/services/agents/tools.ts`; all of them read):

| Tool | What it does |
|------|--------------|
| Run reports | Runs any report from the Argus catalog except usage CSV reports and the manual query report; returns a summary and up to 40 rows |
| Query Microsoft Graph | Read-only GET through the AI Agents app, e.g. `/users?$select=displayName,accountEnabled&$top=50`; relative paths only, no host |
| Suggest automations | Lists catalog automations and records a proposal: automation, parameters, reason |

The agent ends with **submit_findings**: a summary plus one finding per issue, each with severity (critical, high, medium, low, info), evidence, affected items and a recommendation.

Nothing writes to Microsoft Graph directly. `propose_automation` only records a suggestion; an admin must approve it, and the approved automation first runs in Audit mode.

## 4. Runs

Open **/agents**, pick an investigation, and run it (manual, preset daily/weekly/monthly, or cron).

`POST /api/agents/{id}/run` queues the run (`409` if it is already running) and returns the run. The page polls `GET /api/agents/runs/{runId}` for the run, its tool steps and its suggested automations (`src/app/api/agents/[id]/run/route.ts`, `src/app/api/agents/runs/[runId]/route.ts`).

A run produces:

- **Findings** with severity, evidence and recommendations — emailed with the same sender, recipient groups and maintenance windows as report jobs (`src/services/agents/deliver.ts`, `src/services/agents/email.ts`). Nothing sends during a maintenance window, and no sender mailbox means no email.
- **Tool trace** — every tool call and its output is logged to the run.
- **Proposals** — suggested automations wait in **/agents/proposals**. Approving one creates an automation policy in **Audit** mode, on a manual schedule, and starts an audit run so you can review the exact planned changes before anything can be enforced (`src/services/agents/service.ts`, `decideProposal`).

Findings can be wrong — review them before acting.

## 5. Built-in investigations (Catalog, six)

| Investigation | What it looks at |
|---------------|------------------|
| Sign-in risk triage | Risky users, risk detections, unusual sign-ins |
| Privileged access review | Admins without MFA, stale admin accounts, Global Administrator count |
| License waste hunter | Licenses assigned to disabled, dormant or departed users |
| App credential hygiene | Expiring app secrets and certificates, risky service principals |
| Guest access cleanup | Inactive guests and guests in sensitive groups |
| Weekly security digest | Security alerts, Secure Score, device compliance, audit log changes |

(`src/services/agents/templates.ts`, `AGENT_TEMPLATES`) Each template lists its reports, schedule and instructions; you can edit any agent after creation.

## 6. Boundaries

- The AI Agents app is read-only (`src/services/graph/entra-apps.ts`, `readOnly`); it never gets write scopes.
- Nothing changes the tenant until an admin approves a proposal and runs Enforce through the normal automation flow.
- See `docs/04-Guides/automations.md` for Audit vs Enforce and the safety model.
- See `docs/04-Guides/SETUP.md` for connecting Microsoft 365 and the sender mailbox.

## See also

- `docs/04-Guides/automations.md` — automation catalog, Audit vs Enforce, rollback
- `docs/04-Guides/SETUP.md` — first-time setup
- `docs/04-Guides/report-catalog.md` — built-in reports (generated with `bun run docs:catalog`)
