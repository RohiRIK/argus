import { NextResponse, type NextRequest } from "next/server";
import { ROLE_HEADER, SESSION_COOKIE, USER_HEADER, authenticateRequest, isPublicPath } from "@/lib/auth/access";
import { ROLE_LABEL, hasRole, requiredRole } from "@/lib/auth/roles";
import { resolveApiToken } from "@/services/auth/api-tokens";
import { resolveIdentity, type Identity } from "@/services/auth/identity";
import { API_V1_PREFIX, OPENAPI_PATH, findApiOperation, hasApiPath } from "@/lib/openapi/operations";
import { loadMasterKeyFile } from "@/config/master-key-file";

// The gate reads ARGUS_MASTER_KEY from process.env, so load ARGUS_MASTER_KEY_FILE first.
loadMasterKeyFile();

/**
 * Operator access gate (plan H1) + role check. Every page and API route requires a
 * signed-in user (password or Microsoft session) or, for scripts, `Authorization:
 * Bearer <access key>` — except the sign-in flow and the minimal health probe.
 * The user's role is read from the database on every request (proxy runs on Node),
 * so role changes, disabled accounts and revoked sessions apply at once. The identity and role are
 * passed on as `x-argus-user` / `x-argus-role`.
 * Disable only with ARGUS_AUTH_MODE=off on a host nobody else can reach.
 *
 * External API: `/api/v1/<path>` is forwarded to `/api/<path>` only for operations
 * listed in `src/lib/openapi/operations.ts` (anything else there is a 404/405).
 * API tokens (`Bearer argus_pat_…`, stored in the DB with their own role) work only
 * on `/api/v1`; the UI's unversioned `/api/…` keeps sessions and the access key.
 */
/** Where a user with a one-time password must go, and the only paths they can use. */
const CHANGE_PASSWORD_PAGE = "/change-password";
const PASSWORD_CHANGE_PATHS = new Set([CHANGE_PASSWORD_PAGE, "/api/auth/password", "/api/auth/logout", "/api/auth/me"]);

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF guard: a state-changing request must come from an Argus page. Browsers mark
 * every request with Sec-Fetch-Site and send Origin on POST/PUT/PATCH/DELETE, so a
 * form or fetch from another site is refused here. Scripts and CI send neither
 * header and authenticate with the bearer key, which a browser never attaches on its own.
 */
export function isCrossSiteWrite(req: Request): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return false;
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || req.headers.get("host");
  try {
    return !host || new URL(origin).host.toLowerCase() !== host.toLowerCase();
  } catch {
    return true; // "null" (sandboxed iframe, file://) or garbage
  }
}

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (isCrossSiteWrite(req)) {
    return NextResponse.json(
      { success: false, error: { code: "ForbiddenError", message: "Cross-site request refused." } },
      { status: 403 },
    );
  }
  // Never trust a client-supplied identity or role header.
  const headers = new Headers(req.headers);
  headers.delete(USER_HEADER);
  headers.delete(ROLE_HEADER);
  if (isPublicPath(pathname)) return NextResponse.next({ request: { headers } });

  // External API: map /api/v1/<path> to the existing handler at /api/<path>.
  const isV1 = pathname === API_V1_PREFIX || pathname.startsWith(`${API_V1_PREFIX}/`);
  let target = pathname;
  if (isV1 && pathname !== OPENAPI_PATH) {
    const sub = pathname.slice(API_V1_PREFIX.length) || "/";
    if (!findApiOperation(req.method, sub)) {
      const allowed = hasApiPath(sub);
      return apiError(
        allowed ? 405 : 404,
        allowed ? "MethodNotAllowed" : "NotFoundError",
        allowed ? `${req.method} is not part of the API for this path` : "No such API endpoint",
      );
    }
    target = `/api${sub}`;
  }

  const auth = await authenticateRequest(req);
  const name = auth?.name ?? null;
  let identity: Identity | null = null;
  if (auth?.apiToken) {
    if (!isV1) {
      if (pathname.startsWith("/api/")) {
        return apiError(403, "ForbiddenError", `API tokens only work on ${API_V1_PREFIX}/… endpoints`);
      }
    } else {
      identity = await resolveApiToken(auth.apiToken);
      if (!identity) return apiError(401, "UnauthorizedError", "This API token is invalid, expired or revoked");
    }
  } else if (auth) {
    identity = resolveIdentity(auth.name, auth.issuedAt);
  }
  if (identity) {
    // One-time password: only the "set your password" page and its API until they choose one.
    if (identity.mustChangePassword && !PASSWORD_CHANGE_PATHS.has(pathname)) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "PasswordChangeRequired", message: "Choose your own password first." },
          },
          { status: 403 },
        );
      }
      const to = req.nextUrl.clone();
      to.pathname = CHANGE_PASSWORD_PAGE;
      to.search = `?next=${encodeURIComponent(pathname + search)}`;
      return NextResponse.redirect(to);
    }
    const needed = requiredRole(req.method, target);
    if (!hasRole(identity.role, needed)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ForbiddenError",
            message: `Your role (${ROLE_LABEL[identity.role]}) can't do this — it needs ${ROLE_LABEL[needed]}.`,
          },
        },
        { status: 403 },
      );
    }
    headers.set(USER_HEADER, identity.username);
    headers.set(ROLE_HEADER, identity.role);
    if (target !== pathname) {
      const url = req.nextUrl.clone();
      url.pathname = target;
      return NextResponse.rewrite(url, { request: { headers } });
    }
    return NextResponse.next({ request: { headers } });
  }

  if (pathname.startsWith("/api/")) return apiError(401, "UnauthorizedError", "Sign in to Argus");

  const login = req.nextUrl.clone();
  login.pathname = "/login";
  login.search = `?next=${encodeURIComponent(pathname + search)}`;
  const res = NextResponse.redirect(login);
  // A valid cookie for a removed/disabled account or a revoked session: drop it so the login page is clean.
  if (name) res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}

function apiError(status: number, code: string, message: string) {
  return NextResponse.json({ success: false, error: { code, message } }, { status });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
