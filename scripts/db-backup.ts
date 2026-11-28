/**
 * Take a database snapshot now, list snapshots, or decrypt an off-server copy.
 *
 *   bun run db:backup                          # snapshot now (keeps the newest 3 manual ones);
 *                                              # also uploads it when Settings → Backups has remote storage on
 *   bun run db:backup --list                   # list local snapshots, newest first
 *   bun run db:backup --decrypt <in.enc> <out.db>   # decrypt a downloaded .db.enc copy (needs the same ARGUS_MASTER_KEY)
 *
 * In the container: docker exec argus bun run db:backup
 * Restore: stop Argus, copy a snapshot over the database file (and delete any
 * argus.db-wal / argus.db-shm next to it), start Argus with the SAME master key.
 */
import { closeDb } from "../src/db/client";
import { backupDir, createDbBackup, listBackups } from "../src/services/db-backup";

const log = (msg: string) => console.log(`[argus] ${msg}`);
const args = process.argv.slice(2);

try {
  if (args[0] === "--decrypt") {
    const [, input, output] = args;
    if (!input || !output) throw new Error("Usage: bun run db:backup --decrypt <in.db.enc> <out.db>");
    const { decryptFile } = await import("../src/services/backup-remote/encrypt");
    decryptFile(input, output);
    log(`decrypted to ${output}`);
  } else if (args.includes("--list")) {
    const all = listBackups();
    log(`${all.length} snapshot(s) in ${backupDir()}`);
    for (const b of all) log(`  ${b.takenAt}  ${b.reason.padEnd(11)}  ${(b.bytes / 1024).toFixed(0).padStart(8)} KiB  ${b.name}`);
  } else {
    const r = createDbBackup("manual");
    if (!r) log("in-memory database: nothing to back up");
    else {
      log(`snapshot written: ${r.path} (${(r.bytes / 1024).toFixed(0)} KiB)${r.removed.length ? `, removed ${r.removed.length} older` : ""}`);
      const { remoteBackupService } = await import("../src/services/backup-remote/config");
      if (remoteBackupService.isActive()) {
        const { uploadSnapshot } = await import("../src/services/backup-remote/upload");
        const up = await uploadSnapshot(r.path);
        log(`uploaded: ${up.object} (${(up.bytes / 1024).toFixed(0)} KiB)`);
      }
    }
  }
} catch (err) {
  console.error("[argus] backup failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  closeDb();
}
