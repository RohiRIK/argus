import { describe, test, expect, beforeAll, afterAll, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MASTER = "a1".repeat(32);
const dir = mkdtempSync(join(tmpdir(), "argus-harden-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = MASTER;

const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");
const accounts = await import("../src/services/auth/accounts");
const { deriveSetupCode, verifySetupCode } = await import("../src/lib/auth/access");
const { assertOutboundUrl, isPrivateAddress, isLinkLocalAddress } = await import("../src/lib/outbound-url");
const { isCrossSiteWrite } = await import("../src/proxy");
const { getClientIp } = await import("../src/lib/request-origin");
const { dispatchWebhooks } = await import("../src/services/dispatch/webhook");

const PW = "correct horse battery";

beforeAll(async () => {
  runMigrations();
  accounts.resetAuthState();
  await accounts.resetPassword("admin", PW);
});
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});
afterEach(() => accounts.resetAuthState());

describe("setup code", () => {
  test("is stable per master key, grouped, and compared loosely", async () => {
    const code = await deriveSetupCode(MASTER);
    expect(code).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/u);
    expect(await deriveSetupCode(MASTER)).toBe(code);
    expect(await deriveSetupCode("b2".repeat(32))).not.toBe(code);
    expect(await verifySetupCode(MASTER, code.toLowerCase().replaceAll("-", " "))).toBe(true);
    expect(await verifySetupCode(MASTER, "")).toBe(false);
  });
});

describe("sign-in throttling", () => {
  const t0 = Date.parse("2026-11-28T12:00:00Z");
  const attempt = (password: string, ip: string, now: number, user = "admin") =>
    accounts.verifyLogin(user, password, { ip, now });

  test("delays grow per address + username and never become a hard lock", async () => {
    for (let i = 0; i < 3; i++) await expect(attempt("wrong", "203.0.113.1", t0 + i)).rejects.toThrow(/incorrect/);
    await expect(attempt(PW, "203.0.113.1", t0 + 500)).rejects.toThrow(/try again in 1 second/);
    await expect(attempt("wrong", "203.0.113.1", t0 + 1_500)).rejects.toThrow(/incorrect/); // 4th → 2 s
    await expect(attempt(PW, "203.0.113.1", t0 + 2_000)).rejects.toThrow(/try again in 2 seconds/);
    // Once the delay has passed, the right password works and clears the count.
    expect((await attempt(PW, "203.0.113.1", t0 + 4_000)).username).toBe("admin");
    for (let i = 0; i < 2; i++) await expect(attempt("wrong", "203.0.113.1", t0 + 5_000 + i)).rejects.toThrow(/incorrect/);
    expect((await attempt(PW, "203.0.113.1", t0 + 5_010)).username).toBe("admin");
  });

  test("one address guessing many usernames is slowed after 20 failures", async () => {
    for (let i = 0; i < 20; i++) {
      await expect(attempt("wrong", "198.51.100.7", t0 + i, `user${i}`)).rejects.toThrow(/incorrect/);
    }
    await expect(attempt(PW, "198.51.100.7", t0 + 100)).rejects.toThrow(/Too many/);
    expect((await attempt(PW, "198.51.100.8", t0 + 100)).username).toBe("admin");
  });

  test("many addresses on one username slow it by at most 30 seconds", async () => {
    // Spaced out so every guess is checked: the username delay doubles but stops at 30 s.
    const last = t0 + 24 * 31_000;
    for (let i = 0; i < 25; i++) await expect(attempt("wrong", `10.9.0.${i}`, t0 + i * 31_000)).rejects.toThrow(/incorrect/);
    await expect(attempt(PW, "192.0.2.50", last + 100)).rejects.toThrow(/try again in 30 seconds/);
    expect((await attempt(PW, "192.0.2.50", last + 31_000)).username).toBe("admin");
  });

  test("counts expire after an hour without failures", async () => {
    for (let i = 0; i < 3; i++) await expect(attempt("wrong", "203.0.113.2", t0)).rejects.toThrow();
    expect((await attempt(PW, "203.0.113.2", t0 + 61 * 60_000)).username).toBe("admin");
  });

  test("client address comes from the right-most X-Forwarded-For entry", () => {
    const req = (h: Record<string, string>) => new Request("http://x/", { headers: h });
    expect(getClientIp(req({ "x-forwarded-for": "1.1.1.1, 10.0.0.5" }))).toBe("10.0.0.5");
    expect(getClientIp(req({ "x-real-ip": "10.0.0.6" }))).toBe("10.0.0.6");
    expect(getClientIp(req({}))).toBeUndefined();
  });
});

describe("cross-site write guard", () => {
  const req = (method: string, headers: Record<string, string>) =>
    new Request("http://argus.lan:8100/api/jobs", { method, headers: { host: "argus.lan:8100", ...headers } });

  test("allows same-origin browser writes, scripts and reads", () => {
    expect(isCrossSiteWrite(req("POST", { origin: "http://argus.lan:8100", "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isCrossSiteWrite(req("DELETE", {}))).toBe(false); // curl / CI with a bearer key
    expect(isCrossSiteWrite(req("GET", { origin: "https://evil.example", "sec-fetch-site": "cross-site" }))).toBe(false);
    // Behind the HTTPS front the public host arrives as X-Forwarded-Host.
    expect(
      isCrossSiteWrite(req("PUT", { origin: "https://argus.contoso.com", "x-forwarded-host": "argus.contoso.com" })),
    ).toBe(false);
  });

  test("refuses writes from another site", () => {
    expect(isCrossSiteWrite(req("POST", { origin: "https://evil.example" }))).toBe(true);
    expect(isCrossSiteWrite(req("POST", { "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(isCrossSiteWrite(req("PATCH", { "sec-fetch-site": "same-site", origin: "http://other.argus.lan:8100" }))).toBe(true);
    expect(isCrossSiteWrite(req("POST", { origin: "null" }))).toBe(true);
  });
});

describe("outbound URL guard", () => {
  const lookup = (map: Record<string, string[]>) => async (h: string) => {
    if (!map[h]) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return map[h];
  };

  test("classifies addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1"]) {
      expect([ip, isPrivateAddress(ip)]).toEqual([ip, true]);
    }
    for (const ip of ["8.8.8.8", "20.190.128.1", "2606:4700::1111"]) expect([ip, isPrivateAddress(ip)]).toEqual([ip, false]);
    expect(isLinkLocalAddress("169.254.169.254")).toBe(true);
    expect(isLinkLocalAddress("fd00:ec2::254")).toBe(true);
    expect(isLinkLocalAddress("192.168.1.20")).toBe(false);
  });

  test("webhooks: public hosts only, unless allowlisted", async () => {
    const dns = lookup({ "hooks.slack.com": ["52.1.2.3"], "n8n.lan": ["192.168.1.40"], "rebind.example": ["8.8.8.8", "127.0.0.1"] });
    await assertOutboundUrl("https://hooks.slack.com/x", "public", { lookup: dns });
    await assertOutboundUrl("https://does-not-resolve.example/x", "public", { lookup: dns });
    for (const url of ["http://127.0.0.1:8180/api/vault", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://localhost/", "https://n8n.lan/hook", "https://rebind.example/"]) {
      await expect(assertOutboundUrl(url, "public", { lookup: dns })).rejects.toThrow(/not allowed/);
    }
    await expect(assertOutboundUrl("ftp://x/", "public")).rejects.toThrow(/http/);
    await expect(assertOutboundUrl("https://u:p@hooks.slack.com/", "public")).rejects.toThrow(/credentials/);

    process.env.ARGUS_ALLOWED_PRIVATE_HOSTS = "n8n.lan, 10.0.0.9";
    try {
      await assertOutboundUrl("https://n8n.lan/hook", "public", { lookup: dns });
      await assertOutboundUrl("http://10.0.0.9/hook", "public", { lookup: dns });
    } finally {
      delete process.env.ARGUS_ALLOWED_PRIVATE_HOSTS;
    }
  });

  test("model servers: the LAN is fine, cloud metadata is not", async () => {
    await assertOutboundUrl("http://192.168.1.20:11434/v1", "model-server");
    await assertOutboundUrl("http://localhost:11434/v1", "model-server", { lookup: lookup({ localhost: ["127.0.0.1"] }) });
    await expect(assertOutboundUrl("http://169.254.169.254/v1", "model-server", { field: "baseUrl" })).rejects.toThrow(/link-local/);
  });

  test("webhook delivery re-checks the address and does not follow redirects", async () => {
    const seen: RequestInit[] = [];
    const fetchImpl = async (_url: string | URL, init?: RequestInit) => {
      seen.push(init!);
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } });
    };
    const payload = {
      executionId: "e", jobId: "j", jobName: "n", suppressionReason: "r",
      timestamp: "t", recordsProcessed: 0, baselineSnapshot: null, metadata: {},
    };
    const [blocked, redirected] = await dispatchWebhooks(
      [
        { id: "a", name: "inside", url: "http://10.0.0.1/hook", enabled: true, includeFullHtml: false },
        { id: "b", name: "redir", url: "https://hooks.example/x", enabled: true, includeFullHtml: false },
      ],
      payload,
      { fetchImpl, sleep: async () => {}, lookup: lookup({ "hooks.example": ["52.1.2.3"] }) },
    );
    expect(blocked.status).toBe("failed");
    expect(blocked.error).toMatch(/not allowed/);
    expect(redirected.status).toBe("failed");
    expect(redirected.error).toMatch(/302/);
    expect(seen).toHaveLength(1);
    expect(seen[0].redirect).toBe("manual");
  });
});
