import { describe, test, expect } from "bun:test";
import { daysSinceIso } from "../src/services/automations/helpers";
import { getAutomation } from "../src/services/automations/registry";
import type { AutomationGraphTransport } from "../src/services/automations/types";

// Graph's "no value" DateTimeOffset: what Intune returns for a device that never synced.
const NEVER = "0001-01-01T00:00:00Z";
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

function readOnlyGraph(fixture: (path: string) => unknown[]): AutomationGraphTransport {
  const refuse = async (): Promise<never> => {
    throw new Error("plan() must not write");
  };
  return {
    get: async <T,>(path: string) => ({ value: fixture(path) as T[], latencyMs: 1 }),
    getOne: async <T,>() => ({ data: {} as T, latencyMs: 1 }),
    post: refuse,
    patch: refuse,
    delete: refuse,
  };
}

describe("daysSinceIso: Graph's never-set sentinel is unknown, not ancient", () => {
  test("0001-01-01 is null", () => {
    expect(daysSinceIso(NEVER)).toBeNull();
  });
  test("any pre-1970 date is null", () => {
    expect(daysSinceIso("1601-01-01T00:00:00Z")).toBeNull();
    expect(daysSinceIso("1969-12-31T23:59:59Z")).toBeNull();
  });
  test("a real date still counts days", () => {
    expect(daysSinceIso("2026-11-01T00:00:00Z", Date.parse("2026-11-11T00:00:00Z"))).toBe(10);
  });
});

describe("stale-device-hygiene never retires a device that has never synced", () => {
  const def = getAutomation("stale-device-hygiene")!;
  const params = { retireIntuneAfterDays: 90, deleteEntraAfterDays: 180, excludedDeviceNames: [] };

  test("never-synced Intune device and never-signed-in Entra device → 0 actions", async () => {
    const graph = readOnlyGraph((path) =>
      path.startsWith("/deviceManagement/managedDevices")
        ? [{ id: "md-new", deviceName: "NEW-PC", operatingSystem: "Windows", lastSyncDateTime: NEVER }]
        : [{ id: "ent-new", displayName: "NEW-PC", approximateLastSignInDateTime: NEVER, physicalIds: [] }],
    );
    const plan = await def.plan(graph, params);
    expect(plan.evaluatedCount).toBe(2);
    expect(plan.actions).toHaveLength(0);
  });

  test("a device that is really stale is still planned", async () => {
    const graph = readOnlyGraph((path) =>
      path.startsWith("/deviceManagement/managedDevices")
        ? [{ id: "md-old", deviceName: "OLD-PC", lastSyncDateTime: daysAgo(120) }]
        : [{ id: "ent-old", displayName: "OLD-PC", approximateLastSignInDateTime: daysAgo(200), physicalIds: [] }],
    );
    const plan = await def.plan(graph, params);
    expect(plan.actions.map((a) => a.actionType).sort()).toEqual([
      "report_stale_entra_device",
      "retire_intune_device",
    ]);
  });
});

describe("user inactivity ignores a never-set sign-in sentinel", () => {
  const def = getAutomation("inactive-user-disable")!;
  const sentinelOnly = { id: "u-unknown", userPrincipalName: "unknown@x.test", signInActivity: { lastSignInDateTime: NEVER, lastNonInteractiveSignInDateTime: NEVER } };

  test("a user whose only activity dates are the sentinel is not disabled", async () => {
    const plan = await def.plan(readOnlyGraph(() => [sentinelOnly]), { inactivityDays: 90 });
    expect(plan.actions).toHaveLength(0);
  });

  test("a new user with sentinel sign-ins falls back to createdDateTime", async () => {
    const plan = await def.plan(readOnlyGraph(() => [{ ...sentinelOnly, createdDateTime: daysAgo(3) }]), { inactivityDays: 90 });
    expect(plan.actions).toHaveLength(0);
  });

  test("a user really idle past the threshold is still planned", async () => {
    const plan = await def.plan(
      readOnlyGraph(() => [{ ...sentinelOnly, createdDateTime: daysAgo(400), signInActivity: { lastSignInDateTime: daysAgo(120) } }]),
      { inactivityDays: 90 },
    );
    expect(plan.actions.map((a) => a.actionType)).toEqual(["disable_inactive_user"]);
  });
});
