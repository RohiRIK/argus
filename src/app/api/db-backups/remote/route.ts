import { z } from "zod";
import { ok, fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";
import { USER_HEADER } from "@/lib/auth/access";
import { remoteBackupService } from "@/services/backup-remote/config";

export const dynamic = "force-dynamic";

const saveSchema = z.object({
  provider: z.enum(["s3", "azure"]),
  enabled: z.boolean(),
  prefix: z.string().max(200).optional(),
  encrypt: z.boolean().optional(),
  s3: z
    .object({
      bucket: z.string().max(255),
      region: z.string().max(64).optional(),
      endpoint: z.string().max(500).nullable().optional(),
      accessKeyId: z.string().max(256).optional(),
      secretAccessKey: z.string().max(512).optional(),
    })
    .optional(),
  azure: z
    .object({
      containerUrl: z.string().max(2000),
      sasToken: z.string().max(4000).optional(),
    })
    .optional(),
});

/** PUT /api/db-backups/remote — save remote storage settings; new credentials go to the vault. Admin only. */
export async function PUT(req: Request) {
  try {
    const body = await parseBody(req, saveSchema);
    remoteBackupService.save(body, req.headers.get(USER_HEADER) ?? "unknown");
    return ok(remoteBackupService.view());
  } catch (err) {
    return fail(err);
  }
}

/** DELETE /api/db-backups/remote — stop uploading and delete the stored credentials. Admin only. */
export async function DELETE(req: Request) {
  try {
    remoteBackupService.remove(req.headers.get(USER_HEADER) ?? "unknown");
    return ok(remoteBackupService.view());
  } catch (err) {
    return fail(err);
  }
}
