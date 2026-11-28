import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-auto-notify-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "5".repeat(64);

const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");
const { automationPoliciesDao } = await import("../src/db/dao/automations");
const { maintenanceWindowsDao } = await import("../src/db/dao/maintenance-windows");
const { settingsDao } = await import("../src/db/dao/settings");
const { listAutomations, defaultParamsForAutomation } = await import("../src/services/automations/registry");
const { runAutomationPolicy } = await import("../src/services/automations/engine");
import type { AutomationGraphTransport } from "../src/services/automations/types";

beforeAll(() => {
  runMigrations();
  settingsDao.update({ fromAddress: "argus@contoso.com" });
});
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const transport: AutomationGraphTransport = {
  get: async <T,>() => ({ value: [] as T[], latencyMs: 1 }),
  getOne: async <T,>() => ({ data: {} as T, latencyMs: 1 }),
  post: async <T,>() => ({ data: {} as T, latencyMs: 1 }),
  patch: async <T,>() => ({ data: {} as T, latencyMs: 1 }),
  delete: async () => ({ latencyMs: 1 }),
};

async function runOnce() {
  const def = listAutomations().find((a) => a.id === "ownerless-m365-group-remediation") ?? listAutomations()[0];
  const policy = automationPoliciesDao.create({
    name: `notify ${crypto.randomUUID()}`,
    automationType: def.id,
    mode: "audit",
    params: { ...defaultParamsForAutomation(def), fallbackOwnerUserId: "44444444-4444-4444-4444-444444444444" },
    scheduleType: "manual",
    maxActionsPerRun: 50,
    recipients: ["sec@contoso.com"],
    notifyOn: "always",
  });
  const sent: string[][] = [];
  await runAutomationPolicy(policy, {
    transport,
    canSendEmail: true,
    resolveRecipients: async (o) => ({ emails: o.directRecipients, groups: [], warnings: [] }) as never,
    dispatchWebhooks: async () => [],
    email: { send: async (m) => void sent.push(m.to as string[]) },
  });
  return sent;
}

describe("automation notification email", () => {
  test("is sent when no maintenance window is active", async () => {
    expect(await runOnce()).toEqual([["sec@contoso.com"]]);
  });

  test("is muted during an active maintenance window", async () => {
    maintenanceWindowsDao.create({
      name: "Freeze",
      kind: "oneoff",
      startsAt: new Date(Date.now() - 3_600_000).toISOString(),
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      enabled: true,
    });
    expect(await runOnce()).toEqual([]);
  });
});
