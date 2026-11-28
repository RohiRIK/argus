# Argus — Project Instructions

## Tech Stack
- **Runtime & pkg manager:** Bun 1.3 (`bun` only — never npm/yarn/pnpm)
- **Framework:** Next.js 16 (App Router, React 19) built with `--webpack` (not Turbopack)
- **Language:** TypeScript 5.6 (`strict: true`, `@/*` → `src/*`)
- **Database:** SQLite (WAL mode, FK enforcement) via `bun:sqlite` + Drizzle ORM 0.36 (`drizzle-kit` 0.28)
- **Integrations & jobs:** `@microsoft/microsoft-graph-client`, `node-cron` + durable SQLite run queue (`run_queue` table, leases + retries) drained by a worker, Zod `^3.25.76`
- **Styling:** Tailwind CSS 3.4 + HSL CSS variables (`Operator` theme, dark/light + 5 palettes); flat theme-aware SVGs in `src/components/icons.tsx` (no icon libraries)

## Build & Run
- Dev (prod port): `bun run dev` (Next dev `--webpack`, `${PORT:-8100}`)
- Isolated dev: `bun run dev:isolated` or `./install.sh dev` (`ARGUS_ENV=dev`, port `8101`, `./data/argus-dev.db`)
- Build / Start: `bun run build` / `bun run start` (`start:dev` serves built app on `8101`)
- Typecheck / Lint: `bun run typecheck` (`tsc --noEmit`) / `bun run lint` (`eslint src` flat config)
- DB: `bun run db:generate` (new migration), `bun run db:migrate`, `bun run db:seed` (idempotent: 1 shared report template)
- Docker: HTTPS-only container — `scripts/container-start.ts` runs `next start` on `127.0.0.1:8180` behind a Bun TLS front on `8100` (self-signed cert in `/app/data/tls/`, or `ARGUS_TLS_CERT_FILE`/`KEY_FILE`); two-stage non-root `USER bun` image (`oven/bun:1.3.14-alpine` pinned by digest, same Bun as CI via `.bun-version`; runtime stage has production deps only) run `read_only` + `cap_drop: [ALL]`; master key from `ARGUS_MASTER_KEY` or `ARGUS_MASTER_KEY_FILE` (Compose secret, `src/config/master-key-file.ts`); `docker-compose.yml` (`8100`), `docker-compose.dev.yml` (`8101`); two services from one image and volume: `argus` (`ARGUS_PROCESS_ROLE=web`) and `argus-worker` (`bun run worker`, scheduler + runs); no Swarm/Traefik/Redis

## Testing
- Unit/integration: `bun test tests/` (`tests/<module>.test.ts`); `tests/automations-smoke.test.ts` runs every automation Audit→Enforce→Rollback through the engine
- E2E: `bun run e2e` (full suite incl. Darwin VR snapshots) or `bun run e2e:app` (26 functional specs, skips VR dependency for Linux CI; override URL via `E2E_BASE_URL`)
- **Test isolation pattern:** set `process.env.ARGUS_DB_PATH` (temp dir) and `process.env.ARGUS_MASTER_KEY` (64 hex chars) *before* dynamically importing DAOs/routes; call `runMigrations()` in `beforeAll` and `closeDb()` + `rmSync` in `afterAll`.

## Project Structure
- `src/app/api/` — thin Next.js route handlers (`force-dynamic`); `POST /api/jobs/:id/run` (and automation/agent run routes) insert a `run_queue` row via `src/services/run-queue.ts` and wait for the worker (`409 ConflictError` if already queued or running); includes `mailboxes/`, `recipient-groups/`, `directory/`, `deploy/`, `cert/`, `maintenance-windows/`, `onboarding/`, `automations/` (policies, run, runs, rollback, catalog, provision), `ai/`, `agents/`, `db-backups/` (admin only)
- `src/app/` — App Router pages (`dashboard`, `catalog`, `automations`, `jobs`, `executions`, `templates`, `logs`, `settings`, `settings/recipients`, `settings/integrations`, `settings/ai`, `settings/backups`, `agents`)
- `src/db/` — `schema.ts` (25 tables), `client.ts` (singleton), `migrate.ts`, `seed.ts`, `dao/` (DAO modules incl. `recipient-groups.ts`, `automations.ts`, `agents.ts`)
- `src/services/` — `executor.ts`, `scheduler.ts` (cron → enqueue only; `syncSchedules()` picks up edits made in the web process), `run-queue.ts` (enqueue + wait), `worker.ts` (claims rows with a lease, `ARGUS_MAX_CONCURRENT_RUNS` for reports+automations, `ARGUS_MAX_CONCURRENT_AGENTS` for investigations), `backup.ts` (transactional config export), `db-backup.ts` (`VACUUM INTO` snapshots), `retention.ts` + `maintenance.ts` (daily 03:17 snapshot, optional upload, then history cleanup, scheduled as `system:maintenance`), `backup-remote/` (S3/Azure Blob write-only upload, `.db.enc` encryption, settings on the `backup-remote` integration row, keys in vault as `backup_*`), `reports/` (26 reports), `report-engine/`, `automations/` (`registry.ts`, `engine.ts`, `provision.ts`, `catalog/` 19 automations), `graph/` (`cert.ts`, `provisioner.ts`, `auth.ts` cert+secret, `mailboxes.ts`, `groups.ts`, `connection-test.ts`, `automation-client.ts`, `automation-provisioner.ts`), `dispatch/`, `vault/`, `ai/` (provider config, live model lists, AI SDK model factory), `agents/` (AI investigations: `runner.ts`, `tools.ts`, `templates.ts`, `service.ts`, `deliver.ts`)
- `src/lib/` — `api.ts` (`ok`/`fail`), `errors.ts` (`ArgusError` subclasses), `validation.ts` (Zod schemas + `parseBody`), `request-origin.ts`, `cron.ts`
- `src/config/env.ts` — Zod env parser (`ARGUS_ENV`, `ARGUS_MASTER_KEY`, etc.; uncached for test isolation)
- `drizzle/` — generated SQLite migrations (`0000`–`0027`); never renumber, regenerate on conflict

## Code Style & Conventions
- **Naming:** `kebab-case` for all files; `{name}Dao` plain objects in `src/db/dao/`; `"use client"` on interactive components.
- **API routes:** validate input via `parseBody(req, schema)`, return `ok(data, meta?)` or `fail(err)`. Never expose stack traces or raw secrets.
- **Errors:** throw typed `ArgusError` subclasses (`ValidationError`, `NotFoundError`, `ConflictError`, `VaultError`, `GraphAuthError`, `GraphApiError`, `DispatchError`); `fail()` maps them to HTTP status codes and masks unknown errors as `InternalError`.
- **DB:** app-generated UUIDv4 string PKs, ISO-8601 UTC text timestamps, JSON via `text({ mode: "json" }).$type<T>()`, synchronous Drizzle calls (`.all()` / `.get()` / `.run()`).
- **DI:** direct module imports plus optional `deps` parameter objects (e.g., `ExecutorDeps`, `GroupGraphDeps`, `MailboxGraphDeps`) for test doubles.
- **Git:** Conventional Commits (`feat(scope):`, `fix(scope):`, `docs(scope):`, `ci:`, `chore(release):`).

## Critical Gotchas
- **Plugins (reports, automations, templates) share one contract model:** `bun run plugin:new <id> [--kind=automation]` scaffolds; `bun run plugin:validate` + `tests/{plugin,automation,template}-contract.test.ts` gate CI. Agents building one follow `.claude/skills/argus-plugin/SKILL.md`.
- **Automations use a separate Entra app** (`microsoft365-automation`, `auto_*` vault keys, read-write). Never reuse the reporting Graph client for writes. `plan()` must stay read-only (engine guard throws on POST/PATCH/DELETE); every `apply()` should return a `rollbackPayload` when the change is reversible. New Graph scopes go in the automation's `requiredPermissions` (consent list is derived from them).
- **Error codes are literal strings** in `src/lib/errors.ts` — never derive them from `constructor.name` (minified in production builds).
- **Never top-level import `bun:sqlite` or `drizzle-orm/bun-sqlite`** in Next-bundled code (type-only imports are fine). `src/db/client.ts` loads them via `runtimeRequire()` with split specifiers so webpack never parses `bun:sqlite`. Do NOT add `bun:sqlite` to `serverExternalPackages` or enable `output: "standalone"` in `next.config.mjs`.
- **No `instrumentation.ts`:** `node-cron` fails Next's Edge compilation. With `ARGUS_PROCESS_ROLE=all` (default) the scheduler and worker start lazily via `ensureBackgroundStarted()` in `GET /api/health` (or the first enqueue) and update live via `addOrReplaceJob()` / `removeJob()` on job CRUD. With `web`, those calls are no-ops and the worker process (`scripts/worker.ts`) re-syncs schedules every 15 s. Never run a report/automation/agent directly from a route: enqueue it, so the per-target lock and caps hold across processes.
- **Operator access gate:** `src/proxy.ts` guards every page/API route. `src/lib/auth/access.ts` (session tokens, public paths) stays Web Crypto only — no DB or `node:crypto` imports there; the proxy itself runs on Node and resolves the user and role from the DB on every request via `src/services/auth/identity.ts`, so role changes and disabled accounts apply at once. Sign-in: username + password (`users` table, argon2id via `Bun.password`, `src/services/auth/accounts.ts`) or Microsoft/Entra ID for invited users (`src/services/auth/entra.ts`, OIDC code + PKCE). Roles admin > operator > viewer are decided centrally in `src/lib/auth/roles.ts` (`requiredRole`); body-dependent checks such as Enforce use `requireRole()` in the route. The proxy forwards `x-argus-user` / `x-argus-role` (client values dropped). Public: `/login`, `/api/auth/login|logout|setup|providers`, `/api/auth/microsoft/start|callback`, anonymous `/api/health` (status only). New public paths go in `isPublicPath()` deliberately. Tests/scripts authenticate with `Authorization: Bearer $(bun run --silent auth:access-key)`. First admin needs the setup code (`bun run auth:setup-code`, also printed in the log); failed sign-ins are throttled per address/username, never locked. The proxy refuses cross-site writes (`isCrossSiteWrite`: Origin / Sec-Fetch-Site). Any URL an admin types that Argus calls (webhooks, AI base URLs) goes through `assertOutboundUrl()` in `src/lib/outbound-url.ts` (server-only; `ARGUS_ALLOWED_PRIVATE_HOSTS` for exceptions).
- **AI investigations (`/agents`):** Vercel AI SDK (`ai` + `@ai-sdk/*`), provider/model/key in Settings → AI (admin-only, key in vault as `ai_key_<provider>`, experimental notice must be accepted before enabling). Agents read Graph only through their own read-only Entra app (`microsoft365-agents`, `agent_*` vault keys, `src/services/graph/agents-client.ts`) and can only *propose* automations; an admin approves in `/agents/proposals`, which creates the policy in Audit mode. Tests use `MockLanguageModelV4` from `ai/test`.
- **Vault-only secrets:** only `ARGUS_MASTER_KEY` (64 hex chars) belongs in `.env`; non-secret defaults in `.env.schema` are tagged `# @sensitive=false` for `varlock`. M365 private key / secret / mailbox go through `vaultService` (AES-256-GCM). `PUT /api/vault` invalidates cached Graph tokens/client.

## Branching & DevOps
- **Two-branch flow (`dev` → `main`):** feature/fix branches merge into `dev` via PR; `dev` promotes to `main` via PR once CI is green (enforced by GitHub rulesets `protect-main` and `protect-dev`).
- **Isolated local dev:** `bun run dev:isolated` (or `./install.sh dev`) runs on port `8101` with `ARGUS_ENV=dev` and `./data/argus-dev.db` side-by-side with prod on `8100`.
- **Isolated containers:** `docker compose up -d` (prod, port `8100`, volume `argus-data`) vs `docker compose -f docker-compose.dev.yml up -d` (dev, port `8101`, volume `argus-dev-data`).
- **CI/CD & GHCR:** GitHub Actions runs `quality`, `e2e` (`bun run e2e:app`), and `docker` smoke checks on `dev`/`main`; pushes build multi-arch (`amd64`/`arm64`) images to `ghcr.io/rohirik/argus` tagged `:dev`, `:latest` (`main`), and `:v*`.
