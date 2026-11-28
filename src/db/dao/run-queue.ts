import { and, desc, eq, gt, inArray, lt } from "drizzle-orm";
import { getDb, getRawDb } from "../client";
import {
  runQueue,
  workerHeartbeats,
  type RunQueueItem,
  type RunQueueKind,
  type WorkerHeartbeat,
} from "../schema";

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
  now?: Date;
}

export interface ClaimInput {
  owner: string;
  leaseMs: number;
  caps: Record<RunClass, number>;
  now?: Date;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

/** Map a raw run_queue row (snake_case, JSON text) to the Drizzle shape. */
function fromRaw(r: Record<string, unknown>): RunQueueItem {
  return {
    id: r.id as string,
    kind: r.kind as RunQueueKind,
    targetId: r.target_id as string,
    payload: JSON.parse((r.payload as string) || "{}") as Record<string, unknown>,
    status: r.status as RunQueueItem["status"],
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
   * or running row (the partial unique index is the cross-process per-job lock).
   */
  enqueue(input: EnqueueInput): RunQueueItem | null {
    const now = iso(input.now ?? new Date());
    try {
      return getDb()
        .insert(runQueue)
        .values({
          id: crypto.randomUUID(),
          kind: input.kind,
          targetId: input.targetId,
          payload: input.payload ?? {},
          status: "queued",
          attempts: 0,
          maxAttempts: input.maxAttempts ?? 3,
          availableAt: now,
          createdAt: now,
        })
        .returning()
        .get();
    } catch (err) {
      if (isUniqueViolation(err)) return null;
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
            ORDER BY available_at, created_at LIMIT 1`,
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

  /** Extend the lease of rows this worker still holds. Returns how many were renewed. */
  renew(ids: string[], owner: string, leaseMs: number, now: Date = new Date()): number {
    if (ids.length === 0) return 0;
    const res = getDb()
      .update(runQueue)
      .set({ leaseExpiresAt: iso(new Date(now.getTime() + leaseMs)) })
      .where(and(inArray(runQueue.id, ids), eq(runQueue.leaseOwner, owner), eq(runQueue.status, "running")))
      .run();
    return changesOf(res);
  },

  setResult(id: string, resultId: string): void {
    getDb().update(runQueue).set({ resultId }).where(eq(runQueue.id, id)).run();
  },

  complete(id: string, owner: string, now: Date = new Date()): void {
    getDb()
      .update(runQueue)
      .set({ status: "done", finishedAt: iso(now), leaseOwner: null, leaseExpiresAt: null })
      .where(and(eq(runQueue.id, id), eq(runQueue.leaseOwner, owner)))
      .run();
  },

  /**
   * Record a failed attempt. Retryable failures go back to the queue after
   * `backoffMs` while attempts remain; anything else is final.
   */
  fail(
    id: string,
    owner: string,
    opts: { error: string; errorCode?: string | null; retryable: boolean; backoffMs: number; now?: Date },
  ): RunQueueItem | undefined {
    const now = opts.now ?? new Date();
    const row = this.findById(id);
    if (!row || row.leaseOwner !== owner) return row;
    const retry = opts.retryable && row.attempts < row.maxAttempts;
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
              lastError: opts.error,
              errorCode: opts.errorCode ?? null,
            },
      )
      .where(eq(runQueue.id, id))
      .returning()
      .get();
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
