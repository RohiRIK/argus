# Argus — Knowledge Base

**Updated:** 2026-12-03
**Version:** 0.6.3

## Overview

Self-hosted Microsoft 365 admin notification and reporting system. Bun 1.3 + Next.js 16 App Router (`--webpack`) + SQLite/Drizzle ORM, non-root Docker image (`linux/amd64` + `linux/arm64`) run as a web and a worker container. Jenkins-inspired operational model: Catalog → Jobs → Executions → Logs.

## Stack

| Layer | Tech |
|-------|------|
| Runtime | Bun 1.3 |
| Framework | Next.js 16 (App Router, React 19, `--webpack`) |
| Lang | TypeScript 6.0 (`strict`) |
| DB | SQLite + WAL (`bun:sqlite` via runtime `createRequire`) |
| ORM | Drizzle ORM 0.36 (`26` tables, migrations `0000`–`0030`) |
| Styling | Tailwind CSS (Operator editorial design system, 5 themes + dark/light) |
| Icon system | In-house inline SVG (`src/components/icons.tsx`, no icon library) |
| Scheduler | `node-cron` + bounded run queue (`enqueueRun`) |
| Graph Auth | RSA-2048 X.509 Certificate (`RS256` `client_assertion`) or Client Secret |
| Encryption | AES-256-GCM (Bun / Node crypto) |

## Structure

```
src/
├── app/           # Next.js App Router pages + thin API route handlers
├── components/    # UI client components + custom SVG icons
├── config/        # Zod env parser (uncached for test isolation; ARGUS_ENV, PORT, ARGUS_MASTER_KEY)
├── db/            # Schema (26 tables) + Drizzle DAOs (19 modules) + client + migrations/seed
├── lib/           # Utilities (errors, API helpers, cron, validation, request-origin, graph-consent)
└── services/      # Business logic (executor, scheduler, run-queue, backup, reports, automations, graph, dispatch, vault)
tests/             # 87 unit/integration test files (821 tests, bun test)
e2e/               # Playwright E2E + VR specs (playwright.config.ts)
drizzle/           # generated SQLite migrations (0000–0030)
```

## Where To Look

| Task | Location | Notes |
|------|----------|-------|
| Report implementations | `src/services/reports/` | 26 built-in reports (JSON + CSV) + custom query |
| Automations | `src/services/automations/` | `registry.ts`, `engine.ts` (read-only `plan()` guard, enforce, rollback), `provision.ts`, `catalog/` (19 automations incl. `lifecycle.ts`); separate Entra app via `graph/automation-client.ts` |
| Report engine | `src/services/report-engine/` | baseline, `metric_delta` conditions, maintenance mute, row diff, templates |
| Graph API transport & setup | `src/services/graph/` | `cert.ts`, `provisioner.ts`, `auth.ts`, `client.ts`, `mailboxes.ts`, `groups.ts`, `connection-test.ts`, `permissions-grant.ts` |
| Email/webhook dispatch | `src/services/dispatch/` | `email.ts` (`sendMail` retry), `alerts.ts`, `webhook.ts` |
| Encrypted vault | `src/services/vault/` | AES-256-GCM + cache invalidation |
| Executor + scheduler | `src/services/executor.ts`, `scheduler.ts`, `run-queue.ts` | recipient group expansion, bounded concurrency, `409` overlap lock |
| DB schema & DAOs | `src/db/schema.ts`, `src/db/dao/` | 26 tables, 19 DAOs (`automations.ts`, `recipient-groups.ts`, `maintenance-windows.ts`, etc.) |
| API routes | `src/app/api/` | Thin handlers using `ok()`/`fail()` & `parseBody()` |
| Settings & onboarding | `src/app/settings/` | General, Recipients, Integrations (one page per Entra app: reporting, automation, AI agents), AI, Backups, API |
| AI investigations | `src/services/agents/`, `src/services/ai/` | read-only agent runner, providers, model connections; proposals → Audit-mode policies |
| Run queue & worker | `src/services/run-queue.ts`, `worker.ts`, `scripts/worker.ts` | durable `run_queue`, leases, `ARGUS_PROCESS_ROLE` web/worker/all |
| Tests & E2E | `tests/`, `e2e/` | `bun test tests/`, `bun run e2e:app` |

## Contributor vs maintainer work

- **Outside contributors** add only community reports: `community-reports/<id>.yaml` + `<id>.md`, read-only, built with `bun run report:new <id>` and checked with `bun run report:test <id>` and `bun run plugin:validate`. Agents follow `.claude/skills/argus-community-report/SKILL.md`.
- **Maintainers only:** TypeScript plugins, automations, templates and anything that changes a tenant (`bun run plugin:new`, `.claude/skills/argus-plugin/SKILL.md`). PRs from outside contributors that add automations or write actions aren't accepted.

## Conventions & Anti-Patterns

- **Imports:** `@/` path alias maps to `src/`; never use `as any` or `@ts-ignore`.
- **SQLite constraint:** Never top-level import `bun:sqlite` or `drizzle-orm/bun-sqlite` in Next-bundled code — `src/db/client.ts` loads via runtime `createRequire`.
- **Secrets:** Only `ARGUS_MASTER_KEY` belongs in `.env`; all other credentials/private keys stay AES-256-GCM encrypted in SQLite `vault`.
- **UI discipline:** In-house stroke SVGs only; flat `1px` borders instead of card shadows; zero exposure of stack traces.
- **Commits & PRs:** Write short, plain-English commit messages and PR descriptions for humans — explain *what* changed and *why*, avoid robotic filler or overly verbose bullet lists, and keep subject lines concise (`type(scope): summary`). Sign off every commit with `git commit -s` (PRs to `dev` run a DCO check).
- **Dependencies (stable only):** Never upgrade to non-stable, pre-release (`alpha`/`beta`/`rc`/`canary`), or toolchain-incompatible major versions (e.g., stay within `eslint-config-next` / `typescript-eslint` peer ranges; prefer LTS/stable releases only).

## Commands

```bash
bun run dev          # Prod dev server (${PORT:-8100})
bun run dev:isolated # Isolated dev server (ARGUS_ENV=dev, port 8101, ./data/argus-dev.db)
bun run build        # Production build (--webpack)
bun run start        # Serve production build
bun run typecheck    # tsc --noEmit
bun run lint         # eslint src
bun test tests/      # Unit/integration tests (821 tests across 87 files)
bun run e2e:app      # Playwright functional specs (48 tests; 62 with VR)
bun run db:migrate   # Apply Drizzle migrations
bun run db:seed      # Seed defaults (26 templates + integration)
bun run db:generate  # Generate Drizzle migrations
```
