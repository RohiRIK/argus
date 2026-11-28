import { rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { auditDao } from "@/db/dao/audit";
import { vaultService } from "@/services/vault/vault";
import {
  REMOTE_BACKUP_INTEGRATION,
  VAULT_AZURE_SAS,
  VAULT_S3_ACCESS_KEY_ID,
  VAULT_S3_SECRET_ACCESS_KEY,
  remoteBackupService,
  type LastUpload,
  type RemoteBackupConfig,
} from "./config";
import { encryptFile } from "./encrypt";

/**
 * Upload a snapshot to the configured remote storage. Write-only on purpose:
 * one PUT per object, nothing listed, read or deleted.
 */

/** Azure's single-request Put Blob limit (5000 MiB, service version 2019-12-12+). */
const AZURE_MAX_PUT = 5000 * 1024 * 1024;
const AZURE_API_VERSION = "2021-08-06";
const TIMEOUT_MS = 30 * 60_000;

export interface UploadDeps {
  fetchImpl?: typeof fetch;
}

export interface UploadOutcome {
  object: string;
  bytes: number;
}

/** Remote object name for a local snapshot file. */
export function objectName(cfg: Pick<RemoteBackupConfig, "prefix" | "encrypt">, file: string): string {
  return `${cfg.prefix}${basename(file)}${cfg.encrypt ? ".enc" : ""}`;
}

function s3Client(cfg: RemoteBackupConfig): Bun.S3Client {
  const s3 = cfg.s3!;
  return new Bun.S3Client({
    accessKeyId: vaultService.get(VAULT_S3_ACCESS_KEY_ID),
    secretAccessKey: vaultService.get(VAULT_S3_SECRET_ACCESS_KEY),
    bucket: s3.bucket,
    region: s3.region,
    ...(s3.endpoint ? { endpoint: s3.endpoint } : {}),
  });
}

async function putAzure(cfg: RemoteBackupConfig, object: string, body: Blob, deps: UploadDeps): Promise<void> {
  if (body.size > AZURE_MAX_PUT) throw new Error("Snapshot is larger than 5000 MiB, the Azure single-upload limit.");
  const sas = vaultService.get(VAULT_AZURE_SAS);
  if (!sas) throw new Error("No SAS token stored.");
  const url = `${cfg.azure!.containerUrl}/${object.split("/").map(encodeURIComponent).join("/")}?${sas}`;
  const res = await (deps.fetchImpl ?? fetch)(url, {
    method: "PUT",
    headers: {
      "x-ms-blob-type": "BlockBlob",
      "x-ms-version": AZURE_API_VERSION,
      "content-type": "application/octet-stream",
      "content-length": String(body.size),
    },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 2000);
    const code = /<Code>([^<]+)<\/Code>/u.exec(text)?.[1];
    const hint =
      res.status === 403
        ? " Check that the SAS token has Create and Write permission, hasn't expired, and belongs to this container."
        : res.status === 404
          ? " Check the storage account and container name."
          : "";
    throw new Error(`Azure returned ${res.status}${code ? ` ${code}` : ""}.${hint}`);
  }
}

async function put(cfg: RemoteBackupConfig, object: string, body: Blob, deps: UploadDeps): Promise<void> {
  if (cfg.provider === "s3") {
    try {
      await s3Client(cfg).write(object, body, { type: "application/octet-stream" });
    } catch (err) {
      const e = err as { code?: string; message?: string };
      const hint =
        e.code === "AccessDenied" || e.code === "InvalidAccessKeyId" || e.code === "SignatureDoesNotMatch"
          ? " Check the access key and that it may s3:PutObject on this bucket and prefix."
          : e.code === "NoSuchBucket"
            ? " Check the bucket name, region and endpoint."
            : "";
      throw new Error(`S3 upload failed: ${e.code ?? e.message ?? String(err)}.${hint}`);
    }
    return;
  }
  if (cfg.provider === "azure") return putAzure(cfg, object, body, deps);
  throw new Error("No remote storage configured.");
}

/**
 * Encrypt (when enabled) and upload one snapshot. Records the outcome on the
 * integration row and in the audit log; throws on failure.
 */
export async function uploadSnapshot(path: string, deps: UploadDeps = {}): Promise<UploadOutcome> {
  const cfg = remoteBackupService.get();
  const object = objectName(cfg, path);
  const at = new Date().toISOString();
  const tmp = cfg.encrypt ? join(dirname(path), `.upload-${basename(path)}.enc`) : null;
  try {
    if (!remoteBackupService.isConfigured(cfg)) throw new Error("Remote storage is not fully configured.");
    if (tmp) encryptFile(path, tmp);
    const file = Bun.file(tmp ?? path);
    const bytes = statSync(tmp ?? path).size;
    await put(cfg, object, file, deps);
    const result: LastUpload = { at, ok: true, object, bytes, error: null };
    remoteBackupService.recordUpload(result);
    auditDao.record({
      action: "backup.remote_upload",
      provider: REMOTE_BACKUP_INTEGRATION,
      outcome: "success",
      detail: { provider: cfg.provider, object, bytes, encrypted: cfg.encrypt },
    });
    return { object, bytes };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    remoteBackupService.recordUpload({ at, ok: false, object, bytes: null, error });
    auditDao.record({
      action: "backup.remote_upload",
      provider: REMOTE_BACKUP_INTEGRATION,
      outcome: "error",
      detail: { provider: cfg.provider, object, error },
    });
    throw new Error(error);
  } finally {
    if (tmp) rmSync(tmp, { force: true });
  }
}

/**
 * Prove the settings work by writing a small object (`<prefix>argus-connection-test.txt`).
 * Uses the same write permission as a real upload, nothing more.
 */
export async function testRemoteConnection(deps: UploadDeps = {}): Promise<{ ok: boolean; object: string; error: string | null; latencyMs: number }> {
  const cfg = remoteBackupService.get();
  const object = `${cfg.prefix}argus-connection-test.txt`;
  const started = Date.now();
  try {
    if (!remoteBackupService.isConfigured(cfg)) throw new Error("Save the storage settings and credentials first.");
    await put(cfg, object, new Blob([`Argus connection test ${new Date().toISOString()}\n`]), deps);
    remoteBackupService.recordTest(true, null);
    return { ok: true, object, error: null, latencyMs: Date.now() - started };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    remoteBackupService.recordTest(false, error);
    return { ok: false, object, error, latencyMs: Date.now() - started };
  }
}
