import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { getReport, listReports } from "@/services/reports/registry";
import { getAutomation, listAutomations } from "@/services/automations/registry";
import { agentProposalsDao } from "@/db/dao/agents";
import type { AgentFinding, AgentStep } from "@/db/schema";
import type { AgentGraphTransport } from "@/services/graph/agents-client";
import type { GraphTransport } from "@/services/graph/client";

/**
 * Tools an investigation can use. All of them read; the only "write" is
 * propose_automation, which records a proposal an admin must approve.
 */

export const AGENT_TOOL_IDS = ["run_report", "graph_get", "propose_automation"] as const;
export type AgentToolId = (typeof AGENT_TOOL_IDS)[number];

export const AGENT_TOOL_INFO: Record<AgentToolId, { label: string; description: string }> = {
  run_report: {
    label: "Run reports",
    description: "Run any report from the Argus catalog and read its results.",
  },
  graph_get: {
    label: "Query Microsoft Graph",
    description: "Read-only GET requests to Microsoft Graph through the AI agents app.",
  },
  propose_automation: {
    label: "Suggest automations",
    description: "Suggest an automation run. Nothing changes until an admin approves it.",
  },
};

export const FINDINGS_TOOL = "submit_findings";

const MAX_OUTPUT_CHARS = 12_000;
const MAX_ROWS = 40;

export const findingSchema = z.object({
  severity: z.enum(["info", "low", "medium", "high", "critical"]),
  title: z.string().min(1).max(200),
  detail: z.string().max(2000),
  evidence: z.array(z.string().max(500)).max(20).default([]),
  affected: z.array(z.string().max(200)).max(50).default([]),
  recommendation: z.string().max(1000).default(""),
});

export const findingsInputSchema = z.object({
  summary: z.string().min(1).max(2000).describe("Two or three sentences: what you checked and the overall result."),
  findings: z.array(findingSchema).max(30).describe("One entry per issue found. Empty when nothing needs attention."),
});

export type FindingsInput = { summary: string; findings: AgentFinding[] };

/** Graph paths agents may request: relative, no host, no traversal. */
export function validateGraphPath(path: string): string {
  const p = path.trim();
  if (!p.startsWith("/") || p.startsWith("//") || /^\/?https?:/iu.test(p) || p.includes("..") || /\s/u.test(p)) {
    throw new Error("Use a relative Graph path such as /users?$top=10 or /beta/... (no host, spaces or ..).");
  }
  return p.startsWith("/v1.0/") ? p.slice("/v1.0".length) : p;
}

export function preview(value: unknown): string {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  return s.length > MAX_OUTPUT_CHARS ? `${s.slice(0, MAX_OUTPUT_CHARS)}… (truncated)` : s;
}

export interface AgentToolContext {
  runId: string;
  agentId: string;
  /** Allowed tools for this agent. */
  tools: readonly AgentToolId[];
  /** Report ids run_report may use; empty = all. */
  reportIds: readonly string[];
  transport: AgentGraphTransport;
  /** Receives every tool call for the run log. */
  steps: AgentStep[];
}

/** Wrap a tool body so every call lands in the run's step log, and errors go back to the model as text. */
function logged<I extends Record<string, unknown>, O>(ctx: AgentToolContext, name: string, fn: (input: I) => Promise<O>) {
  return async (input: I): Promise<O | { error: string }> => {
    const started = Date.now();
    try {
      const out = await fn(input);
      ctx.steps.push({ tool: name, input, output: preview(out).slice(0, 600), ok: true, ms: Date.now() - started });
      return out;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.steps.push({ tool: name, input, output: message.slice(0, 600), ok: false, ms: Date.now() - started });
      return { error: message };
    }
  };
}

/**
 * Reports an agent can run: usage reports need the CSV download path, which the
 * agents transport does not offer, and the manual query report is what graph_get does.
 */
export function agentRunnableReports() {
  return listReports().filter((r) => r.dataSource !== "usage-csv" && r.id !== "manual-graph-query");
}

/** Reports run through the agents app; the transport has no CSV/batch, so usage reports fail with a clear error. */
function reportTransport(t: AgentGraphTransport): GraphTransport {
  return { get: (path) => t.get(path) };
}

export function buildAgentTools(ctx: AgentToolContext): ToolSet {
  const allowedReports = () =>
    agentRunnableReports().filter((r) => ctx.reportIds.length === 0 || ctx.reportIds.includes(r.id));
  const tools: ToolSet = {};

  if (ctx.tools.includes("run_report")) {
    tools.list_reports = tool({
      description: "List the Argus reports you can run (id, name, what it shows).",
      inputSchema: z.object({}),
      execute: logged(ctx, "list_reports", async () =>
        allowedReports().map((r) => ({ id: r.id, name: r.name, category: r.category, description: r.description })),
      ),
    });
    tools.run_report = tool({
      description:
        "Run one Argus report by id and get its summary and up to 40 rows. Use list_reports first to find ids.",
      inputSchema: z.object({
        reportId: z.string().describe("Report id from list_reports"),
        params: z.record(z.string(), z.unknown()).optional().describe("Optional report parameters"),
      }),
      execute: logged(ctx, "run_report", async ({ reportId, params }: { reportId: string; params?: Record<string, unknown> }) => {
        const def = getReport(reportId);
        if (!def || !allowedReports().some((r) => r.id === reportId)) throw new Error(`Unknown or not allowed report "${reportId}".`);
        const rows = await def.fetch(reportTransport(ctx.transport), params ?? {});
        const summary = def.summarize(rows);
        return {
          report: def.name,
          count: summary.count,
          variables: summary.variables,
          rows: (summary.rows ?? []).slice(0, MAX_ROWS),
          rowsShown: Math.min(MAX_ROWS, summary.rows?.length ?? 0),
          rowsTotal: summary.rows?.length ?? 0,
        };
      }),
    });
  }

  if (ctx.tools.includes("graph_get")) {
    tools.graph_get = tool({
      description:
        "Read-only Microsoft Graph GET, e.g. /users?$select=displayName,accountEnabled&$top=50 or /beta/... . Use $select, $filter and $top to keep results small. Collections return up to 50 items.",
      inputSchema: z.object({ path: z.string().describe("Relative Graph path including query string") }),
      execute: logged(ctx, "graph_get", async ({ path }: { path: string }) => {
        const p = validateGraphPath(path);
        const page = await ctx.transport.get<Record<string, unknown>>(p);
        if (page.value.length > 0) {
          return { items: page.value.slice(0, 50), itemsShown: Math.min(50, page.value.length), itemsTotal: page.value.length, truncated: page.truncated };
        }
        // Single resources (e.g. /organization/{id}) come back without a value array.
        const one = await ctx.transport.getOne<Record<string, unknown>>(p);
        return one.data;
      }),
    });
  }

  if (ctx.tools.includes("propose_automation")) {
    tools.list_automations = tool({
      description: "List automations you can suggest (id, what it changes, parameters).",
      inputSchema: z.object({}),
      execute: logged(ctx, "list_automations", async () =>
        listAutomations().map((a) => ({
          id: a.id,
          name: a.name,
          description: a.description,
          riskLevel: a.riskLevel,
          params: a.paramSchema.map((f) => ({ key: f.key, type: f.type, description: f.description, required: Boolean(f.required) })),
        })),
      ),
    });
    tools.propose_automation = tool({
      description:
        "Suggest running an automation to fix an issue you found. An admin reviews it; it first runs in Audit (what-if) mode. Use only when the evidence clearly supports the change.",
      inputSchema: z.object({
        automationId: z.string(),
        params: z.record(z.string(), z.unknown()).default({}),
        reason: z.string().min(1).max(1000).describe("Why this change is needed, citing your evidence"),
      }),
      execute: logged(
        ctx,
        "propose_automation",
        async ({ automationId, params, reason }: { automationId: string; params: Record<string, unknown>; reason: string }) => {
          const def = getAutomation(automationId);
          if (!def) throw new Error(`Unknown automation "${automationId}". Use list_automations.`);
          const known = new Set(def.paramSchema.map((f) => f.key));
          const unknown = Object.keys(params).filter((k) => !known.has(k));
          if (unknown.length) throw new Error(`Unknown parameter(s) for ${automationId}: ${unknown.join(", ")}`);
          const p = agentProposalsDao.create({ runId: ctx.runId, agentId: ctx.agentId, automationType: automationId, params, reason });
          return { proposalId: p.id, status: "waiting for admin approval" };
        },
      ),
    });
  }

  // No execute: calling it ends the run, and the runner reads its input.
  tools[FINDINGS_TOOL] = tool({
    description: "Submit your final summary and findings. Call this exactly once, as your last step.",
    inputSchema: findingsInputSchema,
  });

  return tools;
}
