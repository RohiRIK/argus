import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getEnv } from "@/config/env";
import { getRawDb } from "@/db/client";

/**
 * Whole-database snapshots (review finding 1).
 *
 * `VACUUM INTO` writes a consistent, compacted copy of the live SQLite database
 * while Argus keeps running (WAL readers and writers are not blocked for long).
 * The copy holds everything: history, audit, automation rollback data and the
 * vault. Vault values stay AES-256-GCM encrypted, so a snapshot is only
 * restorable with the same ARGUS_MASTER_KEY — keep that key somewhere else.
 *
 * Files: `<backup dir>/argus-<UTC timestamp>-<reason>.db`, mode 0600. Each reason
 * keeps its own newest N files; older ones are deleted after a successful write.
 */

export type BackupReason = "daily" | "pre-migrate" | "manual";

export interface BackupResult {
  path: string;
  bytes: number;
  /** Older snapshots of the same reason that were deleted. */
  removed: string[];
}

const FILE_RE = /^argus-(\d{8}T\d{6}Z)-(daily|pre-migrate|manual)\.db$/u;

/** How many snapshots each reason keeps. Daily follows ARGUS_BACKUP_KEEP. */
export function keepFor(reason: BackupReason): number {
  if (reason === "daily") return getEnv().ARGUS_BACKUP_KEEP;
  return 3;
}

/** Where snapshots go: ARGUS_BACKUP_DIR, else `backups/` next to the database file. */
export function backupDir(): string {
  const env = getEnv();
  if (env.ARGUS_BACKUP_DIR) return resolve(env.ARGUS_BACKUP_DIR);
  return join(dirname(resolve(env.ARGUS_DB_PATH)), "backups");
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/gu, "").replace(/\.\d{3}Z$/u, "Z");
}

export interface BackupEntry {
  name: string;
  path: string;
  reason: BackupReason;
  takenAt: string;
  bytes: number;
}

/** Snapshots in the backup directory, newest first. */
export function listBackups(dir: string = backupDir()): BackupEntry[] {
  if (!existsSync(dir)) return [];
  const out: BackupEntry[] = [];
  for (const name of readdirSync(dir)) {
    const m = FILE_RE.exec(name);
    if (!m) continue;
    const path = join(dir, name);
    const t = m[1];
    const takenAt = `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(9, 11)}:${t.slice(11, 13)}:${t.slice(13, 15)}Z`;
    out.push({ name, path, reason: m[2] as BackupReason, takenAt, bytes: statSync(path).size });
  }
  return out.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/** Delete all but the newest `keep` snapshots of one reason. Returns the deleted paths. */
export function rotateBackups(reason: BackupReason, keep: number, dir: string = backupDir()): string[] {
  const old = listBackups(dir)
    .filter((b) => b.reason === reason)
    .slice(Math.max(0, keep));
  for (const b of old) rmSync(b.path, { force: true });
  return old.map((b) => b.path);
}

/**
 * Write a snapshot of the open database. Throws on failure (callers decide
 * whether that is fatal). An in-memory database has nothing to back up.
 */
export function createDbBackup(reason: BackupReason, now: Date = new Date()): BackupResult | null {
  if (getEnv().ARGUS_DB_PATH === ":memory:") return null;
  const dir = backupDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let path = join(dir, `argus-${stamp(now)}-${reason}.db`);
  // Two snapshots in the same second (e.g. a manual one right after a restart): don't collide.
  for (let i = 1; existsSync(path); i++) path = join(dir, `argus-${stamp(new Date(now.getTime() + i * 1000))}-${reason}.db`);
  // VACUUM INTO takes a string literal, not a bound parameter.
  getRawDb().exec(`VACUUM INTO '${path.replace(/'/gu, "''")}'`);
  chmodSync(path, 0o600);
  const removed = rotateBackups(reason, keepFor(reason), dir);
  return { path, bytes: statSync(path).size, removed };
}
