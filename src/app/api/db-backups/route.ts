import { ok, fail } from "@/lib/api";
import { backupDir, createDbBackup, keepFor, listBackups } from "@/services/db-backup";
import { MAINTENANCE_CRON } from "@/services/maintenance";
import { remoteBackupService } from "@/services/backup-remote/config";
import { uploadSnapshot } from "@/services/backup-remote/upload";
import { auditDao } from "@/db/dao/audit";
import { USER_HEADER } from "@/lib/auth/access";

export const dynamic = "force-dynamic";

function view() {
  return {
    dir: backupDir(),
    schedule: MAINTENANCE_CRON,
    keepDaily: keepFor("daily"),
    snapshots: listBackups().map(({ name, reason, takenAt, bytes }) => ({ name, reason, takenAt, bytes })),
    remote: remoteBackupService.view(),
  };
}

/** GET /api/db-backups — local snapshots and remote storage settings (no secrets). Admin only (proxy). */
export async function GET() {
  try {
    return ok(view());
  } catch (err) {
    return fail(err);
  }
}

/** POST /api/db-backups — take a snapshot now, and copy it off-server when remote storage is on. */
export async function POST(req: Request) {
  try {
    const actor = req.headers.get(USER_HEADER) ?? "unknown";
    const snap = createDbBackup("manual");
    if (snap) {
      auditDao.record({ action: "maintenance.backup", outcome: "success", detail: { actor, file: snap.path, bytes: snap.bytes, manual: true } });
    }
    let upload: { object: string; bytes: number } | null = null;
    let uploadError: string | null = null;
    if (snap && remoteBackupService.isActive()) {
      try {
        upload = await uploadSnapshot(snap.path);
      } catch (err) {
        uploadError = err instanceof Error ? err.message : String(err);
      }
    }
    return ok({ ...view(), taken: snap ? { name: snap.path.split("/").pop(), bytes: snap.bytes } : null, upload, uploadError });
  } catch (err) {
    return fail(err);
  }
}
