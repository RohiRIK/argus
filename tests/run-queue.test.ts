import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-runqueue-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "0".repeat(64);
process.env.ARGUS_MAX_CONCURRENT_RUNS = "2";
process.env.ARGUS_MAX_CONCURRENT_AGENTS = "1";

const { runQueueDao, workerHeartbeatsDao } = await import("../src/db/dao/run-queue");
const { jobsDao } = await import("../src/db/dao/jobs");
const { executionsDao } = await import("../src/db/dao/executions");
const rq = await import("../src/services/run-queue");
const { createWorker, tick } = await import("../src/services/worker");
const { NotFoundError, UnavailableError, ValidationError } = await import("../src/lib/errors");
const { runMigrations } = await import("../src/db/migrate");
const { closeDb, getRawDb } = await import("../src/db/client");
import type { RunQueueItem } from "../src/db/schema";
import type { RunHandlers } from "../src/services/worker";

beforeAll(() => runMigrations());
beforeEach(() => {
  getRawDb().exec("DELETE FROM run_queue; DELETE FROM worker_heartbeats;");
});
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const caps = { runs: 2, agents: 1 };
const LEASE = 30_000;

/** Handlers whose runs stay open until released, so tests control timing. */
function controlledHandlers() {
  const pending = new Map<string, () => void>();
  const started: string[] = [];
  const hold: RunHandlers["job"] = (item) =>
    new Promise((resolve) => {
      started.push(`${item.kind}:${item.targetId}`);
      pending.set(item.targetId, () => resolve(`result-${item.targetId}`));
    });
  const handlers: RunHandlers = { job: hold, automation: hold, agent: hold };
  const release = (targetId: string) => pending.get(targetId)?.();
  return { handlers, started, release };
}

async function settle(worker: ReturnType<typeof createWorker>): Promise<void> {
  await Promise.allSettled([...worker.active.values()]);
}

describe("run_queue table", () => {
  test("one queued or running row per target (cross-process per-job lock)", () => {
    const first = runQueueDao.enqueue({ kind: "job", targetId: "j1" });
    expect(first?.status).toBe("queued");
    expect(runQueueDao.enqueue({ kind: "job", targetId: "j1" })).toBeNull();
    // A different kind with the same id is a different target.
    expect(runQueueDao.enqueue({ kind: "agent", targetId: "j1" })).not.toBeNull();

    const claimed = runQueueDao.claim({ owner: "w1", leaseMs: LEASE, caps })!;
    expect(claimed.id).toBe(first!.id);
    expect(runQueueDao.enqueue({ kind: "job", targetId: "j1" })).toBeNull(); // still running
    runQueueDao.complete(claimed.id, { owner: "w1", attempt: claimed.attempts });
    expect(runQueueDao.enqueue({ kind: "job", targetId: "j1" })).not.toBeNull(); // free again
  });

  test("claims respect the report cap and the separate investigation cap", () => {
    for (const id of ["a", "b", "c"]) runQueueDao.enqueue({ kind: "job", targetId: id });
    runQueueDao.enqueue({ kind: "agent", targetId: "ag1" });
    runQueueDao.enqueue({ kind: "agent", targetId: "ag2" });

    const claimed: RunQueueItem[] = [];
    for (;;) {
      const item = runQueueDao.claim({ owner: "w1", leaseMs: LEASE, caps });
      if (!item) break;
      claimed.push(item);
    }
    const kinds = claimed.map((c) => c.kind).sort();
    // 2 reports (cap 2) + 1 investigation (cap 1); a long investigation never takes a report slot.
    expect(kinds).toEqual(["agent", "job", "job"]);
    expect(runQueueDao.stats().queued).toBe(2);
  });

  test("an automation shares the report cap", () => {
    runQueueDao.enqueue({ kind: "job", targetId: "a" });
    runQueueDao.enqueue({ kind: "automation", targetId: "p" });
    runQueueDao.enqueue({ kind: "job", targetId: "b" });
    expect(runQueueDao.claim({ owner: "w", leaseMs: LEASE, caps })).not.toBeNull();
    expect(runQueueDao.claim({ owner: "w", leaseMs: LEASE, caps })).not.toBeNull();
    expect(runQueueDao.claim({ owner: "w", leaseMs: LEASE, caps })).toBeNull();
  });

  test("an expired lease is queued again, then failed once attempts run out", () => {
    const item = runQueueDao.enqueue({ kind: "job", targetId: "lost", maxAttempts: 2 })!;
    const t0 = new Date();
    runQueueDao.claim({ owner: "dead-worker", leaseMs: LEASE, caps, now: t0 });

    // Lease still valid: nothing to recover.
    expect(runQueueDao.recoverExpired(new Date(t0.getTime() + LEASE - 1)).requeued).toHaveLength(0);

    const t1 = new Date(t0.getTime() + LEASE + 1);
    const r1 = runQueueDao.recoverExpired(t1);
    expect(r1.requeued.map((r) => r.id)).toEqual([item.id]);
    expect(runQueueDao.findById(item.id)?.status).toBe("queued");

    const again = runQueueDao.claim({ owner: "w2", leaseMs: LEASE, caps, now: t1 })!;
    expect(again.attempts).toBe(2);
    const r2 = runQueueDao.recoverExpired(new Date(t1.getTime() + LEASE + 1));
    expect(r2.failed.map((r) => r.id)).toEqual([item.id]);
    expect(runQueueDao.findById(item.id)?.status).toBe("failed");
  });

  test("a renewed lease is not recovered", () => {
    runQueueDao.enqueue({ kind: "job", targetId: "alive" });
    const t0 = new Date();
    const item = runQueueDao.claim({ owner: "w1", leaseMs: LEASE, caps, now: t0 })!;
    const t1 = new Date(t0.getTime() + LEASE - 1000);
    expect(runQueueDao.renew([[item.id, 1]], "w1", LEASE, t1)).toBe(1);
    expect(runQueueDao.renew([[item.id, 1]], "someone-else", LEASE, t1)).toBe(0);
    expect(runQueueDao.recoverExpired(new Date(t0.getTime() + LEASE + 1)).requeued).toHaveLength(0);
  });

  test("a retry waits for its backoff", () => {
    runQueueDao.enqueue({ kind: "job", targetId: "flaky" });
    const t0 = new Date();
    const item = runQueueDao.claim({ owner: "w1", leaseMs: LEASE, caps, now: t0 })!;
    runQueueDao.fail(item.id, { owner: "w1", attempt: 1 }, { error: "boom", retryable: true, backoffMs: 30_000, now: t0 });
    expect(runQueueDao.claim({ owner: "w1", leaseMs: LEASE, caps, now: new Date(t0.getTime() + 1000) })).toBeNull();
    expect(runQueueDao.claim({ owner: "w1", leaseMs: LEASE, caps, now: new Date(t0.getTime() + 30_001) })).not.toBeNull();
  });
});

describe("ideas taken from honker (priority, dedupe, fencing, wakeup)", () => {
  test("Run now is claimed ahead of a scheduled backlog", () => {
    for (const id of ["s1", "s2", "s3"]) rq.enqueueJobRun(id, { trigger: "scheduled" });
    rq.enqueueJobRun("manual", { trigger: "manual" });
    expect(runQueueDao.claim({ owner: "w", leaseMs: LEASE, caps })?.targetId).toBe("manual");
    expect(runQueueDao.claim({ owner: "w", leaseMs: LEASE, caps })?.targetId).toBe("s1");
  });

  test("one cron boundary is queued once, even after it finished", () => {
    const at = new Date("2026-11-28T08:00:12Z");
    expect(rq.enqueueScheduled("job", "daily", at)).toBe("queued");
    expect(rq.enqueueScheduled("job", "daily", new Date("2026-11-28T08:00:40Z"))).toBe("active");
    const item = runQueueDao.claim({ owner: "w", leaseMs: LEASE, caps })!;
    runQueueDao.complete(item.id, { owner: "w", attempt: item.attempts });
    // Same minute again (a second scheduler, or a catch-up): refused as a duplicate.
    expect(rq.enqueueScheduled("job", "daily", at)).toBe("duplicate");
    // The next boundary is a new run.
    expect(rq.enqueueScheduled("job", "daily", new Date("2026-11-29T08:00:00Z"))).toBe("queued");
    expect(rq.scheduledFireKey("job", "daily", at)).toBe("job:daily@2026-11-28T08:00:00.000Z");
  });

  test("a write from an attempt that lost its lease is fenced off", () => {
    runQueueDao.enqueue({ kind: "job", targetId: "slow" });
    const t0 = new Date();
    const first = runQueueDao.claim({ owner: "w1", leaseMs: LEASE, caps, now: t0 })!;
    // Lease lapses (event loop blocked), the row is re-queued and the same worker claims it again.
    const t1 = new Date(t0.getTime() + LEASE + 1);
    runQueueDao.recoverExpired(t1);
    const second = runQueueDao.claim({ owner: "w1", leaseMs: LEASE, caps, now: t1 })!;
    expect(second.attempts).toBe(2);
    // The stale attempt finishing must not close the live one.
    expect(runQueueDao.complete(first.id, { owner: "w1", attempt: first.attempts })).toBe(false);
    runQueueDao.setResult(first.id, "stale-result", { owner: "w1", attempt: 1 });
    expect(runQueueDao.findById(first.id)).toMatchObject({ status: "running", resultId: null });
    expect(runQueueDao.complete(second.id, { owner: "w1", attempt: 2 })).toBe(true);
  });

  test("data_version sees commits from another connection only", async () => {
    const watch = rq.dataVersionWatcher();
    runQueueDao.enqueue({ kind: "job", targetId: "own-write" });
    expect(watch.changed()).toBe(false); // our own connection
    const { Database } = await import("bun:sqlite");
    const other = new Database(process.env.ARGUS_DB_PATH!);
    other.exec("PRAGMA busy_timeout = 5000;");
    other.query("UPDATE run_queue SET priority = 1 WHERE target_id = 'own-write'").run();
    other.close();
    expect(watch.changed()).toBe(true);
    expect(watch.changed()).toBe(false);
  });
});

describe("worker", () => {
  test("runs queued rows, records the result id and frees the target", async () => {
    const w = createWorker({
      job: async () => "exec-1",
      automation: async () => "auto-1",
      agent: async (_item, onResult) => {
        onResult("agent-run-1");
        return "agent-run-1";
      },
    });
    const j = rq.enqueueJobRun("job-x", { trigger: "manual", deliver: false })!;
    const a = rq.enqueueAgentRun("agent-x", { trigger: "manual", actor: "alice" })!;
    await tick(w);
    await settle(w);
    expect(runQueueDao.findById(j.id)).toMatchObject({ status: "done", resultId: "exec-1", attempts: 1 });
    expect(runQueueDao.findById(a.id)).toMatchObject({ status: "done", resultId: "agent-run-1" });
    expect(runQueueDao.findById(j.id)?.payload).toEqual({ trigger: "manual", deliver: false });
    expect(rq.enqueueJobRun("job-x", { trigger: "manual" })).not.toBeNull();
  });

  test("keeps at most the cap running and starts the next one when a slot frees", async () => {
    const c = controlledHandlers();
    const w = createWorker(c.handlers);
    for (const id of ["1", "2", "3"]) rq.enqueueJobRun(id, { trigger: "scheduled" });
    await tick(w);
    expect(c.started).toEqual(["job:1", "job:2"]);
    const first = [...w.active.values()][0];
    c.release("1");
    await first;
    await tick(w);
    expect(c.started).toEqual(["job:1", "job:2", "job:3"]);
    c.release("2");
    c.release("3");
    await settle(w);
    expect(runQueueDao.stats()).toMatchObject({ queued: 0, running: 0 });
  });

  test("a running investigation does not hold back reports", async () => {
    const c = controlledHandlers();
    const w = createWorker(c.handlers);
    rq.enqueueAgentRun("slow-agent", { trigger: "schedule", actor: null });
    rq.enqueueAgentRun("second-agent", { trigger: "schedule", actor: null });
    rq.enqueueJobRun("report", { trigger: "scheduled" });
    await tick(w);
    expect(c.started.sort()).toEqual(["agent:slow-agent", "job:report"]);
    for (const id of ["slow-agent", "report"]) c.release(id);
    await settle(w);
    await tick(w);
    expect(c.started).toContain("agent:second-agent");
    c.release("second-agent");
    await settle(w);
  });

  test("two workers never take the same row", async () => {
    const c = controlledHandlers();
    const w1 = createWorker(c.handlers);
    const w2 = createWorker(c.handlers);
    for (const id of ["1", "2", "3", "4"]) rq.enqueueJobRun(id, { trigger: "scheduled" });
    await Promise.all([tick(w1), tick(w2)]);
    // The cap (2) is counted in the database, so it holds across both workers.
    expect(c.started).toHaveLength(2);
    expect(new Set(c.started).size).toBe(2);
    for (const id of ["1", "2", "3", "4"]) c.release(id);
    await Promise.all([settle(w1), settle(w2)]);
  });

  test("a permanent failure is final; an unexpected one is retried", async () => {
    const w = createWorker({
      job: async (item) => {
        if (item.targetId === "gone") throw new NotFoundError("Job gone no longer exists");
        throw new Error("socket hang up");
      },
      automation: async () => undefined,
      agent: async () => undefined,
    });
    const gone = rq.enqueueJobRun("gone", { trigger: "scheduled" })!;
    const flaky = rq.enqueueJobRun("flaky", { trigger: "scheduled" })!;
    await tick(w);
    await settle(w);
    expect(runQueueDao.findById(gone.id)).toMatchObject({ status: "failed", errorCode: "NotFoundError", attempts: 1 });
    const f = runQueueDao.findById(flaky.id)!;
    expect(f.status).toBe("queued");
    expect(f.lastError).toBe("socket hang up");
    expect(f.availableAt > new Date().toISOString()).toBe(true);
    await expect(rq.waitForRun(gone.id, { until: "done" })).rejects.toBeInstanceOf(NotFoundError);
  });

  test("records heartbeats", async () => {
    const w = createWorker({ job: async () => undefined, automation: async () => undefined, agent: async () => undefined });
    await tick(w);
    expect(workerHeartbeatsDao.live(60_000).map((h) => h.id)).toContain(w.id);
  });
});

describe("enqueue and wait", () => {
  test("enqueueRun waits for the worker and returns the execution", async () => {
    const job = jobsDao.create({ name: "Q", reportType: "sign-in-anomalies", scheduleType: "preset", schedulePreset: "daily" });
    const w = createWorker({
      job: async (item) =>
        executionsDao.create({ jobId: item.targetId, status: "success", startedAt: new Date().toISOString(), trigger: "manual" }).id,
      automation: async () => undefined,
      agent: async () => undefined,
    });
    const pending = rq.enqueueRun(job, { trigger: "manual", deliver: false }, { pollMs: 5 });
    await tick(w);
    const res = await pending;
    expect(res.ran).toBe(true);
    expect(res.execution?.jobId).toBe(job.id);
    expect(res.execution?.trigger).toBe("manual");
  });

  test("enqueueRun reports an already queued job instead of running it twice", async () => {
    const job = jobsDao.create({ name: "Dup", reportType: "sign-in-anomalies", scheduleType: "preset", schedulePreset: "daily" });
    rq.enqueueJobRun(job.id, { trigger: "scheduled" });
    expect(await rq.enqueueRun(job, { trigger: "manual" })).toEqual({ ran: false, reason: "already running" });
  });

  test("waitForRun rebuilds the run's typed error", async () => {
    const item = runQueueDao.enqueue({ kind: "agent", targetId: "ai-off" })!;
    runQueueDao.claim({ owner: "w", leaseMs: LEASE, caps });
    runQueueDao.fail(item.id, { owner: "w", attempt: 1 }, { error: "AI investigations are turned off.", errorCode: "ValidationError", retryable: false, backoffMs: 0 });
    await expect(rq.waitForRun(item.id, { until: "result" })).rejects.toBeInstanceOf(ValidationError);
  });

  test("a web-only process without a live worker says so instead of hanging", async () => {
    process.env.ARGUS_PROCESS_ROLE = "web";
    try {
      expect(rq.workerAvailable()).toBe(false);
      const item = rq.enqueueJobRun("no-worker", { trigger: "manual" })!;
      await expect(rq.waitForRun(item.id, { until: "done", pollMs: 200, timeoutMs: 5_000 })).rejects.toBeInstanceOf(UnavailableError);
      workerHeartbeatsDao.beat({ id: "w-live", role: "worker", pid: 1, hostname: "h", startedAt: new Date().toISOString() });
      expect(rq.workerAvailable()).toBe(true);
    } finally {
      delete process.env.ARGUS_PROCESS_ROLE;
    }
  });

  test("queueStatus reports depth, limits and live workers", () => {
    rq.enqueueJobRun("s1", { trigger: "scheduled" });
    workerHeartbeatsDao.beat({ id: "w-status", role: "worker", pid: 7, hostname: "argus-worker", startedAt: new Date().toISOString() });
    const s = rq.queueStatus();
    expect(s.queued).toBe(1);
    expect(s.limits).toEqual({ runs: 2, agents: 1 });
    expect(s.workers.map((w) => w.hostname)).toContain("argus-worker");
  });
});
