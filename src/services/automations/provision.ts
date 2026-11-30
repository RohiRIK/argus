import { getAutomation } from "./registry";
import type { AutomationGraphTransport } from "./types";
import { createEntraSecurityGroup, type GroupGraphDeps } from "@/services/graph/groups";
import { automationApp, getAutomationGraphClient, liveAutomationGraphTransport } from "@/services/graph/automation-client";
import { auditDao } from "@/db/dao/audit";
import { ValidationError } from "@/lib/errors";

export interface ProvisionDeps {
  transport?: AutomationGraphTransport;
  groupDeps?: GroupGraphDeps;
  now?: () => number;
}

type GroupResult = { id: string; displayName: string; created: boolean };
type GraphGroup = { id: string; displayName?: string; groupTypes?: string[]; securityEnabled?: boolean };

const PROVISIONED_ACTION = "automation_group_provisioned";
/** How long a read by id may lag behind a create before Argus believes the group is gone. */
const REPLICATION_GRACE_MS = 15 * 60_000;
const inFlight = new Map<string, Promise<GroupResult>>();

const isReusable = (g: GraphGroup) => Boolean(g.securityEnabled) && !(g.groupTypes ?? []).includes("DynamicMembership");

/**
 * One-click provisioning for a catalog param that declares `provision`. The name comes from the
 * catalog definition (never from the request). An existing group with that exact name, or the
 * group Argus itself last created under it, is reused so repeated clicks never create duplicates.
 */
export async function provisionAutomationParam(
  automationType: string,
  paramKey: string,
  deps: ProvisionDeps = {},
): Promise<GroupResult> {
  const field = getAutomation(automationType)?.paramSchema.find((f) => f.key === paramKey);
  if (!field?.provision) throw new ValidationError(`Nothing to provision for ${automationType}.${paramKey}`);

  const { displayName } = field.provision;
  // Concurrent clicks share one lookup-or-create.
  const pending = inFlight.get(displayName);
  if (pending) return pending;
  const work = findOrCreate(field.provision, deps).finally(() => inFlight.delete(displayName));
  inFlight.set(displayName, work);
  return work;
}

async function findOrCreate(spec: { displayName: string; description: string }, deps: ProvisionDeps): Promise<GroupResult> {
  const { displayName, description } = spec;
  const transport = deps.transport ?? liveAutomationGraphTransport;
  const escaped = displayName.replace(/'/g, "''");
  const existing = await transport.get<GraphGroup>(
    `/groups?$filter=displayName eq '${escaped}'&$select=id,displayName,groupTypes,securityEnabled`,
  );
  const match = existing.value.find(isReusable);
  if (match) return { id: match.id, displayName: match.displayName ?? displayName, created: false };

  const ours = await previouslyCreated(transport, displayName, (deps.now ?? Date.now)());
  if (ours) return ours;

  // This write runs on the separate automation app (its own write grants), triggered by an
  // explicit operator click — not the reporting app, whose group writes are opt-in (H2).
  const groupDeps = deps.groupDeps ?? { client: getAutomationGraphClient() as unknown as GroupGraphDeps["client"] };
  const group = await createEntraSecurityGroup({ displayName, description }, { ...groupDeps, directoryWrites: true });
  auditDao.record({
    action: PROVISIONED_ACTION,
    provider: automationApp.profile.provider,
    outcome: "success",
    detail: { displayName, groupId: group.id },
  });
  return { id: group.id, displayName: group.displayName, created: true };
}

/**
 * The group Argus last created under `displayName`, if it still exists. Graph's
 * `$filter=displayName eq` can miss a group created seconds ago (eventual consistency),
 * so Argus remembers what it created and reads that group by id.
 */
async function previouslyCreated(
  transport: AutomationGraphTransport,
  displayName: string,
  nowMs: number,
): Promise<GroupResult | null> {
  const record = auditDao.findLatest(PROVISIONED_ACTION, (d) => d.displayName === displayName);
  const id = typeof record?.detail.groupId === "string" ? record.detail.groupId : null;
  if (!record || !id) return null;
  try {
    const { data } = await transport.getOne<GraphGroup>(`/groups/${id}?$select=id,displayName,groupTypes,securityEnabled`);
    return isReusable(data) ? { id, displayName: data.displayName ?? displayName, created: false } : null;
  } catch (err) {
    if ((err as { graphStatus?: number }).graphStatus !== 404) throw err;
    // Created moments ago and not replicated yet: still ours. Older and missing: it was deleted.
    return nowMs - Date.parse(record.createdAt) < REPLICATION_GRACE_MS ? { id, displayName, created: false } : null;
  }
}
