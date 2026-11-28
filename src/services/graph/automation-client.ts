import { automationPoliciesDao } from "@/db/dao/automations";
import { createEntraAppClient } from "./entra-app-client";
import { AUTOMATION_APP } from "./entra-apps";

export type {
  EntraAppCredentials as AutomationCredentials,
  AcquireAppTokenOptions as AcquireAutomationOptions,
  TestAppConnectionDeps as TestAutomationConnectionDeps,
} from "./entra-app-client";

export const AUTOMATION_PROVIDER = "microsoft365-automation" as const;

/**
 * Union of Microsoft Graph Application scopes required by the Automation Catalog
 * (or only active automation policies when `activeOnly = true`), plus baseline
 * `Application.Read.All` + `Organization.Read.All` for self-inspection.
 */
export async function requiredAutomationScopes(opts: { activeOnly?: boolean } = {}): Promise<string[]> {
  const { listAutomations, getAutomation } = await import("@/services/automations/registry");
  const set = new Set<string>(["Application.Read.All", "Organization.Read.All"]);
  if (opts.activeOnly) {
    for (const policy of automationPoliciesDao.active()) {
      const def = getAutomation(policy.automationType);
      if (def) {
        for (const p of def.requiredPermissions) set.add(p);
      }
    }
  } else {
    for (const def of listAutomations()) {
      for (const p of def.requiredPermissions) set.add(p);
    }
  }
  return [...set].sort();
}

/** The read-write Automation app. Never shares tokens with Reporting or AI agents. */
export const automationApp = createEntraAppClient(AUTOMATION_APP, requiredAutomationScopes);

export const automationCredsFromVault = automationApp.credsFromVault;
export const acquireAutomationToken = automationApp.acquireToken;
export const clearAutomationTokenCache = automationApp.clearTokenCache;
export const getAutomationGraphClient = automationApp.getGraphClient;
export const resetAutomationGraphClient = automationApp.resetGraphClient;
export const __setAutomationGraphClientForTests = automationApp.setGraphClientForTests;
export const liveAutomationGraphTransport = automationApp.transport;
export const testAutomationConnection = automationApp.testConnection;
export const grantAutomationMissingPermissions = automationApp.grantMissingPermissions;
