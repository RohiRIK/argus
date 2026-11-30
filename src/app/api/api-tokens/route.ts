import { ok, fail } from "@/lib/api";
import { apiTokenCreateSchema, parseBody } from "@/lib/validation";
import { createApiToken, listApiTokens } from "@/services/auth/api-tokens";
import { actorFrom } from "@/services/automations/safety";

export const dynamic = "force-dynamic";

/** GET /api/api-tokens — every API token (never the secret or its hash). Admin only (proxy). */
export async function GET() {
  try {
    return ok(listApiTokens());
  } catch (err) {
    return fail(err);
  }
}

/**
 * POST /api/api-tokens — create a token. The response carries `token`, the only
 * time the secret is returned; Argus keeps only its hash. Admin only (proxy).
 */
export async function POST(req: Request) {
  try {
    const input = await parseBody(req, apiTokenCreateSchema);
    return ok(
      await createApiToken(
        { name: input.name, role: input.role ?? "viewer", expiresInDays: input.expiresInDays === undefined ? 90 : input.expiresInDays },
        actorFrom(req),
      ),
    );
  } catch (err) {
    return fail(err);
  }
}
