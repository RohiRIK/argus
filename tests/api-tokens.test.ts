import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";

const MASTER = "c".repeat(64);
const dir = mkdtempSync(join(tmpdir(), "argus-api-tokens-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = MASTER;
delete process.env.ARGUS_AUTH_MODE;
delete process.env.ARGUS_ACCESS_KEY_MODE;

const { runMigrations } = await import("../src/db/migrate");
const { closeDb, getRawDb } = await import("../src/db/client");
const { apiTokensDao } = await import("../src/db/dao/api-tokens");
const { auditDao } = await import("../src/db/dao/audit");
const tokens = await import("../src/services/auth/api-tokens");
const { deriveAccessKey, hashApiToken, authenticate, USER_HEADER, ROLE_HEADER } = await import("../src/lib/auth/access");
const { proxy } = await import("../src/proxy");
const listRoute = await import("../src/app/api/api-tokens/route");
const revokeRoute = await import("../src/app/api/api-tokens/[id]/route");

beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  getRawDb().run("DELETE FROM api_tokens");
  delete process.env.ARGUS_ACCESS_KEY_MODE;
});

function bearer(url: string, token: string, method = "GET") {
  return proxy(new NextRequest(`http://localhost:8100${url}`, { method, headers: { authorization: `Bearer ${token}` } }));
}

async function make(role: "admin" | "operator" | "viewer" = "viewer", expiresInDays: number | null = 30) {
  return tokens.createApiToken({ name: `t-${role}`, role, expiresInDays }, "ada");
}

describe("API token service", () => {
  test("creates a random prefixed token and stores only its hash", async () => {
    const { token, apiToken } = await make();
    expect(token).toMatch(/^argus_pat_[A-Za-z0-9_-]{43}$/u);
    expect(apiToken.prefix).toBe(token.slice(0, "argus_pat_".length + 8));
    expect(apiToken.status).toBe("active");
    expect(apiToken).not.toHaveProperty("tokenHash");
    const row = getRawDb().query("SELECT * FROM api_tokens").get() as Record<string, string>;
    expect(row.token_hash).toBe(await hashApiToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect((await make()).token).not.toBe(token);
  });

  test("resolves to the token's role and records last use", async () => {
    const { token, apiToken } = await make("operator");
    const id = await tokens.resolveApiToken(token);
    expect(id).toEqual({ username: `token:${apiToken.prefix}`, role: "operator", mustChangePassword: false });
    expect(apiTokensDao.findById(apiToken.id)?.lastUsedAt).not.toBeNull();
    expect(await tokens.resolveApiToken(token.slice(0, -1) + "x")).toBeNull();
    expect(await tokens.resolveApiToken("argus_nope")).toBeNull();
  });

  test("expired and revoked tokens stop working", async () => {
    const now = Date.now();
    const { token } = await tokens.createApiToken({ name: "short", role: "viewer", expiresInDays: 1 }, "ada", now);
    expect(await tokens.resolveApiToken(token, now + 60_000)).not.toBeNull();
    expect(await tokens.resolveApiToken(token, now + 2 * 24 * 3600_000)).toBeNull();
    expect(tokens.statusOf({ revokedAt: null, expiresAt: new Date(now - 1).toISOString() }, now)).toBe("expired");

    const b = await make();
    tokens.revokeApiToken(b.apiToken.id, "ada");
    expect(await tokens.resolveApiToken(b.token)).toBeNull();
    expect(tokens.listApiTokens().find((t) => t.id === b.apiToken.id)?.status).toBe("revoked");
    // Revoking again is a no-op; an unknown id is a 404.
    expect(tokens.revokeApiToken(b.apiToken.id, "bob").revokedBy).toBe("ada");
    expect(() => tokens.revokeApiToken("missing", "ada")).toThrow();
  });

  test("no-expiry tokens and audit entries", async () => {
    const { apiToken } = await make("admin", null);
    expect(apiToken.expiresAt).toBeNull();
    tokens.revokeApiToken(apiToken.id, "ada");
    const actions = auditDao.list(50).map((a) => a.action);
    expect(actions).toContain("api_token_create");
    expect(actions).toContain("api_token_revoke");
  });

  test("access.ts never treats an unverified token as signed in", async () => {
    const req = new Request("http://x/api/health", { headers: { authorization: "Bearer argus_pat_whatever" } });
    expect(await authenticate(req, { ARGUS_MASTER_KEY: MASTER })).toBeNull();
    expect(await tokens.isAuthenticatedRequest(req)).toBe(false);
    const { token } = await make();
    expect(await tokens.isAuthenticatedRequest(new Request("http://x/api/health", { headers: { authorization: `Bearer ${token}` } }))).toBe(true);
  });
});

describe("proxy: /api/v1 and API tokens", () => {
  test("a valid token is forwarded from /api/v1 to the existing handler with its role", async () => {
    const { token, apiToken } = await make("viewer");
    const res = await bearer("/api/v1/jobs?limit=5", token);
    const rewrite = res.headers.get("x-middleware-rewrite");
    expect(rewrite).not.toBeNull();
    expect(new URL(rewrite!).pathname).toBe("/api/jobs");
    expect(new URL(rewrite!).search).toBe("?limit=5");
    expect(res.headers.get(`x-middleware-request-${USER_HEADER}`)).toBe(`token:${apiToken.prefix}`);
    expect(res.headers.get(`x-middleware-request-${ROLE_HEADER}`)).toBe("viewer");
  });

  test("the token's role is enforced", async () => {
    const viewer = await make("viewer");
    expect((await bearer("/api/v1/jobs", viewer.token, "POST")).status).toBe(403);
    const operator = await make("operator");
    expect((await bearer("/api/v1/jobs", operator.token, "POST")).headers.get("x-middleware-rewrite")).not.toBeNull();
  });

  test("revoked, expired or unknown tokens get 401", async () => {
    const { token, apiToken } = await make();
    tokens.revokeApiToken(apiToken.id, "ada");
    expect((await bearer("/api/v1/jobs", token)).status).toBe(401);
    expect((await bearer("/api/v1/jobs", "argus_pat_unknown")).status).toBe(401);
  });

  test("tokens don't work outside /api/v1", async () => {
    const { token } = await make("admin");
    const res = await bearer("/api/jobs", token);
    expect(res.status).toBe(403);
    expect((await res.json()).error.message).toContain("/api/v1");
    expect((await bearer("/api/api-tokens", token, "POST")).status).toBe(403);
    // A page with a token is just not signed in.
    expect((await bearer("/dashboard", token)).status).toBe(307);
  });

  test("only listed operations exist under /api/v1", async () => {
    const { token } = await make("admin");
    expect((await bearer("/api/v1/users", token)).status).toBe(404);
    expect((await bearer("/api/v1/vault", token)).status).toBe(404);
    expect((await bearer("/api/v1/api-tokens", token, "POST")).status).toBe(404);
    expect((await bearer("/api/v1/catalog", token, "DELETE")).status).toBe(405);
    expect((await bearer("/api/v1/openapi.json", token)).headers.get("x-middleware-next")).toBe("1");
  });

  test("unauthenticated v1 calls get 401", async () => {
    const res = await proxy(new NextRequest("http://localhost:8100/api/v1/jobs"));
    expect(res.status).toBe(401);
  });

  test("the machine access key still works, and can be turned off", async () => {
    const key = await deriveAccessKey(MASTER);
    expect((await bearer("/api/jobs", key)).headers.get("x-middleware-next")).toBe("1");
    expect((await bearer("/api/v1/jobs", key)).headers.get("x-middleware-rewrite")).not.toBeNull();
    process.env.ARGUS_ACCESS_KEY_MODE = "off";
    expect((await bearer("/api/jobs", key)).status).toBe(401);
  });
});

describe("API token routes", () => {
  function req(method: string, body?: unknown) {
    return new Request("http://localhost/api/api-tokens", {
      method,
      headers: { "content-type": "application/json", [USER_HEADER]: "ada" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  test("create returns the secret once; list never does", async () => {
    const res = await listRoute.POST(req("POST", { name: "CI", role: "operator", expiresInDays: 90 }));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.token).toMatch(/^argus_pat_/u);
    expect(body.data.apiToken.createdBy).toBe("ada");
    const list = await (await listRoute.GET()).json();
    expect(list.data).toHaveLength(1);
    expect(JSON.stringify(list.data)).not.toContain(body.data.token);
    expect(list.data[0]).not.toHaveProperty("tokenHash");
  });

  test("defaults to viewer and 90 days; validates input", async () => {
    const body = await (await listRoute.POST(req("POST", { name: "Defaults" }))).json();
    expect(body.data.apiToken.role).toBe("viewer");
    const days = (Date.parse(body.data.apiToken.expiresAt) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(90);
    expect((await listRoute.POST(req("POST", { name: "" }))).status).toBe(400);
    expect((await listRoute.POST(req("POST", { name: "x", role: "root" }))).status).toBe(400);
    expect((await listRoute.POST(req("POST", { name: "x", expiresInDays: 9999 }))).status).toBe(400);
  });

  test("revoke", async () => {
    const { apiToken } = await make();
    const res = await revokeRoute.DELETE(req("DELETE"), { params: Promise.resolve({ id: apiToken.id }) });
    expect((await res.json()).data.status).toBe("revoked");
    const missing = await revokeRoute.DELETE(req("DELETE"), { params: Promise.resolve({ id: "nope" }) });
    expect(missing.status).toBe(404);
  });

  test("only admins manage tokens", async () => {
    const { requiredRole } = await import("../src/lib/auth/roles");
    expect(requiredRole("GET", "/api/api-tokens")).toBe("admin");
    expect(requiredRole("DELETE", "/api/api-tokens/x")).toBe("admin");
  });
});
