import cron, { type ScheduledTask } from "node-cron";
import { SCHEDULE_PRESETS, isValidCron } from "@/lib/cron";
import { jobsDao } from "@/db/dao/jobs";
import { automationPoliciesDao, automationRunsDao } from "@/db/dao/automations";
import { settingsDao } from "@/db/dao/settings";
import { getEnv } from "@/config/env";
import { enqueueScheduled } from "@/services/run-queue";
import { getRawDb } from "@/db/client";
import { nextRuns } from "@/lib/cron";
import { aiConfigService } from "@/services/ai/config";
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
  /** `<cron>|<timezone>` each task was scheduled with, so syncSchedules() sees changes. */
  signatures: Map<string, string>;
  syncTimer?: ReturnType<typeof setInterval>;
  /** When this process started; runs older than this with no end were interrupted. */
  bootedAt: string;
}
const g = globalThis as unknown as { [globalKey]?: SchedulerState };
const state: SchedulerState = (g[globalKey] ??= {
  started: false,
  tasks: new Map(),
  signatures: new Map(),
  bootedAt: new Date().toISOString(),
});
state.signatures ??= new Map();

/**
 * Whether cron runs in this process. A web-only process (ARGUS_PROCESS_ROLE=web)
 * leaves scheduling to the worker, which picks up job/policy/agent changes
 * through syncSchedules(); the add/replace/remove calls below are then no-ops.
 */
export function schedulesHere(): boolean {
  return getEnv().ARGUS_PROCESS_ROLE !== "web";
}

/** How often a running scheduler re-reads schedules changed by another process. */
export const SYNC_INTERVAL_MS = 15_000;

function timezone(): string {
  return settingsDao.get().timezone || "UTC";
}

function setTask(key: string, expr: string, tz: string, task: ScheduledTask): void {
  state.tasks.set(key, task);
  state.signatures.set(key, `${expr}|${tz}`);
}

function dropTask(key: string): void {
  const task = state.tasks.get(key);
  if (task) task.stop();
  state.tasks.delete(key);
  state.signatures.delete(key);
}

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
  const tz = timezone();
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
    try {
      if (enqueueScheduled("job", id, new Date()) === "active") recordSkip(fresh, "previous run still in progress");
    } catch (err) {
      console.error(`[argus] could not queue scheduled run for ${id}:`, err);
    }
  }, { timezone: tz });
  setTask(id, expr, tz, task);
  return true;
}

/**
 * Add or replace the scheduled task for a job (call after create/update via the
 * API, AC-S2). Removes any existing task first, then schedules the current row
 * if it is active and has a valid schedule.
 */
export function addOrReplaceJob(id: string): boolean {
  if (!schedulesHere()) return false;
  removeJob(id);
  const job = jobsDao.findById(id);
  if (!job || job.status !== "active") return false;
  return scheduleTask(job);
}

/** Stop and forget a job's task (call after delete/disable, AC-S2). */
export function removeJob(id: string): void {
  dropTask(id);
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
    console.error("[argus] could not reconcile interrupted runs:", err);
    return 0;
  }
}


function scheduleAutomationTask(policy: AutomationPolicy): boolean {
  const expr = resolveCron(policy);
  if (!expr) return false;
  const id = policy.id;
  const key = `auto:${id}`;
  const tz = timezone();
  const task = cron.schedule(
    expr,
    () => {
      const fresh = automationPoliciesDao.findById(id);
      if (!fresh || fresh.status !== "active") {
        removeAutomationPolicy(id);
        return;
      }
      if (isSnoozed(fresh.snoozedUntil)) return;
      try {
        if (enqueueScheduled("automation", id, new Date()) === "active") {
          auditDao.record({
            action: "automation.run_skipped",
            provider: "microsoft365-automation",
            outcome: "partial",
            detail: { policyId: id, reason: "previous run still in progress" },
          });
        }
      } catch (err) {
        console.error(`[argus] could not queue scheduled automation for ${id}:`, err);
      }
    },
    { timezone: tz },
  );
  setTask(key, expr, tz, task);
  return true;
}

export function addOrReplaceAutomationPolicy(id: string): boolean {
  if (!schedulesHere()) return false;
  removeAutomationPolicy(id);
  const policy = automationPoliciesDao.findById(id);
  if (!policy || policy.status !== "active") return false;
  return scheduleAutomationTask(policy);
}

export function removeAutomationPolicy(id: string): void {
  dropTask(`auto:${id}`);
}

function scheduleAgentTask(agent: Agent): boolean {
  const expr = resolveCron(agent);
  if (!expr) return false;
  const id = agent.id;
  const tz = timezone();
  const task = cron.schedule(
    expr,
    () => {
      const fresh = agentsDao.findById(id);
      if (!fresh || fresh.status !== "active") {
        removeAgent(id);
        return;
      }
      queueScheduledAgent(id, new Date());
    },
    { timezone: tz },
  );
  setTask(`agent:${id}`, expr, tz, task);
  return true;
}

/** Cron entry point for one investigation: queue it, or note why it was skipped. */
export function queueScheduledAgent(agentId: string, fireAt: Date = new Date()): boolean {
  const skip = (reason: string) =>
    auditDao.record({ action: "agent.run_skipped", provider: "ai", outcome: "partial", detail: { agentId, reason } });
  try {
    if (!aiConfigService.get().enabled) {
      skip("AI investigations are turned off");
      return false;
    }
    const out = enqueueScheduled("agent", agentId, fireAt, { trigger: "schedule", actor: null });
    if (out === "active") skip("previous run still in progress");
    return out === "queued";
  } catch (err) {
    console.error(`[argus] could not queue scheduled investigation for ${agentId}:`, err);
    return false;
  }
}

/** Add or replace the scheduled task of an AI investigation (call after create/update). */
export function addOrReplaceAgent(id: string): boolean {
  if (!schedulesHere()) return false;
  removeAgent(id);
  const agent = agentsDao.findById(id);
  if (!agent || agent.status !== "active") return false;
  return scheduleAgentTask(agent);
}

export function removeAgent(id: string): void {
  dropTask(`agent:${id}`);
}

const MAINTENANCE_KEY = "system:maintenance";
/** Delay before a catch-up backup at boot, so it never competes with startup. */
const MAINTENANCE_CATCHUP_MS = 2 * 60_000;

function safeMaintenance(): void {
  // runMaintenance records its own failures; this only guards the cron callback.
  runMaintenance().catch((err) => {
    console.error("[argus] maintenance failed:", err);
  });
}

/** Daily database snapshot + history cleanup (src/services/maintenance.ts). */
function scheduleMaintenanceTask(): void {
  const tz = timezone();
  setTask(MAINTENANCE_KEY, MAINTENANCE_CRON, tz, cron.schedule(MAINTENANCE_CRON, safeMaintenance, { timezone: tz }));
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
  startSyncLoop();
  if (process.env.NODE_ENV !== "test") {
    const caught = catchUpMissedFires();
    if (caught > 0) console.warn(`[argus] queued ${caught} scheduled run(s) missed while Argus was down`);
  }
  return { scheduled, skipped };
}

/** A fire missed while no scheduler ran is caught up only if it was this recent. */
export const CATCH_UP_WINDOW_MS = 60 * 60_000;

/** Latest cron boundary of `expr` in (now - window, now], or null. */
function lastBoundary(expr: string, tz: string, now: Date, windowMs: number): Date | null {
  const from = new Date(now.getTime() - windowMs);
  const due = nextRuns(expr, 61, from, tz).filter((d) => d.getTime() <= now.getTime());
  return due.length ? due[due.length - 1] : null;
}

function startedSince(table: "executions" | "automation_runs" | "agent_runs", column: string, id: string, since: Date): boolean {
  const row = getRawDb()
    .query(`SELECT 1 AS hit FROM ${table} WHERE ${column} = ?1 AND started_at >= ?2 LIMIT 1`)
    .get(id, since.toISOString());
  return Boolean(row);
}

/**
 * At boot: queue the most recent cron boundary of each schedule if it fell in
 * the last CATCH_UP_WINDOW_MS and nothing ran for that target since (the host
 * or the worker was down at fire time, e.g. a deploy at 07:59). One catch-up per
 * target at most; the boundary's dedupe key keeps a second scheduler from
 * queueing it again. Returns how many runs were queued.
 */
export function catchUpMissedFires(now: Date = new Date(), windowMs: number = CATCH_UP_WINDOW_MS): number {
  const tz = timezone();
  let queued = 0;
  const tryOne = (
    kind: "job" | "automation" | "agent",
    id: string,
    expr: string | null,
    table: "executions" | "automation_runs" | "agent_runs",
    column: string,
    changedAt: string,
  ) => {
    if (!expr) return;
    const at = lastBoundary(expr, tz, now, windowMs);
    // Not for a boundary before the target existed or its schedule last changed.
    if (!at || at.toISOString() < changedAt || startedSince(table, column, id, at)) return;
    if (kind === "agent") {
      if (queueScheduledAgent(id, at)) queued++;
      return;
    }
    if (enqueueScheduled(kind, id, at) === "queued") queued++;
  };
  try {
    for (const job of jobsDao.active()) {
      if (!isSnoozed(job.snoozedUntil)) tryOne("job", job.id, resolveCron(job), "executions", "job_id", job.updatedAt);
    }
    for (const policy of automationPoliciesDao.active()) {
      if (!isSnoozed(policy.snoozedUntil)) tryOne("automation", policy.id, resolveCron(policy), "automation_runs", "policy_id", policy.updatedAt);
    }
    if (aiConfigService.get().enabled) {
      for (const agent of agentsDao.active()) tryOne("agent", agent.id, resolveCron(agent), "agent_runs", "agent_id", agent.updatedAt);
    }
  } catch (err) {
    console.error("[argus] catch-up of missed schedules failed:", err);
  }
  return queued;
}

/**
 * Bring the cron tasks in line with the database: schedule what is new or
 * changed (cron, preset or timezone), drop what was deleted or disabled.
 * Needed when jobs are edited in another process (the web container) and
 * harmless in the single-process setup. Returns how many tasks changed.
 */
export function syncSchedules(): number {
  const tz = timezone();
  let changed = 0;
  const desired = new Map<string, { sig: string; schedule: () => boolean }>();
  for (const job of jobsDao.active()) {
    const expr = resolveCron(job);
    if (expr) desired.set(job.id, { sig: `${expr}|${tz}`, schedule: () => scheduleTask(job) });
  }
  for (const policy of automationPoliciesDao.active()) {
    const expr = resolveCron(policy);
    if (expr) desired.set(`auto:${policy.id}`, { sig: `${expr}|${tz}`, schedule: () => scheduleAutomationTask(policy) });
  }
  for (const agent of agentsDao.active()) {
    const expr = resolveCron(agent);
    if (expr) desired.set(`agent:${agent.id}`, { sig: `${expr}|${tz}`, schedule: () => scheduleAgentTask(agent) });
  }
  for (const key of [...state.tasks.keys()]) {
    if (key.startsWith("system:")) continue;
    if (!desired.has(key)) {
      dropTask(key);
      changed++;
    }
  }
  for (const [key, want] of desired) {
    if (state.signatures.get(key) === want.sig && state.tasks.has(key)) continue;
    dropTask(key);
    want.schedule();
    changed++;
  }
  if (state.signatures.get(MAINTENANCE_KEY) !== `${MAINTENANCE_CRON}|${tz}`) {
    dropTask(MAINTENANCE_KEY);
    scheduleMaintenanceTask();
    changed++;
  }
  return changed;
}

function startSyncLoop(): void {
  if (state.syncTimer || process.env.NODE_ENV === "test") return;
  state.syncTimer = setInterval(() => {
    try {
      syncSchedules();
    } catch (err) {
      console.error("[argus] schedule sync failed:", err);
    }
  }, SYNC_INTERVAL_MS);
  (state.syncTimer as { unref?: () => void }).unref?.();
}

/** Re-register every active job's and automation policy's task — call after a timezone change (ST-4). */
export function rescheduleAll(): { scheduled: number } {
  if (!schedulesHere()) return { scheduled: 0 };
  for (const task of state.tasks.values()) task.stop();
  state.tasks.clear();
  state.signatures.clear();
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
  state.signatures.clear();
  if (state.syncTimer) clearInterval(state.syncTimer);
  state.syncTimer = undefined;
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
  if (state.started || !schedulesHere()) return;
  try {
    startScheduler();
  } catch (err) {
    console.error("[argus] scheduler failed to start:", err);
  }
}
