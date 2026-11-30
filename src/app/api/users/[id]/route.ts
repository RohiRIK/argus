import { z } from "zod";
import { ok, fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";
import { deleteUser, setUserEmail, updateUser } from "@/services/auth/users";
import { actorFrom } from "@/services/automations/safety";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    role: z.enum(["admin", "operator", "viewer"]).optional(),
    disabled: z.boolean().optional(),
    selfResetEnabled: z.boolean().optional(),
    // Empty string clears the address.
    email: z.string().max(254).optional(),
    recoveryEmail: z.string().max(254).optional(),
  })
  .refine((p) => Object.values(p).some((v) => v !== undefined), { message: "Nothing to change" });

/** PATCH /api/users/:id — role, disable/enable, self-service reset, emails. Admin only. */
export async function PATCH(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const { email, recoveryEmail, ...patch } = await parseBody(req, patchSchema);
    const actor = actorFrom(req);
    // Not atomic across fields; the Users page sends one change per request.
    let changed = email === undefined ? undefined : await setUserEmail(id, email, actor);
    if (recoveryEmail !== undefined) changed = await setUserEmail(id, recoveryEmail, actor, {}, "recoveryEmail");
    return ok(Object.keys(patch).length ? updateUser(id, patch, actor) : changed);
  } catch (err) {
    return fail(err);
  }
}

/** DELETE /api/users/:id — remove an account. Admin only; never yourself or the last admin. */
export async function DELETE(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    deleteUser(id, actorFrom(req));
    return ok({ deleted: true });
  } catch (err) {
    return fail(err);
  }
}
