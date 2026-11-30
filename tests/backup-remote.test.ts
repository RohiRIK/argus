import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-remote-"));
process.env.ARGUS_DB_PATH = join(dir, "argus.db");
process.env.ARGUS_MASTER_KEY = "d".repeat(64);
delete process.env.ARGUS_BACKUP_DIR;

const { closeDb } = await import("../src/db/client");
const { runMigrations } = await import("../src/db/migrate");
const { createDbBackup, backupDir } = await import("../src/services/db-backup");
const { encryptFile, decryptFile, backupKey } = await import("../src/services/backup-remote/encrypt");
const { remoteBackupService, normalizePrefix, splitContainerUrl } = await import("../src/services/backup-remote/config");
const { uploadSnapshot, testRemoteConnection, objectName } = await import("../src/services/backup-remote/upload");
const { vaultService } = await import("../src/services/vault/vault");
const { auditDao } = await import("../src/db/dao/audit");

beforeAll(() => {
  runMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("backup encryption", () => {
  test("round-trips and refuses a wrong key or a damaged file", () => {
    const plain = join(dir, "plain.bin");
    const enc = join(dir, "plain.bin.enc");
    const out = join(dir, "plain.out");
    const data = Buffer.alloc(3 * 1024 * 1024 + 123);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31) % 251;
    writeFileSync(plain, data);

    encryptFile(plain, enc);
    const ct = readFileSync(enc);
    expect(ct.subarray(0, 8).toString()).toBe("ARGUSBK1");
    expect(ct.length).toBe(data.length + 8 + 12 + 16);
    expect(ct.includes(data.subarray(0, 64))).toBe(false);

    decryptFile(enc, out);
    expect(readFileSync(out).equals(data)).toBe(true);

    expect(() => decryptFile(enc, out, backupKey("e".repeat(64)))).toThrow(/wrong master key/);
    ct[100] ^= 0xff;
    writeFileSync(enc, ct);
    expect(() => decryptFile(enc, out)).toThrow(/wrong master key or damaged/);
    expect(() => decryptFile(plain, out)).toThrow(/Not an Argus encrypted backup/);
  });
});

describe("remote backup settings", () => {
  test("normalizes the prefix and splits a SAS URL", () => {
    expect(normalizePrefix("/backups/argus/")).toBe("backups/argus/");
    expect(normalizePrefix("")).toBe("");
    expect(() => normalizePrefix("../x")).toThrow();
    expect(splitContainerUrl("https://acct.blob.core.windows.net/argus?sv=2022&sp=cw&sig=abc")).toEqual([
      "https://acct.blob.core.windows.net/argus",
      "sv=2022&sp=cw&sig=abc",
    ]);
    expect(() => splitContainerUrl("https://acct.blob.core.windows.net/")).toThrow(/container/);
    expect(() => splitContainerUrl("http://acct.blob.core.windows.net/c")).toThrow(/https/);
  });

  test("S3 needs both keys; secrets go to the vault and never into the view", () => {
    expect(() =>
      remoteBackupService.save({ provider: "s3", enabled: true, s3: { bucket: "argus-bk", accessKeyId: "AKIA1" } }, "t"),
    ).toThrow(/secret access key/);
    remoteBackupService.save(
      { provider: "s3", enabled: true, s3: { bucket: "argus-bk", region: "eu-west-1", accessKeyId: "AKIA1", secretAccessKey: "s3cr3t" } },
      "t",
    );
    const v = remoteBackupService.view();
    expect(v.configured).toBe(true);
    expect(v.s3).toEqual({ bucket: "argus-bk", region: "eu-west-1", endpoint: null });
    expect(JSON.stringify(v)).not.toContain("s3cr3t");
    expect(vaultService.get("backup_s3_secret_access_key")).toBe("s3cr3t");

    // Saving again without keys keeps the stored ones.
    remoteBackupService.save({ provider: "s3", enabled: true, s3: { bucket: "argus-bk", region: "eu-west-1" } }, "t");
    expect(remoteBackupService.view().configured).toBe(true);
  });
});

describe("uploads", () => {
  test("S3-compatible: signed PUT of the encrypted snapshot, which decrypts to the original", async () => {
    let seen: { method: string; path: string; auth: string; body: Buffer } | null = null;
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        seen = {
          method: req.method,
          path: new URL(req.url).pathname,
          auth: req.headers.get("authorization") ?? "",
          body: Buffer.from(await req.arrayBuffer()),
        };
        return new Response(null, { status: 200, headers: { etag: '"x"' } });
      },
    });
    try {
      remoteBackupService.save(
        {
          provider: "s3",
          enabled: true,
          prefix: "argus",
          encrypt: true,
          s3: { bucket: "argus-bk", region: "auto", endpoint: `http://127.0.0.1:${server.port}`, accessKeyId: "AKIA1", secretAccessKey: "s3cr3t" },
        },
        "t",
      );
      const snap = createDbBackup("manual", new Date("2026-05-01T00:00:00Z"))!;
      const up = await uploadSnapshot(snap.path);

      expect(up.object).toBe("argus/argus-20260501T000000Z-manual.db.enc");
      expect(seen!.method).toBe("PUT");
      expect(seen!.path).toBe("/argus-bk/argus/argus-20260501T000000Z-manual.db.enc");
      expect(seen!.auth.startsWith("AWS4-HMAC-SHA256 Credential=AKIA1/")).toBe(true);

      const got = join(dir, "got.enc");
      const restored = join(dir, "restored.db");
      writeFileSync(got, seen!.body);
      decryptFile(got, restored);
      expect(readFileSync(restored).equals(readFileSync(snap.path))).toBe(true);

      // The temporary encrypted file is cleaned up and never counted as a snapshot.
      expect(readdirSync(backupDir()).some((f) => f.startsWith(".upload-"))).toBe(false);
      const view = remoteBackupService.view();
      expect(view.lastUpload?.ok).toBe(true);
      expect(view.lastUpload?.object).toBe(up.object);
    } finally {
      server.stop(true);
    }
  });

  test("Azure Blob: PUT with the SAS token and BlockBlob headers; failures are recorded", async () => {
    const calls: { url: string; headers: Headers; size: number }[] = [];
    let status = 201;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body as Blob;
      calls.push({ url: String(url), headers: new Headers(init?.headers), size: body.size });
      return new Response(status === 201 ? null : "<Error><Code>AuthenticationFailed</Code></Error>", { status });
    }) as typeof fetch;

    remoteBackupService.save(
      {
        provider: "azure",
        enabled: true,
        prefix: "argus/",
        encrypt: false,
        azure: { containerUrl: "https://acct.blob.core.windows.net/backups?sv=2022-11-02&sp=cw&sig=SIG%3D" },
      },
      "t",
    );
    const snap = createDbBackup("manual", new Date("2026-05-02T00:00:00Z"))!;
    await uploadSnapshot(snap.path, { fetchImpl });
    expect(calls[0].url).toBe(
      "https://acct.blob.core.windows.net/backups/argus/argus-20260502T000000Z-manual.db?sv=2022-11-02&sp=cw&sig=SIG%3D",
    );
    expect(calls[0].headers.get("x-ms-blob-type")).toBe("BlockBlob");
    expect(calls[0].size).toBe(readFileSync(snap.path).length);
    expect(objectName({ prefix: "argus/", encrypt: false }, snap.path)).toBe("argus/argus-20260502T000000Z-manual.db");

    status = 403;
    await expect(uploadSnapshot(snap.path, { fetchImpl })).rejects.toThrow(/403 AuthenticationFailed.*Create and Write/);
    expect(remoteBackupService.view().lastUpload?.ok).toBe(false);
    expect(auditDao.list(5).some((a) => a.action === "backup.remote_upload" && a.outcome === "error")).toBe(true);

    const t = await testRemoteConnection({ fetchImpl });
    expect(t.ok).toBe(false);
    status = 201;
    const t2 = await testRemoteConnection({ fetchImpl });
    expect(t2.ok).toBe(true);
    expect(calls.at(-1)!.url).toContain("/backups/argus/argus-connection-test.txt?");
  });

  test("remove() turns uploads off and deletes the credentials", () => {
    remoteBackupService.remove("t");
    const v = remoteBackupService.view();
    expect(v.enabled).toBe(false);
    expect(v.credentials).toEqual({ s3AccessKey: false, s3Secret: false, azureSas: false });
    expect(remoteBackupService.isActive()).toBe(false);
    expect(existsSync(join(dir, "argus.db"))).toBe(true);
  });
});
