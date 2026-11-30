import { z } from "zod";
import { aiConfigService } from "@/services/ai/config";
import { modelConnections } from "@/services/ai/connections";
import { ValidationError } from "@/lib/errors";
import { AI_PROVIDERS } from "@/services/ai/providers";
import { ok, fail } from "@/lib/api";
import { parseBody } from "@/lib/validation";
import { USER_HEADER } from "@/lib/auth/access";

export const dynamic = "force-dynamic";

const schema = z.object({
  enabled: z.boolean(),
  acceptNotice: z.boolean().optional(),
});

/** POST /api/ai/enable — turn AI investigations on (accepting the notice) or off. Admin only (proxy). */
export async function POST(req: Request) {
  try {
    const body = await parseBody(req, schema);
    if (body.enabled) {
      const { readiness } = modelConnections.view();
      if (!readiness.model) throw new ValidationError("Verify the default model connection in Settings → AI first.");
      if (readiness.agentsApp !== "connected") throw new ValidationError("Set up and test the dedicated AI Agents app in Integrations first.");
    }
    aiConfigService.setEnabled(body.enabled, body.acceptNotice === true, req.headers.get(USER_HEADER) ?? "unknown");
    return ok({ ...aiConfigService.view(), providers: AI_PROVIDERS });
  } catch (err) {
    return fail(err);
  }
}
