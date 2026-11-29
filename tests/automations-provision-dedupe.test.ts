import { describe, test, expect, beforeAll, beforeEach, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AutomationGraphTransport } from "../src/services/automations/types";
import type { GroupGraphClientLike } from "../src/services/graph/groups";

const dir = mkdtempSync(join(tmpdir(), "argus-provision-dedupe-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "0".repeat(64);

const { runMigrations } = await import("../src/db/migrate");
const { closeDb, getDb } = await import("../src/db/client");
const { audit } = await import("../src/db/schema");
const { provisionAutomationParam } = await import("../src/services/automations/provision");

beforeAll(() => runMigrations());
// Each test is a fresh tenant: forget what Argus created in the previous one.
beforeEach(() => void getDb().delete(audit).run());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A tenant whose `$filter=displayName eq` index lags (Graph eventual consistency): it never
 * returns a freshly created group, but a read by id does.
 */
function laggingTenant() {
  const lag = { byId: false };
  const groups = new Map<string, { id: string; displayName: string; securityEnabled: boolean; groupTypes: string[] }>();
  const posts: unknown[] = [];
  let n = 0;
  const transport = {
    get: async <T,>() => ({ value: [] as T[], latencyMs: 1 }),
    getOne: async <T,>(path: string) => {
      const id = path.split("?")[0]!.split("/")[2]!;
      const g = groups.get(id);
      if (!g || lag.byId) {
        throw Object.assign(new Error("Request_ResourceNotFound"), { graphStatus: 404 });
      }
      return { data: g as T, latencyMs: 1 };
    },
  } as unknown as AutomationGraphTransport;
  const client = {
    api: () => ({
      post: async (body: unknown) => {
        posts.push(body);
        const g = { id: `grp-${++n}`, displayName: (body as { displayName: string }).displayName, securityEnabled: true, groupTypes: [] };
        groups.set(g.id, g);
        return g;
      },
    }),
  } as unknown as GroupGraphClientLike;
  return { groups, posts, lag, deps: { transport, groupDeps: { client } } };
}

describe("one-click group provisioning never duplicates a group Argus just created", () => {
  test("two clicks in a row create one group", async () => {
    const t = laggingTenant();
    const first = await provisionAutomationParam("unsupported-os-lifecycle", "targetGroupId", t.deps);
    const second = await provisionAutomationParam("unsupported-os-lifecycle", "targetGroupId", t.deps);
    expect(first).toMatchObject({ id: "grp-1", created: true });
    expect(second).toEqual({ id: "grp-1", displayName: "Argus - Unsupported OS Devices", created: false });
    expect(t.posts).toHaveLength(1);
  });

  test("two concurrent clicks create one group", async () => {
    const t = laggingTenant();
    const [a, b] = await Promise.all([
      provisionAutomationParam("break-glass-ca-exclusion-guardrail", "breakGlassGroups", t.deps),
      provisionAutomationParam("break-glass-ca-exclusion-guardrail", "breakGlassGroups", t.deps),
    ]);
    expect(a.id).toBe(b.id);
    expect(t.posts).toHaveLength(1);
  });

  test("a just-created group that a read by id cannot see yet is still reused", async () => {
    const t = laggingTenant();
    const first = await provisionAutomationParam("unsupported-os-lifecycle", "targetGroupId", t.deps);
    t.lag.byId = true;
    const second = await provisionAutomationParam("unsupported-os-lifecycle", "targetGroupId", t.deps);
    expect(second).toMatchObject({ id: first.id, created: false });
    expect(t.posts).toHaveLength(1);
  });

  test("a group Argus created that was later deleted is created again", async () => {
    const t = laggingTenant();
    const first = await provisionAutomationParam("unsupported-os-lifecycle", "targetGroupId", t.deps);
    t.groups.clear();
    const again = await provisionAutomationParam("unsupported-os-lifecycle", "targetGroupId", { ...t.deps, now: () => Date.now() + 60 * 60_000 });
    expect(again.created).toBe(true);
    expect(again.id).not.toBe(first.id);
  });
});
