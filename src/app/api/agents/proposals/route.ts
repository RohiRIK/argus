import { agentProposalsDao, agentsDao } from "@/db/dao/agents";
import { getAutomation } from "@/services/automations/registry";
import { ok, fail } from "@/lib/api";

export const dynamic = "force-dynamic";

/** GET /api/agents/proposals?status=pending — automations suggested by investigations. */
export async function GET(req: Request) {
  try {
    const status = new URL(req.url).searchParams.get("status");
    const rows = agentProposalsDao.list(status === "pending" || status === "approved" || status === "rejected" ? status : undefined);
    const names = new Map(agentsDao.findAll().map((a) => [a.id, a.name]));
    const data = rows.map((p) => {
      const def = getAutomation(p.automationType);
      return {
        ...p,
        agentName: names.get(p.agentId) ?? null,
        automationName: def?.name ?? p.automationType,
        riskLevel: def?.riskLevel ?? "medium",
      };
    });
    return ok(data, { total: data.length });
  } catch (err) {
    return fail(err);
  }
}
