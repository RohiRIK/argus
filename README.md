<p align="center">
  <img src="docs/assets/argus-hero.png" alt="Argus — the all-seeing eye for Microsoft 365" width="640" />
</p>

<h1 align="center">Argus</h1>

<p align="center">
  <strong>The all-seeing eye for your Microsoft 365 tenant.</strong><br/>
  Self-hosted Microsoft 365 reporting and automation for IT admins and security teams.
</p>

<p align="center">
  <img alt="Runtime" src="https://img.shields.io/badge/runtime-Bun%201.3-black" />
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-16-black" />
  <img alt="React" src="https://img.shields.io/badge/React-19-087ea4" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-3b82f6" />
</p>

<p align="center">
  <sub>Powered by</sub><br/>
  <a href="https://www.griffin31.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/griffin31-light.png"><img src="docs/assets/partners/griffin31-dark.png" alt="Griffin31" height="36"></picture></a> <strong>Griffin31</strong>
  &nbsp;&nbsp;×&nbsp;&nbsp;
  <a href="https://www.oncld.io/en/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/oncloud-light.svg"><img src="docs/assets/partners/oncloud-dark.svg" alt="Oncloud" height="24"></picture></a>
</p>

---

## What is Argus?

Argus runs scheduled Microsoft Graph reports and emails your team only when a rule matches:
a threshold, a change, an anomaly or new items. When a report finds a problem, an
**automation** can fix it: Audit first, Enforce when you say so, roll back if needed.
Optional **AI investigations** look into the tenant read-only and propose fixes for an admin to approve.

It runs in Docker on your own infrastructure, behind its own sign-in.

<p align="center">
  <img src="docs/assets/argus-pipeline.png" alt="Argus execution pipeline: fetch, analyze, decide, render, deliver" width="760" />
</p>

## Quick start

```bash
git clone https://github.com/griffin31-public/argus.git && cd argus
./install.sh docker        # → https://localhost:8100
```

`install.sh` generates `ARGUS_MASTER_KEY`, the only required secret, into `.env`. Open
https://localhost:8100 (self-signed certificate), create the admin account with the one-time
setup code from the Argus log, then connect Microsoft 365 under **Settings → Integrations**.

Prebuilt `amd64`/`arm64` images: `ghcr.io/griffin31-public/argus:latest`.
Other install options (Bun, dev mode, manual steps): [INSTALL.md](INSTALL.md).

<details>
<summary>Let an AI coding agent do it</summary>

```text
This repo is "Argus", a self-hosted Microsoft 365 reporting app (Bun + Next.js 16 + SQLite, Docker).
Read README.md, then run `./install.sh docker`.
The ONLY required secret is ARGUS_MASTER_KEY; install.sh generates it into .env.
When it's up, open https://localhost:8100 (self-signed certificate), create the admin account
with the one-time setup code from the Argus log, and confirm GET /api/health is healthy.
```
</details>

## Features

- **26 reports** across identity, security, infrastructure and usage, plus a custom Graph query.
- **Email only when it matters:** always, threshold, change, anomaly (>2σ), new items or metric delta, with maintenance windows.
- **19 automations** with Audit → Enforce → Roll back, change limits per run and exclusion lists. [Guide](docs/04-Guides/automations.md)
- **AI investigations** (experimental): read-only agents that email findings and propose fixes. [Guide](docs/04-Guides/ai-investigations.md)
- **One shared email template** with a visual editor, live preview and version history.
- **Guided Microsoft 365 setup** with Device Code sign-in and a local certificate.
- **Backups:** daily database snapshots, optional encrypted copies to S3 or Azure Blob.
- **API tokens** and an OpenAPI 3.1 spec for `/api/v1`.

## Security

- Sign-in on every page and API route; HTTPS in the container.
- Three separate Entra ID apps: Reporting (read), Automation (write, only if you connect it), AI Agents (read).
- Credentials encrypted with AES-256-GCM. Back up `ARGUS_MASTER_KEY`: without it they can't be recovered.

Details: [SECURITY.md](docs/01-Architecture/SECURITY.md).

## Documentation

| Doc | Contents |
|-----|----------|
| [INSTALL.md](INSTALL.md) | Install, Docker, backups, troubleshooting |
| [SETUP.md](docs/04-Guides/SETUP.md) | First-time setup |
| [Report catalog](docs/04-Guides/report-catalog.md) | Every report and what it needs |
| [Architecture](docs/01-Architecture/ARCHITECTURE.md) | Processes, pipelines, diagrams |
| [API](docs/01-Architecture/API.md) | Routes, `/api/v1`, API tokens |
| [docs/INDEX.md](docs/INDEX.md) | Everything else |
| [CHANGELOG.md](CHANGELOG.md) | Release history |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, checks and how to open a pull request against `dev`.

## License

MIT. See [LICENSE](LICENSE).

## Powered by

Argus is powered by [Griffin31](https://www.griffin31.com/) and [Oncloud](https://www.oncld.io/en/).

<p>
  <a href="https://www.griffin31.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/griffin31-light.png"><img src="docs/assets/partners/griffin31-dark.png" alt="Griffin31" height="48"></picture></a>
  &nbsp;&nbsp;&nbsp;
  <a href="https://www.oncld.io/en/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/oncloud-light.svg"><img src="docs/assets/partners/oncloud-dark.svg" alt="Oncloud" height="32"></picture></a>
</p>

---

<p align="center"><sub>Powered by caffeine and questionable life choices.</sub></p>
