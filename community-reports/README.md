# Community reports

Each report here is two files:

| File | What goes in it |
|---|---|
| `<id>.yaml` | The report: metadata, the Microsoft Graph query, columns, default alert rule and a fake Graph response (`fixture`). |
| `<id>.md` | What it finds, why it matters, how to fix it. |

Reports here are **read-only** by design: they can only read Microsoft Graph with permissions the Argus Reporting app already has, and they can never change anything in a tenant.

Start here: [docs/04-Guides/write-a-report.md](../docs/04-Guides/write-a-report.md)

```bash
bun run report:new my-report-id   # create both files from the template
bun run report:test my-report-id  # render the email from the fake response (no tenant needed)
bun run plugin:validate           # the same checks CI runs
```

Using a coding agent? Point it at [`.claude/skills/argus-community-report`](../.claude/skills/argus-community-report/SKILL.md).
