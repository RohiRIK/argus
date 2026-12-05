# Contributing to Argus

Argus is a self-hosted reporting and automation tool for Microsoft 365. Bug fixes, new reports, documentation, and improvements to the admin experience are welcome.

## Add a report (the easiest way to contribute)

A new report is two small files in `community-reports/`: a YAML file that says what to read from Microsoft Graph, and a Markdown file that says what it finds, why it matters and how to fix it. No TypeScript, no tenant needed:

```bash
bun run report:new my-report-id    # create both files
bun run report:test my-report-id   # render the email from a fake Graph response
bun run plugin:validate            # the checks CI runs
```

Start with [Write your first report in 15 minutes](docs/04-Guides/write-a-report.md). If you use a coding agent that loads skills (Claude Code and others), point it at [`.claude/skills/argus-community-report`](.claude/skills/argus-community-report/SKILL.md): it walks the agent from your idea to a passing `report:test`. The guide also has a ready prompt for any AI assistant. Community reports are read-only and can only use permissions Argus already has. Not sure where to start? Open a **Report idea** issue.

## What we don't accept from outside contributors

Automations, write actions (anything that changes a tenant), new Graph write permissions and TypeScript catalog plugins are built by the maintainers only. Pull requests from outside contributors that add them won't be accepted, however small. If you have an idea for one, open a **Report idea** issue and describe it. The `argus-plugin` skill in `.claude/skills/` is the maintainers' internal tool for this work; it isn't a contributor path.

## Report a bug or suggest a change

Use the issue templates (**Bug report** or **Report idea**). Search [open issues](https://github.com/griffin31-public/argus/issues) first. For a bug, include the Argus version, how you installed it, what you expected, and the smallest set of steps that reproduces it. Replace tenant IDs, email addresses, device names, logs containing customer data, and credentials with placeholders. Use synthetic data in screenshots and test fixtures.

## Set up a local checkout

Use Bun 1.3 or later. Start from `dev` and create a short-lived branch. If you don't have write access, work from a fork and target the upstream `dev` branch.

```bash
git fetch https://github.com/griffin31-public/argus.git dev
git switch -c your-topic FETCH_HEAD
./install.sh dev
```

Open `http://localhost:8101`. The development setup uses a separate SQLite database. See [INSTALL.md](INSTALL.md) for prerequisites and Docker options. Avoid connecting a production tenant for development or testing.

## Check your changes

```bash
bun run typecheck
bun run lint
bun test tests/
```

For UI or workflow changes, run `bun run e2e:app` after installing Playwright Chromium with `bunx playwright install chromium`. For catalog or plugin changes, run `bun run plugin:validate` and `bun run docs:catalog:check`. For a community report, also run `bun run report:test <id>`.

Use fake Graph responses for automated tests. Call out any live validation you didn't perform rather than testing against a production tenant.

## Open a pull request

Every pull request is reviewed and approved by a maintainer before it merges.

- Target **`dev`**. Keep the change focused, explain what changed and why, and list which checks you ran. Include screenshots with synthetic data for visible changes.
- Call out migrations, new permissions, changes to data handling, or any effect on upgrade or rollback.
- **`main` is the stable branch.** Maintainers promote tested changes from `dev` to `main` through a separate PR. Green checks on a `dev` PR don't replace the checks on the promotion PR.
- Website-only changes (the public GitHub Pages site) go to the `website` branch, not `dev`.
- Sign off every commit with `git commit -s`. It adds a `Signed-off-by` line confirming you wrote the change and can contribute it under the [Developer Certificate of Origin](https://developercertificate.org). A check on each pull request looks for it; to fix older commits, run `git rebase --signoff origin/dev` and force-push.
- A maintainer (`@griffin31-public/argus`) reviews and approves every pull request before it merges.

Contributions are made under the [MIT license](LICENSE).
