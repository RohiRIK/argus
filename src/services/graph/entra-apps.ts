/**
 * The dedicated Entra app registrations Argus can deploy next to the reporting app.
 * Each has its own `<prefix>*` vault keys, token cache and Graph client, so they
 * never share credentials.
 *
 *  - Automation: read-write, used only by automation apply()/rollback().
 *  - AI agents: read-only, used only by AI investigations.
 *
 * Client-safe (no server imports) so the settings UI can use the same profiles.
 */
export interface EntraAppProfile {
  /** Integration row / route id. */
  provider: string;
  /** Human name, e.g. "Microsoft 365 Automation". */
  label: string;
  /** Vault key prefix, e.g. "auto_". */
  vaultPrefix: string;
  /** Default display name of the Entra app registration. */
  defaultAppName: string;
  certFileName: string;
  /** Audit action for programmatic permission grants. */
  grantAuditAction: string;
  /** Read-only apps never get write scopes and their transport only exposes GETs. */
  readOnly: boolean;
}

export const AUTOMATION_APP: EntraAppProfile = {
  provider: "microsoft365-automation",
  label: "Microsoft 365 Automation",
  vaultPrefix: "auto_",
  defaultAppName: "Argus M365 Automation",
  certFileName: "argus-m365-automation.cer",
  grantAuditAction: "automation_permission_grant",
  readOnly: false,
};

export const AGENTS_APP: EntraAppProfile = {
  provider: "microsoft365-agents",
  label: "Microsoft 365 AI Agents",
  vaultPrefix: "agent_",
  defaultAppName: "Argus M365 AI Agents",
  certFileName: "argus-m365-agents.cer",
  grantAuditAction: "agents_permission_grant",
  readOnly: true,
};

export const ENTRA_APPS: readonly EntraAppProfile[] = [AUTOMATION_APP, AGENTS_APP];

export function entraAppProfile(provider: string): EntraAppProfile | undefined {
  return ENTRA_APPS.find((a) => a.provider === provider);
}

/** Vault key names of one app. */
export function appVaultKeys(p: Pick<EntraAppProfile, "vaultPrefix">) {
  const k = (s: string) => `${p.vaultPrefix}${s}`;
  return {
    tenantId: k("tenantId"),
    clientId: k("clientId"),
    clientSecret: k("clientSecret"),
    clientPrivateKey: k("clientPrivateKey"),
    certThumbprint: k("certThumbprint"),
    certThumbprintX5t: k("certThumbprintX5t"),
    certPublicPem: k("certPublicPem"),
    certExpiresAt: k("certExpiresAt"),
  };
}
