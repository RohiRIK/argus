import { z } from "zod";
import { NextResponse } from "next/server";
import { getEnv } from "@/config/env";
import { ok, fail } from "@/lib/api";
import { UnauthorizedError } from "@/lib/errors";
import { parseBody } from "@/lib/validation";
import { setSessionCookie } from "@/lib/auth/session-cookie";
import { announceSetupCode, createFirstUser, setupStatus, MIN_PASSWORD_LENGTH } from "@/services/auth/accounts";
import { getClientIp } from "@/lib/request-origin";
import { auditDao } from "@/db/dao/audit";

export const dynamic = "force-dynamic";

const schema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
  setupCode: z.string().trim().max(64).default(""),
  email: z.string().trim().max(254).optional(),
});

/** GET /api/auth/setup — does Argus still need its first account? (public) */
export async function GET() {
  try {
    const status = setupStatus();
    // The sign-in page asks for the code, so make sure it is in the log by now.
    if (status.needsSetup) await announceSetupCode(getEnv().ARGUS_MASTER_KEY);
    return ok({ ...status, minPasswordLength: MIN_PASSWORD_LENGTH });
  } catch (err) {
    return fail(err);
  }
}

/**
 * POST /api/auth/setup — create the first admin account and sign it in (public, first
 * run only). Needs the one-time setup code from the Argus log.
 */
export async function POST(req: Request) {
  try {
    const { username, password, setupCode, email } = await parseBody(req, schema);
    const masterKeyHex = getEnv().ARGUS_MASTER_KEY;
    if (!masterKeyHex) throw new UnauthorizedError("Set ARGUS_MASTER_KEY before creating an account");
    const user = await createFirstUser(username, password, setupCode ?? "", {
      email,
      masterKeyHex,
      ip: getClientIp(req),
    });
    auditDao.record({ action: "auth.setup", outcome: "success", detail: { username: user.username } });
    const res = NextResponse.json({ success: true, data: { authenticated: true, username: user.username } });
    await setSessionCookie(res, req, masterKeyHex, user.username);
    return res;
  } catch (err) {
    return fail(err);
  }
}
