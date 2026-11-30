import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";

const dir = mkdtempSync(join(tmpdir(), "argus-ai-connections-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "4".repeat(64);

const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");
const { integrationsDao } = await import("../src/db/dao/integrations");
const { agentsDao, agentRunsDao } = await import("../src/db/dao/agents");
const { vaultService } = await import("../src/services/vault/vault");
const { modelConnections } = await import("../src/services/ai/connections");
const { aiConfigService } = await import("../src/services/ai/config");
const { savedModelSettings, testInvestigationModel } = await import("../src/services/ai/model");
const { runAgent } = await import("../src/services/agents/runner");
const { agentsService, agentInputSchema } = await import("../src/services/agents/service");
const connectionRoute = await import("../src/app/api/ai/connections/route");

beforeAll(() => runMigrations());
afterAll(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });

const success = async () => ({ ok: true });
const local = { name: "Local lab", provider: "ollama" as const, model: "qwen", baseUrl: "http://ollama:11434/v1" };
const hosted = { name: "Hosted", provider: "groq" as const, model: "hosted-model", apiKey: "fake-secret" };
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const generateTool = (toolName: string, input: unknown) => new MockLanguageModelV4({
  doGenerate: async () => ({
    content: [{ type: "tool-call" as const, toolCallId: "tool-1", toolName, input: JSON.stringify(input) }],
    finishReason: { unified: "tool-calls", raw: "tool_use" }, usage, warnings: [],
  }),
});

describe("multiple AI model connections", () => {
  test("upgrades the existing default without losing its credential, enablement or notice", async () => {
    aiConfigService.acceptNotice("admin");
    aiConfigService.saveProvider({ provider: "groq", model: "old-model", apiKey: "old-key" }, "admin");
    aiConfigService.setEnabled(true, false, "admin");
    expect(modelConnections.view()).toMatchObject({ defaultId: "legacy-default", connections: [{ hasKey: true, status: "untested" }] });
    expect(savedModelSettings().apiKey).toBe("old-key");
    expect(aiConfigService.view().keysStored).toContain("groq");
    await modelConnections.save(local, "admin", success);
    expect(modelConnections.view().connections).toHaveLength(2);
    expect(savedModelSettings().model).toBe("old-model");
    expect(aiConfigService.view()).toMatchObject({ enabled: true, noticeCurrent: true, model: "old-model" });
    expect(integrationsDao.findByProvider("ai")?.config).toMatchObject({ provider: null, model: null, baseUrl: null });
  });

  test("refuses a link-local endpoint (cloud metadata) before testing it", async () => {
    let called = false;
    const probe = async () => { called = true; return { ok: true }; };
    const before = modelConnections.view().connections.length;
    await expect(
      modelConnections.save({ ...local, name: "Metadata", baseUrl: "http://169.254.169.254/v1" }, "admin", probe),
    ).rejects.toThrow(/link-local/);
    expect(called).toBe(false);
    expect(modelConnections.view().connections).toHaveLength(before);
  });

  test("checks candidates before persisting them, and keeps credentials isolated even within one provider", async () => {
    const settingsBefore = savedModelSettings();
    await expect(modelConnections.save({ id: "legacy-default", ...hosted }, "admin", async () => ({ ok: false, error: "Rejected" }))).rejects.toThrow("Rejected");
    expect(savedModelSettings()).toEqual(settingsBefore);
    await expect(modelConnections.save(hosted, "admin", async () => ({ ok: false }))).rejects.toThrow("unchanged");
    expect(modelConnections.view().connections).toHaveLength(2);
    await modelConnections.save(hosted, "admin", success);
    const third = modelConnections.view().connections.find((c) => c.name === hosted.name)!;
    expect(savedModelSettings(third.id).apiKey).toBe("fake-secret");
    expect(savedModelSettings().apiKey).toBe("old-key");
    const exposed = await (await connectionRoute.GET()).text();
    expect(exposed).not.toContain("fake-secret");
    expect(exposed).not.toContain("old-key");
    expect(vaultService.list().find((e) => e.key === `ai_key_connection_${third.id}`)?.masked).toBe("••••••••");
  });

  test("never reuses a key at a different endpoint or retargets existing connections", async () => {
    const item = modelConnections.view().connections.find((c) => c.name === local.name)!;
    const other = "https://another.example/v1";
    expect(modelConnections.keyForDraft(item.id, "ollama", other)).toBeUndefined();
    await expect(modelConnections.save({ ...local, id: item.id, baseUrl: other }, "admin", success)).rejects.toThrow("Add a new connection");
    expect(savedModelSettings(item.id).baseUrl).toBe(local.baseUrl);
    await expect(modelConnections.save({ ...local, baseUrl: "https://user:secret@host.invalid/v1" }, "admin", success)).rejects.toThrow("embedded credentials");
  });

  test("an override stays explicit across default changes and never falls back", async () => {
    const item = modelConnections.view().connections.find((c) => c.name === local.name)!;
    const cloud = modelConnections.view().connections.find((c) => c.name === hosted.name)!;
    modelConnections.setDefault(cloud.id, "admin");
    expect(savedModelSettings().provider).toBe("groq");
    expect(savedModelSettings(item.id).provider).toBe("ollama");
    expect(() => savedModelSettings("missing")).toThrow("no longer exists");
    const input = agentInputSchema.parse({ name: "Local only", instructions: "Check existing records.", modelConnectionId: item.id });
    const agent = agentsService.create(input, "admin");
    expect(agentsDao.findById(agent.id)?.modelConnectionId).toBe(item.id);
    expect(() => modelConnections.remove(item.id, "admin")).toThrow("assigned to an investigation");
    const transport = {
      get: async <T>() => ({ value: [] as T[], latencyMs: 0 }),
      getOne: async <T>() => ({ data: {} as T, latencyMs: 0 }),
    };
    const run = await runAgent(agent.id, { trigger: "manual", actor: "admin" }, {
      transport, model: generateTool("submit_findings", { summary: "No findings", findings: [] }),
    });
    expect(run).toMatchObject({ provider: "ollama", model: "qwen", status: "success" });
    agentRunsDao.finish(run.id, { status: "success" });
    expect(modelConnections.view().readiness.firstRun).toBe(true);
    await modelConnections.verify(item.id, async () => ({ ok: false, error: "Local model unavailable" }));
    await expect(runAgent(agent.id, { trigger: "manual", actor: "admin" }, { transport })).rejects.toThrow("No other connection was used");
  });

  test("a built-in first investigation is created on demand without a schedule", async () => {
    const { AGENT_TEMPLATES } = await import("../src/services/agents/templates");
    const first = agentsService.createFromTemplate(AGENT_TEMPLATES[0].id, "admin", true);
    expect(first).toMatchObject({ scheduleType: "manual", schedulePreset: null, cronExpression: null, modelConnectionId: null });
  });

  test("the model probe requires a valid synthetic tool call", async () => {
    const cfg = { ...local, apiKey: undefined };
    expect((await testInvestigationModel(cfg, generateTool("check_connection", { code: "argus-test" }))).ok).toBe(true);
    expect((await testInvestigationModel(cfg, generateTool("check_connection", { code: "wrong" }))).ok).toBe(false);
  });

  test("readiness requires the dedicated app, not merely the reporting integration", () => {
    integrationsDao.upsert("microsoft365", { name: "Reporting", status: "connected" });
    expect(modelConnections.view().readiness.agentsApp).toBe("disconnected");
  });
});
