import { ok, fail } from "@/lib/api";
import { signInAvailability } from "@/services/auth/entra";
import { getEnv } from "@/config/env";
import { resetChannel } from "@/services/auth/password-reset";

export const dynamic = "force-dynamic";

/** GET /api/auth/providers — which sign-in methods the login page should offer (public). */
export async function GET() {
  try {
    return ok({
      password: true,
      microsoft: signInAvailability().available,
      // "Forgot password?": the code goes by email, or to the Argus log without a mailbox.
      passwordReset: resetChannel() !== null,
      resetChannel: resetChannel(),
      // For the host commands the page shows (docker exec / docker logs).
      containerName: getEnv().ARGUS_CONTAINER_NAME,
    });
  } catch (err) {
    return fail(err);
  }
}
