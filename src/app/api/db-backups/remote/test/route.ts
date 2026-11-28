import { ok, fail } from "@/lib/api";
import { remoteBackupService } from "@/services/backup-remote/config";
import { testRemoteConnection } from "@/services/backup-remote/upload";

export const dynamic = "force-dynamic";

/** POST /api/db-backups/remote/test — write a small test object with the saved settings. Admin only. */
export async function POST() {
  try {
    const result = await testRemoteConnection();
    return ok({ ...result, remote: remoteBackupService.view() });
  } catch (err) {
    return fail(err);
  }
}
