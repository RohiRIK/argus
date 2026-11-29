import { requireRole } from "@/services/auth/identity";
import { automationRunSchema } from "@/lib/validation";
import {
  automationActionsDao,
  automationLogsDao,
  automationPoliciesDao,
} from "@/db/dao/automations";
import { automationRunsDao } from "@/db/dao/automations";
import { enqueueAutomationRun, waitForRun } from "@/services/run-queue";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { actorFrom, assertEnforceAllowed, recordEnforceDecision } from "@/services/automations/safety";
import { ok, fail } from "@/lib/api";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const runBodySchema = automationRunSchema;

/** POST /api/automations/:id/run — trigger an immediate Audit (Dry-Run) or Enforce execution. */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const policy = automationPoliciesDao.findById(id);
    if (!policy) throw new NotFoundError(`Automation policy ${id} not found`);

    const raw = await req.json().catch(() => ({}));
    const parsed = runBodySchema.safeParse(raw);
    const modeOverride = parsed.success ? parsed.data.mode : undefined;

    // A one-off enforce run of an audit-mode policy needs the same review + confirmation
    // as switching it to enforce. Every manual enforce run is attributed to the user.
    const effectiveMode = modeOverride ?? policy.mode;
    if (effectiveMode === "enforce") {
      requireRole(req, "admin", "run an automation in Enforce mode");
      if (policy.status === "disabled") {
        throw new ConflictError("This automation policy is disabled. Review previous runs before re-enabling it.");
      }
      if (policy.mode !== "enforce") assertEnforceAllowed(policy, parsed.success ? parsed.data.confirmEnforce : undefined);
      recordEnforceDecision("automation.enforce_run", actorFrom(req), { policyId: id, policyName: policy.name });
    }

    const queued = enqueueAutomationRun(policy.id, { modeOverride: effectiveMode, trigger: "manual" });
    if (!queued) {
      throw new ConflictError(`Automation policy "${policy.name}" is already running`);
    }
    const done = await waitForRun(queued.id, { until: "done" });
    const run = done.resultId ? automationRunsDao.findById(done.resultId) : undefined;
    if (!run) throw new Error("The automation run finished without a run record.");

    return ok({
      run,
      actions: automationActionsDao.forRun(run.id),
      logs: automationLogsDao.forRun(run.id),
    });
  } catch (err) {
    return fail(err);
  }
}
