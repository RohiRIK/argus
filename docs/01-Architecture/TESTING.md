# Testing

> **Unit and integration:** `bun test tests/` (821 tests in 87 files on `dev`, 29 Nov 2026)
> **End to end:** Playwright, 62 tests in 9 spec files (`e2e/`): 48 functional (`app`) + 14 visual regression (`vr`)

---

## Running tests

```bash
bun test tests/                  # everything (also: bun run test)
bun test tests/automations-smoke.test.ts   # one file
bun run typecheck                # tsc --noEmit
bun run lint                     # eslint src
bun run plugin:validate          # report/automation plugin registry, manifests and sandbox
bun run docs:catalog:check       # docs/04-Guides/report-catalog.md is up to date
bun run e2e:app                  # Playwright functional specs (run `bun run build` first)
bun run e2e                      # VR first, then the functional specs
```

## Unit and integration tests (`tests/`)

- Each file that needs a database sets `ARGUS_DB_PATH` to a temporary file and
  `ARGUS_MASTER_KEY` to a fixed test key **before** importing Argus modules, runs migrations in
  `beforeAll`, and deletes the folder in `afterAll`.
- No network. Services take their Graph transport, email transport and clock as arguments;
  tests pass fakes:

```typescript
const run = await runAutomationPolicy(policy, {
  transport: fakeGraph.transport,   // records every call, answers GETs from a fixture
  canSendEmail: false,
  dispatchWebhooks: async () => [],
});
```

- API routes are tested by importing the route module and calling `GET`/`POST` with a `Request`.

### Contract tests (CI gate)

| Test | Checks |
|---|---|
| `plugin-contract.test.ts` | every report plugin: metadata, scopes, params, offline fetch |
| `automation-contract.test.ts` | every automation: metadata, permissions, params; `plan()` never writes; planned actions are well formed; a change without a rollback is marked `irreversible` |
| `template-contract.test.ts` | built-in templates render with their variables |
| `automations-smoke.test.ts` | every automation through the real engine against an unhealthy fake tenant: Audit finds drift and writes nothing, Enforce applies or skips report-only findings, every reversible change rolls back |

New reports and automations must pass these before they ship.

## End-to-end tests (`e2e/`)

- `scripts/e2e-server.sh` creates a fresh database (`data/e2e.db`, random master key), migrates,
  seeds and serves the production build on port 3993. Set `E2E_BASE_URL` to test a running instance
  instead.
- The `vr` project captures visual baselines against the fresh seed and runs first; the `app`
  project depends on it, because it creates and runs jobs in the same database.
- No Microsoft tenant is used. Tenant-facing features are tested up to the Graph boundary.

| Spec | Covers |
|---|---|
| `argus.spec.ts` | navigation, mobile drawer, command palette, templates and job workflows |
| `catalog.spec.ts` | catalog tiles, detail drawer, create-job deep links |
| `activity.spec.ts` | sidebar, Activity runs/logs tabs, which nav item each page highlights |
| `users.spec.ts` | roles (a Viewer gets 403 on writes), self-service password reset, Add user, old URL redirects |
| `auth.spec.ts` | anonymous API rejection, first-run setup, sign-in and sign-out |
| `ai-settings.spec.ts` | AI setup after the notice, models loading automatically |
| `integration-settings.spec.ts` | integration cards and the per-integration pages |
| `theme.spec.ts` | theme switching |
| `vr.spec.ts` | visual baselines, desktop and mobile |

## CI (`.github/workflows/ci.yml`)

Every push to `dev` or `main`, and every pull request, runs four jobs:

1. **Plugins:** `plugin:validate`, `docs:catalog:check`, the three contract tests.
2. **Quality:** typecheck, lint, `bun test tests/`, production build.
3. **E2E (Playwright):** the `app` specs against the build from Quality.
4. **Docker:** builds the image, boots it and runs smoke checks.

A pull request is ready when all four pass.

## Live testing

Unit and E2E tests never touch a tenant. Before a release, run the automations in Audit against a
test tenant and check the plan; try Enforce and rollback only on a test tenant.

---

**See also:** [Services](./SERVICES.md) · [Architecture](./ARCHITECTURE.md)
