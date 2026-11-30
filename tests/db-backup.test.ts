import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";

const dir = mkdtempSync(join(tmpdir(), "argus-backup-"));
process.env.ARGUS_DB_PATH = join(dir, "argus.db");
process.env.ARGUS_MASTER_KEY = "b".repeat(64);
process.env.ARGUS_BACKUP_KEEP = "2";
delete process.env.ARGUS_BACKUP_DIR;

const { closeDb, getRawDb } = await import("../src/db/client");
const { runMigrations, pendingMigrationCount, backupBeforeMigrate } = await import("../src/db/migrate");
const { jobsDao } = await import("../src/db/dao/jobs");
const { backupDir, createDbBackup, listBackups } = await import("../src/services/db-backup");
const { runMaintenance, dailyBackupDue } = await import("../src/services/maintenance");

beforeAll(() => {
  runMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("database backups", () => {
  test("defaults to backups/ next to the database", () => {
    expect(backupDir()).toBe(join(dir, "backups"));
  });

  test("a snapshot is a complete, readable copy with owner-only permissions", () => {
    jobsDao.create({ name: "in-backup", reportType: "sign-in-anomalies", scheduleType: "preset", schedulePreset: "daily", recipients: [] });
    const r = createDbBackup("manual", new Date("2026-01-01T00:00:00Z"));
    expect(r).not.toBeNull();
    expect(r!.path).toBe(join(dir, "backups", "argus-20260101T000000Z-manual.db"));
    expect(statSync(r!.path).mode & 0o777).toBe(0o600);

    const copy = new Database(r!.path, { readonly: true });
    const row = copy.query("SELECT name FROM jobs WHERE name = 'in-backup'").get() as { name: string } | null;
    copy.close();
    expect(row?.name).toBe("in-backup");
  });

  test("daily snapshots rotate to ARGUS_BACKUP_KEEP, other reasons are untouched", () => {
    for (let d = 1; d <= 4; d++) createDbBackup("daily", new Date(`2026-02-0${d}T03:17:00Z`));
    const daily = listBackups().filter((b) => b.reason === "daily");
    expect(daily.map((b) => b.takenAt)).toEqual(["2026-02-04T03:17:00Z", "2026-02-03T03:17:00Z"]);
    expect(listBackups().some((b) => b.reason === "manual")).toBe(true);
  });

  test("two snapshots in the same second do not overwrite each other", () => {
    const at = new Date("2026-03-01T00:00:00Z");
    const a = createDbBackup("manual", at)!;
    const b = createDbBackup("manual", at)!;
    expect(a.path).not.toBe(b.path);
  });

  test("ignores unrelated files in the backup directory", () => {
    writeFileSync(join(backupDir(), "notes.txt"), "x");
    expect(listBackups().every((b) => b.name.startsWith("argus-"))).toBe(true);
  });

  test("no pre-migrate snapshot when the schema is current", () => {
    expect(pendingMigrationCount()).toBe(0);
    expect(backupBeforeMigrate()).toBeNull();
  });

  test("snapshots before migrating when migrations are pending", () => {
    const raw = getRawDb();
    const last = raw.query("SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1").get() as {
      hash: string;
      created_at: number;
    };
    raw.query("DELETE FROM __drizzle_migrations WHERE created_at = ?1").run(last.created_at);
    try {
      expect(pendingMigrationCount()).toBe(1);
      const path = backupBeforeMigrate();
      expect(path).toContain("-pre-migrate.db");
    } finally {
      raw.query("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?1, ?2)").run(last.hash, last.created_at);
    }
    expect(pendingMigrationCount()).toBe(0);
  });

  test("maintenance snapshots, then prunes, and records both", async () => {
    const r = await runMaintenance(new Date("2026-04-01T03:17:00Z"));
    expect(r.backupError).toBeNull();
    expect(r.retentionError).toBeNull();
    expect(r.upload).toBeNull(); // remote storage not set up
    expect(r.backup?.path).toContain("-daily.db");
    expect(r.retention?.retentionDays).toBe(90);
    expect(dailyBackupDue(new Date("2026-04-01T12:00:00Z"))).toBe(false);
    expect(dailyBackupDue(new Date("2026-04-02T04:00:00Z"))).toBe(true);
  });
});
