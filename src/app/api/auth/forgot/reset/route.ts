import { z } from "zod";
import { NextResponse } from "next/server";
import { fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";
import { logger } from "@/lib/logger";
import { readResetCookie, setResetCookie } from "@/lib/auth/session-cookie";
import { completeReset } from "@/services/auth/password-reset";

export const dynamic = "force-dynamic";

const schema = z.object({ newPassword: z.string().min(1).max(256) });

/** POST /api/auth/forgot/reset (public) — set the new password; needs the verify step's cookie. */
export async function POST(req: Request) {
  try {
    const { newPassword } = await parseBody(req, schema);
    const { delivery } = await completeReset(readResetCookie(req), newPassword);
    void delivery.catch((err) => logger.warn(`auth: reset notice failed: ${err instanceof Error ? err.message : err}`));
    const res = NextResponse.json({ success: true, data: { reset: true } });
    setResetCookie(res, req, "");
    return res;
  } catch (err) {
    return fail(err);
  }
}
