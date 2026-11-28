import type { AgentRun } from "@/db/schema";
import { deliverAgentRun } from "@/services/agents/deliver";
import { runAgent } from "@/services/agents/runner";
import { USER_HEADER } from "@/lib/auth/access";
import { ok, fail } from "@/lib/api";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/agents/:id/run — start an investigation now. Returns the run as soon
 * as it starts (runs take a while); the page polls the run. 409 if already running.
 */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const actor = req.headers.get(USER_HEADER) ?? "unknown";
    let resolveStarted!: (run: AgentRun) => void;
    const started = new Promise<AgentRun>((r) => (resolveStarted = r));
    const done = runAgent(id, { trigger: "manual", actor }, { onStarted: resolveStarted, onFinished: deliverAgentRun });
    // Whichever comes first: the started run, or an error thrown before it starts.
    const run = await Promise.race([started, done]);
    done.catch(() => undefined);
    return ok(run);
  } catch (err) {
    return fail(err);
  }
}
