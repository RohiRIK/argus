# Automations Guide

> **Last updated:** 2026-11-29

Automations fix what reports find. Browse them in the one **Catalog** next to the reports
(each card is tagged **Report** or **Automation**; automation cards also show their risk level),
and manage the ones you set up in the **Automations** section:

| Page | Route | Use it to |
|------|-------|-----------|
| Catalog | `/catalog?type=automation` | Browse the built-in automations, add a policy (Audit mode), deploy a pack |
| Policies | `/automations` | Run Audit / Enforce, enable, disable, delete |
| Runs | `/automations/runs` | See what each run found or changed, before/after state, roll back |

## 1. Connect the automation app

Automations use a **separate, read-write Entra app** (`microsoft365-automation`, default display name `Argus M365 Automation`). The reporting app (`microsoft365`, `Argus M365`) stays read-only and is never used for changes. The two apps never share credentials: each has its own vault keys, token cache and Graph client (`src/services/graph/entra-apps.ts`).

Open **Settings → Integrations** and find the **Microsoft 365 Automation** card:

1. **Quick Setup** — sign in with a Microsoft device code. Argus registers the Entra app, provisions the Enterprise service principal, generates a self-signed X.509 certificate (private key never leaves Argus; encrypted in the SQLite vault), grants the Graph scopes the catalog needs, and verifies live certificate authentication.
2. **Advanced** — save Tenant ID and Client ID manually, then upload a `.cer` certificate or enter a client secret. Grant Graph permissions and run **Test Connection**.
3. Choose the scope mode: **all catalog scopes on create**, **active-policy scopes on upgrade**. A new app gets every scope the catalog needs; on upgrade Argus only adds to the app's existing permissions and never removes any (`src/services/graph/automation-provisioner.ts`, `defaultScopeMode`).
4. Re-run the grant whenever a new automation or a new permission (for example `Group.Create`) is added — the card lists missing scopes.

The Automation app is read-write and is used only by automation `apply()` and `rollback()`.

## 2. Add a policy

From the **Catalog**, click **Add policy** (or **Deploy (Audit)** on a pack) and fill in the parameters.

- **One-click group.** Parameters that need a security group show **Create group "Argus - …"**. The name comes from the catalog definition, never from the request. Argus looks for an existing group with that exact name — or the group it last created under that name — and reuses it, so repeated clicks never create duplicates (`src/services/automations/provision.ts`). Group writes run on the separate automation app, triggered by an explicit operator click.
- Every new policy starts in **Audit** (`src/db/schema.ts`).

Packs (`src/services/automations/registry.ts`, `AUTOMATION_SOLUTION_PACKS`):

| Pack | Automations |
|------|-------------|
| Zero-Trust & Lockout Guardrails | break-glass-ca-exclusion-guardrail, ca-baseline-and-named-location-guardrail, privileged-role-drift-guard, tenant-authorization-policy-guardrail |
| Active Threat Containment | high-risk-user-containment, risky-workload-identity-containment, external-mailbox-forwarding-remediation, risky-oauth-consent-revocation |
| Lifecycle Hygiene & FinOps Reclaim | disabled-user-license-group-reclaim, dormant-user-license-reclaim, stale-b2b-guest-cleanup, expired-app-secret-hygiene |
| User & Device Lifecycle | joiner-mover-group-sync, leaver-offboarding, inactive-user-disable, disabled-user-cleanup, unsupported-os-lifecycle, stale-device-hygiene |

## 3. Audit vs Enforce

| Mode | What happens |
|------|--------------|
| **Audit** | Read-only what-if. `plan()` runs behind a guard that rejects any POST/PATCH/DELETE against Microsoft Graph (`src/services/automations/engine.ts`, `createReadOnlyPlanGuard`). The run lists what *would* change, with before/after state. |
| **Enforce** | Applies the planned changes sequentially. Each applied change stores before/after JSON and, when reversible, a rollback payload. If the plan has more changes than **maxActionsPerRun** (default 25), the circuit breaker halts the run before any change is made and leaves everything for review. The Enforce button needs a second click to confirm. One run per policy at a time; an overlapping run gets `409`. |

Recommended rollout: run Audit, read the run in **Runs**, add exclusions, then Enforce.
Report-only findings (for example stale Entra devices from Stale Intune & Entra Device Lifecycle Hygiene) run in both modes and never consume the Enforce change limit.

## 4. Safety guards

- `plan()` is read-only by engine guard — Audit can never change the tenant.
- New policies and pack deployments default to Audit.
- Exclusion lists on every user-affecting automation (break-glass and service accounts).
- AD-synced users and dynamic / on-prem groups are skipped — they cannot be changed from the cloud.
- Graph timestamps of `0001-01-01` count as unknown (`src/services/automations/helpers.ts`, `daysSinceIso`): a never-set `employeeLeaveDateTime` or `lastSyncDateTime` means "don't act", never "act now".
- Since PR #52, a planned tenant change without a rollback payload carries `irreversible: true` (`src/services/automations/contract.ts`, `checkPlannedActions`). The run and the UI show a red **Irreversible** badge. Today that is exactly two actions: `retire_intune_device` (Stale Intune & Entra Device Lifecycle Hygiene) and `remove_expired_app_secret` (Expired App Secret Cleanup & Owner Enforcement). An irreversible action and a rollback payload are a contradiction, so nothing marked irreversible can be rolled back after Enforce.

## 5. Roll back

In **Runs**, expand a run and click **Roll back** on an applied change. Argus replays the stored rollback request (re-enable a user, restore from the recycle bin, re-add or remove a group member, restore a policy state).

Intune device retire and expired app secret removal have no rollback payload and cannot be undone — confirm in Audit first.

## 6. Catalog

| Automation | Category | Risk | Changes | Rollback | Irreversible? |
|------------|----------|------|---------|----------|---------------|
| Break-Glass Conditional Access Exclusion Guardrail | conditional-access | high | Adds break-glass users/groups to CA policy exclusions | Restore previous exclusions | No |
| Conditional Access Baseline & Trusted IP Guardrail | conditional-access | high | Re-enables mandatory CA policies, resets trusted named location CIDRs | Previous state | No |
| High-Risk User Auto-Containment | security | high | Blocks sign-in and revokes sessions for uncontained high-risk users | Re-enable sign-in | No |
| Compromised Workload Identity Auto-Containment | security | high | Disables risky service principals | Re-enable | No |
| External Mailbox Forwarding Rule Remediation | security | medium | Disables inbox rules forwarding outside verified domains | Re-enable rule | No |
| Unverified OAuth2 Phishing Consent Revocation | security | medium | Deletes high-risk delegated grants | Re-create grant | No |
| Entra Tenant Authorization & Consent Hardening | identity | high | Hardens `authorizationPolicy` settings | Previous settings | No |
| Stale & Unredeemed B2B Guest Cleanup | identity | medium | Disables stale and unredeemed B2B guests | Re-enable | No |
| Disabled User License & Group Reclaim | licensing | medium | Removes direct licenses and cloud groups from disabled users | Re-assign licenses | No |
| Dormant Premium & Add-On License Reclaim | licensing | medium | Removes add-on SKUs from inactive users | Re-assign | No |
| Privileged Tier-0 Role Drift Guard | governance | high | Removes unapproved role assignments, never the last Global Admin | Re-assign | No |
| Expired App Secret Cleanup & Owner Enforcement | governance | medium | Removes expired client secrets; assigns a fallback owner to ownerless App Registrations | Owner change reversible; secret removal has no rollback | Yes — secret removal |
| Ownerless M365 Group & Team Custodian Assignment | governance | low | Assigns a fallback owner to ownerless groups and teams | Remove owner | No |
| Stale Intune & Entra Device Lifecycle Hygiene | devices | medium | Retires stale Intune devices; reports stale Entra devices without deleting them | None for Intune retire; Entra findings are report-only | Yes — Intune retire |
| Leaver Offboarding (Leave Date) | identity | high | Disables sign-in and revokes sessions once `employeeLeaveDateTime` passed (plus grace days) | Re-enable sign-in | No |
| Inactive Member Account Disable | identity | high | Disables cloud members with no sign-in for N days (default 90) | Re-enable | No |
| Disabled Account Cleanup (Soft-Delete) | identity | high | Soft-deletes disabled accounts idle N days (default 180); objects stay restorable 30 days | Restore from the 30-day recycle bin | No |
| Joiner / Mover Group Sync | governance | medium | Adds or removes members per `attribute=value => groupId` rules | Inverse membership | No |
| End-of-Support OS Device Lifecycle | devices | low | Keeps devices below the per-platform minimum OS in an "Argus - Unsupported OS Devices" group; removes upgraded ones | Inverse membership | No |

19 built-in automations (`src/services/automations/registry.ts`, `BUILTIN_AUTOMATIONS`); custom automations added with `bun run plugin:new --kind=automation` land in `src/services/automations/catalog/custom/index.ts`.

## 7. Verification

`tests/automations-smoke.test.ts` runs every automation Audit → Enforce → Rollback through the engine against a fake unhealthy tenant; `bun test tests/` must stay green when adding automations. `bun run plugin:validate` and `tests/automation-contract.test.ts` check every catalog entry (`src/services/automations/contract.ts`).

## See also

- `docs/04-Guides/SETUP.md` — first-time setup and connecting Microsoft 365
- `docs/04-Guides/report-catalog.md` — built-in reports (generated with `bun run docs:catalog`)
- `docs/01-Architecture/SERVICES.md` — automation engine, executor and scheduler
