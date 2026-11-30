import { z } from "zod";
import { ok, fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";
import { logger } from "@/lib/logger";
import { getClientIp } from "@/lib/request-origin";
import { requestReset } from "@/services/auth/password-reset";

export const dynamic = "force-dynamic";

const schema = z.object({ username: z.string().trim().min(1).max(64) });

/**
 * POST /api/auth/forgot (public) — send a reset code if the account may reset itself:
 * by email, or to the Argus log when there is no sender mailbox. The reply is the same
 * for every username and doesn't wait for the email.
 */
export async function POST(req: Request) {
  try {
    const { username } = await parseBody(req, schema);
    const { delivery } = requestReset(username, { ip: getClientIp(req) });
    void delivery.catch((err) => logger.warn(`auth: reset email failed: ${err instanceof Error ? err.message : err}`));
    return ok({ requested: true });
  } catch (err) {
    return fail(err);
  }
}
