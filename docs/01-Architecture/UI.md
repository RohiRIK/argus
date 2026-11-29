# UI

> **Location:** `src/app/` (pages), `src/components/` (client components), `src/components/ui/` (primitives)
> **Stack:** Next.js App Router, React 19, Tailwind CSS, in-house SVG icons (`src/components/icons.tsx`)

---

## Navigation

The sidebar (`src/components/app-shell.tsx`) is organised by what the operator is doing:

| Item | Page | Also highlighted on |
|---|---|---|
| Dashboard | `/dashboard`: report jobs and automation policies | `/jobs/*`, `/automations` |
| Activity | `/activity`: every report run, automation run, log line and platform event | `/executions/*`, `/automations/runs/*` |
| Investigations | `/agents`: AI investigations | `/agents/*` |
| Catalog | `/catalog`: reports, automations and AI investigations to add | |
| Templates | `/templates`: email templates | |
| Users (admins) | `/users` | |
| Settings | `/settings` | `/settings/*` |

The highlighted item is the most specific match across each item's path and aliases. Automation
policies live under Dashboard on purpose; their runs live under Activity.

Also: a command palette (⌘K / Ctrl+K), a mobile drawer, the account menu (My account, Users,
Sign out) and the light/dark toggle in the sidebar footer.

## Pages

| Path | What it is |
|---|---|
| `/login`, `/change-password` | sign-in (password, Microsoft, forgot password, first-run setup) and the forced change of a one-time password |
| `/dashboard` | jobs and automation policies with status, last run and quick actions; the onboarding checklist on a new install |
| `/jobs/new`, `/jobs/[id]/edit` | create or edit a report job: report, schedule, condition, recipients, template, delivery preflight |
| `/executions/[id]`, `/executions/compare` | one report run (report preview, rows, logs, downloads) and a row-level diff of two runs |
| `/activity` | Runs and Logs & events tabs, filterable; `/logs` redirects here |
| `/automations` | automation policies: settings, Audit/Enforce, schedule, runs with per-action before/after, **Roll back** and the **Irreversible** badge |
| `/automations/runs`, `/automations/runs/[runId]` | automation run list and run detail |
| `/agents`, `/agents/new`, `/agents/[id]`, `/agents/[id]/edit` | AI investigations: list, editor, runs with findings and tool trace |
| `/agents/proposals` | automations suggested by investigations, for an admin to approve or reject |
| `/catalog` | one catalog for reports, automations (`?type=automation`) and investigations, with a detail drawer |
| `/templates` | template studio: visual composer, HTML/text editor, live preview, versions, test send |
| `/users` | accounts, roles, invitations, self-service reset opt-in, sign out everywhere (admin) |
| `/account` | My account: email, password, sign out other sessions |
| `/settings` | General · Recipients · Integrations · AI · Backups · API tabs |
| `/settings/integrations/reporting`, `/automation`, `/ai-agents` | setup and health of each Microsoft 365 app |

Old URLs redirect: `/settings/users` → `/users`, `/settings/account` → `/account`,
`/automations/catalog` → `/catalog?type=automation`, `/logs` → `/activity?tab=logs`.

## Components

- `src/components/ui/`: primitives (`primitives.tsx`: Button, Card, Badge, Input, …), `data-table`,
  `metric`, `stat-strip`, `status-pill`, `trend-chart`, `relative-time`, `toast`.
- Feature clients next to them: `dashboard-client`, `activity-*`, `automations-client`,
  `catalog-client`, `job-form`, `template-*`, `users-admin`, `api-tokens-admin`, `agents/`.
- Pages are server components that load data and render one client component; client
  components fetch `/api/*` for actions.

## Look and feel

- Light and dark mode (`argus-theme` in `localStorage`; the OS preference by default) and five
  palettes (`argus-palette`): Cobalt · Neutral (default), Slate · Bone, Carbon · Coral, Ink · Sky,
  Paper · Ink. Colours are CSS variables, so a palette never changes layout.
- Soft radius from `--radius-*` tokens, flat 1px borders, one accent colour used sparingly
  (primary action, active nav, focus, links), separate semantic colours for status.
- No icon library, no stack traces in the UI, and no emoji or images in catalog tiles.
- Visual-regression baselines cover desktop and mobile widths (`e2e/vr.spec.ts`).

---

**See also:** [Architecture](./ARCHITECTURE.md) · [API](./API.md) · [Testing](./TESTING.md)
