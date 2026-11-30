import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-auto-smoke-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "0".repeat(64);

const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");
const { automationPoliciesDao, automationActionsDao, automationRunsDao } = await import("../src/db/dao/automations");
const { listAutomations, defaultParamsForAutomation, getAutomation } = await import("../src/services/automations/registry");
const { runAutomationPolicy, rollbackAutomationAction } = await import("../src/services/automations/engine");
const { checkPlannedActions } = await import("../src/services/automations/contract");
import type { AutomationGraphTransport } from "../src/services/automations/types";

beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const GROUP = "11111111-1111-1111-1111-111111111111";
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

/** Fake Graph: records every call; GET answers come from `fixture(path)`. */
function fakeGraph(fixture: (path: string) => unknown) {
  const calls: string[] = [];
  const writes: string[] = [];
  const transport: AutomationGraphTransport = {
    get: async <T,>(path: string) => {
      calls.push(`GET ${path}`);
      const v = fixture(path);
      return { value: (Array.isArray(v) ? v : []) as T[], latencyMs: 1 };
    },
    getOne: async <T,>(path: string) => {
      calls.push(`GET1 ${path}`);
      return { data: (fixture(path) ?? {}) as T, latencyMs: 1 };
    },
    post: async <T,>(path: string) => (writes.push(`POST ${path}`), { data: {} as T, latencyMs: 1 }),
    patch: async <T,>(path: string) => (writes.push(`PATCH ${path}`), { data: {} as T, latencyMs: 1 }),
    delete: async (path: string) => (writes.push(`DELETE ${path}`), { latencyMs: 1 }),
  };
  return { transport, calls, writes };
}

const BG = "22222222-2222-2222-2222-222222222222";
const CA1 = "33333333-3333-3333-3333-333333333333";
const ADMIN_OK = "44444444-4444-4444-4444-444444444444";
const GA = "62e90394-69f5-4237-9190-012177145e10";

const PARAM_OVERRIDES: Record<string, Record<string, unknown>> = {
  "break-glass-ca-exclusion-guardrail": { breakGlassUsers: [BG] },
  "ca-baseline-and-named-location-guardrail": { enforcedEnabledPolicyIds: [CA1] },
  "privileged-role-drift-guard": { approvedPrincipalIds: [ADMIN_OK] },
  "ownerless-m365-group-remediation": { fallbackOwnerUserId: ADMIN_OK },
  "joiner-mover-group-sync": { rules: [`department=Sales => ${GROUP}`] },
  "unsupported-os-lifecycle": { targetGroupId: GROUP },
};

const quietDeps = {
  canSendEmail: false,
  resolveRecipients: async () => ({ emails: [], groups: [], warnings: [] }) as never,
  dispatchWebhooks: async () => [],
};

describe("automation smoke: every catalog automation through the real engine", () => {
  for (const def of listAutomations()) {
    test(def.id, async () => {
      const policy = automationPoliciesDao.create({
        name: `smoke ${def.id}`,
        automationType: def.id,
        mode: "audit",
        params: { ...defaultParamsForAutomation(def), ...(PARAM_OVERRIDES[def.id] ?? {}) },
        scheduleType: "manual",
        maxActionsPerRun: 500,
      });
      const g = fakeGraph(FIXTURE);

      // 0. Every planned tenant change is either reversible or explicitly declared irreversible.
      const planned = await def.plan(fakeGraph(FIXTURE).transport, policy.params);
      expect(checkPlannedActions(planned.actions)).toEqual([]);

      // 1. Audit: detects drift, never writes.
      const audit = await runAutomationPolicy(policy, { ...quietDeps, transport: g.transport });
      expect(audit.errorMessage ?? null).toBeNull();
      expect(audit.status).toBe("drift_detected");
      expect(audit.plannedCount).toBeGreaterThan(0);
      expect(g.writes).toEqual([]);
      // The stored plan marks exactly the changes that have no rollback as irreversible.
      for (const a of automationActionsDao.forRun(audit.id)) {
        const p = planned.actions.find((x) => x.targetId === a.targetId && x.actionType === a.actionType && x.targetLabel === a.targetLabel)!;
        expect(a.irreversible).toBe(!p.reportOnly && !p.rollbackPayload);
      }

      // 2. Enforce: each planned item is applied or explicitly recorded as report-only.
      const enforce = await runAutomationPolicy(policy, { ...quietDeps, transport: g.transport, modeOverride: "enforce" });
      expect(enforce.errorMessage ?? null).toBeNull();
      expect(enforce.status).toBe("success");
      expect(enforce.failedCount).toBe(0);
      const enforced = automationActionsDao.forRun(enforce.id);
      expect(enforced).toHaveLength(enforce.plannedCount);
      expect(enforce.appliedCount).toBe(enforce.plannedCount - enforced.filter((a) =>
        a.actionType === "report_stale_entra_device" && a.status === "skipped",
      ).length);
      expect(g.writes.length).toBeGreaterThan(0);

      // 3. Rollback: every reversible change rolls back cleanly.
      const applied = enforced.filter((a) => a.status === "applied" && a.rollbackPayload);
      for (const a of applied) {
        const rb = await rollbackAutomationAction(a.id, { transport: g.transport });
        expect(rb.action.status).toBe("rolled_back");
      }
    });
  }
});

/** One deliberately unhealthy tenant: every automation should find something to fix. */
const old = { lastSignInDateTime: daysAgo(400), lastNonInteractiveSignInDateTime: daysAgo(400) };
const MEMBER = {
  id: "u-member", userPrincipalName: "m@contoso.com", mail: "m@contoso.com", displayName: "Member",
  accountEnabled: true, userType: "Member", department: "Sales", createdDateTime: daysAgo(900),
  employeeLeaveDateTime: daysAgo(3), signInActivity: old,
  assignedLicenses: [{ skuId: "sku-cop", disabledPlans: [] }], licenseAssignmentStates: [],
};
const DISABLED = { ...MEMBER, id: "u-disabled", userPrincipalName: "d@contoso.com", accountEnabled: false, assignedLicenses: [{ skuId: "sku-e5" }] };
const GUEST = {
  ...MEMBER, id: "u-guest", userPrincipalName: "g_ext#EXT#@contoso.com", userType: "Guest",
  externalUserState: "PendingAcceptance", externalUserStateChangeDateTime: daysAgo(300), assignedLicenses: [],
};

function FIXTURE(path: string): unknown {
  const p = path.split("?")[0];
  if (p === "/identity/conditionalAccess/policies")
    return [{ id: CA1, displayName: "Require MFA", state: "enabled", conditions: { users: { includeUsers: ["All"], excludeUsers: [] } } }];
  if (p.startsWith("/identity/conditionalAccess/policies/")) return { id: CA1, displayName: "Require MFA", state: "disabled" };
  if (p.endsWith("/mailFolders/inbox/messageRules"))
    return [{ id: "rule-1", displayName: "fwd", isEnabled: true, actions: { forwardTo: [{ emailAddress: { address: "x@evil.example" } }] } }];
  if (p === "/roleManagement/directory/roleAssignments")
    return [
      { id: "ra-ok", principalId: ADMIN_OK, roleDefinitionId: GA },
      { id: "ra-bad", principalId: "u-member", roleDefinitionId: GA, principal: { userPrincipalName: "m@contoso.com" } },
    ];
  if (p === "/identityProtection/riskyUsers")
    return [{ id: "u-member", userPrincipalName: "m@contoso.com", riskLevel: "high", riskState: "atRisk" }];
  if (p === "/identityProtection/riskyServicePrincipals")
    return [{ id: "sp-risky", appId: "app-risky", displayName: "Risky SP", riskLevel: "high", riskState: "atRisk" }];
  if (p === "/organization") return [{ id: "org-1", verifiedDomains: [{ name: "contoso.com", isDefault: true }] }];
  if (p === "/oauth2PermissionGrants")
    return [{ id: "grant-1", clientId: "sp-evil", consentType: "Principal", principalId: "u-member", resourceId: "sp-graph", scope: "Mail.ReadWrite Mail.Send Files.ReadWrite.All offline_access" }];
  if (p === "/subscribedSkus") return [{ skuId: "sku-e5", skuPartNumber: "SPE_E5" }, { skuId: "sku-cop", skuPartNumber: "Microsoft_365_Copilot" }];
  if (p === "/users") {
    if (path.includes("Guest")) return [GUEST];
    if (path.includes("accountEnabled eq false")) return [DISABLED];
    return [MEMBER];
  }
  if (p.endsWith("/memberOf/microsoft.graph.group")) return [{ id: "grp-a", displayName: "Grp A", groupTypes: [] }];
  if (p === "/applications")
    return [{ id: "app-obj", appId: "app-1", displayName: "Old App", passwordCredentials: [{ keyId: "key-1", displayName: "old", endDateTime: daysAgo(60) }], owners: [] }];
  if (p === "/groups") return [{ id: "grp-unified", displayName: "Team", mail: "team@contoso.com", owners: [] }];
  if (/^\/groups\/[^/]+\/members/.test(p)) return [];
  if (/^\/groups\/[^/]+$/.test(p)) return { id: GROUP, displayName: "SG Target", groupTypes: [] };
  if (p === "/deviceManagement/managedDevices")
    return [{ id: "md-1", deviceName: "W10-PC", operatingSystem: "Windows", osVersion: "10.0.19045.1", lastSyncDateTime: daysAgo(200), azureADDeviceId: "dev-1" }];
  if (p === "/devices")
    return [{ id: "obj-1", deviceId: "dev-1", displayName: "W10-PC", operatingSystem: "Windows", approximateLastSignInDateTime: daysAgo(400), physicalIds: [] }];
  return [];
}

describe("stale Entra device deletion safety", () => {
  function makePolicy(params: Record<string, unknown> = {}) {
    return automationPoliciesDao.create({
      name: "Stale device safety",
      automationType: "stale-device-hygiene",
      mode: "enforce",
      params,
      scheduleType: "manual",
      maxActionsPerRun: 1,
    });
  }

  test("existing Enforce policies retire Intune devices and only report Entra findings", async () => {
    const p = makePolicy({ deleteEntraAfterDays: 120, excludedDeviceNames: ["KIOSK"] });
    const g = fakeGraph((path) => {
      if (!path.startsWith("/devices?")) return FIXTURE(path);
      const stale = { approximateLastSignInDateTime: daysAgo(150) };
      return [
        { id: "stale-a", ...stale },
        { id: "stale-b", ...stale },
        { id: "autopilot", physicalIds: ["[ZTDID]:example"], ...stale },
        { id: "hybrid", onPremisesSyncEnabled: true, ...stale },
        { id: "excluded", displayName: "kiosk", ...stale },
        { id: "recent", approximateLastSignInDateTime: daysAgo(20) },
      ];
    });

    const audit = await runAutomationPolicy(p, { ...quietDeps, transport: g.transport, modeOverride: "audit" });
    expect(audit.status).toBe("drift_detected");
    expect(g.writes).toEqual([]);
    const findings = automationActionsDao.forRun(audit.id).filter((a) => a.targetType === "entraDevice");
    expect(findings.map((a) => a.targetId).sort()).toEqual(["stale-a", "stale-b"]);
    for (const row of findings) {
      expect(row).toMatchObject({ actionType: "report_stale_entra_device", status: "planned", afterState: null, rollbackPayload: null });
      expect(row.reason).toContain("Report only");
    }

    const enforce = await runAutomationPolicy(p, { ...quietDeps, transport: g.transport });
    expect(enforce).toMatchObject({ status: "success", plannedCount: 3, appliedCount: 1, failedCount: 0 });
    expect(enforce.summaryText).toContain("2 Entra report-only finding(s)");
    expect(g.writes).toEqual(["POST /deviceManagement/managedDevices/md-1/retire"]);
    const skipped = automationActionsDao.forRun(enforce.id).filter((a) => a.status === "skipped");
    expect(skipped.map((a) => a.targetId).sort()).toEqual(["stale-a", "stale-b"]);
    for (const row of skipped) expect(row).toMatchObject({ afterState: null, rollbackPayload: null });
  });

  test("Entra-only Enforce never writes; zero still skips Entra discovery", async () => {
    const p = makePolicy({ retireIntuneAfterDays: 0 });
    const g = fakeGraph(FIXTURE);
    const run = await runAutomationPolicy(p, { ...quietDeps, transport: g.transport });
    expect(run).toMatchObject({ plannedCount: 1, appliedCount: 0, failedCount: 0 });
    expect(automationActionsDao.forRun(run.id)[0]?.status).toBe("skipped");
    expect(g.writes).toEqual([]);

    const disabled = makePolicy({ retireIntuneAfterDays: 0, deleteEntraAfterDays: 0 });
    const empty = fakeGraph(FIXTURE);
    const disabledRun = await runAutomationPolicy(disabled, { ...quietDeps, transport: empty.transport });
    expect(disabledRun.plannedCount).toBe(0);
    expect(empty.calls).toEqual([]);
    expect(empty.writes).toEqual([]);
  });

  test("direct apply rejects old Entra delete actions even with an Intune stage", async () => {
    const def = getAutomation("stale-device-hygiene")!;
    const g = fakeGraph(FIXTURE);
    await expect(def.apply(g.transport, {
      targetType: "entraDevice",
      targetId: "obj-1",
      targetLabel: "Old PC",
      actionType: "delete_stale_entra_device",
      reason: "Legacy plan",
      beforeState: {},
      meta: { stage: "intune" },
    }, {})).rejects.toThrow("Only Intune retire actions can be enforced");
    expect(g.writes).toEqual([]);
  });

  test("historical rollback payload is not replayed and its audit record stays intact", async () => {
    const p = makePolicy();
    const timestamp = new Date().toISOString();
    const run = automationRunsDao.create({
      policyId: p.id, mode: "enforce", trigger: "manual", status: "success", startedAt: timestamp,
    });
    const id = crypto.randomUUID();
    const rollbackPayload = { method: "POST" as const, path: "/directory/deletedItems/obj-1/restore", description: "Old unverified restore" };
    automationRunsDao.finalize(run.id, { endedAt: timestamp }, [], [{
      id, runId: run.id, policyId: p.id, targetType: "entraDevice", targetId: "obj-1", targetLabel: "Old PC",
      actionType: "delete_stale_entra_device", status: "applied", reason: "Legacy run",
      beforeState: {}, afterState: { deletedToRecycleBin: true }, rollbackPayload, createdAt: timestamp,
    }]);
    const g = fakeGraph(FIXTURE);
    await expect(rollbackAutomationAction(id, { transport: g.transport })).rejects.toThrow("did not verify recovery");
    expect(g.writes).toEqual([]);
    expect(automationActionsDao.findById(id)).toMatchObject({ status: "applied", rollbackPayload });
  });
});

describe("queued Enforce interruptions", () => {
  async function workerFor(transport: AutomationGraphTransport) {
    const { createWorker, liveHandlers } = await import("../src/services/worker");
    return createWorker({
      ...liveHandlers,
      automation: async (item, _onResult, enforceLease) => {
        const policy = automationPoliciesDao.findById(item.targetId)!;
        return (await runAutomationPolicy(policy, { ...quietDeps, transport, enforceLease })).id;
      },
    });
  }

  for (const lateConfirmation of [false, true]) {
    test(lateConfirmation ? "late Graph confirmation is journaled but does not resume the run" : "expired lease retains rollback and unconfirmed intent, without a replay", async () => {
      const { runQueueDao } = await import("../src/db/dao/run-queue");
      const { tick, LEASE_MS } = await import("../src/services/worker");
      const { enqueueAutomationRun } = await import("../src/services/run-queue");
      const p = automationPoliciesDao.create({
        name: "Interruption test", automationType: "inactive-user-disable", mode: "enforce",
        params: {}, scheduleType: "manual", maxActionsPerRun: 3,
      });
      const g = fakeGraph(() => ["first", "second", "third"].map((id) => ({ ...MEMBER, id })));
      let secondStarted!: () => void;
      let finishSecond!: () => void;
      const inFlight = new Promise<void>((resolve) => { secondStarted = resolve; });
      const finish = new Promise<void>((resolve) => { finishSecond = resolve; });
      const transport: AutomationGraphTransport = {
        ...g.transport,
        patch: async <T,>(path: string) => {
          const response = await g.transport.patch<T>(path, {});
          if (path.endsWith("/second")) {
            secondStarted();
            await finish;
            if (!lateConfirmation) throw new Error("Graph response lost");
          }
          return response;
        },
      };
      const w = await workerFor(transport);
      const queued = enqueueAutomationRun(p.id, { trigger: "manual" })!;
      await tick(w);
      const done = Promise.all([...w.active.values()]);
      await Promise.race([inFlight, done.then(() => { throw new Error("Worker exited before second write"); })]);
      try {
        const active = runQueueDao.findById(queued.id)!;
        expect(active).toMatchObject({ status: "running", attempts: 1, maxAttempts: 1 });
        const runId = active.resultId!;
        const readActions = () => Object.fromEntries(automationActionsDao.forRun(runId).map((action) => [action.targetId, action]));

        expect(readActions()).toMatchObject({
          first: { status: "applied", afterState: { accountEnabled: false }, rollbackPayload: { method: "PATCH" } },
          second: { status: "unconfirmed", beforeState: { accountEnabled: true }, afterState: null },
        });
        await expect(rollbackAutomationAction(readActions().first.id, { transport }))
          .rejects.toThrow("Wait for the automation run");
        // A new scheduler must not close the history row while its worker owns it.
        expect(automationRunsDao.reconcileInterrupted(new Date(Date.now() + 1_000).toISOString())
          .some((run) => run.id === runId)).toBe(false);
        expect(automationRunsDao.findById(runId)?.endedAt).toBeNull();

        const afterLease = new Date(Date.now() + LEASE_MS + 1);
        expect(runQueueDao.renew([[queued.id, 1]], active.leaseOwner!, LEASE_MS, afterLease)).toBe(0);
        const recovered = runQueueDao.recoverExpired(afterLease);
        expect(recovered.requeued).toEqual([]);
        expect(recovered.failed[0]).toMatchObject({ id: queued.id, resultId: runId, status: "failed" });
        expect(automationPoliciesDao.findById(p.id)?.status).toBe("disabled");
        expect(automationRunsDao.findById(runId)).toMatchObject({ status: "interrupted", appliedCount: 1, plannedCount: 3 });

        finishSecond();
        await done;
        expect(automationRunsDao.findById(runId)).toMatchObject({
          status: "interrupted", appliedCount: lateConfirmation ? 2 : 1,
        });
        expect(readActions().second.status).toBe(lateConfirmation ? "applied" : "unconfirmed");
        expect(await tick(w)).toEqual([]);
        expect(g.writes).toEqual(["PATCH /users/first", "PATCH /users/second"]);

        const denied = enqueueAutomationRun(p.id, { trigger: "manual", modeOverride: "enforce" })!;
        const { createWorker } = await import("../src/services/worker");
        const freshWorker = createWorker();
        await tick(freshWorker);
        await Promise.all([...freshWorker.active.values()]);
        expect(runQueueDao.findById(denied.id)).toMatchObject({ status: "failed", errorCode: "ConflictError" });
      } finally {
        finishSecond();
        await done;
      }
    });
  }

  test("Entra-only hygiene remains report-only through the queue and does not arm Enforce", async () => {
    const { runQueueDao } = await import("../src/db/dao/run-queue");
    const { tick } = await import("../src/services/worker");
    const { enqueueAutomationRun } = await import("../src/services/run-queue");
    const p = automationPoliciesDao.create({
      name: "Entra reporting only", automationType: "stale-device-hygiene", mode: "enforce",
      params: { retireIntuneAfterDays: 0 }, scheduleType: "manual", maxActionsPerRun: 1,
    });
    const g = fakeGraph(FIXTURE);
    const worker = await workerFor(g.transport);
    const queued = enqueueAutomationRun(p.id, { trigger: "manual" })!;
    await tick(worker);
    await Promise.all([...worker.active.values()]);
    const done = runQueueDao.findById(queued.id)!;
    expect(done).toMatchObject({ status: "done", attempts: 1, maxAttempts: 3 });
    expect(automationActionsDao.forRun(done.resultId!)).toMatchObject([
      { actionType: "report_stale_entra_device", status: "skipped", rollbackPayload: null },
    ]);
    expect(g.writes).toEqual([]);
  });
});
