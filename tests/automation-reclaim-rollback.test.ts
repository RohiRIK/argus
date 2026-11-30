import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-reclaim-rb-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "0".repeat(64);

const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");
const { automationPoliciesDao, automationActionsDao } = await import("../src/db/dao/automations");
const { runAutomationPolicy, rollbackAutomationAction } = await import("../src/services/automations/engine");
import type { AutomationGraphTransport } from "../src/services/automations/types";

beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const USER = "aaaaaaaa-0000-0000-0000-000000000001";
const GRP_OPS = "bbbbbbbb-0000-0000-0000-000000000001";
const GRP_ALL = "bbbbbbbb-0000-0000-0000-000000000002";

/** In-memory tenant: one disabled user, the user's licenses and group memberships are mutable state. */
function tenant(opts: { licenses: string[]; groups: string[] }) {
  const state = { licenses: new Set(opts.licenses), groups: new Set(opts.groups) };
  const writes: string[] = [];
  const transport: AutomationGraphTransport = {
    get: async <T,>(path: string) => {
      const p = path.split("?")[0];
      let value: unknown[] = [];
      if (p === "/subscribedSkus") value = [{ skuId: "sku-e5", skuPartNumber: "SPE_E5" }];
      else if (p === "/users")
        value = [{
          id: USER,
          userPrincipalName: "argus@rohi-lab.org",
          assignedLicenses: [...state.licenses].map((skuId) => ({ skuId, disabledPlans: [] })),
          licenseAssignmentStates: [],
        }];
      else if (p === `/users/${USER}/memberOf/microsoft.graph.group`)
        value = [...state.groups].map((id) => ({ id, displayName: id === GRP_OPS ? "Argus - M365 Operations" : "All staff", groupTypes: [] }));
      return { value: value as T[], latencyMs: 1 };
    },
    getOne: async <T,>() => ({ data: {} as T, latencyMs: 1 }),
    post: async <T,>(path: string, body?: unknown) => {
      writes.push(`POST ${path}`);
      const add = path.match(/^\/groups\/([^/]+)\/members\/\$ref$/);
      if (add) {
        const ref = (body as { "@odata.id"?: string })["@odata.id"] ?? "";
        expect(ref).toEndWith(`/directoryObjects/${USER}`);
        state.groups.add(add[1]!);
      }
      if (path === `/users/${USER}/assignLicense`) {
        const b = body as { addLicenses: Array<{ skuId: string }>; removeLicenses: string[] };
        for (const l of b.addLicenses) state.licenses.add(l.skuId);
        for (const s of b.removeLicenses) state.licenses.delete(s);
      }
      return { data: {} as T, latencyMs: 1 };
    },
    patch: async <T,>(path: string) => (writes.push(`PATCH ${path}`), { data: {} as T, latencyMs: 1 }),
    delete: async (path: string) => {
      writes.push(`DELETE ${path}`);
      const del = path.match(/^\/groups\/([^/]+)\/members\/([^/]+)\/\$ref$/);
      if (del && del[2] === USER) state.groups.delete(del[1]!);
      return { latencyMs: 1 };
    },
  };
  return { transport, state, writes };
}

const quietDeps = {
  canSendEmail: false,
  resolveRecipients: async () => ({ emails: [], groups: [], warnings: [] }) as never,
  dispatchWebhooks: async () => [],
};

async function enforceThenRollBackAll(t: ReturnType<typeof tenant>) {
  const policy = automationPoliciesDao.create({
    name: `reclaim ${crypto.randomUUID()}`,
    automationType: "disabled-user-license-group-reclaim",
    mode: "audit",
    params: { protectedSkuPartNumbers: [], removeGroupMemberships: true, excludedUserUpns: [] },
    scheduleType: "manual",
    maxActionsPerRun: 50,
  });
  const run = await runAutomationPolicy(policy, { ...quietDeps, transport: t.transport, modeOverride: "enforce" });
  expect(run.failedCount).toBe(0);
  const applied = automationActionsDao.forRun(run.id).filter((a) => a.status === "applied");
  expect(applied.length).toBeGreaterThan(0);
  // Every change this automation makes must be undoable.
  for (const a of applied) expect(a.rollbackPayload).not.toBeNull();
  const afterEnforce = { licenses: new Set(t.state.licenses), groups: new Set(t.state.groups) };
  for (const a of applied) {
    const rb = await rollbackAutomationAction(a.id, { transport: t.transport });
    expect(rb.action.status).toBe("rolled_back");
  }
  return afterEnforce;
}

describe("disabled-user-license-group-reclaim rollback", () => {
  test("group-only reclaim: rollback restores the membership", async () => {
    const t = tenant({ licenses: [], groups: [GRP_OPS] });
    const afterEnforce = await enforceThenRollBackAll(t);
    expect([...afterEnforce.groups]).toEqual([]);
    expect([...t.state.groups]).toEqual([GRP_OPS]);
  });

  test("licenses + groups: rollback restores both", async () => {
    const t = tenant({ licenses: ["sku-e5"], groups: [GRP_OPS, GRP_ALL] });
    const afterEnforce = await enforceThenRollBackAll(t);
    expect(afterEnforce.licenses.size).toBe(0);
    expect(afterEnforce.groups.size).toBe(0);
    expect([...t.state.licenses]).toEqual(["sku-e5"]);
    expect([...t.state.groups].sort()).toEqual([GRP_OPS, GRP_ALL].sort());
  });
});
