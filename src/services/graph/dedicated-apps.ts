import { automationApp } from "./automation-client";
import { agentsApp } from "./agents-client";
import type { EntraAppClient } from "./entra-app-client";

/** Dedicated Entra apps by integration provider id (not the reporting app). */
export function dedicatedApp(provider: string): EntraAppClient | undefined {
  if (provider === automationApp.profile.provider) return automationApp;
  if (provider === agentsApp.profile.provider) return agentsApp;
  return undefined;
}

export const DEDICATED_APPS: readonly EntraAppClient[] = [automationApp, agentsApp];
