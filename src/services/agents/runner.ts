import { ToolChoiceViolationError, generateText, hasToolCall, stepCountIs, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import { agentRunsDao, agentsDao } from "@/db/dao/agents";
import { auditDao } from "@/db/dao/audit";
import { settingsDao } from "@/db/dao/settings";
import type { Agent, AgentFinding, AgentRun, AgentStep } from "@/db/schema";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { agentsAppReadiness } from "@/services/ai/connections";
import { aiConfigService } from "@/services/ai/config";
import { languageModel, providerErrorMessage, savedModelSettings } from "@/services/ai/model";
import { liveAgentsGraphTransport, type AgentGraphTransport } from "@/services/graph/agents-client";
import { runQueueDao } from "@/db/dao/run-queue";
import {
  AGENT_TOOL_IDS,
  FINDINGS_TOOL,
  buildAgentTools,
  findingsInputSchema,
  type AgentToolId,
  type FindingsInput,
} from "./tools";

/**
 * Runs one AI investigation: the model calls read-only tools (reports, Graph GETs),
 * then submits structured findings. Every tool call is logged on the run.
 */

export interface RunAgentOptions {
  trigger: AgentRun["trigger"];
  /** Signed-in user, or null for scheduled runs. */
  actor: string | null;
}

export interface RunAgentDeps {
  model?: LanguageModel;
  transport?: AgentGraphTransport;
  /** Called after the run row is final (email delivery). */
  onFinished?: (agent: Agent, run: AgentRun) => Promise<unknown>;
  /** Called as soon as the run row exists (the API returns it while the run continues). */
  onStarted?: (run: AgentRun) => void;
  timeoutMs?: number;
}

const RUN_TIMEOUT_MS = 10 * 60_000;

// Per-agent lock: one run of an agent at a time.
const g = globalThis as unknown as { __argusAgentRuns?: Set<string> };
const inFlight: Set<string> = (g.__argusAgentRuns ??= new Set());

/** True while the investigation runs here, or has a queued/running row (possibly in the worker). */
export function isAgentRunning(agentId: string): boolean {
  return inFlight.has(agentId) || Boolean(runQueueDao.activeFor("agent", agentId));
}

/** Throw unless AI investigations are on and a model is saved. */
export function assertAiEnabled(): void {
  const cfg = aiConfigService.get();
  if (!cfg.enabled) {
    throw new ValidationError("AI investigations are turned off. An admin can turn them on in Settings → AI.");
  }
  aiConfigService.assertNoticeAccepted();
  if (!cfg.provider || !cfg.model) {
    throw new ValidationError("Choose an AI provider and model in Settings → AI first.");
  }
}

export function systemPrompt(opts: { orgName?: string | null; timezone: string; now: Date; maxSteps: number; canPropose: boolean }): string {
  return [
    "You are an investigation agent inside Argus, a Microsoft 365 administration tool.",
    `Tenant: ${opts.orgName || "the connected Microsoft 365 tenant"}. Current time: ${opts.now.toISOString()} (admins read times in ${opts.timezone}).`,
    "",
    "How to work:",
    "- Use the tools to gather facts. You can only read data.",
    "- Prefer Argus reports (list_reports, run_report) when one fits; use graph_get for anything else, with $select, $filter and $top.",
    `- You have at most ${opts.maxSteps} steps. Do not repeat the same call.`,
    "- Base every finding on data you actually retrieved. Put the concrete facts (counts, names, dates) in evidence. Never invent data.",
    "- If a tool fails (for example a missing permission), say so in the summary instead of guessing.",
    opts.canPropose
      ? "- When a finding clearly calls for a fix that an automation can make, you may call propose_automation. An admin reviews every proposal; it never runs on its own."
      : "- Do not suggest changing the tenant beyond plain recommendations.",
    `- Finish by calling ${FINDINGS_TOOL} exactly once. Severity: critical = active risk now, high = fix this week, medium = should fix, low = hygiene, info = context.`,
    "- If nothing needs attention, submit an empty findings list and say what you checked.",
  ].join("\n");
}

function readFindings(input: unknown): FindingsInput | null {
  const parsed = findingsInputSchema.safeParse(input);
  if (!parsed.success) return null;
  return { summary: parsed.data.summary, findings: parsed.data.findings as AgentFinding[] };
}

function findSubmitted(steps: ReadonlyArray<{ toolCalls: ReadonlyArray<{ toolName: string; input: unknown }> }>): FindingsInput | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    for (const call of steps[i].toolCalls) {
      if (call.toolName === FINDINGS_TOOL) return readFindings(call.input);
    }
  }
  return null;
}

/** Run an agent now. Throws ConflictError when it is already running. */
export async function runAgent(agentId: string, opts: RunAgentOptions, deps: RunAgentDeps = {}): Promise<AgentRun> {
  const agent = agentsDao.findById(agentId);
  if (!agent) throw new NotFoundError(`Investigation ${agentId} not found`);
  assertAiEnabled();
  if (inFlight.has(agent.id)) throw new ConflictError(`"${agent.name}" is already running.`);

  if (!deps.transport && !agentsAppReadiness().ready) {
    throw new ValidationError("The dedicated read-only AI Agents app is not verified. Check Settings → Integrations.");
  }
  const settings = savedModelSettings(agent.modelConnectionId);
  const model = deps.model ?? languageModel(settings);
  inFlight.add(agent.id);
  const run = agentRunsDao.start({
    agentId: agent.id,
    trigger: opts.trigger,
    triggeredBy: opts.actor,
    provider: settings.provider,
    model: settings.model,
  });
  deps.onStarted?.(run);

  const steps: AgentStep[] = [];
  let finished: AgentRun | undefined;
  try {
    // The concurrency cap (ARGUS_MAX_CONCURRENT_AGENTS) is applied when the worker claims the queued run.
    finished = await (async () => {
      const toolIds = agent.tools.filter((t): t is AgentToolId => (AGENT_TOOL_IDS as readonly string[]).includes(t));
      const tools: ToolSet = buildAgentTools({
        runId: run.id,
        agentId: agent.id,
        tools: toolIds,
        reportIds: agent.reportIds,
        transport: deps.transport ?? liveAgentsGraphTransport,
        steps,
      });
      const s = settingsDao.get();
      const system = systemPrompt({
        orgName: s.organizationDisplayName,
        timezone: s.timezone || "UTC",
        now: new Date(),
        maxSteps: agent.maxSteps,
        canPropose: toolIds.includes("propose_automation"),
      });
      const abortSignal = AbortSignal.timeout(deps.timeoutMs ?? RUN_TIMEOUT_MS);

      const result = await generateText({
        model,
        system,
        prompt: agent.instructions,
        tools,
        stopWhen: [stepCountIs(agent.maxSteps), hasToolCall(FINDINGS_TOOL)],
        maxRetries: 2,
        abortSignal,
      });
      let inputTokens = result.totalUsage.inputTokens ?? 0;
      let outputTokens = result.totalUsage.outputTokens ?? 0;
      let submitted = findSubmitted(result.steps);

      // Out of steps without a verdict: ask once more, forcing the findings tool.
      if (!submitted) {
        const messages: ModelMessage[] = [
          { role: "user", content: agent.instructions },
          ...result.responseMessages,
          { role: "user", content: `You are out of steps. Call ${FINDINGS_TOOL} now with what you found so far.` },
        ];
        try {
          const final = await generateText({
            model,
            system,
            messages,
            tools: { [FINDINGS_TOOL]: tools[FINDINGS_TOOL] },
            toolChoice: { type: "tool", toolName: FINDINGS_TOOL },
            maxRetries: 2,
            abortSignal,
          });
          inputTokens += final.totalUsage.inputTokens ?? 0;
          outputTokens += final.totalUsage.outputTokens ?? 0;
          submitted = findSubmitted(final.steps);
        } catch (err) {
          // A model that ignores the forced tool choice: report it as a format failure below.
          if (!ToolChoiceViolationError.isInstance(err)) throw err;
        }
      }

      if (!submitted) {
        return agentRunsDao.finish(run.id, {
          status: "failed",
          steps,
          inputTokens,
          outputTokens,
          summary: result.text.trim().slice(0, 2000) || null,
          errorMessage: "The model did not return findings in the expected format.",
        });
      }
      return agentRunsDao.finish(run.id, {
        status: "success",
        steps,
        inputTokens,
        outputTokens,
        summary: submitted.summary,
        findings: submitted.findings,
      });
    })();
  } catch (err) {
    finished = agentRunsDao.finish(run.id, { status: "failed", steps, errorMessage: providerErrorMessage(err) });
  } finally {
    inFlight.delete(agent.id);
  }

  const final = finished ?? agentRunsDao.findById(run.id)!;
  auditDao.record({
    action: "agent.run",
    provider: "ai",
    outcome: final.status === "success" ? "success" : "error",
    detail: {
      agentId: agent.id,
      agentName: agent.name,
      runId: final.id,
      trigger: opts.trigger,
      actor: opts.actor,
      findings: final.findings.length,
      toolCalls: steps.length,
      model: `${settings.provider}/${settings.model}`,
    },
  });
  if (deps.onFinished) {
    try {
      await deps.onFinished(agent, final);
    } catch {
      // Delivery problems are recorded by the delivery step; the run itself stands.
    }
  }
  return agentRunsDao.findById(final.id) ?? final;
}
