import { and, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { getDb } from "../client";
import {
  agentProposals,
  agentRuns,
  agents,
  type Agent,
  type AgentProposal,
  type AgentRun,
  type NewAgent,
} from "../schema";

const nowIso = () => new Date().toISOString();

export const agentsDao = {
  findAll(): Agent[] {
    return getDb().select().from(agents).orderBy(agents.name).all();
  },

  findById(id: string): Agent | undefined {
    return getDb().select().from(agents).where(eq(agents.id, id)).get();
  },

  active(): Agent[] {
    return getDb().select().from(agents).where(eq(agents.status, "active")).all();
  },

  create(input: Omit<NewAgent, "id" | "createdAt" | "updatedAt">): Agent {
    const now = nowIso();
    return getDb()
      .insert(agents)
      .values({ ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now })
      .returning()
      .get();
  },

  update(id: string, patch: Partial<Omit<NewAgent, "id" | "createdAt">>): Agent | undefined {
    return getDb()
      .update(agents)
      .set({ ...patch, updatedAt: nowIso() })
      .where(eq(agents.id, id))
      .returning()
      .get();
  },

  delete(id: string): void {
    getDb().delete(agents).where(eq(agents.id, id)).run();
  },
};

/** A run without the heavy step log, for lists. */
export type AgentRunSummary = Omit<AgentRun, "steps">;

const summaryCols = {
  id: agentRuns.id,
  agentId: agentRuns.agentId,
  trigger: agentRuns.trigger,
  triggeredBy: agentRuns.triggeredBy,
  status: agentRuns.status,
  provider: agentRuns.provider,
  model: agentRuns.model,
  summary: agentRuns.summary,
  findings: agentRuns.findings,
  inputTokens: agentRuns.inputTokens,
  outputTokens: agentRuns.outputTokens,
  errorMessage: agentRuns.errorMessage,
  emailSent: agentRuns.emailSent,
  startedAt: agentRuns.startedAt,
  endedAt: agentRuns.endedAt,
};

export const agentRunsDao = {
  hasSuccessfulRun(): boolean {
    return Boolean(getDb().select({ id: agentRuns.id }).from(agentRuns).where(eq(agentRuns.status, "success")).limit(1).get());
  },

  start(input: { agentId: string; trigger: AgentRun["trigger"]; triggeredBy: string | null; provider: string; model: string }): AgentRun {
    return getDb()
      .insert(agentRuns)
      .values({ ...input, id: crypto.randomUUID(), status: "running", startedAt: nowIso() })
      .returning()
      .get();
  },

  finish(
    id: string,
    patch: Pick<AgentRun, "status"> &
      Partial<Pick<AgentRun, "summary" | "findings" | "steps" | "inputTokens" | "outputTokens" | "errorMessage">>,
  ): AgentRun | undefined {
    return getDb()
      .update(agentRuns)
      .set({ ...patch, endedAt: nowIso() })
      .where(eq(agentRuns.id, id))
      .returning()
      .get();
  },

  markEmailed(id: string): void {
    getDb().update(agentRuns).set({ emailSent: true }).where(eq(agentRuns.id, id)).run();
  },

  findById(id: string): AgentRun | undefined {
    return getDb().select().from(agentRuns).where(eq(agentRuns.id, id)).get();
  },

  forAgent(agentId: string, limit = 50): AgentRunSummary[] {
    return getDb()
      .select(summaryCols)
      .from(agentRuns)
      .where(eq(agentRuns.agentId, agentId))
      .orderBy(desc(agentRuns.startedAt))
      .limit(limit)
      .all();
  },

  recent(limit = 50): AgentRunSummary[] {
    return getDb().select(summaryCols).from(agentRuns).orderBy(desc(agentRuns.startedAt)).limit(limit).all();
  },

  /** Latest run per agent (for the agents list). */
  latestByAgentIds(agentIds: string[]): Map<string, AgentRunSummary> {
    const out = new Map<string, AgentRunSummary>();
    if (agentIds.length === 0) return out;
    const rows = getDb()
      .select(summaryCols)
      .from(agentRuns)
      .where(inArray(agentRuns.agentId, agentIds))
      .orderBy(desc(agentRuns.startedAt))
      .all();
    for (const r of rows) if (!out.has(r.agentId)) out.set(r.agentId, r);
    return out;
  },

  /** Runs a previous process left unfinished. */
  reconcileInterrupted(startedBefore: string): AgentRun[] {
    return getDb()
      .update(agentRuns)
      .set({
        status: "interrupted",
        endedAt: nowIso(),
        errorMessage: "Argus stopped during this investigation. Nothing was changed; run it again.",
      })
      .where(and(isNull(agentRuns.endedAt), lt(agentRuns.startedAt, startedBefore)))
      .returning()
      .all();
  },
};

export const agentProposalsDao = {
  create(input: Pick<AgentProposal, "runId" | "agentId" | "automationType" | "params" | "reason">): AgentProposal {
    return getDb()
      .insert(agentProposals)
      .values({ ...input, id: crypto.randomUUID(), status: "pending", createdAt: nowIso() })
      .returning()
      .get();
  },

  findById(id: string): AgentProposal | undefined {
    return getDb().select().from(agentProposals).where(eq(agentProposals.id, id)).get();
  },

  forRun(runId: string): AgentProposal[] {
    return getDb().select().from(agentProposals).where(eq(agentProposals.runId, runId)).orderBy(agentProposals.createdAt).all();
  },

  list(status?: AgentProposal["status"], limit = 100): AgentProposal[] {
    const q = getDb().select().from(agentProposals);
    return (status ? q.where(eq(agentProposals.status, status)) : q).orderBy(desc(agentProposals.createdAt)).limit(limit).all();
  },

  decide(
    id: string,
    patch: Pick<AgentProposal, "status" | "decidedBy"> & Partial<Pick<AgentProposal, "policyId">>,
  ): AgentProposal | undefined {
    return getDb()
      .update(agentProposals)
      .set({ ...patch, decidedAt: nowIso() })
      .where(and(eq(agentProposals.id, id), eq(agentProposals.status, "pending")))
      .returning()
      .get();
  },
};
