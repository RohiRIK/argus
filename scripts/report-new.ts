/**
 * Scaffold a community report: `bun run report:new <kebab-case-id>`
 * Creates community-reports/<id>.yaml and community-reports/<id>.md from the
 * template. Fill in the TODOs, then run `bun run report:test <id>`.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMMUNITY_REPORTS_DIR } from "@/plugins/community";

const id = process.argv[2];
if (!id || !/^[a-z0-9][a-z0-9-]{2,48}$/.test(id)) {
  console.error("usage: bun run report:new <kebab-case-id>   e.g. bun run report:new stale-guest-accounts");
  process.exit(1);
}
const yamlPath = join(COMMUNITY_REPORTS_DIR, `${id}.yaml`);
const mdPath = join(COMMUNITY_REPORTS_DIR, `${id}.md`);
if (existsSync(yamlPath) || existsSync(mdPath)) {
  console.error(`community-reports/${id}.yaml or .md already exists`);
  process.exit(1);
}
const title = id.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

const yaml = `# Community report — guide: docs/04-Guides/write-a-report.md
id: ${id}
version: 1.0.0
title: ${title}
summary: TODO one sentence — what this report lists and who should act on it.
author: "@your-github-handle"
product: Entra ID            # Entra ID | Conditional Access | Exchange Online | SharePoint | OneDrive | Teams | Intune | Defender | Purview | Licensing | Groups | Microsoft 365
category: identity           # identity | security | infrastructure | custom
severity: medium             # info | low | medium | high | critical
license: Microsoft Entra ID Free
permissions:                 # must already be in the Argus Reporting app's read list
  - User.Read.All
schedule: weekly             # hourly | daily | weekly

graph:
  path: /users               # Graph path, no query string
  filter: "userType eq 'Guest'"   # optional OData $filter; {{daysAgo:N}} = N days ago
  select: [id, displayName, createdDateTime]

# Optional checks Argus applies after Graph answers (also proven by the fixture):
# where:
#   - field: createdDateTime
#     withinDays: 7          # or: equals / notEquals / isEmpty / notEmpty / olderThanDays

columns:
  - displayName
  - field: createdDateTime
    label: Created
  - id
rowKey: id

rule:
  when: count_gt             # always | count_gt | count_changed | new_items
  threshold: 0

# Fake Graph response used by \`bun run report:test ${id}\` and CI. Use made-up data only.
fixture:
  value:
    - id: 00000000-0000-4000-8000-000000000001
      displayName: Example User
      createdDateTime: "{{daysAgo:2}}"
`;

const md = `# ${title}

## What it finds

TODO — one or two sentences: which objects show up in this report.

## Why it matters

TODO — the risk or cost if nobody looks at this.

## How to fix

1. TODO — the admin portal steps to fix or review each item.
`;

mkdirSync(COMMUNITY_REPORTS_DIR, { recursive: true });
writeFileSync(yamlPath, yaml, "utf8");
writeFileSync(mdPath, md, "utf8");
console.log(`Created community-reports/${id}.yaml and community-reports/${id}.md`);
console.log(`Next: fill in the TODOs, then run  bun run report:test ${id}`);
