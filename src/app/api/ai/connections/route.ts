import { z } from "zod";
import { USER_HEADER } from "@/lib/auth/access";
import { fail, ok } from "@/lib/api";
import { ValidationError } from "@/lib/errors";
import { parseBody } from "@/lib/validation";
import { aiConfigService } from "@/services/ai/config";
import { modelConnections } from "@/services/ai/connections";
import { testInvestigationModel } from "@/services/ai/model";
import { AI_PROVIDER_IDS, AI_PROVIDERS } from "@/services/ai/providers";

export const dynamic = "force-dynamic";
const id = z.string().min(1).max(80);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), id: id.optional(), name: z.string().trim().min(1).max(120), provider: z.enum(AI_PROVIDER_IDS),
    model: z.string().trim().min(1).max(300), baseUrl: z.string().trim().max(500).nullable().optional(), apiKey: z.string().trim().max(1000).optional() }),
  z.object({ action: z.literal("test"), id }),
  z.object({ action: z.literal("default"), id }),
  z.object({ action: z.literal("remove"), id }),
]);
function view() {
  const config = aiConfigService.view();
  return { enabled: config.enabled, noticeCurrent: config.noticeCurrent, providers: AI_PROVIDERS, ...modelConnections.view() };
}
export async function GET() {
  try { return ok(view()); } catch (err) { return fail(err); }
}
export async function POST(req: Request) {
  try {
    const payload = await parseBody(req, schema);
    const actor = req.headers.get(USER_HEADER) ?? "unknown";
    if (payload.action === "save") await modelConnections.save(payload, actor, testInvestigationModel);
    else if (payload.action === "test") await modelConnections.verify(payload.id, testInvestigationModel);
    else if (payload.action === "default") modelConnections.setDefault(payload.id, actor);
    else if (payload.action === "remove") modelConnections.remove(payload.id, actor);
    else throw new ValidationError("Unknown model connection action.");
    return ok(view());
  } catch (err) { return fail(err); }
}
