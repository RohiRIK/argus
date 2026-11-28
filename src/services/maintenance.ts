import { getRawDb } from "@/db/client";
import { auditDao } from "@/db/dao/audit";
import { settingsDao } from "@/db/dao/settings";
import { logger } from "@/lib/logger";
import { createDbBackup, listBackups, type BackupResult } from "./db-backup";
import { pruneHistory, type RetentionResult } from "./retention";
import { remoteBackupService } from "./backup-remote/config";
import { uploadSnapshot, type UploadOutcome } from "./backup-remote/upload";

/**
 * Daily housekeeping: snapshot the database, copy it off-server when remote
 * storage is set up (Settings → Backups), then delete history past the
 * retention window. The snapshot runs first, so a retention bug can always be
 * undone from the copy taken minutes before. Each step is recorded in the audit
 * log; a failed step never stops the other.
 */

/** Daily at 03:17 in the Argus timezone (off the hour, away from report presets). */
export const MAINTENANCE_CRON = "17 3 * * *";

export interface MaintenanceResult {
  backup: BackupResult | null;
  backupError: string | null;
  /** Null when remote storage is off or there was no snapshot to send. */
  upload: UploadOutcome | null;
  uploadError: string | null;
  retention: RetentionResult | null;
  retentionError: string | null;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function runMaintenance(now: Date = new Date()): Promise<MaintenanceResult> {
  const result: MaintenanceResult = {
    backup: null,
    backupError: null,
    upload: null,
    uploadError: null,
    retention: null,
    retentionError: null,
  };

  try {
    result.backup = createDbBackup("daily", now);
    if (result.backup) {
      auditDao.record({
        action: "maintenance.backup",
        outcome: "success",
        detail: { file: result.backup.path, bytes: result.backup.bytes, rotated: result.backup.removed.length },
      });
    }
  } catch (err) {
    result.backupError = message(err);
    logger.error("maintenance: database backup failed", { error: result.backupError });
    try {
      auditDao.record({ action: "maintenance.backup", outcome: "error", detail: { error: result.backupError } });
    } catch {
      // the audit write can fail for the same reason (disk full); the log line above stands
    }
  }

  if (result.backup && remoteBackupService.isActive()) {
    try {
      // uploadSnapshot records success and failure itself (integration status + audit).
      result.upload = await uploadSnapshot(result.backup.path);
    } catch (err) {
      result.uploadError = message(err);
      logger.error("maintenance: off-server backup upload failed", { error: result.uploadError });
    }
  }

  try {
    result.retention = pruneHistory(settingsDao.get().retentionDays, now);
    // Refresh planner statistics after large deletes (cheap; no-op when nothing changed).
    getRawDb().exec("PRAGMA optimize;");
    auditDao.record({
      action: "maintenance.retention",
      outcome: "success",
      detail: { retentionDays: result.retention.retentionDays, deleted: result.retention.deleted },
    });
  } catch (err) {
    result.retentionError = message(err);
    logger.error("maintenance: history cleanup failed", { error: result.retentionError });
    try {
      auditDao.record({ action: "maintenance.retention", outcome: "error", detail: { error: result.retentionError } });
    } catch {
      // see above
    }
  }

  return result;
}

/** True when no daily snapshot exists from the last 24 hours (e.g. the host was off at 03:17). */
export function dailyBackupDue(now: Date = new Date()): boolean {
  const last = listBackups().find((b) => b.reason === "daily");
  return !last || now.getTime() - Date.parse(last.takenAt) >= 24 * 3_600_000;
}
