/**
 * Run worker entrypoint (`bun run worker`): the scheduler and the run queue,
 * without the web UI. Docker Compose runs it as the `argus-worker` service from
 * the same image and volume as the web container (review findings 2, 14, 16).
 *
 * The web container applies migrations at start; compose starts this one after
 * the web container is healthy, so the schema is always current here.
 *
 * Health: touches ARGUS_WORKER_HEARTBEAT_FILE (default /tmp/argus-worker.alive)
 * on every beat; `bun run worker --check` exits 0 while it is fresh.
 */
import { statSync, writeFileSync } from "node:fs";

const HEARTBEAT_FILE = process.env.ARGUS_WORKER_HEARTBEAT_FILE || "/tmp/argus-worker.alive";
const STALE_MS = 60_000;
/** How long SIGTERM waits for runs in progress before exiting (compose stop_grace_period is longer). */
const SHUTDOWN_GRACE_MS = Number(process.env.ARGUS_WORKER_SHUTDOWN_GRACE_MS || 25_000);

if (process.argv.includes("--check")) {
  try {
    const age = Date.now() - statSync(HEARTBEAT_FILE).mtimeMs;
    process.exit(age < STALE_MS ? 0 : 1);
  } catch {
    process.exit(1);
  }
}

process.env.ARGUS_PROCESS_ROLE = "worker";

const { getEnv } = await import("../src/config/env");
const { ensureBackgroundStarted, stopBackground } = await import("../src/services/worker");
const { closeDb, getRawDb } = await import("../src/db/client");

const env = getEnv();
const log = (msg: string) => console.log(`[argus] ${msg}`);

// Refuse to start on a database the web container has not migrated yet.
const hasQueue = getRawDb().query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'run_queue'").get();
if (!hasQueue) {
  console.error("[argus] worker: the database has no run_queue table yet. Run `bun run db:migrate` (the web container does this at start).");
  process.exit(1);
}

log(`worker starting (db ${env.ARGUS_DB_PATH}, env ${env.ARGUS_ENV})`);
ensureBackgroundStarted();

const touch = () => {
  try {
    writeFileSync(HEARTBEAT_FILE, new Date().toISOString());
  } catch {
    // a read-only /tmp only disables the container healthcheck
  }
};
touch();
const alive = setInterval(touch, 10_000);

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    log(`worker: ${sig} received, finishing runs in progress (up to ${Math.round(SHUTDOWN_GRACE_MS / 1000)}s)`);
    clearInterval(alive);
    void stopBackground(SHUTDOWN_GRACE_MS).finally(() => {
      closeDb();
      process.exit(0);
    });
  });
}

// Keep the process alive (the worker's own timers are unref'd).
setInterval(() => undefined, 1 << 30);
