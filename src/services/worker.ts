import { hostname } from "node:os";
import { getEnv } from "@/config/env";
import { auditDao } from "@/db/dao/audit";
import { automationPoliciesDao } from "@/db/dao/automations";
import { jobsDao } from "@/db/dao/jobs";
import { runQueueDao, workerHeartbeatsDao } from "@/db/dao/run-queue";
import type { RunQueueItem } from "@/db/schema";
import { ArgusError, ConflictError, NotFoundError } from "@/lib/errors";
import {
  DATA_VERSION_POLL_MS,
  dataVersionWatcher,
  isPermanentFailure,
  type AgentRunPayload,
  type AutomationRunPayload,
  type JobRunPayload,
} from "@/services/run-queue";
import type { EnforceLease } from "@/services/automations/engine";
import { ensureSchedulerStarted, stopScheduler } from "@/services/scheduler";

/**
 * Run worker: claims rows from `run_queue`, runs them and keeps their lease
 * alive. One per Argus install: inside the web process (ARGUS_PROCESS_ROLE=all)
 * or in its own container (`bun run worker`, ARGUS_PROCESS_ROLE=worker).
 *
 * Leases: a claimed row belongs to this worker until `lease_expires_at`, which
 * is renewed every LEASE_MS / 3. If the process dies, the lease runs out and
 * the next poll (here or in a new worker) queues the row again, up to its
 * max attempts unless Enforce reached its write phase. In that case recovery
 * records the interruption and disables the policy instead.
 */

export const LEASE_MS = 30_000;
const POLL_MS = 1_000;
const HEARTBEAT_MS = 10_000;
/** Retry backoff after a failed attempt: 30 s, 60 s, ... */
const BACKOFF_MS = 30_000;

/** Runs one claimed row; returns the id of the history row it produced. */
export type RunHandler = (item: RunQueueItem, onResult: (resultId: string) => void, lease: EnforceLease) => Promise<string | undefined>;
export type RunHandlers = Record<RunQueueItem["kind"], RunHandler>;

/** Production handlers. Imported lazily so the worker loads the AI SDK only when an investigation runs. */
export const liveHandlers: RunHandlers = {
  async job(item) {
    const job = jobsDao.findById(item.targetId);
    if (!job) throw new NotFoundError(`Job ${item.targetId} no longer exists`);
    const { runJob } = await import("@/services/executor");
    const p = item.payload as unknown as JobRunPayload;
    const execution = await runJob(job, { trigger: p.trigger, deliver: p.deliver });
    return execution.id;
  },
  async automation(item, _onResult, enforceLease) {
    const policy = automationPoliciesDao.findById(item.targetId);
    if (!policy) throw new NotFoundError(`Automation policy ${item.targetId} no longer exists`);
    const { runAutomationPolicy } = await import("@/services/automations/engine");
    const p = item.payload as unknown as AutomationRunPayload;
    if (policy.status === "disabled" && (p.trigger === "schedule" || (p.modeOverride ?? policy.mode) === "enforce")) {
      throw new ConflictError("This automation policy is disabled. Review previous runs before re-enabling it.");
    }
    const run = await runAutomationPolicy(policy, { trigger: p.trigger, modeOverride: p.modeOverride, enforceLease });
    return run.id;
  },
  async agent(item, onResult) {
    const [{ runAgent }, { deliverAgentRun }] = await Promise.all([
      import("@/services/agents/runner"),
      import("@/services/agents/deliver"),
    ]);
    const p = item.payload as unknown as AgentRunPayload;
    const run = await runAgent(
      item.targetId,
      { trigger: p.trigger, actor: p.actor },
      { onStarted: (r) => onResult(r.id), onFinished: deliverAgentRun },
    );
    return run.id;
  },
};

interface WorkerState {
  id: string;
  role: string;
  startedAt: string;
  running: boolean;
  stopping: boolean;
  handlers: RunHandlers;
  active: Map<string, Promise<void>>;
  /** Row id → attempt this worker claimed (the fencing token for its writes). */
  held: Map<string, number>;
  timers: ReturnType<typeof setInterval>[];
  ticking: boolean;
  lastBeat: number;
}

const g = globalThis as unknown as { __argusWorker?: WorkerState };

function newState(handlers: RunHandlers): WorkerState {
  return {
    id: crypto.randomUUID(),
    role: getEnv().ARGUS_PROCESS_ROLE,
    startedAt: new Date().toISOString(),
    running: false,
    stopping: false,
    handlers,
    active: new Map(),
    held: new Map(),
    timers: [],
    ticking: false,
    lastBeat: 0,
  };
}

function caps() {
  const env = getEnv();
  return { runs: env.ARGUS_MAX_CONCURRENT_RUNS, agents: env.ARGUS_MAX_CONCURRENT_AGENTS };
}

function log(level: "warn" | "error" | "info", msg: string, err?: unknown): void {
  const line = `[argus] worker: ${msg}`;
  if (level === "error") console.error(line, err ?? "");
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

function beat(s: WorkerState, now = new Date()): void {
  workerHeartbeatsDao.beat({ id: s.id, role: s.role, pid: process.pid, hostname: hostname(), startedAt: s.startedAt }, now);
  s.lastBeat = now.getTime();
}

function recordLost(items: RunQueueItem[], requeued: boolean): void {
  for (const item of items) {
    try {
      auditDao.record({
        action: requeued ? "run.requeued" : "run.lost",
        outcome: requeued ? "partial" : "error",
        detail: { queueId: item.id, kind: item.kind, targetId: item.targetId, attempts: item.attempts, maxAttempts: item.maxAttempts },
      });
    } catch {
      // auditing is best-effort
    }
  }
}

async function execute(s: WorkerState, item: RunQueueItem): Promise<void> {
  const fence = { owner: s.id, attempt: item.attempts };
  try {
    const resultId = await s.handlers[item.kind](item, (id) => runQueueDao.setResult(item.id, id, fence), {
      arm: (id) => runQueueDao.armEnforce(item.id, id, fence),
      isOwned: () => runQueueDao.ownsLease(item.id, fence),
    });
    if (resultId) runQueueDao.setResult(item.id, resultId, fence);
    if (!runQueueDao.complete(item.id, fence)) {
      log("warn", `${item.kind} ${item.targetId} finished after its lease ran out; the retry owns the row now`);
    }
  } catch (err) {
    const permanent = isPermanentFailure(err);
    const message = err instanceof Error ? err.message : String(err);
    const after = runQueueDao.fail(item.id, fence, {
      error: message.slice(0, 2000),
      errorCode: err instanceof ArgusError ? err.code : null,
      retryable: !permanent,
      backoffMs: BACKOFF_MS * item.attempts,
    });
    if (after?.status === "queued") log("warn", `${item.kind} ${item.targetId} failed (attempt ${item.attempts}); retrying: ${message}`);
    else log("error", `${item.kind} ${item.targetId} failed: ${message}`, permanent ? undefined : err);
  }
}

/**
 * One pass: renew leases, recover expired ones, then claim rows while a slot is
 * free. Exported for tests; the loop calls it every POLL_MS (and on wake).
 */
export async function tick(s: WorkerState = g.__argusWorker!): Promise<RunQueueItem[]> {
  if (!s || s.ticking) return [];
  s.ticking = true;
  const claimed: RunQueueItem[] = [];
  try {
    const now = new Date();
    if (now.getTime() - s.lastBeat >= HEARTBEAT_MS) {
      beat(s, now);
      runQueueDao.renew(s.held, s.id, LEASE_MS, now);
    }
    const { requeued, failed } = runQueueDao.recoverExpired(now);
    if (requeued.length) {
      log("warn", `re-queued ${requeued.length} run(s) whose worker stopped`);
      recordLost(requeued, true);
    }
    if (failed.length) recordLost(failed, false);
    while (!s.stopping) {
      const item = runQueueDao.claim({ owner: s.id, leaseMs: LEASE_MS, caps: caps() });
      if (!item) break;
      claimed.push(item);
      s.held.set(item.id, item.attempts);
      const p = execute(s, item).finally(() => {
        s.active.delete(item.id);
        s.held.delete(item.id);
      });
      s.active.set(item.id, p);
    }
  } catch (err) {
    log("error", "poll failed", err);
  } finally {
    s.ticking = false;
  }
  return claimed;
}

/**
 * Create a worker without starting its loop (tests drive it with `tick`).
 * Production code uses startWorker().
 */
export function createWorker(handlers: RunHandlers = liveHandlers): WorkerState {
  return newState(handlers);
}

/** Start polling the queue in this process. Idempotent. */
export function startWorker(handlers: RunHandlers = liveHandlers): void {
  const existing = g.__argusWorker;
  if (existing?.running) return;
  const s = newState(handlers);
  g.__argusWorker = s;
  s.running = true;
  beat(s);
  // Wake within ~50 ms of an enqueue from another process (PRAGMA data_version
  // changes on every commit by another connection), and poll every POLL_MS anyway
  // for backoffs and expired leases.
  const watch = dataVersionWatcher();
  let lastTick = Date.now();
  const poll = setInterval(() => {
    if (watch.changed() || Date.now() - lastTick >= POLL_MS) {
      lastTick = Date.now();
      void tick(s);
    }
  }, DATA_VERSION_POLL_MS);
  (poll as { unref?: () => void }).unref?.();
  s.timers.push(poll);
  // Lease renewal runs on its own timer so a slow claim pass never lets a lease lapse.
  const renew = setInterval(() => {
    try {
      runQueueDao.renew(s.held, s.id, LEASE_MS);
    } catch (err) {
      log("error", "could not renew leases", err);
    }
  }, LEASE_MS / 3);
  (renew as { unref?: () => void }).unref?.();
  s.timers.push(renew);
  log("info", `started (${s.role}, runs ≤ ${caps().runs}, investigations ≤ ${caps().agents})`);
  void tick(s);
}

/** Look at the queue now instead of on the next poll (after an enqueue in this process). */
export function wakeWorker(): void {
  const s = g.__argusWorker;
  if (s?.running) void tick(s);
}

/**
 * Stop claiming, wait up to `graceMs` for runs in progress, then stop. Rows
 * still running keep their lease until it expires and are then recovered.
 */
export async function stopWorker(graceMs = 0): Promise<void> {
  const s = g.__argusWorker;
  if (!s) return;
  s.stopping = true;
  if (s.active.size > 0 && graceMs > 0) {
    await Promise.race([Promise.allSettled([...s.active.values()]), new Promise((r) => setTimeout(r, graceMs))]);
  }
  for (const t of s.timers) clearInterval(t);
  s.timers = [];
  s.running = false;
  try {
    if (s.active.size === 0) workerHeartbeatsDao.remove(s.id);
  } catch {
    // DB may already be closed on shutdown
  }
  g.__argusWorker = undefined;
}

/** Runs this worker currently holds (health / tests). */
export function activeRunCount(): number {
  return g.__argusWorker?.active.size ?? 0;
}

/**
 * Start what runs in the background for this process's role: the scheduler and
 * the worker for "all" and "worker", nothing for "web". Called from GET
 * /api/health (the container probes it at boot) and from the first enqueue.
 */
export function ensureBackgroundStarted(): void {
  const role = getEnv().ARGUS_PROCESS_ROLE;
  if (role === "web") return;
  // Only a real server or the worker script runs background work: a route
  // handler imported by a test (e.g. GET /api/health) must not start a worker
  // that drains other tests' queue rows. Next sets NEXT_RUNTIME in its server.
  if (role === "all" && !process.env.NEXT_RUNTIME) return;
  ensureSchedulerStarted();
  try {
    startWorker();
  } catch (err) {
    log("error", "failed to start", err);
  }
}

/** Stop the scheduler and the worker (shutdown). */
export async function stopBackground(graceMs = 0): Promise<void> {
  stopScheduler();
  await stopWorker(graceMs);
}
