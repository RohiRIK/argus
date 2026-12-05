---
name: argus-community-report
description: Build an Argus community report — a read-only YAML + Markdown report in community-reports/ — from an idea to a passing `bun run report:test` and `bun run plugin:validate`. Use when a contributor (or an agent working for one) wants to add a new report to Argus, or fix a community report that fails its checks.
---

# Building an Argus community report

A community report is two files in `community-reports/` and nothing else:

| File | What goes in it |
|---|---|
| `<id>.yaml` | Metadata, one Microsoft Graph GET, optional `where` checks, columns, a default alert rule and a fake Graph response (`fixture`). |
| `<id>.md` | What it finds, why it matters, how to fix it, in plain words for an admin. |

This is the only plugin path open to outside contributors. TypeScript plugins, automations and anything that changes a tenant are maintainer-only (see the end of this file).

The full field reference is in `docs/04-Guides/write-a-report.md`. Read it, and the two examples (`community-reports/guests-invited-last-7-days.*`, `community-reports/users-without-manager.*`), before writing anything.

## The safety rules (the loader enforces them, never work around them)

1. **Read-only.** A report only ever does one Graph GET. Only `*.Read.*` permissions.
2. **Existing permissions only.** Every entry in `permissions` must already be used by a built-in report (the Reporting app's read list). `report:test` tells you if one isn't. Need a new one? Stop and suggest a **Report idea** issue instead.
3. **Path matches permissions.** `graph.path` must start with a prefix in `PATH_PERMISSIONS` (`src/plugins/community.ts`), and `permissions` must include one of the scopes listed for that prefix. No query string in `path`.
4. **No action-like keys anywhere in the YAML:** `automation(s)`, `action(s)`, `remediate`, `remediation`, `write`, `method`, `body`. Not even as a comment-like field.
5. **Filters are plain OData.** No URLs (`://`) and no `&`, `#` or `?` in `filter`. Use `{{daysAgo:N}}` / `{{now}}` for dates.
6. **The `.md` has the three headings** `## What it finds`, `## Why it matters`, `## How to fix`, and no `TODO` left in it (the YAML title/summary can't contain `TODO` either).
7. **Fake data only** in `fixture`: `*.example` domains, made-up GUIDs, no real tenant names, users or IDs.
8. **Touch only your two files.** Don't edit `src/`, `PATH_PERMISSIONS`, tests or other reports unless a maintainer asked for it.

If the idea can't be done within these rules (needs a write, a new permission, several Graph calls, joins, scoring, `$count`/`ConsistencyLevel: eventual`), don't force it. Tell the user it needs a **Report idea** issue, and say why.

## Workflow

### 1. Pin down the idea

Write one sentence: *what* it lists, *who* should act, and *when* it should alert. Decide:

- `id`: 3–49 chars, lowercase-with-dashes (e.g. `stale-guest-accounts`).
- The Graph path, and the property you filter on.
- The alert rule: `new_items` (needs `rowKey`), `count_gt` with `threshold`, `count_changed`, or `always`.

### 2. Check Graph on Microsoft Learn

Before writing YAML, confirm on learn.microsoft.com/graph (Microsoft Learn MCP if available):

- The resource path, and whether it's `v1.0` or only `beta`.
- Which `$filter` operators the property supports. If Graph can't filter it (for example "has no manager"), plan a `where` check instead.
- The least-privileged **application** permission. Then check it's in the read list: `bun run docs:catalog` and look at *Application permissions (union)* in `docs/04-Guides/report-catalog.md`, or just run `report:test` later.
- The licence Microsoft documents for this data (for `license`).

### 3. Scaffold

```bash
bun run report:new <id>
```

This creates `community-reports/<id>.yaml` and `<id>.md` with TODOs.

### 4. Fill in the YAML

- `author`: the contributor's GitHub handle (`@handle`), not the placeholder.
- `permissions`: the one least-privileged read scope that matches `graph.path`.
- `graph.select`: only the fields you show or check. Keep it small.
- `graph.expand`: only when needed, and the expanded data must be readable with a permission the app has.
- `where`: up to 5 checks (`equals`, `notEquals`, `isEmpty`, `notEmpty`, `withinDays`, `olderThanDays`).
- `columns`: 1–10, unique. Include the field you use as `rowKey` (usually `id`).
- `fixture.value`: 2–4 fake rows, shaped like what Graph returns *after* `filter` and `select` (the test replays them as-is; `graph.filter` is not applied to the fixture). If you use `where`, **include at least one row that `where` drops**, so the test proves the check works. Use `"{{daysAgo:N}}"` for dates so the fixture never goes stale.

### 5. Write the .md

```markdown
# <Title, same as the YAML>

## What it finds
One or two sentences.

## Why it matters
The risk in plain words: what goes wrong if nobody acts.

## How to fix
1. Admin-portal steps only (Microsoft Entra admin center → …). No scripts that change the tenant.
```

An optional `## Notes` section can name the permission and licence.

### 6. Test until green

```bash
bun run report:test <id>
```

Fix every error it prints and run it again. A passing run shows the Graph call, the matched row count, the email subject and text, and writes `.report-test/<id>.html`. Check that:

- the row count is what the fixture should produce (any row `where` should drop is gone),
- the Graph URL looks right (paste it into Graph Explorer on a test tenant if one is available).

Then run the CI checks:

```bash
bun run plugin:validate
bun test tests/community-reports.test.ts
```

Both must pass. Show the user the `report:test` output.

### 7. Open the pull request

- Branch from `dev` (fork if no write access), e.g. `report/<id>`.
- Commit only the two files, signed off: `git commit -s -m "feat(reports): add <id> community report"`.
- Open the PR to `dev` and fill in the template's community report checklist.
- `.report-test/` is ignored; don't commit it.

## Common errors

| `report:test` says | Fix |
|---|---|
| `permission "X" is not in the Reporting app's read list` | Pick a scope a built-in report uses, or stop and suggest a Report idea issue. |
| `graph.path "…" is not in the list of supported Graph paths yet` | Use a supported path, or suggest a Report idea issue. Don't edit `PATH_PERMISSIONS` yourself unless a maintainer asked. |
| `graph.path "/x…" needs one of these permissions` | Add one of the listed scopes (the least-privileged one). |
| `"action" is not allowed …` | Remove the key. Community reports never act on a tenant. |
| `rule: Unrecognized key: "…"` (or under any other block) | The key isn't part of the format. Remove it; check the field reference for the right name. |
| `file name must be <id>.yaml` | Make `id` and the file name match. |
| `author: set your own GitHub handle` | Replace `@your-github-handle`. |
| `<id>.md: missing heading …` / `still contains TODO` | Add the heading exactly as written, remove leftover TODOs. |
| `rowKey` errors | `rowKey` must be one of the column fields; it's required with `rule.when: new_items`. |

## Not for contributors

The `argus-plugin` skill (`bun run plugin:new`, TypeScript reports, automations, templates) is internal and used by the maintainers only. Pull requests from outside contributors that add automations, write actions, new Graph write scopes or TypeScript plugins won't be accepted. If a contributor's idea needs any of that, suggest a **Report idea** issue describing it.
