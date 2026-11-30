import { agentRunsDao, agentsDao } from "@/db/dao/agents";
import { assertAiEnabled } from "@/services/agents/runner";
import { enqueueAgentRun, waitForRun } from "@/services/run-queue";
import { USER_HEADER } from "@/lib/auth/access";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { ok, fail } from "@/lib/api";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/agents/:id/run — start an investigation now. Queues the run and
 * returns it as soon as the worker has started it (runs take a while); the page
 * polls the run. 409 if already queued or running.
 */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const agent = agentsDao.findById(id);
    if (!agent) throw new NotFoundError(`Investigation ${id} not found`);
    assertAiEnabled();
    const actor = req.headers.get(USER_HEADER) ?? "unknown";
    const queued = enqueueAgentRun(id, { trigger: "manual", actor });
    if (!queued) throw new ConflictError(`"${agent.name}" is already running.`);
    // Waits for a free investigation slot too (ARGUS_MAX_CONCURRENT_AGENTS).
    const started = await waitForRun(queued.id, { until: "result" });
    const run = started.resultId ? agentRunsDao.findById(started.resultId) : undefined;
    if (!run) throw new Error("The investigation finished without a run record.");
    return ok(run);
  } catch (err) {
    return fail(err);
  }
}
