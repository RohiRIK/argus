import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { getDb, getRawDb } from "../client";
import {
  runQueue,
  workerHeartbeats,
  type RunQueueItem,
  type RunQueueKind,
  type WorkerHeartbeat,
} from "../schema";

const INTERRUPTED_ENFORCE = "Enforce was interrupted and was not retried. The policy was disabled. Review the run and verify unconfirmed changes in Microsoft 365 before re-enabling it.";

function interruptEnforce(item: RunQueueItem, endedAt: string): boolean {
  if (item.kind !== "automation" || !item.resultId) return false;
  const db = getRawDb();
  const run = db.query(
    `UPDATE automation_runs
        SET status = 'interrupted', ended_at = ?2, error_message = ?3,
            applied_count = (SELECT COUNT(*) FROM automation_actions WHERE run_id = ?1 AND status = 'applied'),
            failed_count = (SELECT COUNT(*) FROM automation_actions WHERE run_id = ?1 AND status = 'failed')
      WHERE id = ?1 AND ended_at IS NULL AND mode = 'enforce'
      RETURNING policy_id`,
  ).get(item.resultId, endedAt, INTERRUPTED_ENFORCE) as { policy_id: string } | null;
  if (!run) return false;
  db.query("UPDATE automation_policies SET status = 'disabled', updated_at = ?2 WHERE id = ?1").run(run.policy_id, endedAt);
  return true;
}

const iso = (d: Date) => d.toISOString();
/** bun:sqlite returns `{ changes }` from run(); Drizzle's types say void. */
const changesOf = (res: unknown) => (res as { changes?: number } | undefined)?.changes ?? 0;

/** Concurrency classes: reports and automations share one cap, investigations have their own. */
export type RunClass = "runs" | "agents";
export const KINDS_BY_CLASS: Record<RunClass, RunQueueKind[]> = {
  runs: ["job", "automation"],
  agents: ["agent"],
};
export function classOf(kind: RunQueueKind): RunClass {
  return kind === "agent" ? "agents" : "runs";
}

export interface EnqueueInput {
  kind: RunQueueKind;
  targetId: string;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
  /** Higher is claimed first (default 0). */
  priority?: number;
  /** Unique per scheduled fire; a second enqueue with the same key is refused. */
  dedupeKey?: string | null;
  now?: Date;
}

/** Why an enqueue was refused: the target already has a live row, or this fire was queued before. */
export type EnqueueConflict = "active" | "duplicate";
export type EnqueueOutcome = { item: RunQueueItem; conflict?: undefined } | { item: null; conflict: EnqueueConflict };

/** Fencing: a write from an attempt that lost its lease (and was re-claimed) must not land. */
export interface Fence {
  owner: string;
  attempt: number;
}

export interface ClaimInput {
  owner: string;
  leaseMs: number;
  caps: Record<RunClass, number>;
  now?: Date;
}

function uniqueViolation(err: unknown): EnqueueConflict | null {
  if (!(err instanceof Error) || !/UNIQUE constraint failed/i.test(err.message)) return null;
  return /dedupe_key/i.test(err.message) ? "duplicate" : "active";
}

/** Map a raw run_queue row (snake_case, JSON text) to the Drizzle shape. */
function fromRaw(r: Record<string, unknown>): RunQueueItem {
  return {
    id: r.id as string,
    kind: r.kind as RunQueueKind,
    targetId: r.target_id as string,
    payload: JSON.parse((r.payload as string) || "{}") as Record<string, unknown>,
    status: r.status as RunQueueItem["status"],
    priority: (r.priority as number) ?? 0,
    dedupeKey: (r.dedupe_key as string | null) ?? null,
    attempts: r.attempts as number,
    maxAttempts: r.max_attempts as number,
    availableAt: r.available_at as string,
    leaseOwner: (r.lease_owner as string | null) ?? null,
    leaseExpiresAt: (r.lease_expires_at as string | null) ?? null,
    resultId: (r.result_id as string | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
    errorCode: (r.error_code as string | null) ?? null,
    createdAt: r.created_at as string,
    startedAt: (r.started_at as string | null) ?? null,
    finishedAt: (r.finished_at as string | null) ?? null,
  };
}

export const runQueueDao = {
  /**
   * Insert a queued run. Returns null when the same target already has a queued
   * or running row (the partial unique index is the cross-process per-job lock)
   * or the dedupe key was used before.
   */
  enqueue(input: EnqueueInput): RunQueueItem | null {
    return this.tryEnqueue(input).item;
  },

  /** Like enqueue(), but says why a row was refused. */
  tryEnqueue(input: EnqueueInput): EnqueueOutcome {
    const now = iso(input.now ?? new Date());
    try {
      const item = getDb()
        .insert(runQueue)
        .values({
          id: crypto.randomUUID(),
          kind: input.kind,
          targetId: input.targetId,
          payload: input.payload ?? {},
          status: "queued",
          attempts: 0,
          maxAttempts: input.maxAttempts ?? 3,
          priority: input.priority ?? 0,
          dedupeKey: input.dedupeKey ?? null,
          availableAt: now,
          createdAt: now,
        })
        .returning()
        .get();
      return { item };
    } catch (err) {
      const conflict = uniqueViolation(err);
      if (conflict) return { item: null, conflict };
      throw err;
    }
  },

  findById(id: string): RunQueueItem | undefined {
    return getDb().select().from(runQueue).where(eq(runQueue.id, id)).get();
  },

  /** The queued or running row for a target, if any. */
  activeFor(kind: RunQueueKind, targetId: string): RunQueueItem | undefined {
    return getDb()
      .select()
      .from(runQueue)
      .where(and(eq(runQueue.kind, kind), eq(runQueue.targetId, targetId), inArray(runQueue.status, ["queued", "running"])))
      .get();
  },

  /**
   * Claim the oldest claimable row whose class still has a free slot, under a
   * write lock (BEGIN IMMEDIATE) so two workers never take the same row or
   * overshoot a cap. Slots are counted from live leases in the DB, not memory.
   */
  claim(input: ClaimInput): RunQueueItem | null {
    const db = getRawDb();
    const now = input.now ?? new Date();
    const nowIso = iso(now);
    const leaseUntil = iso(new Date(now.getTime() + input.leaseMs));
    const tx = db.transaction((): RunQueueItem | null => {
      const busy = db
        .query(
          `SELECT kind, COUNT(*) AS n FROM run_queue
            WHERE status = 'running' AND lease_expires_at > ?1 GROUP BY kind`,
        )
        .all(nowIso) as { kind: RunQueueKind; n: number }[];
      const used: Record<RunClass, number> = { runs: 0, agents: 0 };
      for (const b of busy) used[classOf(b.kind)] += b.n;
      const kinds = (Object.keys(KINDS_BY_CLASS) as RunClass[])
        .filter((c) => used[c] < input.caps[c])
        .flatMap((c) => KINDS_BY_CLASS[c]);
      if (kinds.length === 0) return null;
      const placeholders = kinds.map((_, i) => `?${i + 2}`).join(", ");
      const next = db
        .query(
          `SELECT id FROM run_queue
            WHERE status = 'queued' AND available_at <= ?1 AND kind IN (${placeholders})
            ORDER BY priority DESC, available_at, created_at, rowid LIMIT 1`,
        )
        .get(nowIso, ...kinds) as { id: string } | null;
      if (!next) return null;
      const row = db
        .query(
          `UPDATE run_queue
              SET status = 'running', attempts = attempts + 1, lease_owner = ?2,
                  lease_expires_at = ?3, started_at = ?4, last_error = NULL, error_code = NULL
            WHERE id = ?1 AND status = 'queued'
        RETURNING *`,
        )
        .get(next.id, input.owner, leaseUntil, nowIso) as Record<string, unknown> | null;
      return row ? fromRaw(row) : null;
    });
    return tx.immediate();
  },

  /**
   * Extend the leases this worker still holds (`held`: row id → attempt it
   * claimed). Returns how many were renewed; a row that was lost and re-claimed
   * meanwhile is not touched.
   */
  renew(held: Map<string, number> | Array<[string, number]>, owner: string, leaseMs: number, now: Date = new Date()): number {
    const until = iso(new Date(now.getTime() + leaseMs));
    let n = 0;
    for (const [id, attempt] of held) {
      n += changesOf(
        getDb()
          .update(runQueue)
          .set({ leaseExpiresAt: until })
          .where(and(this.fenced(id, { owner, attempt }), gt(runQueue.leaseExpiresAt, iso(now))))
          .run(),
      );
    }
    return n;
  },

  fenced(id: string, fence: Fence) {
    return and(
      eq(runQueue.id, id),
      eq(runQueue.leaseOwner, fence.owner),
      eq(runQueue.attempts, fence.attempt),
      eq(runQueue.status, "running"),
    );
  },

  ownsLease(id: string, fence: Fence, now: Date = new Date()): boolean {
    return !!getDb().select({ id: runQueue.id }).from(runQueue)
      .where(and(this.fenced(id, fence), gt(runQueue.leaseExpiresAt, iso(now)))).get();
  },

  /** Durably fence off automatic replay before writing to Graph. */
  armEnforce(id: string, resultId: string, fence: Fence, now: Date = new Date()): boolean {
    return !!getDb().update(runQueue).set({ resultId, maxAttempts: fence.attempt })
      .where(and(
        this.fenced(id, fence),
        eq(runQueue.kind, "automation"),
        gt(runQueue.leaseExpiresAt, iso(now)),
        sql`EXISTS (SELECT 1 FROM automation_runs r WHERE r.id = ${resultId}
          AND r.policy_id = ${runQueue.targetId} AND r.mode = 'enforce' AND r.ended_at IS NULL)`,
      ))
      .returning({ id: runQueue.id }).get();
  },

  setResult(id: string, resultId: string, fence: Fence): void {
    getDb().update(runQueue).set({ resultId }).where(this.fenced(id, fence)).run();
  },

  /** Mark done. False when the attempt no longer holds the row (its lease ran out). */
  complete(id: string, fence: Fence, now: Date = new Date()): boolean {
    return (
      changesOf(
        getDb()
          .update(runQueue)
          .set({ status: "done", finishedAt: iso(now), leaseOwner: null, leaseExpiresAt: null })
          .where(this.fenced(id, fence))
          .run(),
      ) > 0
    );
  },

  /**
   * Record a failed attempt. Retryable failures go back to the queue after
   * `backoffMs` while attempts remain; anything else is final.
   */
  fail(
    id: string,
    fence: Fence,
    opts: { error: string; errorCode?: string | null; retryable: boolean; backoffMs: number; now?: Date },
  ): RunQueueItem | undefined {
    const now = opts.now ?? new Date();
    return getRawDb().transaction(() => {
      const row = this.findById(id);
      if (!row || row.leaseOwner !== fence.owner || row.attempts !== fence.attempt || row.status !== "running") return row;
      const retry = opts.retryable && row.attempts < row.maxAttempts;
      const interrupted = !retry && interruptEnforce(row, iso(now));
      return getDb()
        .update(runQueue)
        .set(
          retry
            ? {
                status: "queued",
                availableAt: iso(new Date(now.getTime() + opts.backoffMs)),
                leaseOwner: null,
                leaseExpiresAt: null,
                lastError: opts.error,
              }
            : {
                status: "failed",
                finishedAt: iso(now),
                leaseOwner: null,
                leaseExpiresAt: null,
                lastError: interrupted ? INTERRUPTED_ENFORCE : opts.error,
                errorCode: interrupted ? "ConflictError" : opts.errorCode ?? null,
              },
        )
        .where(this.fenced(id, fence))
        .returning()
        .get();
    }).immediate();
  },

  /**
   * Running rows whose lease ran out (their worker stopped or crashed): queue
   * them again while attempts remain, otherwise mark them failed.
   */
  recoverExpired(now: Date = new Date()): { requeued: RunQueueItem[]; failed: RunQueueItem[] } {
    const db = getRawDb();
    const nowIso = iso(now);
    const tx = db.transaction(() => {
      const requeued = (
        db
          .query(
            `UPDATE run_queue
                SET status = 'queued', available_at = ?1, lease_owner = NULL, lease_expires_at = NULL,
                    last_error = 'The worker running this stopped before it finished; retrying.'
              WHERE status = 'running' AND lease_expires_at <= ?1 AND attempts < max_attempts
          RETURNING *`,
          )
          .all(nowIso) as Record<string, unknown>[]
      ).map(fromRaw);
      const failed = (
        db
          .query(
            `UPDATE run_queue
                SET status = 'failed', finished_at = ?1, lease_owner = NULL, lease_expires_at = NULL,
                    last_error = 'The worker running this stopped before it finished, and no retries are left.'
              WHERE status = 'running' AND lease_expires_at <= ?1
          RETURNING *`,
          )
          .all(nowIso) as Record<string, unknown>[]
      ).map(fromRaw);
      for (const item of failed) {
        if (!interruptEnforce(item, nowIso)) continue;
        db.query("UPDATE run_queue SET last_error = ?2, error_code = 'ConflictError' WHERE id = ?1")
          .run(item.id, INTERRUPTED_ENFORCE);
        item.lastError = INTERRUPTED_ENFORCE;
        item.errorCode = "ConflictError";
      }
      return { requeued, failed };
    });
    return tx.immediate();
  },

  /** Queue depth for the health endpoint. */
  stats(now: Date = new Date()): { queued: number; running: number; runningAgents: number; failed24h: number } {
    const db = getRawDb();
    const dayAgo = iso(new Date(now.getTime() - 86_400_000));
    const r = db
      .query(
        `SELECT
           SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
           SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running,
           SUM(CASE WHEN status = 'running' AND kind = 'agent' THEN 1 ELSE 0 END) AS running_agents,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_24h
         FROM run_queue WHERE status IN ('queued', 'running') OR finished_at > ?1`,
      )
      .get(dayAgo) as Record<string, number | null>;
    return {
      queued: r.queued ?? 0,
      running: r.running ?? 0,
      runningAgents: r.running_agents ?? 0,
      failed24h: r.failed_24h ?? 0,
    };
  },

  recent(limit = 50): RunQueueItem[] {
    return getDb().select().from(runQueue).orderBy(desc(runQueue.createdAt)).limit(limit).all();
  },

  /** Retention: delete finished rows older than `before`. */
  pruneFinished(before: string): number {
    const res = getDb()
      .delete(runQueue)
      .where(and(inArray(runQueue.status, ["done", "failed"]), lt(runQueue.finishedAt, before)))
      .run();
    return changesOf(res);
  },
};

export const workerHeartbeatsDao = {
  beat(input: { id: string; role: string; pid: number; hostname: string; startedAt: string }, now: Date = new Date()): void {
    getDb()
      .insert(workerHeartbeats)
      .values({ ...input, seenAt: iso(now) })
      .onConflictDoUpdate({ target: workerHeartbeats.id, set: { seenAt: iso(now) } })
      .run();
  },

  /** Workers seen within `withinMs`. */
  live(withinMs: number, now: Date = new Date()): WorkerHeartbeat[] {
    return getDb()
      .select()
      .from(workerHeartbeats)
      .where(gt(workerHeartbeats.seenAt, iso(new Date(now.getTime() - withinMs))))
      .all();
  },

  remove(id: string): void {
    getDb().delete(workerHeartbeats).where(eq(workerHeartbeats.id, id)).run();
  },

  /** Drop rows of workers not seen for `olderThanMs` (they stopped long ago). */
  pruneStale(olderThanMs: number, now: Date = new Date()): number {
    const res = getDb()
      .delete(workerHeartbeats)
      .where(lt(workerHeartbeats.seenAt, iso(new Date(now.getTime() - olderThanMs))))
      .run();
    return changesOf(res);
  },
};
