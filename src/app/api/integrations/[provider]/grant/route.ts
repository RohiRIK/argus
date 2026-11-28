import { grantMissingPermissions } from "@/services/graph/permissions-grant";
import { dedicatedApp } from "@/services/graph/dedicated-apps";
import { ok, fail } from "@/lib/api";
import { ValidationError } from "@/lib/errors";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ provider: string }> };

/** POST /api/integrations/:provider/grant — programmatically grant missing Graph scopes (D2). */
export async function POST(_req: Request, { params }: Ctx) {
  try {
    const { provider } = await params;
    const app = dedicatedApp(provider);
    if (app) return ok(await app.grantMissingPermissions());
    if (provider !== "microsoft365") {
      throw new ValidationError(
        "Permission grant is only supported for microsoft365 and microsoft365-automation",
      );
    }
    return ok(await grantMissingPermissions());
  } catch (err) {
    return fail(err);
  }
}
