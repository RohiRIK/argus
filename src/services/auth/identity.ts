import { usersDao } from "@/db/dao/users";
import type { User } from "@/db/schema";
import { API_KEY_USER, API_TOKEN_USER, ROLE_HEADER } from "@/lib/auth/access";
import { ROLE_LABEL, hasRole, type Role } from "@/lib/auth/roles";
import { ForbiddenError } from "@/lib/errors";

export interface Identity {
  username: string;
  role: Role;
  /** Signed in with a one-time password: must choose their own before anything else. */
  mustChangePassword: boolean;
}

/**
 * Turn an authenticated name into who-and-what-role, checked against the database on
 * every request so a role change or a disabled account takes effect immediately.
 * The machine access key and the auth-off mode act as admin. A session for a user
 * that no longer exists, or is disabled, resolves to null (= signed out). So does a
 * session issued before the user's sessions were revoked, or before the account was
 * created (a removed user's old cookie must not work for a new account of the same name).
 * `issuedAt` is null for the access key and auth-off mode, which have no session.
 */
export function resolveIdentity(name: string, issuedAt: number | null = null): Identity | null {
  // An API token is resolved by `resolveApiToken` (src/services/auth/api-tokens.ts), never by name.
  if (name === API_TOKEN_USER) return null;
  if (name === API_KEY_USER || name === "anonymous") return { username: name, role: "admin", mustChangePassword: false };
  const user = usersDao.findByUsername(name);
  if (!user || user.disabledAt) return null;
  if (issuedAt !== null && issuedAt < sessionCutoff(user)) return null;
  return { username: user.username, role: user.role, mustChangePassword: user.mustChangePassword };
}

/**
 * Route-level role check for rules that depend on the request body (e.g. Enforce
 * mode). Reads the role the proxy set; a missing header (auth off) counts as admin.
 */
export function requireRole(req: Request, needed: Role, action: string): void {
  const role = (req.headers.get(ROLE_HEADER) as Role | null) ?? "admin";
  if (!hasRole(role, needed)) {
    throw new ForbiddenError(`Only ${ROLE_LABEL[needed]}s can ${action}. Your role is ${ROLE_LABEL[role]}.`);
  }
}

/** Sessions issued before this instant (ms) are no longer valid for `user`. */
export function sessionCutoff(user: Pick<User, "createdAt" | "sessionsRevokedAt">): number {
  const created = Date.parse(user.createdAt);
  const revoked = user.sessionsRevokedAt ? Date.parse(user.sessionsRevokedAt) : Number.NEGATIVE_INFINITY;
  return Math.max(Number.isNaN(created) ? 0 : created, Number.isNaN(revoked) ? 0 : revoked);
}
