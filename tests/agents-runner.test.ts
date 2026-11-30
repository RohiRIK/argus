import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";

const dir = mkdtempSync(join(tmpdir(), "argus-agents-run-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "3".repeat(64);

const { runAgent, systemPrompt } = await import("../src/services/agents/runner");
const { validateGraphPath } = await import("../src/services/agents/tools");
const { agentsDao, agentRunsDao, agentProposalsDao } = await import("../src/db/dao/agents");
const { aiConfigService } = await import("../src/services/ai/config");
const { listReports } = await import("../src/services/reports/registry");
const { listAutomations } = await import("../src/services/automations/registry");
const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");

beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const call = (toolName: string, input: unknown, id = toolName) => ({
  content: [{ type: "tool-call" as const, toolCallId: `c-${id}`, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls" as const, raw: "tool_use" },
  usage,
  warnings: [],
});
const text = (t: string) => ({
  content: [{ type: "text" as const, text: t }],
  finishReason: { unified: "stop" as const, raw: "end_turn" },
  usage,
  warnings: [],
});

function scripted(...responses: ReturnType<typeof call>[] | ReturnType<typeof text>[]) {
  let i = 0;
  const calls: unknown[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (opts) => {
      calls.push(opts);
      const r = (responses as unknown[])[Math.min(i, responses.length - 1)];
      i++;
      return r as never;
    },
  });
  return { model, calls };
}

const graphCalls: string[] = [];
const transport = {
  async get<T>(path: string) {
    graphCalls.push(path);
    return { value: [{ id: "u1", displayName: "Dana", accountEnabled: false }] as T[], latencyMs: 1, truncated: false };
  },
  async getOne<T>(path: string) {
    graphCalls.push(path);
    return { data: { id: "x" } as T, latencyMs: 1 };
  },
};

function makeAgent(tools: string[], maxSteps = 6) {
  return agentsDao.create({ name: `Agent ${Math.random()}`, instructions: "Find disabled users.", tools, maxSteps, createdBy: "alice" });
}

describe("agent runner", () => {
  test("refuses to run while AI is off", async () => {
    const a = makeAgent(["graph_get"]);
    await expect(runAgent(a.id, { trigger: "manual", actor: "alice" }, { model: scripted(text("x")).model, transport })).rejects.toThrow(
      "turned off",
    );
  });

  test("calls tools, logs every step and stores structured findings", async () => {
    aiConfigService.acceptNotice("alice");
    aiConfigService.saveProvider({ provider: "ollama", model: "llama" }, "alice");
    aiConfigService.setEnabled(true, true, "alice");
    const a = makeAgent(["graph_get"]);
    const { model } = scripted(
      call("graph_get", { path: "/users?$filter=accountEnabled eq false" }),
      call("submit_findings", {
        summary: "Checked users; one is disabled.",
        findings: [
          { severity: "low", title: "Disabled user", detail: "Dana is disabled", evidence: ["accountEnabled=false"], affected: ["Dana"], recommendation: "Remove licenses" },
        ],
      }),
    );
    const run = await runAgent(a.id, { trigger: "manual", actor: "alice" }, { model, transport });
    expect(run.status).toBe("success");
    expect(run.summary).toContain("disabled");
    expect(run.findings).toHaveLength(1);
    expect(run.findings[0].severity).toBe("low");
    // graph_get with a path containing spaces is rejected; the step records the failure.
    expect(run.steps[0].tool).toBe("graph_get");
    expect(run.steps[0].ok).toBe(false);
    expect(run.inputTokens).toBeGreaterThan(0);
  });

  test("Graph paths: relative only", () => {
    expect(validateGraphPath("/users?$top=5")).toBe("/users?$top=5");
    expect(validateGraphPath("/v1.0/users")).toBe("/users");
    expect(() => validateGraphPath("https://evil.example/x")).toThrow();
    expect(() => validateGraphPath("/users/../me")).toThrow();
  });

  test("a successful Graph read lands in the step log", async () => {
    const a = makeAgent(["graph_get"]);
    graphCalls.length = 0;
    const { model } = scripted(
      call("graph_get", { path: "/users?$filter=accountEnabled%20eq%20false&$top=5" }),
      call("submit_findings", { summary: "ok", findings: [] }),
    );
    const run = await runAgent(a.id, { trigger: "manual", actor: "alice" }, { model, transport });
    expect(graphCalls).toEqual(["/users?$filter=accountEnabled%20eq%20false&$top=5"]);
    expect(run.steps[0].ok).toBe(true);
    expect(run.steps[0].output).toContain("Dana");
    expect(run.findings).toEqual([]);
  });

  test("tools the agent was not given do not exist", async () => {
    const a = makeAgent(["graph_get"]);
    const { model, calls } = scripted(call("submit_findings", { summary: "nothing", findings: [] }));
    await runAgent(a.id, { trigger: "manual", actor: "alice" }, { model, transport });
    const toolNames = ((calls[0] as { tools: { name: string }[] }).tools ?? []).map((t) => t.name).sort();
    expect(toolNames).toEqual(["graph_get", "submit_findings"]);
  });

  test("runs reports through the agents transport", async () => {
    const report = listReports().find((r) => r.dataSource !== "usage-csv")!;
    const a = makeAgent(["run_report"]);
    const { model } = scripted(
      call("run_report", { reportId: report.id }),
      call("submit_findings", { summary: "ran report", findings: [] }),
    );
    const run = await runAgent(a.id, { trigger: "manual", actor: "alice" }, { model, transport });
    expect(run.steps[0].tool).toBe("run_report");
    expect(run.status).toBe("success");
  });

  test("propose_automation records a pending proposal and nothing else", async () => {
    const auto = listAutomations()[0];
    const a = makeAgent(["propose_automation"]);
    const { model } = scripted(
      call("propose_automation", { automationId: auto.id, params: {}, reason: "evidence" }),
      call("submit_findings", { summary: "proposed", findings: [] }),
    );
    const run = await runAgent(a.id, { trigger: "manual", actor: "alice" }, { model, transport });
    const proposals = agentProposalsDao.forRun(run.id);
    expect(proposals).toHaveLength(1);
    expect(proposals[0].status).toBe("pending");
    expect(proposals[0].automationType).toBe(auto.id);
  });

  test("out of steps: forces a final findings call", async () => {
    const a = makeAgent(["graph_get"], 1);
    const { model } = scripted(call("graph_get", { path: "/users" }), call("submit_findings", { summary: "partial", findings: [] }));
    const run = await runAgent(a.id, { trigger: "manual", actor: "alice" }, { model, transport });
    expect(run.status).toBe("success");
    expect(run.summary).toBe("partial");
  });

  test("a model that never submits findings fails the run with a clear message", async () => {
    const a = makeAgent(["graph_get"], 1);
    const { model } = scripted(text("I think everything is fine."));
    const run = await runAgent(a.id, { trigger: "manual", actor: "alice" }, { model, transport });
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("expected format");
  });

  test("provider errors are stored safely", async () => {
    const a = makeAgent(["graph_get"]);
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw Object.assign(new Error("bad key sk-123"), { statusCode: 401 });
      },
    });
    const run = await runAgent(a.id, { trigger: "manual", actor: "alice" }, { model, transport });
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toBe("The provider rejected the API key.");
    expect(agentRunsDao.forAgent(a.id)).toHaveLength(1);
  });

  test("system prompt states the rules", () => {
    const p = systemPrompt({ orgName: "Contoso", timezone: "UTC", now: new Date(0), maxSteps: 5, canPropose: false });
    expect(p).toContain("Contoso");
    expect(p).toContain("submit_findings");
    expect(p).toContain("Never invent data");
  });
});
