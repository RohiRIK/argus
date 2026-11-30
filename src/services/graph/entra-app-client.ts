import { Client, RetryHandlerOptions, type AuthenticationProvider } from "@microsoft/microsoft-graph-client";
import { withRetry } from "@/lib/retry";
import { GraphApiError, GraphAuthError, ValidationError } from "@/lib/errors";
import { GUID_RE } from "@/lib/validation";
import { isAlreadyAssignedError } from "@/lib/graph-consent";
import { vaultService } from "@/services/vault/vault";
import { integrationsDao } from "@/db/dao/integrations";
import { auditDao } from "@/db/dao/audit";
import { signClientAssertion } from "./cert";
import {
  graphErrorMessage,
  requestIdFromError,
  retryAfterMsFromError,
  type GraphPage,
} from "./client";
import { computeMissing, type ConnectionTestResult, type TenantInfo } from "./connection-test";
import {
  GRAPH_APP_ID,
  mapScopesToRoleIds,
  buildRequiredResourceAccess,
  type GrantResult,
} from "./permissions-grant";
import type { AutomationGraphTransport } from "@/services/automations/types";

import { appVaultKeys, type EntraAppProfile } from "./entra-apps";

/**
 * Graph client for a dedicated Entra app (automation, AI agents): its own vault
 * keys, token cache and SDK client, so it never shares tokens with Reporting or
 * with the other dedicated apps.
 */

const SCOPE = "https://graph.microsoft.com/.default";
const EXPIRY_SKEW_MS = 60_000;
const MAX_PAGES = 50;

export type EntraAppCredentials =
  | {
      tenantId: string;
      clientId: string;
      clientSecret: string;
      privateKeyPem?: never;
      x5t?: never;
    }
  | {
      tenantId: string;
      clientId: string;
      privateKeyPem: string;
      x5t: string;
      clientSecret?: string;
    };

interface CachedToken {
  token: string;
  expiresAt: number;
}

export interface AcquireAppTokenOptions {
  creds?: EntraAppCredentials;
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  forceRefresh?: boolean;
  sleep?: (ms: number) => Promise<void>;
}


interface GraphClientProbeLike {
  api(path: string): {
    filter(f: string): {
      select(s: string): {
        get(): Promise<{
          value?: {
            id: string;
            displayName?: string;
            requiredResourceAccess?: { resourceAppId: string; resourceAccess: { id: string; type: string }[] }[];
            appRoles?: { id: string; value: string }[];
          }[];
        }>;
      };
    };
    select(s: string): {
      get(): Promise<{
        value?: {
          id?: string;
          displayName?: string;
          verifiedDomains?: { name: string; isDefault?: boolean }[];
          appRoleId?: string;
          resourceId?: string;
        }[];
        appRoles?: { id: string; value: string }[];
      }>;
    };
    post(body: unknown): Promise<unknown>;
    patch(body: unknown): Promise<unknown>;
  };
}

export interface TestAppConnectionDeps {
  acquireToken?: (opts?: { forceRefresh?: boolean }) => Promise<unknown>;
  client?: GraphClientProbeLike;
  clientId?: string;
}


/** Scopes an app should hold; `activeOnly` narrows to what enabled features use. */
export type RequiredScopesFn = (opts?: { activeOnly?: boolean }) => Promise<string[]>;

export function createEntraAppClient(profile: EntraAppProfile, requiredScopes: RequiredScopesFn) {
  const keys = appVaultKeys(profile);
  let tokenCache: CachedToken | null = null;
  let inFlight: Promise<string> | null = null;
  let sharedClient: Client | null = null;

  function credsFromVault(): EntraAppCredentials {
    const tenantId = (vaultService.get(keys.tenantId) ?? vaultService.get("tenantId"))?.trim();
    const clientId = vaultService.get(keys.clientId)?.trim();
    const privateKeyPem = vaultService.get(keys.clientPrivateKey);
    const x5t = vaultService.get(keys.certThumbprintX5t);
    const clientSecret = vaultService.get(keys.clientSecret);

    if (!tenantId || !clientId) {
      throw new GraphAuthError(
        `${profile.label} credentials are not configured. Set up the app in Settings → Integrations.`,
      );
    }
    if (privateKeyPem && x5t) {
      return { tenantId, clientId, privateKeyPem, x5t, clientSecret };
    }
    if (!clientSecret) {
      throw new GraphAuthError(
        `${profile.label} certificate or secret is missing in the vault.`,
      );
    }
    return { tenantId, clientId, clientSecret };
  }

  async function acquireToken(options: AcquireAppTokenOptions = {}): Promise<string> {
    const now = options.now ?? Date.now;
    if (!options.forceRefresh) {
      if (tokenCache && tokenCache.expiresAt > now() + EXPIRY_SKEW_MS) {
        return tokenCache.token;
      }
      if (inFlight) return inFlight;
    }

    const p = (async () => {
      const creds = options.creds ?? credsFromVault();
      const fetchImpl = options.fetchImpl ?? fetch;
      const url = `https://login.microsoftonline.com/${encodeURIComponent(creds.tenantId)}/oauth2/v2.0/token`;

      const result = await withRetry(
        async () => {
          const params: Record<string, string> = {
            client_id: creds.clientId,
            scope: SCOPE,
            grant_type: "client_credentials",
          };
          if ("privateKeyPem" in creds && creds.privateKeyPem && creds.x5t) {
            params.client_assertion_type = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
            params.client_assertion = signClientAssertion({
              tenantId: creds.tenantId,
              clientId: creds.clientId,
              privateKeyPem: creds.privateKeyPem,
              x5t: creds.x5t,
              nowSec: Math.floor(now() / 1000),
            });
          } else if (creds.clientSecret) {
            params.client_secret = creds.clientSecret;
          }
          const res = await fetchImpl(url, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams(params),
          });
          if (!res.ok) {
            const body = (await res.json().catch(() => null)) as {
              error_description?: string;
              correlation_id?: string;
            } | null;
            const firstLine = body?.error_description?.split(/\r?\n/)[0]?.trim();
            throw new GraphApiError(
              firstLine
                ? `${profile.label} Entra token request failed (${res.status}): ${firstLine}`
                : `${profile.label} token endpoint returned ${res.status}`,
              { graphStatus: res.status, requestId: body?.correlation_id },
            );
          }
          return (await res.json()) as { access_token: string; expires_in: number };
        },
        { sleep: options.sleep },
      );

      tokenCache = { token: result.access_token, expiresAt: now() + result.expires_in * 1000 };
      return tokenCache.token;
    })().finally(() => {
      if (inFlight === p) inFlight = null;
    });

    if (!options.forceRefresh) inFlight = p;
    return p;
  }

  function clearTokenCache(): void {
    tokenCache = null;
    inFlight = null;
  }

  const authProvider: AuthenticationProvider = { getAccessToken: () => acquireToken() };

  function getGraphClient(): Client {
    if (!sharedClient) {
      sharedClient = Client.initWithMiddleware({ authProvider: authProvider });
    }
    return sharedClient;
  }

  function resetGraphClient(): void {
    sharedClient = null;
  }

  function setGraphClientForTests(client: unknown): void {
    sharedClient = client as Client;
  }

  function wrapError(err: unknown, path: string): GraphApiError {
    const status = (err as { statusCode?: number }).statusCode;
    const baseMsg = graphErrorMessage(err, path).replace(
      "Settings → Integrations",
      `Settings → Integrations → ${profile.label}`,
    );
    const gErr = new GraphApiError(baseMsg, {
      graphStatus: status,
      requestId: requestIdFromError(err),
      cause: err,
    });
    const ra = retryAfterMsFromError(err);
    if (ra !== undefined) (gErr as { retryAfterMs?: number }).retryAfterMs = ra;
    return gErr;
  }

  function buildApiCall(client: Client, path: string) {
    const isBeta = path.startsWith("/beta/");
    return isBeta ? client.api(path.slice("/beta".length)).version("beta") : client.api(path);
  }

  function guardedWrite(client: Client, path: string, beforeWrite?: () => void) {
    const request = buildApiCall(client, path);
    // Guard every retry in withRetry, not just the initial call. The SDK would
    // otherwise be able to send its own retries without consulting the lease.
    if (beforeWrite) {
      beforeWrite();
      request.middlewareOptions([new RetryHandlerOptions(0, 0)]);
    }
    return request;
  }

  const transport: AutomationGraphTransport = {
    async get<T>(path: string): Promise<GraphPage<T>> {
      const client = getGraphClient();
      const started = performance.now();
      const value: T[] = [];
      let nextUrl: string | undefined = path;
      let pages = 0;
      let truncated = false;

      while (nextUrl) {
        if (pages >= MAX_PAGES) {
          truncated = true;
          break;
        }
        const url: string = nextUrl;
        const res = await withRetry(async () => {
          try {
            return (await buildApiCall(client, url).get()) as {
              value?: T[];
              "@odata.nextLink"?: string;
            };
          } catch (err) {
            throw wrapError(err, url);
          }
        });
        if (res.value?.length) value.push(...res.value);
        nextUrl = res["@odata.nextLink"];
        pages++;
      }

      return { value, latencyMs: Math.round(performance.now() - started), truncated };
    },

    async getOne<T>(path: string): Promise<{ data: T; latencyMs: number }> {
      const client = getGraphClient();
      const started = performance.now();
      const data = await withRetry(async () => {
        try {
          return (await buildApiCall(client, path).get()) as T;
        } catch (err) {
          throw wrapError(err, path);
        }
      });
      return { data, latencyMs: Math.round(performance.now() - started) };
    },

    async post<T>(path: string, body?: unknown, beforeWrite?: () => void): Promise<{ data: T; latencyMs: number }> {
      const client = getGraphClient();
      const started = performance.now();
      const data = await withRetry(async () => {
        const request = guardedWrite(client, path, beforeWrite);
        try {
          return (await request.post(body ?? {})) as T;
        } catch (err) {
          throw wrapError(err, path);
        }
      });
      return { data, latencyMs: Math.round(performance.now() - started) };
    },

    async patch<T>(path: string, body: unknown, beforeWrite?: () => void): Promise<{ data: T; latencyMs: number }> {
      const client = getGraphClient();
      const started = performance.now();
      const data = await withRetry(async () => {
        const request = guardedWrite(client, path, beforeWrite);
        try {
          return (await request.patch(body)) as T;
        } catch (err) {
          throw wrapError(err, path);
        }
      });
      return { data, latencyMs: Math.round(performance.now() - started) };
    },

    async delete(path: string, beforeWrite?: () => void): Promise<{ latencyMs: number }> {
      const client = getGraphClient();
      const started = performance.now();
      await withRetry(async () => {
        const request = guardedWrite(client, path, beforeWrite);
        try {
          await request.delete();
        } catch (err) {
          throw wrapError(err, path);
        }
      });
      return { latencyMs: Math.round(performance.now() - started) };
    },
  };

  async function fetchGrantedScopes(
    clientId: string,
    client: GraphClientProbeLike,
  ): Promise<{ granted: string[]; appDisplayName?: string }> {
    const safeId = clientId.replace(/'/g, "''");
    const sp = await client.api("/servicePrincipals").filter(`appId eq '${safeId}'`).select("id,displayName").get();
    const spRow = sp?.value?.[0];
    if (!spRow?.id) return { granted: [] };

    const assignmentsRes = await client
      .api(`/servicePrincipals/${spRow.id}/appRoleAssignments`)
      .select("appRoleId,resourceId")
      .get();
    const assignments = (assignmentsRes?.value ?? []) as { appRoleId: string; resourceId: string }[];

    const roleNamesByResource = new Map<string, Map<string, string>>();
    const granted: string[] = [];
    for (const a of assignments) {
      let roles = roleNamesByResource.get(a.resourceId);
      if (!roles) {
        const res = await client.api(`/servicePrincipals/${a.resourceId}`).select("appRoles").get();
        roles = new Map((res?.appRoles ?? []).map((x) => [x.id, x.value]));
        roleNamesByResource.set(a.resourceId, roles);
      }
      const name = roles.get(a.appRoleId);
      if (name) granted.push(name);
    }
    return { granted, appDisplayName: spRow.displayName };
  }

  async function discoverTenant(client: GraphClientProbeLike): Promise<TenantInfo | undefined> {
    try {
      const res = await client.api("/organization").select("id,displayName,verifiedDomains").get();
      const org = res?.value?.[0];
      if (!org) return undefined;
      const domains = (org.verifiedDomains ?? []).map((d) => d.name).filter(Boolean);
      const primaryDomain = org.verifiedDomains?.find((d) => d.isDefault)?.name ?? domains[0];
      return {
        id: org.id,
        displayName: org.displayName,
        primaryDomain,
        verifiedDomains: domains,
      };
    } catch {
      return undefined;
    }
  }

  async function testConnection(
    deps: TestAppConnectionDeps = {},
  ): Promise<ConnectionTestResult> {
    const acquire = deps.acquireToken ?? acquireToken;
    const authMode = vaultService.appAuthMode(profile.vaultPrefix);
    const nowIso = new Date().toISOString();
    const existingConfig = (integrationsDao.findByProvider(profile.provider)?.config ?? {}) as Record<string, unknown>;

    const start = performance.now();
    try {
      await acquire({ forceRefresh: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const requestId = (err as { requestId?: string })?.requestId ?? requestIdFromError(err);
      integrationsDao.upsert(profile.provider, {
        name: profile.label,
        status: "error",
        lastHealthCheck: nowIso,
        errorMessage: message,
        config: { ...existingConfig, authMode },
      });
      return {
        ok: false,
        authMode,
        steps: {
          auth: { ok: false, error: message, ...(requestId ? { requestId } : {}) },
          permissions: { ok: false, readable: false, granted: [], missing: [], note: "skipped — auth failed" },
          mailbox: { ok: true, note: "uses reporting sender mailbox for notifications" },
        },
      };
    }
    const latencyMs = Math.round(performance.now() - start);

    const required = await requiredScopes();
    const activeRequired = await requiredScopes({ activeOnly: true });
    const clientId = (deps.clientId ?? vaultService.get(keys.clientId) ?? "").trim();
    if (!deps.client && !GUID_RE.test(clientId)) {
      const errMsg = `${profile.label} Client ID is missing or not a valid UUID/GUID`;
      integrationsDao.upsert(profile.provider, {
        name: profile.label,
        status: "error",
        lastHealthCheck: nowIso,
        errorMessage: errMsg,
      });
      return {
        ok: false,
        authMode,
        steps: {
          auth: { ok: true, latencyMs },
          permissions: { ok: false, readable: false, granted: [], missing: required, error: errMsg },
          mailbox: { ok: true, note: "isolated write service principal" },
        },
      };
    }

    const client = deps.client ?? (getGraphClient() as unknown as GraphClientProbeLike);
    let permissions: ConnectionTestResult["steps"]["permissions"];
    let appDisplayName: string | undefined;
    let activeMissing: string[] = [];

    try {
      const scoped = await fetchGrantedScopes(clientId, client);
      appDisplayName = scoped.appDisplayName;
      const missing = computeMissing(required, scoped.granted);
      activeMissing = computeMissing(activeRequired, scoped.granted);
      permissions = {
        ok: missing.length === 0,
        readable: true,
        granted: scoped.granted,
        missing,
        ...(missing.length > 0 && activeMissing.length === 0
          ? { note: "All active policies satisfied (optional catalog scopes ungranted)" }
          : {}),
      };
    } catch (err) {
      const requestId = (err as { requestId?: string })?.requestId ?? requestIdFromError(err);
      const is403 = (err as { statusCode?: number })?.statusCode === 403;
      permissions = {
        ok: false,
        readable: false,
        granted: [],
        missing: required,
        error: is403
          ? "Cannot read granted permissions — grant admin consent (incl. Application.Read.All) first."
          : `Permission probe failed: ${err instanceof Error ? err.message : String(err)}`,
        ...(requestId ? { requestId } : {}),
      };
    }

    const tenant = await discoverTenant(client);
    const mailboxInfo = {
      ok: true,
      note: vaultService.get("mailbox")
        ? `notifications via ${vaultService.get("mailbox")}`
        : "isolated Graph remediation app (no Mail.Send granted)",
    };

    // Connected as soon as Entra auth works and active policies aren't missing scopes (or scopes are readable).
    const ready = permissions.readable && activeMissing.length === 0;
    const integrationStatus = ready ? "connected" : "error";
    const statusError = permissions.ok
      ? null
      : permissions.error ??
        (activeMissing.length > 0
          ? `Missing ${activeMissing.length} required scope(s)`
          : null);

    integrationsDao.upsert(profile.provider, {
      name: profile.label,
      status: integrationStatus,
      lastHealthCheck: nowIso,
      errorMessage: statusError,
      config: {
        ...existingConfig,
        authMode,
        ...(tenant?.id ? { tenantId: tenant.id } : {}),
        ...(tenant?.displayName ? { tenantDisplayName: tenant.displayName } : {}),
        ...(tenant?.primaryDomain ? { primaryDomain: tenant.primaryDomain } : {}),
        ...(appDisplayName ? { appDisplayName } : {}),
        permissionsReadable: permissions.readable,
        grantedScopes: permissions.granted,
        missingScopes: permissions.missing,
        activeMissingScopes: activeMissing,
        certExpiresAt: vaultService.get(keys.certExpiresAt) ?? existingConfig.certExpiresAt ?? null,
        certThumbprint: vaultService.get(keys.certThumbprint) ?? existingConfig.certThumbprint ?? null,
      },
    });

    return {
      ok: ready,
      authMode,
      ...(tenant ? { tenant } : {}),
      ...(appDisplayName ? { appDisplayName } : {}),
      steps: { auth: { ok: true, latencyMs }, permissions, mailbox: mailboxInfo },
    };
  }

  async function grantMissingPermissions(
    deps: TestAppConnectionDeps = {},
  ): Promise<GrantResult> {
    try {
      const client = deps.client ?? (getGraphClient() as unknown as GraphClientProbeLike);
      const clientId = (deps.clientId ?? vaultService.get(keys.clientId) ?? "").trim();
      if (!clientId) throw new ValidationError(`No ${profile.label} Client ID configured in the vault.`);

      const before = await testConnection(deps);
      const missing = before.steps.permissions.missing;
      if (missing.length === 0) return { granted: [], stillMissing: [] };

      const graphSpRes = await client
        .api("/servicePrincipals")
        .filter(`appId eq '${GRAPH_APP_ID}'`)
        .select("id,appRoles")
        .get();
      const appSpRes = await client
        .api("/servicePrincipals")
        .filter(`appId eq '${clientId.replace(/'/g, "''")}'`)
        .select("id,appRoles")
        .get();
      const graphSp = graphSpRes?.value?.[0];
      const appSp = appSpRes?.value?.[0];
      if (!graphSp || !appSp) {
        throw new GraphApiError("Could not resolve service principals — grant Application.Read.All first.");
      }

      const roles = mapScopesToRoleIds(graphSp.appRoles ?? [], missing);
      const granted: string[] = [];
      for (const role of roles) {
        try {
          await client.api(`/servicePrincipals/${appSp.id}/appRoleAssignments`).post({
            principalId: appSp.id,
            resourceId: graphSp.id,
            appRoleId: role.id,
          });
          granted.push(role.value);
        } catch (err) {
          const e = err as { statusCode?: number; message?: string; body?: string };
          if (isAlreadyAssignedError(e.statusCode, e.message ?? e.body)) {
            granted.push(role.value);
          } else {
            throw new GraphApiError(
              `Failed to grant ${role.value} on the ${profile.label} app. Re-deploy via Quick Setup or grant admin consent in Entra.${e.message ? ` (${e.message})` : ""}`,
              { graphStatus: e.statusCode, requestId: requestIdFromError(err), cause: err },
            );
          }
        }
      }

      let manifestError: string | undefined;
      try {
        const appRes = await client
          .api("/applications")
          .filter(`appId eq '${clientId.replace(/'/g, "''")}'`)
          .select("id,requiredResourceAccess")
          .get();
        const app = appRes?.value?.[0];
        if (app) {
          const rra = buildRequiredResourceAccess(
            app.requiredResourceAccess ?? [],
            GRAPH_APP_ID,
            roles.map((r) => r.id),
          );
          await client.api(`/applications/${app.id}`).patch({ requiredResourceAccess: rra });
        }
      } catch (err) {
        manifestError = `Could not update the ${profile.label} app manifest: ${err instanceof Error ? err.message : String(err)}`;
      }

      const after = await testConnection(deps);
      const result: GrantResult = {
        granted,
        stillMissing: after.steps.permissions.missing,
        ...(manifestError ? { manifestError } : {}),
      };
      auditDao.record({
        action: profile.grantAuditAction,
        provider: profile.provider,
        outcome: result.stillMissing.length === 0 ? "success" : "partial",
        detail: { granted: result.granted, stillMissing: result.stillMissing },
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      auditDao.record({
        action: profile.grantAuditAction,
        provider: profile.provider,
        outcome: "error",
        detail: { error: message },
      });
      throw err;
    }
  }

  return {
    profile,
    requiredScopes,
    credsFromVault,
    acquireToken,
    clearTokenCache,
    getGraphClient,
    resetGraphClient,
    setGraphClientForTests,
    transport,
    testConnection,
    grantMissingPermissions,
  };
}

export type EntraAppClient = ReturnType<typeof createEntraAppClient>;
