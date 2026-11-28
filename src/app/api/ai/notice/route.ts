import { aiConfigService } from "@/services/ai/config";
import { AI_PROVIDERS } from "@/services/ai/providers";
import { ok, fail } from "@/lib/api";
import { USER_HEADER } from "@/lib/auth/access";

export const dynamic = "force-dynamic";

/** POST /api/ai/notice — accept the experimental-feature notice, which unlocks provider setup. Admin only (proxy). */
export async function POST(req: Request) {
  try {
    aiConfigService.acceptNotice(req.headers.get(USER_HEADER) ?? "unknown");
    return ok({ ...aiConfigService.view(), providers: AI_PROVIDERS });
  } catch (err) {
    return fail(err);
  }
}
