import { agentProposalsDao, agentRunsDao, agentsDao } from "@/db/dao/agents";
import { NotFoundError } from "@/lib/errors";
import { ok, fail } from "@/lib/api";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/** GET /api/agents/runs/:runId — one run with its tool steps and suggested automations. */
export async function GET(_req: Request, { params }: Ctx) {
  try {
    const { runId } = await params;
    const run = agentRunsDao.findById(runId);
    if (!run) throw new NotFoundError(`Run ${runId} not found`);
    const agent = agentsDao.findById(run.agentId);
    return ok({ run, agent: agent ? { id: agent.id, name: agent.name } : null, proposals: agentProposalsDao.forRun(runId) });
  } catch (err) {
    return fail(err);
  }
}
