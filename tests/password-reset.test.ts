import { describe, test, expect, beforeAll, afterAll, afterEach, beforeEach, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MASTER = "e".repeat(64);
const dir = mkdtempSync(join(tmpdir(), "argus-reset-"));
const prev = {
  key: process.env.ARGUS_MASTER_KEY,
  db: process.env.ARGUS_DB_PATH,
  outbox: process.env.ARGUS_MAIL_OUTBOX,
};
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = MASTER;
process.env.ARGUS_MAIL_OUTBOX = join(dir, "outbox");

const { runMigrations } = await import("../src/db/migrate");
const { closeDb, getRawDb } = await import("../src/db/client");
const { usersDao } = await import("../src/db/dao/users");
const { auditDao } = await import("../src/db/dao/audit");
const accounts = await import("../src/services/auth/accounts");
const users = await import("../src/services/auth/users");
const reset = await import("../src/services/auth/password-reset");
const { isPublicPath } = await import("../src/lib/auth/access");
const forgotRoute = await import("../src/app/api/auth/forgot/route");
const verifyRoute = await import("../src/app/api/auth/forgot/verify/route");
const resetRoute = await import("../src/app/api/auth/forgot/reset/route");
const emailRoute = await import("../src/app/api/auth/email/route");
const providersRoute = await import("../src/app/api/auth/providers/route");

beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
  for (const [k, v] of [
    ["ARGUS_MASTER_KEY", prev.key],
    ["ARGUS_DB_PATH", prev.db],
    ["ARGUS_MAIL_OUTBOX", prev.outbox],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

type Mail = { from: string; to: string[]; subject: string; html: string };
let sent: Mail[] = [];
const transport = { send: async (m: Mail) => void sent.push(m) };

beforeEach(() => {
  getRawDb().run("DELETE FROM users");
  accounts.resetAuthState();
  reset.resetPasswordResetState();
  sent = [];
});

const PW = "correct horse battery";
const NEW_PW = "a brand new password";
const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 1);

async function person(username = "dana", opts: { email?: string | null; selfReset?: boolean } = {}) {
  const u = usersDao.create(username, await accounts.hashPassword(PW), {
    email: opts.email === undefined ? `${username}@example.com` : opts.email,
  });
  if (opts.selfReset !== false) usersDao.update(u.id, { selfResetEnabled: true });
  return usersDao.findById(u.id)!;
}

const codeIn = (m: Mail) => /<strong[^>]*>(\d{8})<\/strong>/u.exec(m.html)?.[1] ?? "";

/** Request a code and return what was emailed ("" when nothing was). */
async function ask(username: string, now = T0, ip = "10.0.0.1") {
  const before = sent.length;
  await reset.requestReset(username, { now, ip, transport }).delivery;
  return sent.length > before ? codeIn(sent.at(-1)!) : "";
}
const check = (username: string, code: string, now = T0) => reset.verifyResetCode(username, code, { now });
const wrong = (code: string) => (code === "00000000" ? "00000001" : "00000000");

describe("email address", () => {
  test("a local account with an email-shaped username gets that email", async () => {
    expect(usersDao.create("sam@example.com", "x").email).toBe("sam@example.com");
    expect(usersDao.create("plain", "x").email).toBeNull();
    expect(usersDao.create("ms@example.com", "", { authSource: "entra" }).email).toBeNull();
  });

  test("self-service reset is off by default", () => {
    expect(usersDao.create("plain", "x").selfResetEnabled).toBe(false);
  });

  test("admin reset uses only the saved email, never the username", async () => {
    const u = await person("sam@example.com", { email: null });
    usersDao.update(u.id, { email: null });
    await expect(users.resetUserPassword(u.id, "admin", "http://x", { transport })).rejects.toThrow(/no email/u);
  });

  test("changing an email alerts the old address and is audited", async () => {
    const u = await person();
    await users.setUserEmail(u.id, " New@Example.com ", "admin", { transport });
    expect(usersDao.findById(u.id)!.email).toBe("new@example.com");
    expect(sent.map((m) => m.to)).toEqual([["dana@example.com"]]);
    expect(auditDao.list().some((a) => a.action === "user.email_change")).toBe(true);
  });

  test("an invalid email and a Microsoft account are refused", async () => {
    const u = await person();
    await expect(users.setUserEmail(u.id, "nope", "admin", { transport })).rejects.toThrow();
    const ms = usersDao.create("ms@example.com", "", { authSource: "entra" });
    await expect(users.setUserEmail(ms.id, "a@b.co", "admin", { transport })).rejects.toThrow(/Microsoft/u);
    expect(() => users.updateUser(ms.id, { selfResetEnabled: true }, "admin")).toThrow(/Microsoft/u);
  });

  test("own email change needs the current password", async () => {
    await person();
    const call = (currentPassword: string) =>
      emailRoute.POST(
        new Request("http://localhost/api/auth/email", {
          method: "POST",
          headers: { "content-type": "application/json", "x-argus-user": "dana" },
          body: JSON.stringify({ currentPassword, email: "me@example.com" }),
        }),
      );
    expect((await call("wrong password!")).status).toBe(401);
    expect(usersDao.findByUsername("dana")!.email).toBe("dana@example.com");
    expect((await call(PW)).status).toBe(200);
    expect(usersDao.findByUsername("dana")!.email).toBe("me@example.com");
  });
});

describe("recovery email", () => {
  test("the code goes to the recovery email when one is set", async () => {
    const u = await person();
    usersDao.update(u.id, { recoveryEmail: "home@example.net" });
    await ask("dana");
    expect(sent.map((m) => m.to)).toEqual([["home@example.net"]]);
  });

  test("a recovery email alone is enough to reset", async () => {
    const u = await person("solo", { email: null });
    usersDao.update(u.id, { recoveryEmail: "home@example.net" });
    expect(await ask("solo")).toMatch(/^\d{8}$/u);
  });

  test("the password-changed notice goes to both addresses", async () => {
    const u = await person();
    usersDao.update(u.id, { recoveryEmail: "home@example.net" });
    const ticket = check("dana", await ask("dana"));
    sent = [];
    await reset.completeReset(ticket, NEW_PW, { now: T0, transport }).then((r) => r.delivery);
    expect(sent.flatMap((m) => m.to).sort()).toEqual(["dana@example.com", "home@example.net"]);
  });

  test("changing it alerts the previous recovery address, leaves the main email and is audited", async () => {
    const u = await person();
    await users.setUserEmail(u.id, "one@example.net", "admin", { transport }, "recoveryEmail");
    // First time set: the main address hears about it, so it can't be added quietly.
    expect(sent.map((m) => m.to)).toEqual([["dana@example.com"]]);
    sent = [];
    await users.setUserEmail(u.id, "two@example.net", "admin", { transport }, "recoveryEmail");
    expect(sent.map((m) => m.to)).toEqual([["one@example.net"]]);
    const after = usersDao.findById(u.id)!;
    expect([after.email, after.recoveryEmail]).toEqual(["dana@example.com", "two@example.net"]);
    expect(auditDao.list().some((a) => a.action === "user.recovery_email_change")).toBe(true);
  });

  test("own recovery email needs the current password; Microsoft accounts have none", async () => {
    await person();
    const call = (currentPassword: string) =>
      emailRoute.POST(
        new Request("http://localhost/api/auth/email", {
          method: "POST",
          headers: { "content-type": "application/json", "x-argus-user": "dana" },
          body: JSON.stringify({ currentPassword, recoveryEmail: "home@example.net" }),
        }),
      );
    expect((await call("wrong password!")).status).toBe(401);
    expect((await call(PW)).status).toBe(200);
    const after = usersDao.findByUsername("dana")!;
    expect([after.email, after.recoveryEmail]).toEqual(["dana@example.com", "home@example.net"]);
    const ms = usersDao.create("ms@example.com", "", { authSource: "entra" });
    await expect(users.setUserEmail(ms.id, "a@b.co", "admin", { transport }, "recoveryEmail")).rejects.toThrow(/Microsoft/u);
  });
});

describe("reset flow", () => {
  test("code, then ticket, then new password; sessions end and a notice is sent", async () => {
    const u = await person();
    usersDao.setPassword(u.id, u.passwordHash, true);
    const code = await ask("Dana");
    expect(code).toMatch(/^\d{8}$/u);
    const ticket = check("dana", code);
    await reset.completeReset(ticket, NEW_PW, { now: T0, transport }).then((r) => r.delivery);
    const after = usersDao.findById(u.id)!;
    expect(after.mustChangePassword).toBe(false);
    expect(after.sessionsRevokedAt).toBeTruthy();
    await expect(accounts.verifyLogin("dana", NEW_PW)).resolves.toBeTruthy();
    expect(sent.at(-1)!.subject).toMatch(/password was changed/iu);
    expect(auditDao.list().some((a) => a.action === "auth.reset_complete")).toBe(true);
  });

  test("requesting a code leaves the password working", async () => {
    await person();
    await ask("dana");
    await expect(accounts.verifyLogin("dana", PW)).resolves.toBeTruthy();
  });

  test("the code and the ticket each work once", async () => {
    await person();
    const code = await ask("dana");
    const ticket = check("dana", code);
    expect(() => check("dana", code)).toThrow();
    await reset.completeReset(ticket, NEW_PW, { now: T0, transport });
    await expect(reset.completeReset(ticket, "yet another password", { now: T0, transport })).rejects.toThrow();
  });

  test("two submissions of one ticket change the password once", async () => {
    await person();
    const ticket = check("dana", await ask("dana"));
    const results = await Promise.allSettled([
      reset.completeReset(ticket, NEW_PW, { now: T0, transport }),
      reset.completeReset(ticket, "yet another password", { now: T0, transport }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  test("a weak password is refused and the ticket can be used again", async () => {
    await person();
    const ticket = check("dana", await ask("dana"));
    await expect(reset.completeReset(ticket, "short", { now: T0, transport })).rejects.toThrow(/too short/iu);
    await expect(reset.completeReset(ticket, NEW_PW, { now: T0, transport })).resolves.toBeTruthy();
  });

  test("code and ticket expire after 10 minutes", async () => {
    await person();
    const code = await ask("dana");
    expect(() => check("dana", code, T0 + 11 * MIN)).toThrow();
    const ticket = check("dana", await ask("dana", T0 + 12 * MIN), T0 + 12 * MIN);
    await expect(reset.completeReset(ticket, NEW_PW, { now: T0 + 23 * MIN, transport })).rejects.toThrow();
  });

  test("five wrong tries kill the code", async () => {
    await person();
    const code = await ask("dana");
    for (let i = 0; i < 5; i++) expect(() => check("dana", wrong(code))).toThrow();
    expect(() => check("dana", code)).toThrow();
    expect(auditDao.list().some((a) => a.action === "auth.reset_lockout")).toBe(true);
  });

  test("only the latest code works", async () => {
    await person();
    const first = await ask("dana");
    const second = await ask("dana", T0 + 2 * MIN);
    if (first !== second) expect(() => check("dana", first, T0 + 2 * MIN)).toThrow();
    expect(check("dana", second, T0 + 2 * MIN)).toBeTruthy();
  });

  test("60 s cooldown and 5 requests per hour per username, known or not", async () => {
    await person();
    for (const name of ["dana", "nobody"]) {
      await ask(name, T0);
      expect(() => reset.requestReset(name, { now: T0 + 30_000, transport })).toThrow(/try again/iu);
      for (let i = 1; i < 5; i++) await ask(name, T0 + i * 2 * MIN);
      expect(() => reset.requestReset(name, { now: T0 + 12 * MIN, transport })).toThrow(/try again/iu);
    }
  });

  test("20 requests per hour per address", async () => {
    for (let i = 0; i < 20; i++) await ask(`user${i}`);
    expect(() => reset.requestReset("user20", { now: T0, ip: "10.0.0.1", transport })).toThrow(/try again/iu);
    expect(() => reset.requestReset("user20", { now: T0, ip: "10.0.0.2", transport })).not.toThrow();
  });

  test("no code for switched-off, disabled, email-less, Microsoft or unknown accounts", async () => {
    await person("off", { selfReset: false });
    await person("noemail", { email: null });
    const d = await person("gone");
    usersDao.update(d.id, { disabledAt: new Date().toISOString() });
    const ms = usersDao.create("ms@example.com", "", { authSource: "entra", email: "ms@example.com" });
    usersDao.update(ms.id, { selfResetEnabled: true });
    for (const name of ["off", "noemail", "gone", "ms@example.com", "nobody"]) expect(await ask(name)).toBe("");
    expect(sent).toHaveLength(0);
  });

  test("any later change to the account cancels a pending code and ticket", async () => {
    const changes: ((id: string) => unknown)[] = [
      (id) => usersDao.update(id, { selfResetEnabled: false }),
      (id) => usersDao.update(id, { email: "x@example.com" }),
      (id) => usersDao.update(id, { recoveryEmail: "y@example.com" }),
      (id) => usersDao.update(id, { disabledAt: new Date().toISOString() }),
      (id) => usersDao.setPassword(id, "other-hash"),
      (id) => usersDao.delete(id),
    ];
    for (const [i, change] of changes.entries()) {
      const a = await person(`code${i}`);
      const code = await ask(a.username, T0, `10.1.0.${i}`);
      const b = await person(`tick${i}`);
      const ticket = check(b.username, await ask(b.username, T0, `10.2.0.${i}`));
      await Bun.sleep(2);
      change(a.id);
      change(b.id);
      expect(() => check(a.username, code)).toThrow();
      await expect(reset.completeReset(ticket, NEW_PW, { now: T0, transport })).rejects.toThrow();
    }
  });

  test("a mail failure is swallowed and audited", async () => {
    await person();
    const broken = { send: async () => Promise.reject(new Error("graph down")) };
    await expect(reset.requestReset("dana", { now: T0, transport: broken }).delivery).resolves.toBeUndefined();
    expect(auditDao.list().some((a) => a.action === "auth.reset_request" && a.outcome === "error")).toBe(true);
  });
});

describe("without a sender mailbox: the code goes to the Argus log", () => {
  let lines: string[] = [];
  let spy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    delete process.env.ARGUS_MAIL_OUTBOX;
    delete process.env.ARGUS_RESET_CODE_LOG;
    lines = [];
    spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  });
  afterEach(() => {
    spy.mockRestore();
    process.env.ARGUS_MAIL_OUTBOX = join(dir, "outbox");
    delete process.env.ARGUS_RESET_CODE_LOG;
  });
  const logged = (username: string) =>
    lines.map((l) => new RegExp(`reset code for "${username}": (\\d{8})`, "u").exec(l)?.[1]).find(Boolean) ?? "";
  const askLog = async (username: string, now = T0, ip = "10.9.0.1") => {
    await reset.requestReset(username, { now, ip, transport }).delivery;
    return logged(username);
  };

  test("the channel is email with a sender, the log without one, and nothing when turned off", () => {
    process.env.ARGUS_MAIL_OUTBOX = join(dir, "outbox");
    expect(reset.resetChannel()).toBe("email");
    delete process.env.ARGUS_MAIL_OUTBOX;
    expect(reset.resetChannel()).toBe("log");
    process.env.ARGUS_RESET_CODE_LOG = "off";
    expect(reset.resetChannel()).toBeNull();
  });

  test("a local account without email or opt-in resets with the logged code; sessions end", async () => {
    const u = await person("solo", { email: null, selfReset: false });
    const code = await askLog("solo");
    expect(code).toMatch(/^\d{8}$/u);
    expect(sent).toHaveLength(0);
    const ticket = check("solo", code);
    await (await reset.completeReset(ticket, NEW_PW, { now: T0, transport })).delivery;
    await expect(accounts.verifyLogin("solo", NEW_PW)).resolves.toBeTruthy();
    expect(usersDao.findById(u.id)!.sessionsRevokedAt).toBeTruthy();
    expect(auditDao.list().some((a) => a.action === "auth.reset_request" && a.outcome === "success")).toBe(true);
  });

  test("no code for disabled, Microsoft or unknown accounts", async () => {
    const d = await person("gone", { email: null });
    usersDao.update(d.id, { disabledAt: new Date().toISOString() });
    usersDao.create("ms@example.com", "", { authSource: "entra", email: "ms@example.com" });
    for (const name of ["gone", "ms@example.com", "nobody"]) expect(await askLog(name, T0, `10.9.1.${name.length}`)).toBe("");
    expect(lines.filter((l) => l.includes("reset code"))).toHaveLength(0);
  });

  test("turned off with ARGUS_RESET_CODE_LOG=off: nothing is logged", async () => {
    process.env.ARGUS_RESET_CODE_LOG = "off";
    await person("solo", { email: null });
    expect(await askLog("solo")).toBe("");
  });

  test("a logged code still expires, works once and is cancelled by an account change", async () => {
    const a = await person("solo", { email: null });
    const code = await askLog("solo");
    expect(() => check("solo", code, T0 + 10 * MIN)).toThrow();
    const again = await askLog("solo", T0 + 2 * MIN);
    await Bun.sleep(2);
    usersDao.setPassword(a.id, "other-hash");
    expect(() => check("solo", again, T0 + 2 * MIN)).toThrow();
  });

  test("the sign-in page is told reset is available, and how the code is delivered", async () => {
    const body = await (await providersRoute.GET()).json();
    expect(body.data.passwordReset).toBe(true);
    expect(body.data.resetChannel).toBe("log");
    expect(body.data.containerName).toBe("argus");
    process.env.ARGUS_CONTAINER_NAME = "homelab-argus-argus-1";
    expect((await (await providersRoute.GET()).json()).data.containerName).toBe("homelab-argus-argus-1");
    delete process.env.ARGUS_CONTAINER_NAME;
  });
});

describe("routes", () => {
  const post = (path: string, body: unknown, cookie?: string) =>
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });

  test("the three routes are public", () => {
    for (const p of ["/api/auth/forgot", "/api/auth/forgot/verify", "/api/auth/forgot/reset"]) {
      expect(isPublicPath(p)).toBe(true);
    }
    expect(isPublicPath("/api/auth/email")).toBe(false);
  });

  test("same reply for a known and an unknown username", async () => {
    await person();
    const a = await forgotRoute.POST(post("/api/auth/forgot", { username: "dana" }));
    const b = await forgotRoute.POST(post("/api/auth/forgot", { username: "nobody" }));
    expect([a.status, await a.json()]).toEqual([b.status, await b.json()]);
  });

  test("a new password needs the ticket cookie set by verify", async () => {
    await person();
    expect((await resetRoute.POST(post("/api/auth/forgot/reset", { newPassword: NEW_PW }))).status).toBe(401);
    await reset.requestReset("dana", { transport }).delivery;
    const res = await verifyRoute.POST(post("/api/auth/forgot/verify", { username: "dana", code: codeIn(sent[0]!) }));
    expect(res.status).toBe(200);
    const header = res.headers.get("set-cookie")!;
    expect(header).toMatch(/HttpOnly/iu);
    expect(header).toMatch(/SameSite=strict/iu);
    expect(JSON.stringify(await res.json())).not.toContain(header.split(";")[0]!.split("=")[1]!);
    const done = await resetRoute.POST(
      post("/api/auth/forgot/reset", { newPassword: NEW_PW }, header.split(";")[0]),
    );
    expect(done.status).toBe(200);
    await expect(accounts.verifyLogin("dana", NEW_PW)).resolves.toBeTruthy();
  });
});
