import { getRawDb } from "@/db/client";
import { integrationsDao } from "@/db/dao/integrations";
import { getEnv, hasMasterKey } from "@/config/env";
import { vaultService } from "@/services/vault/vault";
import { ensureBackgroundStarted } from "@/services/worker";
import { queueStatus } from "@/services/run-queue";
import { ok, fail } from "@/lib/api";
import { isAuthenticatedRequest } from "@/services/auth/api-tokens";
import { announceSetupCode } from "@/services/auth/accounts";
import pkg from "../../../../package.json";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — DB connection, WAL mode, vault status (AC-2).
 * Anonymous callers (Docker healthcheck, load balancers) get only the status;
 * signed-in operators get the full detail.
 */
export async function GET(req: Request) {
  try {
    // Boot the cron scheduler and run worker on first health probe (Docker hits
    // this on start). A web-only process (ARGUS_PROCESS_ROLE=web) starts neither.
    ensureBackgroundStarted();
    const env = getEnv();
    // Fresh install: put the first-time setup code in the container log at boot.
    await announceSetupCode(env.ARGUS_MASTER_KEY).catch(() => undefined);
    const raw = getRawDb();
    const journalMode = (raw.query("PRAGMA journal_mode;").get() as { journal_mode: string })
      .journal_mode;
    const dbConnected = (raw.query("SELECT 1 AS ok;").get() as { ok: number }).ok === 1;
    const status = dbConnected ? "healthy" : "degraded";
    if (!(await isAuthenticatedRequest(req))) {
      return ok({ status, timestamp: new Date().toISOString() });
    }
    const m365 = integrationsDao.findByProvider("microsoft365");
    const m365Auto = integrationsDao.findByProvider("microsoft365-automation");

    return ok({
      status,
      env: env.ARGUS_ENV,
      db: { connected: dbConnected, journalMode },
      vault: {
        masterKeyPresent: hasMasterKey(),
        configured: vaultService.isConfigured(),
        automationConfigured: vaultService.isAutomationConfigured(),
      },
      integrationStatus: m365?.status ?? "disconnected",
      automationIntegrationStatus: m365Auto?.status ?? "disconnected",
      queue: queueStatus(),
      auth: { mode: env.ARGUS_AUTH_MODE },
      version: pkg.version,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return fail(err);
  }
}
