import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AutomationGraphTransport } from "@/services/automations/types";
import type { GroupGraphClientLike } from "@/services/graph/groups";

// Provisioning records the groups it creates in the audit log, so it needs a database.
const dir = mkdtempSync(join(tmpdir(), "argus-provision-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "0".repeat(64);
const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");
const { provisionAutomationParam } = await import("@/services/automations/provision");
beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function deps(existing: unknown[]) {
  const posts: unknown[] = [];
  const gets: string[] = [];
  const transport = {
    get: async (path: string) => (gets.push(path), { value: existing, latencyMs: 1 }),
  } as unknown as AutomationGraphTransport;
  const client = {
    api: () => ({
      post: async (body: unknown) => (posts.push(body), { id: "new-id", displayName: (body as { displayName: string }).displayName }),
    }),
  } as unknown as GroupGraphClientLike;
  return { posts, gets, d: { transport, groupDeps: { client } } };
}

describe("automation one-click provisioning", () => {
  test("creates the catalog-named security group when missing", async () => {
    const { posts, gets, d } = deps([]);
    const res = await provisionAutomationParam("unsupported-os-lifecycle", "targetGroupId", d);
    expect(res).toEqual({ id: "new-id", displayName: "Argus - Unsupported OS Devices", created: true });
    expect(gets[0]).toContain("displayName eq 'Argus - Unsupported OS Devices'");
    expect(posts[0]).toMatchObject({ securityEnabled: true, mailEnabled: false, displayName: "Argus - Unsupported OS Devices" });
  });

  test("reuses an existing assigned security group instead of duplicating", async () => {
    const { posts, d } = deps([{ id: "dyn", securityEnabled: true, groupTypes: ["DynamicMembership"] }, { id: "old-id", displayName: "Argus - Break-Glass Accounts", securityEnabled: true, groupTypes: [] }]);
    const res = await provisionAutomationParam("break-glass-ca-exclusion-guardrail", "breakGlassGroups", d);
    expect(res).toEqual({ id: "old-id", displayName: "Argus - Break-Glass Accounts", created: false });
    expect(posts).toEqual([]);
  });

  test("rejects params without a provision spec", async () => {
    const { d } = deps([]);
    await expect(provisionAutomationParam("inactive-user-disable", "inactivityDays", d)).rejects.toThrow(/Nothing to provision/);
  });
});
