import { modelConnections } from "@/services/ai/connections";
import { aiConfigService } from "@/services/ai/config";
import { AGENT_TEMPLATES } from "@/services/agents/templates";
import { AGENT_TOOL_INFO, agentRunnableReports } from "@/services/agents/tools";
import { agentFromTemplateSchema, agentInputSchema, agentsService } from "@/services/agents/service";
import { assertAiEnabled } from "@/services/agents/runner";
import { agentProposalsDao } from "@/db/dao/agents";
import { USER_HEADER } from "@/lib/auth/access";
import { ok, fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";

export const dynamic = "force-dynamic";

/** GET /api/agents — investigations with their latest run, plus what the editor needs. */
export async function GET() {
  try {
    const cfg = aiConfigService.get();
    const agents = agentsService.listWithStatus();
    const modelConfig = modelConnections.choices();
    return ok(
      {
        ai: { enabled: cfg.enabled, provider: cfg.provider, model: cfg.model },
        modelConnections: modelConfig.connections,
        defaultConnectionId: modelConfig.defaultId,
        agents,
        pendingProposals: agentProposalsDao.list("pending").length,
        templates: AGENT_TEMPLATES,
        tools: AGENT_TOOL_INFO,
        reports: agentRunnableReports().map((r) => ({ id: r.id, name: r.name, category: r.category })),
      },
      { total: agents.length },
    );
  } catch (err) {
    return fail(err);
  }
}

/** POST /api/agents — create an investigation, or `{ templateId }` to add a built-in one. Operator+. */
export async function POST(req: Request) {
  try {
    assertAiEnabled();
    const actor = req.headers.get(USER_HEADER) ?? "unknown";
    const raw = (await req.clone().json().catch(() => null)) as Record<string, unknown> | null;
    if (raw && typeof raw.templateId === "string") {
      const { templateId, manual } = await parseBody(req, agentFromTemplateSchema);
      return ok(agentsService.createFromTemplate(templateId, actor, manual));
    }
    const input = await parseBody(req, agentInputSchema);
    return ok(agentsService.create(input, actor));
  } catch (err) {
    return fail(err);
  }
}
