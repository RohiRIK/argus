import { vaultService } from "@/services/vault/vault";
import { integrationsDao } from "@/db/dao/integrations";
import { clearTokenCache } from "@/services/graph/auth";
import { resetGraphClient } from "@/services/graph/client";
import { DEDICATED_APPS } from "@/services/graph/dedicated-apps";
import { appVaultKeys } from "@/services/graph/entra-apps";
import { hasMasterKey } from "@/config/env";
import { ok, fail } from "@/lib/api";
import { parseBody, vaultInputSchema } from "@/lib/validation";
import { VaultError } from "@/lib/errors";

export const dynamic = "force-dynamic";

const GRAPH_CREDENTIAL_KEYS = new Set(["tenantId", "clientId", "clientSecret", "clientPrivateKey", "certThumbprintX5t"]);

/** Vault keys that, when changed, invalidate a dedicated app's cached token. */
function appCredentialKeys(prefix: string): Set<string> {
  return new Set(["tenantId", "clientId", "clientSecret", "clientPrivateKey", "certThumbprintX5t"].map((k) => `${prefix}${k}`));
}

/** GET /api/vault — list stored keys with masked values (never plaintext). */
export async function GET() {
  try {
    return ok({
      masterKeyPresent: hasMasterKey(),
      configured: vaultService.isConfigured(),
      authMode: vaultService.authMode(),
      automationConfigured: vaultService.isAutomationConfigured(),
      automationAuthMode: vaultService.automationAuthMode(),
      apps: Object.fromEntries(
        DEDICATED_APPS.map((a) => [
          a.profile.provider,
          {
            configured: vaultService.isAppConfigured(a.profile.vaultPrefix),
            authMode: vaultService.appAuthMode(a.profile.vaultPrefix),
          },
        ]),
      ),
      entries: vaultService.list(),
    });
  } catch (err) {
    return fail(err);
  }
}

/** PUT /api/vault — upsert one or more credentials (encrypted server-side). */
export async function PUT(req: Request) {
  try {
    if (!hasMasterKey()) throw new VaultError("Cannot store credentials: ARGUS_MASTER_KEY is not set");
    const rawUpdates = await parseBody(req, vaultInputSchema);
    const updates: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawUpdates)) {
      const keepRaw = /(^|_)client(Secret|PrivateKey)$/u.test(key);
      updates[key] = keepRaw ? value : value.trim();
    }
    const identityChanged =
      (updates.tenantId && updates.tenantId !== vaultService.get("tenantId")) ||
      (updates.clientId && updates.clientId !== vaultService.get("clientId"));
    const appIdentityChanged = DEDICATED_APPS.filter((a) => {
      const k = appVaultKeys(a.profile);
      return (
        (updates[k.tenantId] && updates[k.tenantId] !== vaultService.get(k.tenantId)) ||
        (updates[k.clientId] && updates[k.clientId] !== vaultService.get(k.clientId))
      );
    });

    for (const [key, value] of Object.entries(updates)) vaultService.set(key, value);

    if (Object.keys(updates).some((k) => GRAPH_CREDENTIAL_KEYS.has(k))) {
      clearTokenCache();
      resetGraphClient();
    }
    for (const app of DEDICATED_APPS) {
      const keys = appCredentialKeys(app.profile.vaultPrefix);
      if (Object.keys(updates).some((k) => keys.has(k) || k === "tenantId")) {
        app.clearTokenCache();
        app.resetGraphClient();
      }
    }
    if (identityChanged) {
      integrationsDao.upsert("microsoft365", { status: "disconnected", errorMessage: null });
    }
    for (const app of appIdentityChanged) {
      integrationsDao.upsert(app.profile.provider, {
        name: app.profile.label,
        status: "disconnected",
        errorMessage: null,
      });
    }
    return ok({
      updated: Object.keys(updates),
      authMode: vaultService.authMode(),
      automationAuthMode: vaultService.automationAuthMode(),
    });
  } catch (err) {
    return fail(err);
  }
}
