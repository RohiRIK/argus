import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { closeSync, openSync, readSync, writeSync, fstatSync } from "node:fs";
import { getEnv } from "@/config/env";
import { VaultError } from "@/lib/errors";

/**
 * Snapshot encryption for off-server copies.
 *
 * AES-256-GCM with a key derived (HKDF-SHA256) from ARGUS_MASTER_KEY, so no
 * extra secret is needed and the storage provider never sees plaintext. Without
 * the master key a copy is unreadable — the same key already protects the vault.
 *
 * File format (`.db.enc`):
 *   "ARGUSBK1" (8 bytes) | IV (12) | ciphertext | GCM tag (16)
 *
 * Streams in 1 MiB chunks, so memory stays flat for large databases.
 */

const MAGIC = Buffer.from("ARGUSBK1", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const CHUNK = 1 << 20;
const INFO = "argus:backup-encryption:v1";

export function backupKey(masterKeyHex: string | undefined = getEnv().ARGUS_MASTER_KEY): Buffer {
  if (!masterKeyHex) throw new VaultError("ARGUS_MASTER_KEY is not set — cannot encrypt or decrypt backups");
  return Buffer.from(hkdfSync("sha256", Buffer.from(masterKeyHex, "hex"), Buffer.alloc(0), INFO, 32));
}

function copyThrough(src: number, dst: number, transform: (chunk: Buffer) => Buffer, limit: number, start: number): void {
  const buf = Buffer.allocUnsafe(CHUNK);
  let pos = start;
  const end = start + limit;
  while (pos < end) {
    const n = readSync(src, buf, 0, Math.min(CHUNK, end - pos), pos);
    if (n === 0) break;
    pos += n;
    const out = transform(buf.subarray(0, n));
    if (out.length) writeSync(dst, out);
  }
}

export function encryptFile(srcPath: string, dstPath: string, key: Buffer = backupKey()): void {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const src = openSync(srcPath, "r");
  const dst = openSync(dstPath, "w", 0o600);
  try {
    writeSync(dst, MAGIC);
    writeSync(dst, iv);
    copyThrough(src, dst, (c) => cipher.update(c), fstatSync(src).size, 0);
    const fin = cipher.final();
    if (fin.length) writeSync(dst, fin);
    writeSync(dst, cipher.getAuthTag());
  } finally {
    closeSync(src);
    closeSync(dst);
  }
}

/**
 * Decrypt a `.db.enc` copy. Throws VaultError on a wrong master key or a damaged
 * file; the output is only valid when this returns (GCM verifies at the end).
 */
export function decryptFile(srcPath: string, dstPath: string, key: Buffer = backupKey()): void {
  const src = openSync(srcPath, "r");
  try {
    const size = fstatSync(src).size;
    const head = Buffer.alloc(MAGIC.length + IV_BYTES);
    if (size < head.length + TAG_BYTES || readSync(src, head, 0, head.length, 0) !== head.length || !head.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new VaultError("Not an Argus encrypted backup");
    }
    const tag = Buffer.alloc(TAG_BYTES);
    readSync(src, tag, 0, TAG_BYTES, size - TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", key, head.subarray(MAGIC.length));
    decipher.setAuthTag(tag);
    const dst = openSync(dstPath, "w", 0o600);
    try {
      copyThrough(src, dst, (c) => decipher.update(c), size - head.length - TAG_BYTES, head.length);
      try {
        decipher.final();
      } catch (err) {
        throw new VaultError("Backup decryption failed — wrong master key or damaged file", { cause: err });
      }
    } finally {
      closeSync(dst);
    }
  } finally {
    closeSync(src);
  }
}
