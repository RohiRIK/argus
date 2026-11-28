import cron, { type ScheduledTask } from "node-cron";
import { SCHEDULE_PRESETS, isValidCron } from "@/lib/cron";
import { jobsDao } from "@/db/dao/jobs";
import { automationPoliciesDao, automationRunsDao } from "@/db/dao/automations";
import { settingsDao } from "@/db/dao/settings";
import { enqueueRun } from "@/services/run-queue";
import { enqueueAutomationRun } from "@/services/automations/engine";
import { isSnoozed } from "@/lib/snooze";
import { executionsDao } from "@/db/dao/executions";
import { auditDao } from "@/db/dao/audit";
import { agentsDao, agentRunsDao } from "@/db/dao/agents";
import type { Agent, AutomationPolicy, Job } from "@/db/schema";
import { MAINTENANCE_CRON, dailyBackupDue, runMaintenance } from "@/services/maintenance";

/** Resolve a job's effective cron expression, or null if invalid/missing. */
export function resolveCron(
  job:
    | Pick<Job, "scheduleType" | "schedulePreset" | "cronExpression">
    | Pick<AutomationPolicy, "scheduleType" | "schedulePreset" | "cronExpression">
    | Pick<Agent, "scheduleType" | "schedulePreset" | "cronExpression">,
): string | null {
  if (job.scheduleType === "manual") return null;
  if (job.scheduleType === "preset") {
    return job.schedulePreset ? (SCHEDULE_PRESETS[job.schedulePreset] ?? null) : null;
  }
  return job.cronExpression && isValidCron(job.cronExpression) ? job.cronExpression : null;
}

// Process-global guard so HMR / repeated imports don't start duplicate loops.
const globalKey = "__argusScheduler" as const;
interface SchedulerState {
  started: boolean;
  tasks: Map<string, ScheduledTask>;
  /** When this process started; runs older than this with no end were interrupted. */
  bootedAt: string;
}
const g = globalThis as unknown as { [globalKey]?: SchedulerState };
const state: SchedulerState = (g[globalKey] ??= {
  started: false,
  tasks: new Map(),
  bootedAt: new Date().toISOString(),
});

/**
 * Durable record of a scheduled fire that did not run (H5). Kept in the audit
 * trail, not as an execution, so skips never skew result trends or health.
 */
function recordSkip(job: Job, reason: string): void {
  try {
    auditDao.record({
      action: "run.skipped",
      outcome: "partial",
      detail: { jobId: job.id, jobName: job.name, trigger: "scheduled", reason },
    });
  } catch {
    // auditing is best-effort; never break the cron callback
  }
  // eslint-disable-next-line no-console
  console.warn(`[argus] scheduled run skipped for ${job.id}: ${reason}`);
}

/**
 * Schedule a cron task for one job. The fired callback re-fetches the job by id
 * so edits made after scheduling take effect WITHOUT a restart (AC-S1), and runs
 * it through the bounded queue (AC-S3). A job that has been deleted or disabled
 * removes its own task on the next fire.
 */
function scheduleTask(job: Job): boolean {
  const expr = resolveCron(job);
  if (!expr) return false;
  const id = job.id;
  const timezone = settingsDao.get().timezone || "UTC";
  const task = cron.schedule(expr, () => {
    const fresh = jobsDao.findById(id);
    if (!fresh || fresh.status !== "active") {
      removeJob(id);
      return;
    }
    // Snoozed jobs stay scheduled but skip fires until the wake instant passes (auto-resume).
    if (isSnoozed(fresh.snoozedUntil)) {
      recordSkip(fresh, `snoozed until ${fresh.snoozedUntil}`);
      return;
    }
    void enqueueRun(fresh, { trigger: "scheduled" })
      .then((r) => {
        if (!r.ran) recordSkip(fresh, r.reason === "already running" ? "previous run still in progress" : (r.reason ?? "not run"));
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.error(`[argus] scheduled run failed for ${id}:`, err);
      });
  }, { timezone });
  state.tasks.set(id, task);
  return true;
}

/**
 * Add or replace the scheduled task for a job (call after create/update via the
 * API, AC-S2). Removes any existing task first, then schedules the current row
 * if it is active and has a valid schedule.
 */
export function addOrReplaceJob(id: string): boolean {
  removeJob(id);
  const job = jobsDao.findById(id);
  if (!job || job.status !== "active") return false;
  return scheduleTask(job);
}

/** Stop and forget a job's task (call after delete/disable, AC-S2). */
export function removeJob(id: string): void {
  const task = state.tasks.get(id);
  if (task) {
    task.stop();
    state.tasks.delete(id);
  }
}

/**
 * Mark runs a previous process left unfinished as interrupted (H5). Safe to call
 * any time: only runs that started before this process booted are touched.
 */
export function reconcileInterruptedRuns(): number {
  try {
    const fixed = executionsDao.reconcileInterrupted(state.bootedAt);
    for (const e of fixed) {
      auditDao.record({
        action: "run.interrupted",
        outcome: "error",
        detail: { jobId: e.jobId, executionId: e.id, startedAt: e.startedAt },
      });
    }
    const autoFixed = automationRunsDao.reconcileInterrupted(state.bootedAt);
    for (const r of autoFixed) {
      auditDao.record({
        action: "automation.run_interrupted",
        provider: "microsoft365-automation",
        outcome: "error",
        detail: { policyId: r.policyId, runId: r.id, mode: r.mode, startedAt: r.startedAt },
      });
    }
    const agentFixed = agentRunsDao.reconcileInterrupted(state.bootedAt);
    for (const r of agentFixed) {
      auditDao.record({
        action: "agent.run_interrupted",
        provider: "ai",
        outcome: "error",
        detail: { agentId: r.agentId, runId: r.id, startedAt: r.startedAt },
      });
    }
    return fixed.length + autoFixed.length + agentFixed.length;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[argus] could not reconcile interrupted runs:", err);
    return 0;
  }
}


function scheduleAutomationTask(policy: AutomationPolicy): boolean {
  const expr = resolveCron(policy);
  if (!expr) return false;
  const id = policy.id;
  const key = `auto:${id}`;
  const timezone = settingsDao.get().timezone || "UTC";
  const task = cron.schedule(
    expr,
    () => {
      const fresh = automationPoliciesDao.findById(id);
      if (!fresh || fresh.status !== "active") {
        removeAutomationPolicy(id);
        return;
      }
      if (isSnoozed(fresh.snoozedUntil)) return;
      void enqueueAutomationRun(fresh, { trigger: "schedule" }).catch((err) => {
        // eslint-disable-next-line no-console
        console.error(`[argus] scheduled automation failed for ${id}:`, err);
      });
    },
    { timezone },
  );
  state.tasks.set(key, task);
  return true;
}

export function addOrReplaceAutomationPolicy(id: string): boolean {
  removeAutomationPolicy(id);
  const policy = automationPoliciesDao.findById(id);
  if (!policy || policy.status !== "active") return false;
  return scheduleAutomationTask(policy);
}

export function removeAutomationPolicy(id: string): void {
  const key = `auto:${id}`;
  const task = state.tasks.get(key);
  if (task) {
    task.stop();
    state.tasks.delete(key);
  }
}

function scheduleAgentTask(agent: Agent): boolean {
  const expr = resolveCron(agent);
  if (!expr) return false;
  const id = agent.id;
  const timezone = settingsDao.get().timezone || "UTC";
  const task = cron.schedule(
    expr,
    () => {
      const fresh = agentsDao.findById(id);
      if (!fresh || fresh.status !== "active") {
        removeAgent(id);
        return;
      }
      // Loaded lazily: the AI SDK is only needed when an investigation actually runs.
      void import("@/services/agents/schedule")
        .then((m) => m.runScheduledAgent(id))
        .catch((err) => {
          // eslint-disable-next-line no-console
          console.error(`[argus] scheduled investigation failed for ${id}:`, err);
        });
    },
    { timezone },
  );
  state.tasks.set(`agent:${id}`, task);
  return true;
}

/** Add or replace the scheduled task of an AI investigation (call after create/update). */
export function addOrReplaceAgent(id: string): boolean {
  removeAgent(id);
  const agent = agentsDao.findById(id);
  if (!agent || agent.status !== "active") return false;
  return scheduleAgentTask(agent);
}

export function removeAgent(id: string): void {
  const key = `agent:${id}`;
  const task = state.tasks.get(key);
  if (task) {
    task.stop();
    state.tasks.delete(key);
  }
}

const MAINTENANCE_KEY = "system:maintenance";
/** Delay before a catch-up backup at boot, so it never competes with startup. */
const MAINTENANCE_CATCHUP_MS = 2 * 60_000;

function safeMaintenance(): void {
  try {
    runMaintenance();
  } catch (err) {
    // runMaintenance records its own failures; this only guards the cron callback.
    console.error("[argus] maintenance failed:", err);
  }
}

/** Daily database snapshot + history cleanup (src/services/maintenance.ts). */
function scheduleMaintenanceTask(): void {
  const timezone = settingsDao.get().timezone || "UTC";
  state.tasks.set(MAINTENANCE_KEY, cron.schedule(MAINTENANCE_CRON, safeMaintenance, { timezone }));
}

/** At boot: if the host was off at the daily time, take the missed snapshot shortly after start. */
function scheduleMaintenanceCatchUp(): void {
  if (process.env.NODE_ENV === "test") return;
  try {
    if (!dailyBackupDue()) return;
  } catch {
    return;
  }
  const timer = setTimeout(safeMaintenance, MAINTENANCE_CATCHUP_MS);
  (timer as { unref?: () => void }).unref?.();
}

/** Start cron tasks for all active jobs and automation policies. Idempotent (safe under HMR). */
export function startScheduler(): { scheduled: number; skipped: number } {
  if (state.started) return { scheduled: scheduledJobIds().length, skipped: 0 };
  state.started = true;
  const interrupted = reconcileInterruptedRuns();
  if (interrupted > 0) {
    // eslint-disable-next-line no-console
    console.warn(`[argus] marked ${interrupted} unfinished run(s) from before the restart as interrupted`);
  }

  let scheduled = 0;
  let skipped = 0;
  for (const job of jobsDao.active()) {
    if (scheduleTask(job)) scheduled++;
    else skipped++;
  }
  for (const policy of automationPoliciesDao.active()) {
    scheduleAutomationTask(policy);
  }
  for (const agent of agentsDao.active()) {
    scheduleAgentTask(agent);
  }
  scheduleMaintenanceTask();
  scheduleMaintenanceCatchUp();
  return { scheduled, skipped };
}

/** Re-register every active job's and automation policy's task — call after a timezone change (ST-4). */
export function rescheduleAll(): { scheduled: number } {
  for (const task of state.tasks.values()) task.stop();
  state.tasks.clear();
  let scheduled = 0;
  for (const job of jobsDao.active()) if (scheduleTask(job)) scheduled++;
  for (const policy of automationPoliciesDao.active()) scheduleAutomationTask(policy);
  for (const agent of agentsDao.active()) scheduleAgentTask(agent);
  scheduleMaintenanceTask();
  state.started = true;
  return { scheduled };
}

/** Stop all scheduled tasks and reset the guard (shutdown / tests). */
export function stopScheduler(): void {
  for (const task of state.tasks.values()) task.stop();
  state.tasks.clear();
  state.started = false;
}

export function isSchedulerStarted(): boolean {
  return state.started;
}

/** Ids of jobs with a live scheduled task (observability / tests). */
export function scheduledJobIds(): string[] {
  return [...state.tasks.keys()].filter((k) => !k.startsWith("auto:") && !k.startsWith("agent:") && !k.startsWith("system:"));
}

/** Ids of automation policies with a live scheduled task. */
export function scheduledAutomationIds(): string[] {
  return [...state.tasks.keys()]
    .filter((k) => k.startsWith("auto:"))
    .map((k) => k.slice("auto:".length));
}

/** Ids of AI investigations with a live scheduled task. */
export function scheduledAgentIds(): string[] {
  return [...state.tasks.keys()]
    .filter((k) => k.startsWith("agent:"))
    .map((k) => k.slice("agent:".length));
}

/**
 * Start the scheduler once, on demand. Called from nodejs-only route handlers
 * (e.g. /api/health) so it boots shortly after the server starts traffic —
 * without an instrumentation hook, which Next compiles for the Edge runtime
 * too (where node-cron's node: builtins can't resolve).
 */
export function ensureSchedulerStarted(): void {
  if (state.started) return;
  try {
    startScheduler();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[argus] scheduler failed to start:", err);
  }
}
