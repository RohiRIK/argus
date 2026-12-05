<p align="center">
  <img src="docs/assets/argus-hero-wide.jpg" alt="Argus — the all-seeing eye for Microsoft 365" width="100%" />
</p>

<h1 align="center">Argus</h1>

<p align="center">
  <strong>The all-seeing eye for your Microsoft 365 tenant.</strong><br/>
  Self-hosted Microsoft 365 reporting and automation for IT admins and security teams.
</p>

<p align="center">
  <img alt="Bun" src="https://img.shields.io/badge/Bun-1.3-000000?logo=bun&logoColor=white" />
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-16.5-000000?logo=nextdotjs&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-19.3-087ea4?logo=react&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6.0%20strict-3178c6?logo=typescript&logoColor=white" />
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind%20CSS-4.3-06b6d4?logo=tailwindcss&logoColor=white" />
  <br/>
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-WAL-003b57?logo=sqlite&logoColor=white" />
  <img alt="Drizzle ORM" src="https://img.shields.io/badge/Drizzle%20ORM-0.45-c5f74f?logo=drizzle&logoColor=black" />
  <img alt="Zod" src="https://img.shields.io/badge/Zod-4-3e67b1?logo=zod&logoColor=white" />
  <img alt="Microsoft Graph" src="https://img.shields.io/badge/Microsoft%20Graph-API-0078d4" />
  <img alt="Vercel AI SDK" src="https://img.shields.io/badge/AI%20SDK-7-000000?logo=vercel&logoColor=white" />
  <img alt="Docker" src="https://img.shields.io/badge/Docker-ready-2496ed?logo=docker&logoColor=white" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-3b82f6" />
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

## Community

- **Questions and ideas:** [GitHub Discussions](https://github.com/griffin31-public/argus/discussions)
- **Bugs and new report requests:** [open an issue](https://github.com/griffin31-public/argus/issues)
- **Website:** [argus.griffin31.com](https://argus.griffin31.com)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, checks and how to open a pull request against `dev`. Every pull request is reviewed by a maintainer.

### Contributors

<a href="https://github.com/griffin31-public/argus/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=griffin31-public/argus" alt="Argus contributors" />
</a>

## License

MIT. See [LICENSE](LICENSE).

---

<p align="right">
  <a href="https://www.griffin31.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/griffin31-wordmark-light.png"><img align="left" hspace="6" src="docs/assets/partners/griffin31-wordmark-dark.png" alt="Griffin31" height="32"></picture></a>
  <a href="https://www.oncld.io/en/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/partners/oncloud-light.svg"><img align="left" hspace="6" src="docs/assets/partners/oncloud-dark.svg" alt="Oncloud" height="32"></picture></a>
  <sub>Powered by caffeine and questionable life choices.</sub>
</p>
