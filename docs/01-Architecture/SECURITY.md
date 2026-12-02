# Security

> **Where:** `src/proxy.ts` (gate), `src/lib/auth/` (roles, sessions), `src/services/auth/` (accounts,
> Microsoft sign-in, API tokens, password reset), `src/services/vault/` (encryption),
> `src/lib/outbound-url.ts` (SSRF guard)

---

## Summary

1. **One secret outside the database:** `ARGUS_MASTER_KEY` (or a file via `ARGUS_MASTER_KEY_FILE`).
   Every other credential is encrypted in the vault.
2. **Everyone signs in.** Password or Microsoft accounts with a role (admin, operator, viewer);
   scripts use an API token on `/api/v1`.
3. **Three Entra apps with separate permissions:** reporting (read + `Mail.Send`), automation
   (read-write, used only by automations), AI agents (read-only).
4. **Tenant changes are guarded.** Automations start in Audit, Enforce is admin-only, every change
   is journalled with its rollback, and changes without a rollback are labelled irreversible.
5. **Audit log:** sign-ins, user changes, grants, deploys, enforce runs and rollbacks.

---

## Master key

- 64 hex characters (32 bytes): `openssl rand -hex 32`. `install.sh` writes it to `.env`.
- `ARGUS_MASTER_KEY_FILE` reads it from a file instead (Docker or Compose secrets), so it does not
  show in `docker inspect`. Setting both variables is an error. The file is not passed on to
  `next start`'s environment; that process reads the file itself.
- It is never written to the database, logged or returned by the API.
- It encrypts the vault and derives the session-signing key, the machine key, the setup code, the
  TLS key encryption and the default backup encryption key. **If it is lost, stored credentials
  and encrypted backups cannot be recovered.** Rotating it ends every session.

## Vault

- AES-256-GCM, a fresh 12-byte IV and a 16-byte auth tag per value.
- Holds Entra app secrets and private keys (per app), AI provider API keys, remote-backup
  credentials and the TLS key.
- The API never returns a value; settings pages show only whether a credential is set.
  Changing an app's credentials clears its cached token.

---

## Microsoft 365 access

| App | Permissions | Notes |
|---|---|---|
| Reporting | the read scopes of the 26 reports, plus `Mail.Send` | `Group.ReadWrite.All` is added only when an admin opts in to managing Entra recipient groups |
| Automation | the read and write scopes of the 19 automations | used only by automation runs; a new app gets every catalog scope, an upgrade adds the active policies' scopes |
| AI Agents | read scopes only | a scope that writes (`ReadWrite`, `Send`, `Manage`) is never requested |

All three authenticate app-only (client credentials) with a certificate (`RS256` client assertion)
or a client secret; tokens are cached in memory per app. The exact list for each app is on its
settings page and at `GET /api/integrations/{provider}/required-permissions`.

`Mail.Send` as an application permission can send as any mailbox in the tenant unless you restrict
it in Exchange Online (an application access policy or RBAC for Applications). Argus does not apply
that restriction for you.

One-click setup uses a device-code sign-in by a Global Administrator to create the app, upload the
certificate and grant the permissions. Argus does not keep that sign-in.

---

## Access gate

`src/proxy.ts` runs before every request. Only the sign-in pages and their APIs (`/api/auth/login`, `/logout`, `/setup`, `/providers`,
`/microsoft/*`, `/forgot*`), static assets and `/api/health` are public;
anonymous `/api/health` returns only `status` and `timestamp`. Everything else needs one of:

- **Session cookie** `argus_session` from a password or Microsoft sign-in: `HttpOnly`,
  `SameSite=Lax`, `Secure` behind HTTPS, 12-hour expiry, HMAC-signed and naming the user
  (`v2.<expiresAt>.<username>.<sig>`). The signature is checked with Web Crypto; the proxy
  then looks the user up on every request (role, disabled, revoked sessions).
- **Bearer machine key** — `Authorization: Bearer argus_…` for scripts and CI smoke checks
  (identity `api-key`). Not shown in the UI.

The proxy forwards the authenticated identity as `x-argus-user` (a client-sent value is
always dropped); sign-ins, failures, setup and password changes are written to the audit trail.

### Accounts and sign-in

- `users` table: username (lowercased, unique) and an **argon2id** hash (`Bun.password`).
- **First run:** while no account exists, `/login` offers "Create the admin account". It
  needs a setup code, HMAC-SHA256(master key, `argus:setup-code:v1`) shown as 16 hex
  digits, which Argus prints in its log (once per process, on the first health probe or
  setup page load) and `bun run auth:setup-code` prints on the host. A stranger who reaches
  a fresh install can't claim it without host access. Wrong codes are throttled per address.
- **Throttling, not lockout:** failures are counted per address + username (3 free, then
  1 s doubling to 15 min), per address (20 free across usernames, same delays) and per
  username from any address (10 free, at most 30 s). The client address is the right-most
  `X-Forwarded-For` entry, which the container's HTTPS front sets to the real peer. A
  correct sign-in clears the address + username and username counts; counts expire after
  an hour without failures and live in memory. Unknown usernames cost the same as wrong
  passwords and return the same message.
- **Cross-site writes:** the proxy refuses (403) a POST/PUT/PATCH/DELETE whose
  `Sec-Fetch-Site` is not `same-origin`/`none` or whose `Origin` host differs from the
  request host (`X-Forwarded-Host` behind the HTTPS front). Requests without these headers
  (scripts with the bearer key) are unaffected. This adds to `SameSite=Lax`.
- **Outbound URLs (SSRF):** webhook URLs are checked on save and again before each
  delivery: loopback, RFC 1918, CGNAT, link-local, multicast, reserved and IPv6
  ULA/link-local addresses are refused (also when a name resolves to one, or for IPv4-mapped
  IPv6), unless the host is in `ARGUS_ALLOWED_PRIVATE_HOSTS`; redirects are not followed.
  AI base URLs may be on the LAN (Ollama) but not link-local (cloud metadata).
- **Recovery:** `bun run auth:reset-password <username>` on the host sets a random
  password (creating the account if needed).
- **Session revocation:** each user has a `sessions_revoked_at` time. A session issued
  before it (issue time = signed expiry − 12 h), or before the account was created, is
  rejected and its cookie cleared, so it ends on its next request. It is set when the user
  changes their password (their current browser gets a fresh session), when an admin
  resets the password, disables the user or clicks **Sign out everywhere**, when the host
  CLI resets the password, and by **Sign out other sessions** on My account. The
  creation-time check means a removed user's cookie never works for a new account with the
  same username. The machine key has no session and is not affected.

Anonymous API calls get `401 UnauthorizedError`; pages redirect to `/login?next=…`
(same-site paths only).

Both keys are derived from `ARGUS_MASTER_KEY` with HMAC-SHA256 under separate labels
(`src/lib/auth/access.ts`), so the gate adds no secret to `.env`:

| Derived value | Label | Purpose |
|---------------|-------|---------|
| Machine key | `argus:access-key:v1` | Bearer key for scripts/CI; print with `bun run auth:access-key` |
| Session key | `argus:session:v1` | Signs session cookies |

Rotating the master key rotates the machine key and ends every session.
`ARGUS_AUTH_MODE=off` disables the gate for a host nobody else can reach.
The HTTPS front overwrites client-sent `X-Forwarded-*` headers, so session cookies are
always `Secure` in the container. HSTS is sent only with a provided (CA-signed) certificate.

**Not yet:** a list of a user's active sessions (revocation ends all of them at once).

### API tokens and the external API (`/api/v1`)

Outside callers use **API tokens** created by an admin in **Settings → API**, not the
machine key. A token looks like `argus_pat_<43 chars>` (256 random bits) and is sent as
`Authorization: Bearer argus_pat_…`.

- **Stored hashed:** only the SHA-256 of the token is kept (`api_tokens.token_hash`), plus a
  visible prefix (`argus_pat_Ab12Cd34`) to recognise it. The token is shown once, at creation.
- **Own role:** Viewer, Operator or Admin, checked by the same role table as users
  (`src/lib/auth/roles.ts`). Body-dependent rules (Enforce) still apply.
- **Expiry and revocation:** 30/90/180/365 days or no expiry; revoking takes effect on the
  next request. Creating and revoking are recorded in the audit log (`api_token_create`,
  `api_token_revoke`). Requests are attributed to `token:<prefix>`.
- **v1 only:** tokens work only on `/api/v1/…`. The proxy forwards `/api/v1/<path>` to the
  existing handler at `/api/<path>` only for operations listed in
  `src/lib/openapi/operations.ts`; anything else under `/api/v1` is `404`/`405`. Tokens can't
  reach users, tokens, vault or other UI-only endpoints, and can't create more tokens.
- **Spec:** `GET /api/v1/openapi.json` (any signed-in role) or `bun run openapi` prints the
  OpenAPI 3.1 document, generated from the same Zod schemas the routes validate with.

The machine key stays on for CI and smoke checks. Set `ARGUS_ACCESS_KEY_MODE=off` to turn it
off once every script uses a token.

### Roles

| Role | Can |
|---|---|
| Viewer | read dashboards, activity, catalog and reports |
| Operator | create, edit and run reports, automations (Audit only) and investigations |
| Admin | everything: users, API tokens, integrations, secrets, backups, AI settings, switching automations to Enforce, rollbacks, approving AI proposals |

One table in `src/lib/auth/roles.ts` decides the minimum role per request. The role is read from the
database on every request, so a role change, a disabled account or a revoked session applies at once.
The last active admin can never be removed, disabled or demoted.

### Microsoft sign-in and password reset

- **Sign in with Microsoft** uses OpenID Connect (authorization code + PKCE) against the reporting
  app. Only people an admin invited from Entra ID on the Users page can sign in; their role is set in
  Argus.
- **Forgot password** works only for password accounts an admin opted in. It emails an 8-digit code
  (valid 10 minutes, 5 tries, one use), then the new password ends every session and a
  "password changed" email follows. The reply is the same whether or not the account exists.
  With no sender mailbox, the code goes to the Argus log (stdout) for any active password
  account instead: reading it needs host access, the same bar as `auth:reset-password`.
  Ship logs elsewhere? A code is single-use and dies after 10 minutes or any account change,
  but `ARGUS_RESET_CODE_LOG=off` removes the path entirely.

---

## Tenant-change safeguards

- Automations are created in **Audit** (dry-run). Enforce needs an admin, an explicit confirmation
  and a finished Audit run of the current settings.
- `plan()` runs behind a guard that refuses any Graph write. `maxActionsPerRun` halts a run that
  would change too much.
- Every Enforce action is journalled before the Graph call, with its before-state and rollback. A run
  interrupted mid-write is never replayed; its policy is disabled for review.
- A planned change without a rollback is marked **irreversible** (the automation contract requires
  it) and shown with a red badge before Enforce.
- Dates Graph reports as "never" (`0001-01-01`) count as unknown, so nothing acts on them.

## AI investigations

- Experimental and off until an admin accepts the notice
  ([disclaimer](https://argus.griffin31.com/disclaimer#ai)). Before that, the server refuses saving a
  provider, listing models and testing.
- Tools are read-only: reports, Graph `GET` through the read-only AI Agents app, and suggesting an
  automation. A suggestion is stored as a proposal; only an admin can approve it, and it becomes an
  Audit-mode policy.
- Tenant data is sent to the model provider you choose. Use a local model (Ollama) if it must not
  leave your network.

---

## Network and container

- HTTPS by default: a self-signed certificate made on first start (its key encrypted with the
  master key in `/app/data/tls/`) or your own with `ARGUS_TLS_CERT_FILE` / `ARGUS_TLS_KEY_FILE`.
  Next.js listens only on `127.0.0.1:8180` inside the container. HSTS is sent only with your own
  certificate.
- The container runs as a non-root user with a read-only root filesystem, all Linux capabilities
  dropped, `no-new-privileges`, and memory and PID limits (`docker-compose.yml`).
- Webhook URLs and AI base URLs pass the outbound-URL guard (see above).
- Backups: snapshots on disk are mode 0600; off-server copies are encrypted before upload by default,
  and Argus only writes to remote storage, never reads, lists or deletes.

## Audit log

The `audit` table is append-only and kept at least 365 days. It records sign-ins and failures,
first-run setup, password and email changes, user and role changes, API token creation and
revocation, permission grants, app deploys, capability opt-ins, Enforce runs, rollbacks and
interrupted runs. It shows in Activity → Logs & events.

## Not protected against

- Someone with access to the host or the data volume and the master key.
- A malicious admin.
- Your AI provider's handling of the data you send it.

---

**See also:** [Architecture](./ARCHITECTURE.md) · [API](./API.md) · [Services](./SERVICES.md)
