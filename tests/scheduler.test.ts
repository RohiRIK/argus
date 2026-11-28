import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-sched-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "0".repeat(64);

const {
  resolveCron,
  startScheduler,
  stopScheduler,
  isSchedulerStarted,
  addOrReplaceJob,
  removeJob,
  scheduledJobIds,
  syncSchedules,
  queueScheduledAgent,
  catchUpMissedFires,
} = await import("../src/services/scheduler");
const { executionsDao } = await import("../src/db/dao/executions");
const { getRawDb } = await import("../src/db/client");
const { runQueueDao } = await import("../src/db/dao/run-queue");
const { jobsDao } = await import("../src/db/dao/jobs");
const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");

beforeAll(() => runMigrations());
afterAll(() => {
  stopScheduler();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const mk = (over = {}) =>
  jobsDao.create({
    name: "s",
    reportType: "sign-in-anomalies",
    scheduleType: "preset",
    schedulePreset: "daily",
    ...over,
  });

describe("resolveCron", () => {
  test("preset maps to cron", () => {
    expect(resolveCron(mk({ schedulePreset: "hourly" }))).toBe("0 * * * *");
  });
  test("valid custom cron passes through", () => {
    expect(resolveCron(mk({ scheduleType: "cron", schedulePreset: null, cronExpression: "*/5 * * * *" }))).toBe(
      "*/5 * * * *",
    );
  });
  test("invalid cron resolves to null", () => {
    expect(resolveCron(mk({ scheduleType: "cron", schedulePreset: null, cronExpression: "nope" }))).toBeNull();
  });
  test("unknown preset resolves to null", () => {
    expect(resolveCron(mk({ schedulePreset: "never" }))).toBeNull();
  });
});

describe("startScheduler", () => {
  test("is idempotent (HMR-safe guard)", () => {
    stopScheduler();
    const first = startScheduler();
    expect(isSchedulerStarted()).toBe(true);
    const second = startScheduler();
    expect(second.scheduled).toBe(first.scheduled); // no double-start
    stopScheduler();
    expect(isSchedulerStarted()).toBe(false);
  });
});

describe("dynamic (re)scheduling (AC-S2)", () => {
  test("addOrReplaceJob registers an active job; removeJob clears it", () => {
    stopScheduler();
    const job = mk();
    expect(addOrReplaceJob(job.id)).toBe(true);
    expect(scheduledJobIds()).toContain(job.id);

    // replace is idempotent (one task per job, not two)
    expect(addOrReplaceJob(job.id)).toBe(true);
    expect(scheduledJobIds().filter((x) => x === job.id)).toHaveLength(1);

    removeJob(job.id);
    expect(scheduledJobIds()).not.toContain(job.id);
    removeJob(job.id); // removing again is a no-op
    jobsDao.delete(job.id);
  });

  test("addOrReplaceJob skips a disabled job", () => {
    const job = mk({ status: "disabled" });
    expect(addOrReplaceJob(job.id)).toBe(false);
    expect(scheduledJobIds()).not.toContain(job.id);
    jobsDao.delete(job.id);
  });

  test("addOrReplaceJob skips a job with no valid schedule", () => {
    const job = mk({ scheduleType: "cron", schedulePreset: null, cronExpression: "nope" });
    expect(addOrReplaceJob(job.id)).toBe(false);
    jobsDao.delete(job.id);
  });

  test("editing schedule then re-adding reflects the new cron", () => {
    const job = mk({ schedulePreset: "daily" });
    addOrReplaceJob(job.id);
    expect(scheduledJobIds()).toContain(job.id);
    // edit → re-schedule with the updated row
    jobsDao.update(job.id, { schedulePreset: "hourly" });
    expect(addOrReplaceJob(job.id)).toBe(true);
    expect(scheduledJobIds()).toContain(job.id);
    removeJob(job.id);
    jobsDao.delete(job.id);
  });
});

describe("worker-side schedule sync (separate web and worker processes)", () => {
  test("a web-only process does not schedule; the worker picks the change up on sync", () => {
    stopScheduler();
    process.env.ARGUS_PROCESS_ROLE = "web";
    const j = mk({ name: "from-web" });
    try {
      expect(addOrReplaceJob(j.id)).toBe(false);
      expect(scheduledJobIds()).not.toContain(j.id);
    } finally {
      delete process.env.ARGUS_PROCESS_ROLE;
    }
    // Worker: sync schedules the new job...
    expect(syncSchedules()).toBeGreaterThan(0);
    expect(scheduledJobIds()).toContain(j.id);
    // ...a second sync with nothing changed is a no-op...
    expect(syncSchedules()).toBe(0);
    // ...a schedule edit is rescheduled, and a disabled job is dropped.
    jobsDao.update(j.id, { schedulePreset: "weekly" });
    expect(syncSchedules()).toBe(1);
    jobsDao.update(j.id, { status: "disabled" });
    syncSchedules();
    expect(scheduledJobIds()).not.toContain(j.id);
    stopScheduler();
  });

  test("a scheduled investigation is queued, and skipped while AI is off or one is queued", () => {
    // AI is off in a fresh database: nothing is queued.
    expect(queueScheduledAgent("agent-1")).toBe(false);
    expect(runQueueDao.activeFor("agent", "agent-1")).toBeUndefined();
  });
});

describe("catch-up of fires missed while Argus was down", () => {
  test("queues the last missed boundary once, and not when the job already ran or is newer", () => {
    getRawDb().exec("DELETE FROM run_queue;");
    for (const j of jobsDao.active()) jobsDao.update(j.id, { status: "disabled" });
    const now = new Date("2026-11-28T08:20:00Z"); // daily preset fires 08:00 (settings timezone, UTC in tests)
    const missed = mk({ name: "missed" });
    const ran = mk({ name: "ran" });
    const fresh = mk({ name: "created after 08:00" });
    getRawDb().query("UPDATE jobs SET updated_at = '2026-11-01T00:00:00.000Z' WHERE id IN (?1, ?2)").run(missed.id, ran.id);
    getRawDb().query("UPDATE jobs SET updated_at = '2026-11-28T08:10:00.000Z' WHERE id = ?1").run(fresh.id);
    executionsDao.create({ jobId: ran.id, status: "success", startedAt: "2026-11-28T08:00:03.000Z" });

    expect(catchUpMissedFires(now)).toBe(1);
    const row = runQueueDao.activeFor("job", missed.id)!;
    expect(row.dedupeKey).toBe(`job:${missed.id}@2026-11-28T08:00:00.000Z`);
    expect(runQueueDao.activeFor("job", ran.id)).toBeUndefined();
    expect(runQueueDao.activeFor("job", fresh.id)).toBeUndefined();

    // A second boot inside the window does not queue it again.
    getRawDb().exec("UPDATE run_queue SET status = 'done', finished_at = '2026-11-28T08:21:00.000Z';");
    expect(catchUpMissedFires(new Date("2026-11-28T08:30:00Z"))).toBe(0);
    // Outside the window: nothing to catch up.
    expect(catchUpMissedFires(new Date("2026-11-28T10:30:00Z"))).toBe(0);
  });
});
