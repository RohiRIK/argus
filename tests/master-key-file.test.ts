import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childEnv, loadMasterKeyFile } from "@/config/master-key-file";

const KEY = "ab".repeat(32);
const dir = mkdtempSync(join(tmpdir(), "argus-keyfile-"));
const keyPath = join(dir, "argus_master_key");
writeFileSync(keyPath, `${KEY}\n`);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("ARGUS_MASTER_KEY_FILE", () => {
  test("does nothing without a file setting", () => {
    const env: Record<string, string | undefined> = { ARGUS_MASTER_KEY: KEY };
    loadMasterKeyFile(env);
    expect(env).toEqual({ ARGUS_MASTER_KEY: KEY });
  });

  test("reads and trims the key from the file", () => {
    const env: Record<string, string | undefined> = { ARGUS_MASTER_KEY_FILE: keyPath };
    loadMasterKeyFile(env);
    expect(env.ARGUS_MASTER_KEY).toBe(KEY);
  });

  test("is idempotent: a second call doesn't re-read or fail", () => {
    const env: Record<string, string | undefined> = { ARGUS_MASTER_KEY_FILE: keyPath };
    loadMasterKeyFile(env);
    let reads = 0;
    loadMasterKeyFile(env, () => {
      reads++;
      return "x";
    });
    expect(reads).toBe(0);
    expect(env.ARGUS_MASTER_KEY).toBe(KEY);
  });

  test("refuses both the variable and the file", () => {
    const env = { ARGUS_MASTER_KEY: KEY, ARGUS_MASTER_KEY_FILE: keyPath };
    expect(() => loadMasterKeyFile(env)).toThrow("not both");
  });

  test("a missing file names the path but never a key", () => {
    const env = { ARGUS_MASTER_KEY_FILE: join(dir, "missing") };
    expect(() => loadMasterKeyFile(env)).toThrow(/could not be read .*missing: ENOENT/u);
  });

  test("getEnv validates a key from the file like one from the environment", async () => {
    const bad = join(dir, "bad");
    writeFileSync(bad, "not-a-key");
    const saved = { key: process.env.ARGUS_MASTER_KEY, file: process.env.ARGUS_MASTER_KEY_FILE };
    delete process.env.ARGUS_MASTER_KEY;
    process.env.ARGUS_MASTER_KEY_FILE = bad;
    try {
      const { getEnv } = await import("@/config/env");
      expect(() => getEnv()).toThrow("64 hex characters");
    } finally {
      delete process.env.ARGUS_MASTER_KEY_FROM_FILE;
      if (saved.file === undefined) delete process.env.ARGUS_MASTER_KEY_FILE;
      else process.env.ARGUS_MASTER_KEY_FILE = saved.file;
      if (saved.key === undefined) delete process.env.ARGUS_MASTER_KEY;
      else process.env.ARGUS_MASTER_KEY = saved.key;
    }
  });

  test("childEnv drops a key that came from the file, keeps one from the environment", () => {
    const fromFile: Record<string, string | undefined> = { ARGUS_MASTER_KEY_FILE: keyPath, PORT: "8100" };
    loadMasterKeyFile(fromFile);
    expect(childEnv(fromFile)).toEqual({ ARGUS_MASTER_KEY_FILE: keyPath, PORT: "8100" });
    expect(childEnv({ ARGUS_MASTER_KEY: KEY })).toEqual({ ARGUS_MASTER_KEY: KEY });
  });
});
