import { z } from "zod";
import { agentRunsDao, agentsDao } from "@/db/dao/agents";
import { auditDao } from "@/db/dao/audit";
import type { Agent } from "@/db/schema";
import { isValidCron } from "@/lib/cron";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { partialPatch } from "@/lib/validation";
import { addOrReplaceAgent, removeAgent } from "@/services/scheduler";
import { modelConnections } from "@/services/ai/connections";
import { getAgentTemplate } from "./templates";
import { AGENT_TOOL_IDS, agentRunnableReports } from "./tools";
import { isAgentRunning } from "./runner";

const baseSchema = z.object({
  modelConnectionId: z.string().min(1).max(80).nullable().optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).default(""),
  instructions: z.string().trim().min(10, "Describe what to investigate (at least a sentence).").max(8000),
  tools: z.array(z.enum(AGENT_TOOL_IDS)).min(1, "Pick at least one tool").default(["run_report", "graph_get"]),
  reportIds: z.array(z.string().min(1)).max(50).default([]),
  maxSteps: z.number().int().min(2).max(30).default(12),
  scheduleType: z.enum(["manual", "preset", "cron"]).default("manual"),
  schedulePreset: z.string().nullable().optional(),
  cronExpression: z.string().nullable().optional(),
  recipients: z.array(z.string().email()).default([]),
  recipientGroupIds: z.array(z.string().min(1)).default([]),
  notifyOn: z.enum(["always", "findings_only", "never"]).default("findings_only"),
  status: z.enum(["active", "disabled"]).default("active"),
});

function checkSchedule(a: { scheduleType?: string; schedulePreset?: string | null; cronExpression?: string | null }) {
  if (a.scheduleType === "preset" && !a.schedulePreset) {
    throw new ValidationError("Choose how often it runs.", { schedulePreset: "Required" });
  }
  if (a.scheduleType === "cron" && !(a.cronExpression && isValidCron(a.cronExpression))) {
    throw new ValidationError("Enter a valid cron expression.", { cronExpression: "Invalid cron" });
  }
}

function checkReports(ids: readonly string[]) {
  const known = new Set(agentRunnableReports().map((r) => r.id));
  const bad = ids.filter((id) => !known.has(id));
  if (bad.length) throw new ValidationError(`Unknown report(s): ${bad.join(", ")}`, { reportIds: "Unknown report" });
}

// Typed by their parsed output (defaults applied), which is what parseBody returns.
export const agentInputSchema = baseSchema as unknown as z.ZodType<z.output<typeof baseSchema>>;
export const agentUpdateSchema = partialPatch(baseSchema) as unknown as z.ZodType<Partial<z.output<typeof baseSchema>>>;
export const agentFromTemplateSchema = z.object({ templateId: z.string().min(1), manual: z.boolean().optional() });

export type AgentInput = z.output<typeof baseSchema>;

export const agentsService = {
  create(input: AgentInput, actor: string): Agent {
    modelConnections.assertExists(input.modelConnectionId);
    checkSchedule(input);
    checkReports(input.reportIds);
    const agent = agentsDao.create({ ...input, schedulePreset: input.schedulePreset ?? null, cronExpression: input.cronExpression ?? null, createdBy: actor });
    addOrReplaceAgent(agent.id);
    auditDao.record({ action: "agent.created", provider: "ai", outcome: "success", detail: { agentId: agent.id, name: agent.name, actor } });
    return agent;
  },

  createFromTemplate(templateId: string, actor: string, manual = false): Agent {
    const t = getAgentTemplate(templateId);
    if (!t) throw new NotFoundError(`Unknown investigation template ${templateId}`);
    const agent = agentsDao.create({
      name: t.name,
      description: t.description,
      templateId: t.id,
      instructions: t.instructions,
      tools: t.tools,
      reportIds: t.reportIds.filter((id) => agentRunnableReports().some((r) => r.id === id)),
      maxSteps: t.maxSteps,
      scheduleType: manual ? "manual" : "preset",
      schedulePreset: manual ? null : t.schedulePreset,
      cronExpression: null,
      notifyOn: "findings_only",
      status: "active",
      createdBy: actor,
    });
    addOrReplaceAgent(agent.id);
    auditDao.record({ action: "agent.created", provider: "ai", outcome: "success", detail: { agentId: agent.id, templateId, actor } });
    return agent;
  },

  update(id: string, patch: Partial<AgentInput>, actor: string): Agent {
    const existing = agentsDao.findById(id);
    if (!existing) throw new NotFoundError(`Investigation ${id} not found`);
    const merged = { ...existing, ...patch };
    if (patch.modelConnectionId !== undefined) modelConnections.assertExists(patch.modelConnectionId);
    checkSchedule(merged);
    if (patch.reportIds) checkReports(patch.reportIds);
    const updated = agentsDao.update(id, patch)!;
    addOrReplaceAgent(id);
    auditDao.record({ action: "agent.updated", provider: "ai", outcome: "success", detail: { agentId: id, fields: Object.keys(patch), actor } });
    return updated;
  },

  remove(id: string, actor: string): void {
    const existing = agentsDao.findById(id);
    if (!existing) throw new NotFoundError(`Investigation ${id} not found`);
    if (isAgentRunning(id)) throw new ValidationError("Wait for the current run to finish before deleting.");
    removeAgent(id);
    agentsDao.delete(id);
    auditDao.record({ action: "agent.deleted", provider: "ai", outcome: "success", detail: { agentId: id, name: existing.name, actor } });
  },

  /** Agents with their latest run and whether they are running now. */
  listWithStatus() {
    const all = agentsDao.findAll();
    const latest = agentRunsDao.latestByAgentIds(all.map((a) => a.id));
    return all.map((a) => ({ ...a, running: isAgentRunning(a.id), latestRun: latest.get(a.id) ?? null }));
  },
};

/**
 * Admin decision on a suggested automation. Approving creates an automation policy in
 * Audit mode (manual schedule) and starts an audit run, so the admin reviews the exact
 * planned changes before anything can be enforced through the normal flow.
 */
export async function decideProposal(
  id: string,
  decision: "approve" | "reject",
  actor: string,
  deps: { startAudit?: (policyId: string) => Promise<unknown> } = {},
) {
  const { agentProposalsDao } = await import("@/db/dao/agents");
  const proposal = agentProposalsDao.findById(id);
  if (!proposal) throw new NotFoundError(`Proposal ${id} not found`);
  if (proposal.status !== "pending") throw new ValidationError(`This suggestion was already ${proposal.status}.`);

  if (decision === "reject") {
    const p = agentProposalsDao.decide(id, { status: "rejected", decidedBy: actor });
    auditDao.record({ action: "agent.proposal_rejected", provider: "ai", outcome: "success", detail: { proposalId: id, actor } });
    return { proposal: p, policy: null };
  }

  const { getAutomation, defaultParamsForAutomation } = await import("@/services/automations/registry");
  const { automationPoliciesDao } = await import("@/db/dao/automations");
  const def = getAutomation(proposal.automationType);
  if (!def) throw new ValidationError(`Automation ${proposal.automationType} is no longer in the catalog.`);
  const agent = agentsDao.findById(proposal.agentId);
  const policy = automationPoliciesDao.create({
    name: `${def.name} (suggested by ${agent?.name ?? "AI"})`.slice(0, 120),
    description: `Suggested by an AI investigation: ${proposal.reason}`.slice(0, 2000),
    automationType: def.id,
    mode: "audit",
    params: { ...defaultParamsForAutomation(def), ...proposal.params },
    scheduleType: "manual",
    schedulePreset: null,
    cronExpression: null,
    recipients: [],
    recipientGroupIds: [],
    notifyOn: "changes_only",
    maxActionsPerRun: 25,
    tags: ["ai-suggested"],
    status: "active",
  });
  const p = agentProposalsDao.decide(id, { status: "approved", decidedBy: actor, policyId: policy.id });
  auditDao.record({
    action: "agent.proposal_approved",
    provider: "ai",
    outcome: "success",
    detail: { proposalId: id, policyId: policy.id, automationType: def.id, actor },
  });
  const start =
    deps.startAudit ??
    (async (policyId: string) => {
      const { enqueueAutomationRun } = await import("@/services/run-queue");
      if (automationPoliciesDao.findById(policyId)) enqueueAutomationRun(policyId, { trigger: "manual" });
    });
  // The audit run is a read-only plan; it runs in the background.
  void start(policy.id).catch(() => undefined);
  return { proposal: p, policy };
}
