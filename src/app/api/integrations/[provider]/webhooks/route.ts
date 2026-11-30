import { integrationsDao } from "@/db/dao/integrations";
import { webhooksDao } from "@/db/dao/webhooks";
import { ok, fail } from "@/lib/api";
import { parseBody, webhookInputSchema } from "@/lib/validation";
import { assertOutboundUrl } from "@/lib/outbound-url";

export const dynamic = "force-dynamic";

/** GET — list webhooks for an integration (creating the integration if absent). */
export async function GET(_req: Request, { params }: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await params;
    const integration = integrationsDao.upsert(provider, {});
    return ok(webhooksDao.forIntegration(integration.id));
  } catch (err) {
    return fail(err);
  }
}

/** POST — add a webhook URL to an integration. */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await params;
    const input = await parseBody(req, webhookInputSchema);
    await assertOutboundUrl(input.url, "public");
    const integration = integrationsDao.upsert(provider, {});
    return ok(webhooksDao.create({ ...input, integrationId: integration.id }));
  } catch (err) {
    return fail(err);
  }
}
