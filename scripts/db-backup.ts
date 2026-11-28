/**
 * Take a database snapshot now, or list the existing ones.
 *
 *   bun run db:backup          # snapshot into the backup directory (keeps the newest 3 manual ones)
 *   bun run db:backup --list   # list snapshots, newest first
 *
 * In the container: docker exec argus bun run db:backup
 * Restore: stop Argus, copy a snapshot over the database file (and delete any
 * argus.db-wal / argus.db-shm next to it), start Argus with the SAME master key.
 */
import { closeDb } from "../src/db/client";
import { backupDir, createDbBackup, listBackups } from "../src/services/db-backup";

const log = (msg: string) => console.log(`[argus] ${msg}`);

try {
  if (process.argv.includes("--list")) {
    const all = listBackups();
    log(`${all.length} snapshot(s) in ${backupDir()}`);
    for (const b of all) log(`  ${b.takenAt}  ${b.reason.padEnd(11)}  ${(b.bytes / 1024).toFixed(0).padStart(8)} KiB  ${b.name}`);
  } else {
    const r = createDbBackup("manual");
    if (!r) log("in-memory database: nothing to back up");
    else log(`snapshot written: ${r.path} (${(r.bytes / 1024).toFixed(0)} KiB)${r.removed.length ? `, removed ${r.removed.length} older` : ""}`);
  }
} catch (err) {
  console.error("[argus] backup failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  closeDb();
}
