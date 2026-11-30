import { z } from "zod";
import { ok, fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";
import { USER_HEADER } from "@/lib/auth/access";
import { getClientIp } from "@/lib/request-origin";
import { verifyLogin } from "@/services/auth/accounts";
import { setUserEmail } from "@/services/auth/users";

export const dynamic = "force-dynamic";

const schema = z.object({
  currentPassword: z.string().min(1).max(256),
  // Empty string clears the address.
  email: z.string().max(254),
});

/** POST /api/auth/email — change your own email; the current password is required. */
export async function POST(req: Request) {
  try {
    const { currentPassword, email } = await parseBody(req, schema);
    const username = req.headers.get(USER_HEADER) ?? "";
    const user = await verifyLogin(username, currentPassword, { ip: getClientIp(req) });
    const next = await setUserEmail(user.id, email, user.username);
    return ok({ email: next.email });
  } catch (err) {
    return fail(err);
  }
}
