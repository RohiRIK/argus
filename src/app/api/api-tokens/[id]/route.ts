import { ok, fail } from "@/lib/api";
import { revokeApiToken } from "@/services/auth/api-tokens";
import { actorFrom } from "@/services/automations/safety";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** DELETE /api/api-tokens/:id — revoke a token; it stops working on the next request. Admin only. */
export async function DELETE(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    return ok(revokeApiToken(id, actorFrom(req)));
  } catch (err) {
    return fail(err);
  }
}
