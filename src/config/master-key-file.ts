import { readFileSync } from "node:fs";

/**
 * `ARGUS_MASTER_KEY_FILE` support (Docker / Compose secrets).
 *
 * When the key comes from a file, it is not part of the container's
 * configuration, so it doesn't show in `docker inspect` or compose files.
 * The file is read in-process and the key is kept in this process's
 * `process.env` only; `scripts/container-start.ts` does not pass it on to
 * `next start`, which reads the file itself.
 *
 * Safe to call many times: it only reads the file while ARGUS_MASTER_KEY is
 * unset. Setting both variables is an error, so it's never unclear which key
 * encrypts the vault.
 */
export function loadMasterKeyFile(
  env: Record<string, string | undefined> = process.env,
  read: (path: string) => string = (p) => readFileSync(p, "utf8"),
): void {
  const path = env.ARGUS_MASTER_KEY_FILE?.trim();
  if (!path) return;
  if (env.ARGUS_MASTER_KEY) {
    if (env.ARGUS_MASTER_KEY_FROM_FILE === path) return; // loaded on an earlier call
    throw new Error("Set ARGUS_MASTER_KEY or ARGUS_MASTER_KEY_FILE, not both");
  }
  let key: string;
  try {
    key = read(path).trim();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code ?? "read failed";
    throw new Error(`ARGUS_MASTER_KEY_FILE could not be read (${path}: ${code})`);
  }
  // Validated by the env schema like a key from the environment.
  env.ARGUS_MASTER_KEY = key;
  env.ARGUS_MASTER_KEY_FROM_FILE = path;
}

/**
 * A copy of `env` for a child process that reads the key file itself, so the
 * key loaded from the file isn't written into the child's environment.
 */
export function childEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  if (!env.ARGUS_MASTER_KEY_FROM_FILE) return { ...env };
  const { ARGUS_MASTER_KEY: _key, ARGUS_MASTER_KEY_FROM_FILE: _from, ...rest } = env;
  return rest;
}
