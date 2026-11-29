import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-retention-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "a".repeat(64);

const { getDb, getRawDb, closeDb } = await import("../src/db/client");
const { runMigrations } = await import("../src/db/migrate");
const schema = await import("../src/db/schema");
const { jobsDao } = await import("../src/db/dao/jobs");
const { pruneHistory, AUDIT_MIN_DAYS } = await import("../src/services/retention");

const NOW = new Date("2026-06-01T00:00:00.000Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const exists = (table: string, id: string) =>
  Boolean(getRawDb().query(`SELECT 1 FROM ${table} WHERE id = ?1`).get(id));

beforeAll(() => {
  runMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("pruneHistory", () => {
  test("deletes old finished executions with their logs, keeps the newest per job and unfinished runs", () => {
    const db = getDb();
    const job = jobsDao.create({ name: "r", reportType: "sign-in-anomalies", scheduleType: "preset", schedulePreset: "daily", recipients: [] });
    const exec = (id: string, startedDaysAgo: number, finished = true) =>
      db
        .insert(schema.executions)
        .values({
          id,
          jobId: job.id,
          status: "success",
          startedAt: daysAgo(startedDaysAgo),
          endedAt: finished ? daysAgo(startedDaysAgo) : null,
        })
        .run();
    exec("old-1", 200);
    exec("old-2", 150);
    exec("old-running", 120, false);
    exec("recent", 10);
    db.insert(schema.logs).values({ id: "log-old", executionId: "old-1", level: "info", message: "x" }).run();

    // Second job whose only execution is old: kept as the newest of that job.
    const lone = jobsDao.create({ name: "lone", reportType: "sign-in-anomalies", scheduleType: "preset", schedulePreset: "daily", recipients: [] });
    db.insert(schema.executions)
      .values({ id: "lone-old", jobId: lone.id, status: "success", startedAt: daysAgo(300), endedAt: daysAgo(300) })
      .run();

    const r = pruneHistory(90, NOW);
    expect(r.deleted.executions).toBe(2);
    expect(exists("executions", "old-1")).toBe(false);
    expect(exists("executions", "old-2")).toBe(false);
    expect(exists("logs", "log-old")).toBe(false);
    expect(exists("executions", "old-running")).toBe(true);
    expect(exists("executions", "recent")).toBe(true);
    expect(exists("executions", "lone-old")).toBe(true);
  });

  test("keeps automation runs with rollback or unconfirmed actions", () => {
    const db = getDb();
    db.insert(schema.automationPolicies)
      .values({ id: "pol", name: "p", automationType: "x", createdAt: daysAgo(400), updatedAt: daysAgo(400) })
      .run();
    const run = (id: string) =>
      db
        .insert(schema.automationRuns)
        .values({ id, policyId: "pol", mode: "enforce", status: "success", startedAt: daysAgo(200), endedAt: daysAgo(200) })
        .run();
    const action = (id: string, runId: string, status: "applied" | "planned" | "unconfirmed", rollback: boolean) =>
      db
        .insert(schema.automationActions)
        .values({
          id,
          runId,
          policyId: "pol",
          targetType: "user",
          targetId: "u",
          targetLabel: "u",
          actionType: "disable",
          status,
          reason: "r",
          rollbackPayload: rollback ? ({ kind: "patch" } as never) : null,
        })
        .run();
    run("auto-reversible");
    action("act-rev", "auto-reversible", "applied", true);
    run("auto-audit");
    action("act-plan", "auto-audit", "planned", false);
    run("auto-unconfirmed");
    action("act-unconfirmed", "auto-unconfirmed", "unconfirmed", false);

    pruneHistory(90, NOW);
    expect(exists("automation_runs", "auto-reversible")).toBe(true);
    expect(exists("automation_actions", "act-rev")).toBe(true);
    expect(exists("automation_runs", "auto-unconfirmed")).toBe(true);
    expect(exists("automation_actions", "act-unconfirmed")).toBe(true);
    expect(exists("automation_runs", "auto-audit")).toBe(false);
    expect(exists("automation_actions", "act-plan")).toBe(false);
  });

  test("keeps AI investigation runs with a pending proposal", () => {
    const db = getDb();
    db.insert(schema.agents).values({ id: "ag", name: "a", instructions: "i" }).run();
    const run = (id: string) =>
      db
        .insert(schema.agentRuns)
        .values({ id, agentId: "ag", status: "success", startedAt: daysAgo(200), endedAt: daysAgo(200) })
        .run();
    run("ar-pending");
    run("ar-done");
    db.insert(schema.agentProposals)
      .values({ id: "pr1", runId: "ar-pending", agentId: "ag", automationType: "x", reason: "r", status: "pending" })
      .run();
    db.insert(schema.agentProposals)
      .values({ id: "pr2", runId: "ar-done", agentId: "ag", automationType: "x", reason: "r", status: "rejected" })
      .run();

    pruneHistory(90, NOW);
    expect(exists("agent_runs", "ar-pending")).toBe(true);
    expect(exists("agent_runs", "ar-done")).toBe(false);
    expect(exists("agent_proposals", "pr2")).toBe(false);
  });

  test("keeps the audit log for at least a year even with a short window", () => {
    const db = getDb();
    const entry = (id: string, d: number) =>
      db.insert(schema.audit).values({ id, action: "t", outcome: "success", detail: {}, createdAt: daysAgo(d) }).run();
    entry("audit-old", AUDIT_MIN_DAYS + 10);
    entry("audit-mid", 100);

    const r = pruneHistory(30, NOW);
    expect(r.auditCutoff).toBe(daysAgo(AUDIT_MIN_DAYS));
    expect(exists("audit", "audit-old")).toBe(false);
    expect(exists("audit", "audit-mid")).toBe(true);
  });
});
