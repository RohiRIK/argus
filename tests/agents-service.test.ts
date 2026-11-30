import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "argus-agents-svc-"));
process.env.ARGUS_DB_PATH = join(dir, "test.db");
process.env.ARGUS_MASTER_KEY = "4".repeat(64);

const { agentsService, decideProposal } = await import("../src/services/agents/service");
const { AGENT_TEMPLATES } = await import("../src/services/agents/templates");
const { agentRunnableReports } = await import("../src/services/agents/tools");
const { agentsDao, agentRunsDao, agentProposalsDao } = await import("../src/db/dao/agents");
const { shouldEmail, deliverAgentRun } = await import("../src/services/agents/deliver");
const { renderAgentRunEmail } = await import("../src/services/agents/email");
const { aiConfigService } = await import("../src/services/ai/config");
const { automationPoliciesDao } = await import("../src/db/dao/automations");
const { listAutomations } = await import("../src/services/automations/registry");
const { settingsDao } = await import("../src/db/dao/settings");
const { scheduledAgentIds } = await import("../src/services/scheduler");
const agentsRoute = await import("../src/app/api/agents/route");
const proposalRoute = await import("../src/app/api/agents/proposals/[id]/route");
const { runMigrations } = await import("../src/db/migrate");
const { closeDb } = await import("../src/db/client");

beforeAll(() => runMigrations());
afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const post = (url: string, body: unknown, user = "alice") =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-argus-user": user }, body: JSON.stringify(body) });

const baseInput = {
  name: "Stale admins",
  description: "",
  instructions: "Find admins who have not signed in for 60 days.",
  tools: ["run_report" as const],
  reportIds: [],
  maxSteps: 8,
  scheduleType: "manual" as const,
  schedulePreset: null,
  cronExpression: null,
  recipients: [],
  recipientGroupIds: [],
  notifyOn: "findings_only" as const,
  status: "active" as const,
};

describe("templates", () => {
  test("every template only references reports an agent can run", () => {
    const runnable = new Set(agentRunnableReports().map((r) => r.id));
    for (const t of AGENT_TEMPLATES) {
      expect(t.instructions.length).toBeGreaterThan(50);
      for (const id of t.reportIds) expect(runnable.has(id)).toBe(true);
    }
    expect(new Set(AGENT_TEMPLATES.map((t) => t.id)).size).toBe(AGENT_TEMPLATES.length);
  });

  test("createFromTemplate creates a scheduled agent", () => {
    const t = AGENT_TEMPLATES[0];
    const a = agentsService.createFromTemplate(t.id, "alice");
    expect(a.templateId).toBe(t.id);
    expect(a.scheduleType).toBe("preset");
    expect(scheduledAgentIds()).toContain(a.id);
    expect(() => agentsService.createFromTemplate("nope", "alice")).toThrow();
  });
});

describe("agentsService", () => {
  test("validates cron and report ids", () => {
    expect(() => agentsService.create({ ...baseInput, scheduleType: "cron", cronExpression: "not a cron" }, "a")).toThrow();
    expect(() => agentsService.create({ ...baseInput, reportIds: ["does-not-exist"] }, "a")).toThrow();
  });

  test("create, update and remove keep the scheduler in sync", () => {
    const a = agentsService.create(baseInput, "alice");
    expect(scheduledAgentIds()).not.toContain(a.id);
    agentsService.update(a.id, { scheduleType: "preset", schedulePreset: "weekly" }, "alice");
    expect(scheduledAgentIds()).toContain(a.id);
    agentsService.remove(a.id, "alice");
    expect(agentsDao.findById(a.id)).toBeUndefined();
    expect(scheduledAgentIds()).not.toContain(a.id);
  });
});

describe("API", () => {
  test("POST /api/agents refuses while AI is off, works once it is on", async () => {
    const off = await agentsRoute.POST(post("http://x/api/agents", { templateId: AGENT_TEMPLATES[1].id }));
    expect(off.status).toBeGreaterThanOrEqual(400);

    aiConfigService.acceptNotice("alice");
    aiConfigService.saveProvider({ provider: "ollama", model: "llama3" }, "alice");
    aiConfigService.setEnabled(true, true, "alice");
    const on = await agentsRoute.POST(post("http://x/api/agents", { templateId: AGENT_TEMPLATES[1].id }));
    const body = await on.json();
    expect(body.success).toBe(true);
    expect(body.data.templateId).toBe(AGENT_TEMPLATES[1].id);

    const list = await (await agentsRoute.GET()).json();
    expect(list.data.ai.enabled).toBe(true);
    expect(list.data.templates.length).toBe(AGENT_TEMPLATES.length);
    expect(list.data.agents.some((a: { id: string }) => a.id === body.data.id)).toBe(true);
  });
});

describe("proposals", () => {
  function pendingProposal() {
    const agent = agentsService.create({ ...baseInput, name: "Proposer" }, "alice");
    const run = agentRunsDao.start({ agentId: agent.id, trigger: "manual", triggeredBy: "alice", provider: "ollama", model: "llama3" });
    const automation = listAutomations()[0];
    return agentProposalsDao.create({ runId: run.id, agentId: agent.id, automationType: automation.id, params: {}, reason: "Because" });
  }

  test("approve creates an audit-mode policy and starts its audit run", async () => {
    const p = pendingProposal();
    const started: string[] = [];
    const { proposal, policy } = await decideProposal(p.id, "approve", "admin", { startAudit: async (id) => started.push(id) });
    expect(proposal?.status).toBe("approved");
    expect(policy?.mode).toBe("audit");
    expect(policy?.scheduleType).toBe("manual");
    expect(policy?.tags).toContain("ai-suggested");
    expect(automationPoliciesDao.findById(policy!.id)).toBeDefined();
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toEqual([policy!.id]);
    await expect(decideProposal(p.id, "reject", "admin")).rejects.toThrow(/already approved/);
  });

  test("reject creates nothing", async () => {
    const p = pendingProposal();
    const before = automationPoliciesDao.findAll().length;
    const { proposal, policy } = await decideProposal(p.id, "reject", "admin");
    expect(proposal?.status).toBe("rejected");
    expect(policy).toBeNull();
    expect(automationPoliciesDao.findAll().length).toBe(before);
  });

  test("route rejects an unknown decision", async () => {
    const p = pendingProposal();
    const res = await proposalRoute.POST(post(`http://x/api/agents/proposals/${p.id}`, { decision: "maybe" }), {
      params: Promise.resolve({ id: p.id }),
    });
    expect(res.status).toBe(400);
    expect(agentProposalsDao.findById(p.id)?.status).toBe("pending");
  });
});

describe("email", () => {
  const finding = { severity: "high" as const, title: "Admin without MFA", detail: "d", evidence: ["e"], affected: ["a@x"], recommendation: "r" };

  test("shouldEmail follows notifyOn", () => {
    expect(shouldEmail({ notifyOn: "never" }, { status: "failed", findings: [] })).toBe(false);
    expect(shouldEmail({ notifyOn: "always" }, { status: "success", findings: [] })).toBe(true);
    expect(shouldEmail({ notifyOn: "findings_only" }, { status: "success", findings: [] })).toBe(false);
    expect(shouldEmail({ notifyOn: "findings_only" }, { status: "success", findings: [finding] })).toBe(true);
    expect(shouldEmail({ notifyOn: "findings_only" }, { status: "failed", findings: [] })).toBe(true);
  });

  test("renders findings and escapes HTML", () => {
    const { subject, html } = renderAgentRunEmail({
      organizationName: "Contoso",
      agent: { name: "Review <b>" },
      run: { id: "r", status: "success", summary: "Sum", findings: [finding], startedAt: new Date().toISOString(), model: "m", errorMessage: null },
      proposals: [],
    });
    expect(subject).toContain("1");
    expect(html).toContain("Admin without MFA");
    expect(html).not.toContain("<b>");
  });

  test("deliverAgentRun sends to resolved recipients and marks the run", async () => {
    settingsDao.update({ fromAddress: "argus@contoso.com" });
    const agent = agentsService.create({ ...baseInput, name: "Mailer", recipients: ["sec@contoso.com"] }, "alice");
    const started = agentRunsDao.start({ agentId: agent.id, trigger: "manual", triggeredBy: "alice", provider: "ollama", model: "llama3" });
    const run = agentRunsDao.finish(started.id, { status: "success", summary: "s", findings: [finding] })!;
    const sent: { to: string[]; subject: string }[] = [];
    const ok = await deliverAgentRun(agent, run, {
      canSendEmail: true,
      resolveRecipients: async (o) => ({ emails: o.directRecipients, warnings: [] }) as never,
      email: { send: async (m) => void sent.push({ to: m.to as string[], subject: m.subject }) },
    });
    expect(ok).toBe(true);
    expect(sent[0].to).toEqual(["sec@contoso.com"]);
    expect(agentRunsDao.findById(run.id)?.emailSent).toBe(true);

    const quiet = agentRunsDao.finish(agentRunsDao.start({ agentId: agent.id, trigger: "manual", triggeredBy: null, provider: "o", model: "m" }).id, {
      status: "success",
      findings: [],
    })!;
    expect(await deliverAgentRun(agent, quiet, { canSendEmail: true, email: { send: async () => void sent.push({ to: [], subject: "" }) } })).toBe(false);
    expect(sent.length).toBe(1);
  });
});
