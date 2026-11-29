import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-deploy-scopes-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "0".repeat(64);

const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");
const { automationPoliciesDao } = await import("../src/db/dao/automations");
const { listAutomations, getAutomation } = await import("../src/services/automations/registry");
const { automationApp } = await import("../src/services/graph/automation-client");
const { deployScopes } = await import("../src/services/graph/automation-provisioner");

beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const BASELINE = ["Application.Read.All", "Organization.Read.All"];
const catalogScopes = () =>
  [...new Set([...BASELINE, ...listAutomations().flatMap((d) => d.requiredPermissions)])].sort();

describe("automation app deploy scopes", () => {
  test("a fresh tenant (create, no choice sent) gets every scope the catalog needs", async () => {
    expect(automationPoliciesDao.active()).toHaveLength(0);
    const scopes = await deployScopes(automationApp, { mode: "create" });
    expect(scopes).toEqual(catalogScopes());
    expect(scopes.length).toBeGreaterThan(BASELINE.length + 10);
  });

  test("an explicit least-privilege choice on create is honoured", async () => {
    expect(await deployScopes(automationApp, { mode: "create", scopeMode: "active" })).toEqual(BASELINE);
  });

  test("an upgrade defaults to the active policies' scopes (it only ever adds to the app)", async () => {
    automationPoliciesDao.create({
      name: "stale devices",
      automationType: "stale-device-hygiene",
      mode: "audit",
      params: {},
      scheduleType: "manual",
      status: "active",
    });
    const scopes = await deployScopes(automationApp, { mode: "upgrade" });
    expect(scopes).toEqual([...new Set([...BASELINE, ...getAutomation("stale-device-hygiene")!.requiredPermissions])].sort());
  });
});
