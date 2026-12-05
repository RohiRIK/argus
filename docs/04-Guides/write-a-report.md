# Write your first Argus report in 15 minutes

You don't need to know TypeScript, Next.js or the Argus codebase. A community report is **two small files** in `community-reports/`:

| File | What goes in it |
|---|---|
| `<id>.yaml` | What to read from Microsoft Graph, which columns to show, when to alert, and a fake Graph response to test with. |
| `<id>.md` | What it finds, why it matters, how to fix it — in plain words for an admin. |

Community reports are **read-only by design**. They can only read Microsoft Graph, only with permissions the Argus Reporting app already has, and they can never change anything in a tenant. Anything that changes a tenant is an automation, which stays a maintainer-reviewed TypeScript plugin (see [automations.md](automations.md)).

You don't need a Microsoft 365 tenant to build or test one.

---

## 1. Get the code (2 min)

You need [Bun](https://bun.sh) 1.3 or later and Git.

```bash
git clone https://github.com/griffin31-public/argus.git
cd argus
git switch dev
git switch -c report/my-report-id
bun install
```

No write access? Fork the repo on GitHub first and clone your fork. Pull requests go to the `dev` branch.

## 2. Create the two files (1 min)

```bash
bun run report:new stale-guest-accounts
```

This creates `community-reports/stale-guest-accounts.yaml` and `community-reports/stale-guest-accounts.md` with TODOs to fill in.

## 3. Fill in the YAML (7 min)

Here is a complete, working example ([guests-invited-last-7-days.yaml](../../community-reports/guests-invited-last-7-days.yaml)):

```yaml
id: guests-invited-last-7-days        # lowercase-with-dashes, same as the file name
version: 1.0.0
title: Guests invited in the last 7 days
summary: Lists guest accounts created in the last 7 days, so someone confirms each new outside user is expected.
author: "@your-github-handle"          # you get the credit in the catalog
product: Entra ID
category: identity
severity: medium
license: Microsoft Entra ID Free
permissions:
  - User.Read.All

graph:
  path: /users
  filter: "userType eq 'Guest' and createdDateTime ge {{daysAgo:7}}"
  select: [id, displayName, mail, createdDateTime, externalUserState]

where:                                 # optional: checks Argus applies after Graph answers
  - field: createdDateTime
    withinDays: 7

columns:
  - field: displayName
    label: Guest
  - mail
  - field: createdDateTime
    label: Invited
  - id
rowKey: id

rule:
  when: new_items

fixture:                               # a fake Graph response — made-up data only
  value:
    - id: 0b7e5d1a-0000-4000-8000-000000000001
      displayName: Dana Contractor
      mail: dana@partner.example
      createdDateTime: "{{daysAgo:1}}"
      externalUserState: PendingAcceptance
    - id: 0b7e5d1a-0000-4000-8000-000000000003
      displayName: Old Guest
      mail: old@vendor.example
      createdDateTime: "{{daysAgo:40}}"   # filtered out by `where` — proves the rule works
      externalUserState: Accepted
```

### Field reference

| Field | Required | What it is |
|---|---|---|
| `id` | yes | 3–49 chars, lowercase and dashes. Must match the file name. |
| `version` | no | Semver, default `1.0.0`. Bump it when you change the report. |
| `title` | yes | Shown in the catalog and the email subject. |
| `summary` | yes | One or two sentences: what it lists and who should act. |
| `author` | yes | Your GitHub handle, starting with `@`. |
| `product` | yes | One of: `Entra ID`, `Conditional Access`, `Exchange Online`, `SharePoint`, `OneDrive`, `Teams`, `Intune`, `Defender`, `Purview`, `Licensing`, `Groups`, `Microsoft 365`. |
| `category` | yes | `identity`, `security`, `infrastructure` or `custom`. |
| `severity` | yes | `info`, `low`, `medium`, `high` or `critical`. |
| `license` | yes | The Microsoft licence the tenant needs for this data, e.g. `Microsoft Entra ID P1`. |
| `permissions` | yes | Graph application permissions. Each must already be in the Reporting app's read list (see below). |
| `graph.path` | yes | Graph path, e.g. `/users`, `/groups`, `/auditLogs/signIns`. No query string. It must be one of the supported paths, and `permissions` must include a permission that can read it (both listed in `PATH_PERMISSIONS` in `src/plugins/community.ts`). |
| `graph.api` | no | `v1.0` (default) or `beta`. |
| `graph.filter` | no | OData `$filter`. `{{daysAgo:N}}` becomes the date N days ago; `{{now}}` is now. No URLs (`://`) and no `&`, `#` or `?`. |
| `graph.select` | no | Fields to return. Keep it small. |
| `graph.expand` | no | OData `$expand`, e.g. `manager($select=id,displayName)`. Expanded data still needs a permission the app has; maintainers check this in review. |
| `graph.top` | no | Page size (Argus follows all pages). |
| `where` | no | Up to 5 checks Argus applies to each row: `equals`, `notEquals`, `isEmpty`, `notEmpty`, `withinDays`, `olderThanDays`. Use it when Graph can't filter something, e.g. "no manager". |
| `columns` | yes | 1–10 columns. A field name (`mail`, `manager.displayName`) or `{ field, label }`. |
| `rowKey` | no | One of the column fields that identifies a row across runs (usually `id`). Required with `rule.when: new_items`. |
| `rule.when` | no | Default alert rule when an admin enables the report: `always`, `count_gt` (with `threshold`), `count_changed`, `new_items`. Default: `count_gt` 0. |
| `schedule` | no | `hourly`, `daily` or `weekly` (default). |
| `tags` | no | Up to 8 search tags. |
| `fixture.value` | yes | A fake Graph response: the rows Graph would return. Made-up data only, never real tenant data. |

### Which permissions can I use?

Only permissions the Argus Reporting app already has. Run `bun run docs:catalog` and look at **Application permissions (union)** in [report-catalog.md](report-catalog.md), or just run `bun run report:test` — it tells you if a permission is not allowed. If your report really needs a new permission, open a **Report idea** issue first so the maintainers can decide.

## 4. Write the .md (3 min)

It must have these three headings (CI checks them):

```markdown
# Guests invited in the last 7 days

## What it finds
Guest accounts created in the last 7 days.

## Why it matters
Every guest is an outside identity that can reach Teams and SharePoint…

## How to fix
1. Open each guest in the Microsoft Entra admin center → Users…
```

See [guests-invited-last-7-days.md](../../community-reports/guests-invited-last-7-days.md) for a full example.

## 5. Test it without a tenant (1 min)

```bash
bun run report:test stale-guest-accounts
```

It checks your YAML and .md, runs the report against your fake response through the same code that sends real emails, and prints:

- the exact Graph call it will make (paste it into [Graph Explorer](https://developer.microsoft.com/graph/graph-explorer) to try it on a test tenant),
- how many rows matched,
- the email subject and text,
- the path to an HTML preview of the email (`.report-test/<id>.html`) — open it in a browser.

If something is wrong, it says exactly what, e.g. `permission "Mail.Read.All" is not in the Reporting app's read list`.

## 6. Run the checks and open a pull request (1 min)

```bash
bun run plugin:validate
bun test tests/community-reports.test.ts
```

Commit both files, push your branch, and open a pull request to `dev`. The PR template asks what you ran. A maintainer reviews every report before it ships.

---

## Use an AI assistant

Copy this prompt into Claude, ChatGPT, Copilot or any coding agent opened in your Argus checkout. Replace the first line with your idea.

```text
I want an Argus community report that: <describe what it should find, e.g. "lists
app registrations whose owners are all disabled users">.

Rules (follow exactly):
- If you can load skills, use the argus-community-report skill in .claude/skills/.
- Read docs/04-Guides/write-a-report.md and the two examples in community-reports/.
- Create exactly two files: community-reports/<id>.yaml and community-reports/<id>.md.
  Do not change any other file.
- The report is read-only. Use only Graph GET paths and only permissions that
  `bun run report:test <id>` accepts. Never add automation, action or write fields.
- Use Microsoft Learn (learn.microsoft.com/graph) to confirm the Graph path, the
  $filter operators the property supports, and the least-privileged application
  permission. If Graph can't filter something, use `where` instead.
- Set `license` to the licence Microsoft documents for this data.
- The fixture is made-up data only (example.com / *.example domains, fake GUIDs).
  Include at least one row that should be filtered out, to prove the rule works.
- The .md has the headings "## What it finds", "## Why it matters", "## How to fix".
  "How to fix" gives admin-portal steps only.
- Run `bun run report:test <id>` and `bun run plugin:validate` and fix every error
  until both pass. Show me the report:test output.
```

---

## FAQ

**Can a YAML report change something in my tenant?** No. The loader rejects any write permission, any permission the Reporting app doesn't already have, and any automation-like field. It only ever does a Graph GET.

**My Graph query needs `ConsistencyLevel: eventual` / `$count` (advanced queries).** Not supported in YAML yet. Use a simpler `filter` plus `where`, or open a Report idea issue.

**My Graph path isn't supported.** `report:test` says so. Open a **Report idea** issue, or add the path and its read permission to `PATH_PERMISSIONS` in your PR so a maintainer can review it.

**My report needs logic YAML can't express (joins, scoring, several calls).** Open a **Report idea** issue and describe it. TypeScript plugins and automations are built by the maintainers only, so pull requests from outside contributors that add them, or any write action, won't be accepted.

**Where does my report show up?** In the Argus catalog with a *Community report* badge and your GitHub handle, and in [report-catalog.md](report-catalog.md) under *Community reports*.
