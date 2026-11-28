import { apiTokensDao, type ApiTokenSummary } from "@/db/dao/api-tokens";
import { auditDao } from "@/db/dao/audit";
import { API_TOKEN_IDENTITY_PREFIX, API_TOKEN_PREFIX, authenticateRequest, hashApiToken } from "@/lib/auth/access";
import type { Role } from "@/lib/auth/roles";
import { NotFoundError } from "@/lib/errors";
import type { Identity } from "./identity";

/**
 * API tokens for outside callers (finding 4 of the architecture review).
 *
 * Unlike the machine access key derived from ARGUS_MASTER_KEY, each token has a
 * name, its own role, an optional expiry, and can be revoked without touching
 * the master key. Only a SHA-256 hash is stored; the token is shown once.
 * Tokens work only on the versioned external API (`/api/v1/…`), see `src/proxy.ts`.
 */

/** Visible part of a token kept for identification: `argus_pat_` + 8 characters. */
const PREFIX_LENGTH = API_TOKEN_PREFIX.length + 8;
/** Don't write `last_used_at` more than once a minute per token. */
const TOUCH_INTERVAL_MS = 60_000;

export type ApiTokenStatus = "active" | "expired" | "revoked";

export interface ApiTokenView extends ApiTokenSummary {
  status: ApiTokenStatus;
}

export interface CreateApiTokenInput {
  name: string;
  role: Role;
  /** Days until the token stops working; null = never expires. */
  expiresInDays: number | null;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

/** A new random token: `argus_pat_` + 256 random bits (base64url). */
export function generateApiToken(): string {
  return API_TOKEN_PREFIX + toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function statusOf(t: Pick<ApiTokenSummary, "revokedAt" | "expiresAt">, now: number = Date.now()): ApiTokenStatus {
  if (t.revokedAt) return "revoked";
  if (t.expiresAt && Date.parse(t.expiresAt) <= now) return "expired";
  return "active";
}

/** The identity an API token acts as, e.g. `token:argus_pat_Ab12Cd34`. */
export function tokenIdentity(prefix: string): string {
  return API_TOKEN_IDENTITY_PREFIX + prefix;
}

export function listApiTokens(now: number = Date.now()): ApiTokenView[] {
  return apiTokensDao.list().map((t) => ({ ...t, status: statusOf(t, now) }));
}

/** Create a token. The returned `token` is the only time the secret is available. */
export async function createApiToken(
  input: CreateApiTokenInput,
  actor: string,
  now: number = Date.now(),
): Promise<{ token: string; apiToken: ApiTokenView }> {
  const token = generateApiToken();
  const expiresAt =
    input.expiresInDays === null ? null : new Date(now + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString();
  const row = apiTokensDao.create({
    name: input.name.trim(),
    prefix: token.slice(0, PREFIX_LENGTH),
    tokenHash: await hashApiToken(token),
    role: input.role,
    createdBy: actor,
    expiresAt,
  });
  auditDao.record({
    action: "api_token_create",
    outcome: "success",
    detail: { id: row.id, name: row.name, prefix: row.prefix, role: row.role, expiresAt, actor },
  });
  return { token, apiToken: { ...row, status: statusOf(row, now) } };
}

/** Revoke a token; it stops working on the next request. Revoking twice is a no-op. */
export function revokeApiToken(id: string, actor: string): ApiTokenView {
  const existing = apiTokensDao.findById(id);
  if (!existing) throw new NotFoundError(`API token ${id} not found`);
  const row = existing.revokedAt ? existing : apiTokensDao.revoke(id, actor)!;
  if (!existing.revokedAt) {
    auditDao.record({
      action: "api_token_revoke",
      outcome: "success",
      detail: { id, name: row.name, prefix: row.prefix, actor },
    });
  }
  return { ...row, status: statusOf(row) };
}

/**
 * Check a raw bearer token against the database. Returns the identity it acts as,
 * or null when it is unknown, revoked or expired. Records when it was last used.
 */
export async function resolveApiToken(raw: string, now: number = Date.now()): Promise<Identity | null> {
  if (!raw.startsWith(API_TOKEN_PREFIX)) return null;
  const row = apiTokensDao.findByHash(await hashApiToken(raw));
  if (!row || statusOf(row, now) !== "active") return null;
  if (!row.lastUsedAt || now - Date.parse(row.lastUsedAt) >= TOUCH_INTERVAL_MS) {
    apiTokensDao.touch(row.id, new Date(now).toISOString());
  }
  return { username: tokenIdentity(row.prefix), role: row.role, mustChangePassword: false };
}

/**
 * For public routes (which the proxy doesn't resolve): is this request signed in,
 * by session, access key or a valid API token?
 */
export async function isAuthenticatedRequest(req: Request): Promise<boolean> {
  const auth = await authenticateRequest(req);
  if (!auth) return false;
  if (auth.apiToken) return (await resolveApiToken(auth.apiToken)) !== null;
  return true;
}
