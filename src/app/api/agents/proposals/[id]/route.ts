import { z } from "zod";
import { decideProposal } from "@/services/agents/service";
import { USER_HEADER } from "@/lib/auth/access";
import { ok, fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({ decision: z.enum(["approve", "reject"]) });

/** POST /api/agents/proposals/:id — approve (creates an Audit-mode automation) or reject. Admin only (proxy). */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const { decision } = await parseBody(req, schema);
    return ok(await decideProposal(id, decision, req.headers.get(USER_HEADER) ?? "unknown"));
  } catch (err) {
    return fail(err);
  }
}
