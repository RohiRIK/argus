import { getRawDb } from "@/db/client";
import { baselinesDao } from "@/db/dao/baselines";
import { executionRowsDao } from "@/db/dao/execution-rows";

/**
 * History retention (review findings 6 and 19).
 *
 * Deletes finished history older than the Settings retention window
 * (`settings.retentionDays`, 7–3650, default 90). Child rows go with their
 * parent through ON DELETE CASCADE (logs, execution rows, automation actions and
 * logs, agent proposals). The audit log keeps at least AUDIT_MIN_DAYS.
 *
 * Never deleted, whatever their age:
 *  - runs that have not finished (no ended_at): reconciliation owns those;
 *  - the newest execution of each job: alerting and row diffs compare against it;
 *  - automation runs with an unconfirmed change to reconcile or an applied
 *    change that can still be rolled back;
 *  - AI investigation runs with a proposal still waiting for an admin.
 */

/** The audit log is kept at least this long, even with a shorter retention window. */
export const AUDIT_MIN_DAYS = 365;

export interface RetentionResult {
  retentionDays: number;
  cutoff: string;
  auditCutoff: string;
  /** Rows deleted per table (parents only; cascaded children are not counted). */
  deleted: {
    executions: number;
    alertIncidents: number;
    automationRuns: number;
    agentRuns: number;
    audit: number;
    baselines: number;
    executionRows: number;
    /** Finished run_queue rows (the history itself lives in executions / runs). */
    runQueue: number;
  };
}

const DAY_MS = 86_400_000;
/** Finished run_queue rows are kept at most this long. */
export const QUEUE_KEEP_DAYS = 7;

export function pruneHistory(retentionDays: number, now: Date = new Date()): RetentionResult {
  const days = Math.max(1, Math.floor(retentionDays));
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  const auditCutoff = new Date(now.getTime() - Math.max(days, AUDIT_MIN_DAYS) * DAY_MS).toISOString();
  const db = getRawDb();

  const run = (sql: string, ...params: string[]) => {
    db.query(sql).run(...params);
    // SQLite changes() counts the directly deleted parent rows, excluding cascades.
    return (db.query("SELECT changes() AS n").get() as { n: number }).n;
  };

  const deleted = db.transaction(() => ({
    executions: run(
      `DELETE FROM executions
        WHERE started_at < ?1
          AND ended_at IS NOT NULL
          AND id NOT IN (
            SELECT id FROM (
              SELECT id, ROW_NUMBER() OVER (PARTITION BY job_id ORDER BY started_at DESC) AS rn
                FROM executions
            ) WHERE rn = 1
          )`,
      cutoff,
    ),
    alertIncidents: run(`DELETE FROM alert_incidents WHERE closed_at IS NOT NULL AND closed_at < ?1`, cutoff),
    automationRuns: run(
      `DELETE FROM automation_runs
        WHERE started_at < ?1
          AND ended_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM automation_actions a
             WHERE a.run_id = automation_runs.id
               AND (a.status = 'unconfirmed' OR
                    (a.status = 'applied' AND a.rollback_payload IS NOT NULL AND a.rollback_payload != 'null'))
          )`,
      cutoff,
    ),
    agentRuns: run(
      `DELETE FROM agent_runs
        WHERE started_at < ?1
          AND ended_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM agent_proposals p WHERE p.run_id = agent_runs.id AND p.status = 'pending'
          )`,
      cutoff,
    ),
    audit: run(`DELETE FROM audit WHERE created_at < ?1`, auditCutoff),
    // Queue rows are only bookkeeping; a week is plenty to debug a retry.
    runQueue: run(
      `DELETE FROM run_queue WHERE status IN ('done', 'failed') AND finished_at < ?1`,
      new Date(now.getTime() - Math.min(days, QUEUE_KEEP_DAYS) * DAY_MS).toISOString(),
    ),
  }))();
  run(`DELETE FROM worker_heartbeats WHERE seen_at < ?1`, new Date(now.getTime() - DAY_MS).toISOString());

  return {
    retentionDays: days,
    cutoff,
    auditCutoff,
    deleted: {
      ...deleted,
      baselines: baselinesDao.prune(days),
      executionRows: executionRowsDao.prune(days),
    },
  };
}
