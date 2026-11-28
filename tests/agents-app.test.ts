import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-agents-app-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "2".repeat(64);

const { requiredAgentScopes, isReadOnlyScope, liveAgentsGraphTransport, agentsApp, AGENTS_PROVIDER } = await import(
  "../src/services/graph/agents-client"
);
const { automationApp } = await import("../src/services/graph/automation-client");
const { dedicatedApp } = await import("../src/services/graph/dedicated-apps");
const { vaultService } = await import("../src/services/vault/vault");
const certRoute = await import("../src/app/api/integrations/[provider]/cert/route");
const testRoute = await import("../src/app/api/integrations/[provider]/test/route");
const permsRoute = await import("../src/app/api/integrations/[provider]/required-permissions/route");
const vaultRoute = await import("../src/app/api/vault/route");
const integrationsRoute = await import("../src/app/api/integrations/route");
const { vaultInputSchema } = await import("../src/lib/validation");
const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");

beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const ctx = (provider: string) => ({ params: Promise.resolve({ provider }) });

describe("AI agents Entra app", () => {
  test("asks only for read scopes", async () => {
    const scopes = await requiredAgentScopes();
    expect(scopes.length).toBeGreaterThan(2);
    expect(scopes).toContain("Organization.Read.All");
    for (const s of scopes) expect(isReadOnlyScope(s)).toBe(true);
    expect(isReadOnlyScope("User.ReadWrite.All")).toBe(false);
    expect(isReadOnlyScope("Mail.Send")).toBe(false);
  });

  test("its transport can only read", () => {
    expect(Object.keys(liveAgentsGraphTransport).sort()).toEqual(["get", "getOne"]);
  });

  test("is separate from the automation app", () => {
    expect(agentsApp).not.toBe(automationApp);
    expect(dedicatedApp(AGENTS_PROVIDER)).toBe(agentsApp);
    expect(dedicatedApp("microsoft365-automation")).toBe(automationApp);
    expect(dedicatedApp("microsoft365")).toBeUndefined();
  });

  test("has its own integration row", async () => {
    const b = await (await integrationsRoute.GET()).json();
    expect(b.data.map((i: { provider: string }) => i.provider)).toContain("microsoft365-agents");
  });

  test("generating a certificate writes agent_* vault keys only", async () => {
    const res = await certRoute.POST(new Request("http://t/api/integrations/microsoft365-agents/cert", { method: "POST" }), ctx(AGENTS_PROVIDER));
    const b = await res.json();
    expect(b.success).toBe(true);
    expect(vaultService.has("agent_clientPrivateKey")).toBe(true);
    expect(vaultService.has("agent_certThumbprintX5t")).toBe(true);
    expect(vaultService.has("auto_clientPrivateKey")).toBe(false);
    expect(vaultService.list().find((e) => e.key === "agent_clientPrivateKey")?.masked).toBe("••••••••");
  });

  test("vault reports each dedicated app's state and validates agent ids", async () => {
    const b = await (await vaultRoute.GET()).json();
    expect(b.data.apps["microsoft365-agents"]).toEqual({ configured: false, authMode: "certificate" });
    expect(vaultInputSchema.safeParse({ agent_clientId: "not-a-guid" }).success).toBe(false);
    expect(vaultInputSchema.safeParse({ agent_clientId: "11111111-1111-1111-1111-111111111111" }).success).toBe(true);
  });

  test("connection test fails clearly before setup", async () => {
    const b = await (await testRoute.POST(new Request("http://t", { method: "POST" }), ctx(AGENTS_PROVIDER))).json();
    expect(b.success).toBe(true);
    expect(b.data.ok).toBe(false);
    expect(b.data.steps.auth.error).toContain("Microsoft 365 AI Agents");
  });

  test("required-permissions lists the read scopes", async () => {
    const b = await (await permsRoute.GET(new Request("http://t/x"), ctx(AGENTS_PROVIDER))).json();
    expect(b.success).toBe(true);
    for (const s of b.data.scopes as string[]) expect(isReadOnlyScope(s)).toBe(true);
  });
});
