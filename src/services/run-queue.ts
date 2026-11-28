import { getEnv } from "@/config/env";
import { runQueueDao, workerHeartbeatsDao } from "@/db/dao/run-queue";
import { executionsDao } from "@/db/dao/executions";
import { getRawDb } from "@/db/client";
import type { Execution, Job, RunQueueItem, RunQueueKind } from "@/db/schema";
import {
  AiProviderError,
  ArgusError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnavailableError,
  ValidationError,
  isRetryable,
} from "@/lib/errors";
import type { ExecutorDeps } from "@/services/executor";

/**
 * Durable run queue (review findings 2, 14, 16).
 *
 * Every report, automation and AI investigation run goes through the
 * `run_queue` table: callers (cron, "Run now") insert a row, and a worker
 * (src/services/worker.ts) claims it with a lease, runs it and records the
 * result. Runs survive a restart: a lease that is not renewed is retried.
 *
 * Guarantees, all enforced in SQLite so they hold across processes:
 *  - **Per-target lock** — one queued/running row per job, policy or
 *    investigation (partial unique index). A second request is refused.
 *  - **Concurrency caps** — at most ARGUS_MAX_CONCURRENT_RUNS reports and
 *    automations, and separately ARGUS_MAX_CONCURRENT_AGENTS investigations.
 *
 * This module only enqueues and waits; it never runs anything itself.
 */

/** Attempts per kind when the worker running it stops. Investigations cost money, so fewer. */
export const MAX_ATTEMPTS: Record<RunQueueKind, number> = { job: 3, automation: 3, agent: 2 };

/** A worker counts as alive when it beat within this window. */
export const WORKER_ALIVE_MS = 45_000;

export interface JobRunPayload {
  trigger: "scheduled" | "manual";
  deliver?: boolean;
}
export interface AutomationRunPayload {
  trigger: "schedule" | "manual";
  modeOverride?: "audit" | "enforce";
}
export interface AgentRunPayload {
  trigger: "manual" | "schedule";
  actor: string | null;
}

function processRole() {
  return getEnv().ARGUS_PROCESS_ROLE;
}

/**
 * In the single-process setup, look at the new row right away instead of on
 * the next poll, and start this process's worker if a request got here before
 * the first health probe did. Auto-start happens only inside the Next server
 * (NEXT_RUNTIME is set there), never in tests or CLI scripts.
 */
function nudgeLocalWorker(): void {
  if (processRole() === "web") return;
  const g = globalThis as unknown as { __argusWorker?: { running?: boolean } };
  if (!g.__argusWorker?.running && !process.env.NEXT_RUNTIME) return;
  void import("@/services/worker")
    .then((m) => {
      m.ensureBackgroundStarted();
      m.wakeWorker();
    })
    .catch((err) => {
      console.error("[argus] could not start the run worker:", err);
    });
}

/** "Run now" is claimed ahead of a scheduled backlog (e.g. every daily job at 08:00). */
export const MANUAL_PRIORITY = 10;

export interface EnqueueOptions {
  /** Scheduled fires pass `scheduledFireKey(...)` so one cron boundary is queued once. */
  dedupeKey?: string;
}

/** Dedupe key of one cron boundary: `<kind>:<id>@<minute, UTC ISO>`. */
export function scheduledFireKey(kind: RunQueueKind, targetId: string, fireAt: Date): string {
  const minute = new Date(Math.floor(fireAt.getTime() / 60_000) * 60_000).toISOString();
  return `${kind}:${targetId}@${minute}`;
}

function enqueue(
  kind: RunQueueKind,
  targetId: string,
  payload: Record<string, unknown> & { trigger: string },
  opts: EnqueueOptions = {},
): RunQueueItem | null {
  const { item } = runQueueDao.tryEnqueue({
    kind,
    targetId,
    payload,
    maxAttempts: MAX_ATTEMPTS[kind],
    priority: payload.trigger === "manual" ? MANUAL_PRIORITY : 0,
    dedupeKey: opts.dedupeKey,
  });
  if (item) nudgeLocalWorker();
  return item;
}

export type ScheduledEnqueue = "queued" | "active" | "duplicate";

/**
 * Queue one cron boundary of a target. "duplicate" means this boundary was
 * already queued (another scheduler, or a catch-up after a restart) and is not
 * a skip worth recording; "active" means the previous run is still going.
 */
export function enqueueScheduled(
  kind: RunQueueKind,
  targetId: string,
  fireAt: Date,
  payload: Record<string, unknown> & { trigger: string } = { trigger: kind === "job" ? "scheduled" : "schedule" },
): ScheduledEnqueue {
  const out = runQueueDao.tryEnqueue({
    kind,
    targetId,
    payload,
    maxAttempts: MAX_ATTEMPTS[kind],
    priority: 0,
    dedupeKey: scheduledFireKey(kind, targetId, fireAt),
  });
  if (out.item) {
    nudgeLocalWorker();
    return "queued";
  }
  return out.conflict;
}

/** Queue a report run. Null when the job already has a queued or running run (or this fire was queued). */
export function enqueueJobRun(jobId: string, payload: JobRunPayload, opts?: EnqueueOptions): RunQueueItem | null {
  return enqueue("job", jobId, { ...payload }, opts);
}

/** Queue an automation run. Null when the policy already has a queued or running run. */
export function enqueueAutomationRun(policyId: string, payload: AutomationRunPayload, opts?: EnqueueOptions): RunQueueItem | null {
  return enqueue("automation", policyId, { ...payload }, opts);
}

/** Queue an AI investigation run. Null when the investigation already has a queued or running run. */
export function enqueueAgentRun(agentId: string, payload: AgentRunPayload, opts?: EnqueueOptions): RunQueueItem | null {
  return enqueue("agent", agentId, { ...payload }, opts);
}

/** Whether a worker is picking up runs (always true when this process runs one). */
export function workerAvailable(now: Date = new Date()): boolean {
  if (processRole() !== "web") return true;
  return workerHeartbeatsDao.live(WORKER_ALIVE_MS, now).length > 0;
}

/** Rebuild the typed error a final failure carried, so the web answers with the same status. */
function errorFor(item: RunQueueItem): Error {
  const message = item.lastError ?? "The run failed.";
  switch (item.errorCode) {
    case "ValidationError":
      return new ValidationError(message);
    case "NotFoundError":
      return new NotFoundError(message);
    case "ConflictError":
      return new ConflictError(message);
    case "ForbiddenError":
      return new ForbiddenError(message);
    case "AiProviderError":
      return new AiProviderError(message);
    default:
      return new Error(message);
  }
}

export interface WaitOptions {
  /** "done": until finished. "result": until the run row exists (or finished). */
  until: "done" | "result";
  timeoutMs?: number;
  pollMs?: number;
}

/**
 * Wait for a queued run. Resolves with the row once it reaches `until`; throws
 * the run's own error if it failed, and UnavailableError on timeout or when no
 * worker is running to pick it up.
 */
export async function waitForRun(id: string, opts: WaitOptions): Promise<RunQueueItem> {
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  // Re-read the row only when another connection wrote to the database
  // (PRAGMA data_version), and at least every `pollMs`.
  const pollMs = opts.pollMs ?? 1_000;
  const watch = dataVersionWatcher();
  let lastRead = 0;
  const started = Date.now();
  const deadline = started + timeoutMs;
  let checkedWorker = false;
  for (;;) {
    if (lastRead !== 0 && !watch.changed() && Date.now() - lastRead < pollMs) {
      await new Promise((r) => setTimeout(r, DATA_VERSION_POLL_MS));
      continue;
    }
    lastRead = Date.now();
    const item = runQueueDao.findById(id);
    if (!item) throw new NotFoundError(`Queued run ${id} not found`);
    if (item.status === "failed") {
      if (opts.until === "result" && item.resultId) return item;
      throw errorFor(item);
    }
    if (item.status === "done") return item;
    if (opts.until === "result" && item.resultId) return item;
    if (item.status === "queued" && !checkedWorker && Date.now() - started > 2_000) {
      checkedWorker = true;
      if (!workerAvailable()) {
        throw new UnavailableError(
          "No Argus worker is running, so the run is waiting in the queue. Start the argus-worker container (or set ARGUS_PROCESS_ROLE=all) and it will run.",
        );
      }
    }
    if (Date.now() >= deadline) {
      throw new UnavailableError("The run is still in progress. Its result will appear in the history when it finishes.");
    }
    await new Promise((r) => setTimeout(r, DATA_VERSION_POLL_MS));
  }
}

/** How often a waiter or the worker checks PRAGMA data_version (one cheap read, no table access). */
export const DATA_VERSION_POLL_MS = 50;

/**
 * Detect writes from other connections (another process, e.g. the worker) by
 * watching SQLite's PRAGMA data_version, which changes whenever another
 * connection commits. Our own writes do not change it.
 */
export function dataVersionWatcher(): { changed: () => boolean } {
  const read = () => (getRawDb().query("PRAGMA data_version").get() as { data_version: number }).data_version;
  let last = read();
  return {
    changed() {
      const v = read();
      if (v === last) return false;
      last = v;
      return true;
    },
  };
}

export interface EnqueueResult {
  ran: boolean;
  reason?: string;
  execution?: Execution;
}

/**
 * Queue a report run and wait for its execution ("Run now"). `ran: false` when
 * the job already has a run queued or in progress.
 */
export async function enqueueRun(
  job: Job,
  deps: Pick<ExecutorDeps, "trigger" | "deliver"> = {},
  wait: Omit<WaitOptions, "until"> = {},
): Promise<EnqueueResult> {
  const item = enqueueJobRun(job.id, { trigger: deps.trigger ?? "scheduled", deliver: deps.deliver });
  if (!item) return { ran: false, reason: "already running" };
  const done = await waitForRun(item.id, { ...wait, until: "done" });
  const execution = done.resultId ? executionsDao.findById(done.resultId) : undefined;
  if (!execution) throw new Error("The run finished without an execution record.");
  return { ran: true, execution };
}

/** Queue depth and live workers (health endpoint). */
export function queueStatus(now: Date = new Date()) {
  const env = getEnv();
  return {
    ...runQueueDao.stats(now),
    limits: { runs: env.ARGUS_MAX_CONCURRENT_RUNS, agents: env.ARGUS_MAX_CONCURRENT_AGENTS },
    role: env.ARGUS_PROCESS_ROLE,
    workers: workerHeartbeatsDao.live(WORKER_ALIVE_MS, now).map((w) => ({
      role: w.role,
      hostname: w.hostname,
      pid: w.pid,
      startedAt: w.startedAt,
      seenAt: w.seenAt,
    })),
  };
}

/** True for failures a retry cannot fix (bad input, missing target, refused). */
export function isPermanentFailure(err: unknown): boolean {
  return err instanceof ArgusError && !isRetryable(err);
}
