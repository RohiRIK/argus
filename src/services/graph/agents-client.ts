import { createEntraAppClient } from "./entra-app-client";
import { AGENTS_APP } from "./entra-apps";
import type { GraphPage } from "./client";

export const AGENTS_PROVIDER = AGENTS_APP.provider;

/** Read scopes only: anything that writes (ReadWrite, Send, Manage…) is never requested for agents. */
export function isReadOnlyScope(scope: string): boolean {
  return /\.Read(\.|$)/u.test(scope) && !/ReadWrite/u.test(scope);
}

/**
 * Scopes the AI agents app needs: every read scope the report catalog uses (agents
 * run reports and read-only Graph queries), plus self-inspection scopes.
 */
export async function requiredAgentScopes(): Promise<string[]> {
  const { listReports } = await import("@/services/reports/registry");
  const set = new Set<string>(["Application.Read.All", "Organization.Read.All"]);
  for (const def of listReports()) {
    for (const p of def.requiredPermissions ?? []) if (isReadOnlyScope(p)) set.add(p);
  }
  return [...set].sort();
}

/** The read-only AI agents app. Never shares tokens with Reporting or Automation. */
export const agentsApp = createEntraAppClient(AGENTS_APP, () => requiredAgentScopes());

/** What AI agents may call: GETs only, through the agents app. */
export interface AgentGraphTransport {
  get<T = unknown>(path: string): Promise<GraphPage<T>>;
  getOne<T = unknown>(path: string): Promise<{ data: T; latencyMs: number }>;
}

export const liveAgentsGraphTransport: AgentGraphTransport = {
  get: (path) => agentsApp.transport.get(path),
  getOne: (path) => agentsApp.transport.getOne(path),
};
