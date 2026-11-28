import { integrationsDao } from "@/db/dao/integrations";
import { auditDao } from "@/db/dao/audit";
import { vaultService } from "@/services/vault/vault";
import { ValidationError } from "@/lib/errors";

/**
 * Off-server copies of the database snapshots (Settings → Backups).
 *
 * Non-secret settings live on the `backup-remote` integration row; credentials
 * live in the vault. Argus only ever WRITES objects: it never lists, reads or
 * deletes them, so the credential it holds can be write-only, and old copies are
 * expired by the storage side (an S3 lifecycle rule / Azure lifecycle policy).
 *
 * Providers:
 *  - `s3`: Amazon S3 or anything S3-compatible (Cloudflare R2, Backblaze B2,
 *    Wasabi, MinIO…): bucket + region (+ endpoint for non-AWS) and an access key
 *    allowed `s3:PutObject` on the bucket/prefix.
 *  - `azure`: Azure Blob Storage: a container URL and a container SAS token
 *    with Create + Write permission only.
 */

export const REMOTE_BACKUP_INTEGRATION = "backup-remote";

export const VAULT_S3_ACCESS_KEY_ID = "backup_s3_access_key_id";
export const VAULT_S3_SECRET_ACCESS_KEY = "backup_s3_secret_access_key";
export const VAULT_AZURE_SAS = "backup_azure_sas";
const ALL_VAULT_KEYS = [VAULT_S3_ACCESS_KEY_ID, VAULT_S3_SECRET_ACCESS_KEY, VAULT_AZURE_SAS];

export type RemoteProvider = "s3" | "azure";

export interface S3Settings {
  bucket: string;
  region: string;
  /** Only for S3-compatible services; null = AWS. */
  endpoint: string | null;
}

export interface AzureSettings {
  /** https://<account>.blob.core.windows.net/<container> (no SAS). */
  containerUrl: string;
}

export interface LastUpload {
  at: string;
  ok: boolean;
  object: string | null;
  bytes: number | null;
  error: string | null;
}

export interface RemoteBackupConfig {
  enabled: boolean;
  provider: RemoteProvider | null;
  /** Object name prefix (folder), e.g. "argus/". */
  prefix: string;
  /** Encrypt with a key derived from ARGUS_MASTER_KEY before upload. */
  encrypt: boolean;
  s3: S3Settings | null;
  azure: AzureSettings | null;
  lastUpload: LastUpload | null;
}

export interface RemoteBackupView extends RemoteBackupConfig {
  /** Which credentials are stored (values are never returned). */
  credentials: { s3AccessKey: boolean; s3Secret: boolean; azureSas: boolean };
  configured: boolean;
}

export interface SaveRemoteInput {
  provider: RemoteProvider;
  enabled: boolean;
  prefix?: string;
  encrypt?: boolean;
  s3?: { bucket: string; region?: string; endpoint?: string | null; accessKeyId?: string; secretAccessKey?: string };
  azure?: { containerUrl: string; sasToken?: string };
}

function row() {
  return (
    integrationsDao.findByProvider(REMOTE_BACKUP_INTEGRATION) ??
    integrationsDao.upsert(REMOTE_BACKUP_INTEGRATION, { name: "Remote backup storage", status: "disconnected" })
  );
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function readConfig(raw: Record<string, unknown>): RemoteBackupConfig {
  const s3 = raw.s3 as Record<string, unknown> | undefined;
  const az = raw.azure as Record<string, unknown> | undefined;
  const lu = raw.lastUpload as Partial<LastUpload> | undefined;
  return {
    enabled: raw.enabled === true,
    provider: raw.provider === "s3" || raw.provider === "azure" ? raw.provider : null,
    prefix: typeof raw.prefix === "string" ? raw.prefix : "argus/",
    encrypt: raw.encrypt !== false,
    s3: s3 && str(s3.bucket) ? { bucket: str(s3.bucket)!, region: str(s3.region) ?? "us-east-1", endpoint: str(s3.endpoint) } : null,
    azure: az && str(az.containerUrl) ? { containerUrl: str(az.containerUrl)! } : null,
    lastUpload:
      lu && typeof lu.at === "string"
        ? { at: lu.at, ok: lu.ok === true, object: lu.object ?? null, bytes: lu.bytes ?? null, error: lu.error ?? null }
        : null,
  };
}

/** "argus/", "backups/argus/" … : no leading slash, exactly one trailing slash, or empty. */
export function normalizePrefix(raw: string | undefined): string {
  const p = (raw ?? "argus/").trim().replace(/^\/+/u, "").replace(/\/+$/u, "");
  if (p.includes("..") || /[\\?#]/u.test(p)) {
    throw new ValidationError("Use a plain folder name for the prefix.", { prefix: "No .., \\, ? or #" });
  }
  return p ? `${p}/` : "";
}

function httpUrl(raw: string, field: string, label: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new ValidationError(`${label} must be a URL.`, { [field]: "Not a valid URL" });
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new ValidationError(`${label} must start with https://`, { [field]: "https:// required" });
  }
  if (u.username || u.password) throw new ValidationError(`${label} must not contain credentials.`, { [field]: "No user:password@" });
  return u;
}

/** Accepts the container URL with or without a SAS query; returns [url without query, sas or null]. */
export function splitContainerUrl(raw: string): [string, string | null] {
  const u = httpUrl(raw, "containerUrl", "Container URL");
  if (u.protocol !== "https:") throw new ValidationError("Container URL must start with https://", { containerUrl: "https:// required" });
  const sas = u.search.length > 1 ? u.search.slice(1) : null;
  u.search = "";
  u.hash = "";
  const path = u.pathname.replace(/\/+$/u, "");
  if (!path || path === "/" || path.split("/").filter(Boolean).length !== 1) {
    throw new ValidationError("Use the container's URL, e.g. https://myaccount.blob.core.windows.net/argus-backups", {
      containerUrl: "Account URL + one container name",
    });
  }
  return [`${u.origin}${path}`, sas];
}

export function normalizeSas(raw: string): string {
  const s = raw.trim().replace(/^\?/u, "");
  if (!/(^|&)sig=/u.test(s)) throw new ValidationError("That doesn't look like a SAS token (no sig=).", { sasToken: "Paste the SAS token" });
  return s;
}

export const remoteBackupService = {
  get(): RemoteBackupConfig {
    return readConfig(row().config);
  },

  view(): RemoteBackupView {
    const cfg = this.get();
    const credentials = {
      s3AccessKey: vaultService.has(VAULT_S3_ACCESS_KEY_ID),
      s3Secret: vaultService.has(VAULT_S3_SECRET_ACCESS_KEY),
      azureSas: vaultService.has(VAULT_AZURE_SAS),
    };
    return { ...cfg, credentials, configured: this.isConfigured(cfg, credentials) };
  },

  isConfigured(cfg?: RemoteBackupConfig, c?: RemoteBackupView["credentials"]): boolean {
    const conf = cfg ?? readConfig(row().config);
    const creds = c ?? {
      s3AccessKey: vaultService.has(VAULT_S3_ACCESS_KEY_ID),
      s3Secret: vaultService.has(VAULT_S3_SECRET_ACCESS_KEY),
      azureSas: vaultService.has(VAULT_AZURE_SAS),
    };
    if (conf.provider === "s3") return Boolean(conf.s3 && creds.s3AccessKey && creds.s3Secret);
    if (conf.provider === "azure") return Boolean(conf.azure && creds.azureSas);
    return false;
  },

  /** True when uploads should happen after each snapshot. */
  isActive(): boolean {
    const cfg = this.get();
    return cfg.enabled && this.isConfigured(cfg);
  },

  save(input: SaveRemoteInput, actor: string): RemoteBackupConfig {
    const prev = this.get();
    const next: RemoteBackupConfig = {
      ...prev,
      provider: input.provider,
      enabled: input.enabled,
      prefix: normalizePrefix(input.prefix ?? prev.prefix),
      encrypt: input.encrypt ?? prev.encrypt,
    };
    const secrets: Array<[string, string]> = [];

    if (input.provider === "s3") {
      const s = input.s3;
      if (!s?.bucket?.trim()) throw new ValidationError("Enter the bucket name.", { bucket: "Required" });
      if (!/^[a-z0-9][a-z0-9.\-_]{1,254}$/iu.test(s.bucket.trim())) throw new ValidationError("That isn't a valid bucket name.", { bucket: "Letters, digits, dots and dashes" });
      const endpoint = s.endpoint?.trim() ? httpUrl(s.endpoint, "endpoint", "Endpoint").origin : null;
      next.s3 = { bucket: s.bucket.trim(), region: s.region?.trim() || (endpoint ? "auto" : "us-east-1"), endpoint };
      if (s.accessKeyId?.trim()) secrets.push([VAULT_S3_ACCESS_KEY_ID, s.accessKeyId.trim()]);
      if (s.secretAccessKey?.trim()) secrets.push([VAULT_S3_SECRET_ACCESS_KEY, s.secretAccessKey.trim()]);
      const hasId = secrets.some(([k]) => k === VAULT_S3_ACCESS_KEY_ID) || vaultService.has(VAULT_S3_ACCESS_KEY_ID);
      const hasSecret = secrets.some(([k]) => k === VAULT_S3_SECRET_ACCESS_KEY) || vaultService.has(VAULT_S3_SECRET_ACCESS_KEY);
      if (!hasId) throw new ValidationError("Enter the access key ID.", { accessKeyId: "Required" });
      if (!hasSecret) throw new ValidationError("Enter the secret access key.", { secretAccessKey: "Required" });
    } else {
      const a = input.azure;
      if (!a?.containerUrl?.trim()) throw new ValidationError("Enter the container URL.", { containerUrl: "Required" });
      const [url, sasInUrl] = splitContainerUrl(a.containerUrl);
      next.azure = { containerUrl: url };
      const sas = a.sasToken?.trim() ? normalizeSas(a.sasToken) : sasInUrl ? normalizeSas(sasInUrl) : null;
      if (sas) secrets.push([VAULT_AZURE_SAS, sas]);
      if (!sas && !vaultService.has(VAULT_AZURE_SAS)) throw new ValidationError("Enter the SAS token.", { sasToken: "Required" });
    }

    for (const [k, v] of secrets) vaultService.set(k, v);
    const changed = JSON.stringify({ ...prev, lastUpload: null }) !== JSON.stringify({ ...next, lastUpload: null }) || secrets.length > 0;
    integrationsDao.upsert(REMOTE_BACKUP_INTEGRATION, {
      config: { ...next },
      ...(changed ? { status: "disconnected" as const, errorMessage: null } : {}),
    });
    auditDao.record({
      action: "backup.remote_saved",
      provider: REMOTE_BACKUP_INTEGRATION,
      outcome: "success",
      detail: {
        actor,
        provider: next.provider,
        enabled: next.enabled,
        encrypt: next.encrypt,
        target: next.provider === "s3" ? `${next.s3?.endpoint ?? "aws"}/${next.s3?.bucket}` : next.azure?.containerUrl,
        credentialsChanged: secrets.map(([k]) => k),
      },
    });
    return next;
  },

  /** Turn off uploads and delete the stored credentials. */
  remove(actor: string): void {
    for (const k of ALL_VAULT_KEYS) vaultService.remove(k);
    integrationsDao.upsert(REMOTE_BACKUP_INTEGRATION, {
      status: "disconnected",
      errorMessage: null,
      config: { ...this.get(), enabled: false, provider: null, s3: null, azure: null },
    });
    auditDao.record({ action: "backup.remote_removed", provider: REMOTE_BACKUP_INTEGRATION, outcome: "success", detail: { actor } });
  },

  recordUpload(result: LastUpload): void {
    integrationsDao.upsert(REMOTE_BACKUP_INTEGRATION, {
      status: result.ok ? "connected" : "error",
      errorMessage: result.ok ? null : result.error,
      lastHealthCheck: result.at,
      config: { ...this.get(), lastUpload: result },
    });
  },

  recordTest(ok: boolean, error: string | null): void {
    integrationsDao.upsert(REMOTE_BACKUP_INTEGRATION, {
      status: ok ? "connected" : "error",
      errorMessage: ok ? null : error,
      lastHealthCheck: new Date().toISOString(),
    });
  },
};
