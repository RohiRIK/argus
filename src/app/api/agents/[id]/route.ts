import { agentRunsDao, agentsDao } from "@/db/dao/agents";
import { agentUpdateSchema, agentsService } from "@/services/agents/service";
import { isAgentRunning } from "@/services/agents/runner";
import { USER_HEADER } from "@/lib/auth/access";
import { NotFoundError } from "@/lib/errors";
import { ok, fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/agents/:id — the investigation and its recent runs. */
export async function GET(_req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const agent = agentsDao.findById(id);
    if (!agent) throw new NotFoundError(`Investigation ${id} not found`);
    return ok({ agent, running: isAgentRunning(id), runs: agentRunsDao.forAgent(id, 50) });
  } catch (err) {
    return fail(err);
  }
}

/** PUT /api/agents/:id — edit. Operator+. */
export async function PUT(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const patch = await parseBody(req, agentUpdateSchema);
    return ok(agentsService.update(id, patch, req.headers.get(USER_HEADER) ?? "unknown"));
  } catch (err) {
    return fail(err);
  }
}

/** DELETE /api/agents/:id — delete with its runs. Operator+. */
export async function DELETE(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    agentsService.remove(id, req.headers.get(USER_HEADER) ?? "unknown");
    return ok({ deleted: id });
  } catch (err) {
    return fail(err);
  }
}
