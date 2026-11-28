import { getEnv } from "@/config/env";
import { runQueueDao, workerHeartbeatsDao } from "@/db/dao/run-queue";
import { executionsDao } from "@/db/dao/executions";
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
 * In the single-process setup, make sure this process's worker is running and
 * look at the new row right away instead of on the next poll.
 */
function nudgeLocalWorker(): void {
  if (processRole() === "web" || process.env.NODE_ENV === "test") return;
  void import("@/services/worker")
    .then((m) => {
      m.ensureBackgroundStarted();
      m.wakeWorker();
    })
    .catch((err) => {
      console.error("[argus] could not start the run worker:", err);
    });
}

function enqueue(kind: RunQueueKind, targetId: string, payload: Record<string, unknown>): RunQueueItem | null {
  const item = runQueueDao.enqueue({ kind, targetId, payload, maxAttempts: MAX_ATTEMPTS[kind] });
  if (item) nudgeLocalWorker();
  return item;
}

/** Queue a report run. Null when the job already has a queued or running run. */
export function enqueueJobRun(jobId: string, payload: JobRunPayload): RunQueueItem | null {
  return enqueue("job", jobId, { ...payload });
}

/** Queue an automation run. Null when the policy already has a queued or running run. */
export function enqueueAutomationRun(policyId: string, payload: AutomationRunPayload): RunQueueItem | null {
  return enqueue("automation", policyId, { ...payload });
}

/** Queue an AI investigation run. Null when the investigation already has a queued or running run. */
export function enqueueAgentRun(agentId: string, payload: AgentRunPayload): RunQueueItem | null {
  return enqueue("agent", agentId, { ...payload });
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
  const pollMs = opts.pollMs ?? 250;
  const started = Date.now();
  const deadline = started + timeoutMs;
  let checkedWorker = false;
  for (;;) {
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
    await new Promise((r) => setTimeout(r, pollMs));
  }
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
