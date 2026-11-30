import { z } from "zod";
import { NextResponse } from "next/server";
import { fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";
import { setResetCookie } from "@/lib/auth/session-cookie";
import { verifyResetCode } from "@/services/auth/password-reset";

export const dynamic = "force-dynamic";

const schema = z.object({ username: z.string().trim().min(1).max(64), code: z.string().min(1).max(32) });

/** POST /api/auth/forgot/verify (public) — trade the emailed code for a one-time ticket cookie. */
export async function POST(req: Request) {
  try {
    const { username, code } = await parseBody(req, schema);
    const ticket = verifyResetCode(username, code);
    const res = NextResponse.json({ success: true, data: { verified: true } });
    setResetCookie(res, req, ticket);
    return res;
  } catch (err) {
    return fail(err);
  }
}
