import { getDb } from "@/db/client";
import { agentsDao, agentRunsDao } from "@/db/dao/agents";
import { auditDao } from "@/db/dao/audit";
import { integrationsDao } from "@/db/dao/integrations";
import { ConflictError, ValidationError } from "@/lib/errors";
import { AGENTS_APP } from "@/services/graph/entra-apps";
import { vaultService } from "@/services/vault/vault";
import { AI_INTEGRATION, aiConfigService, aiKeyName } from "./config";
import type { AiModelSettings } from "./model";
import { normalizeBaseUrl } from "./models";
import { assertOutboundUrl } from "@/lib/outbound-url";
import { aiProviderInfo, type AiProviderId } from "./providers";

const LEGACY_ID = "legacy-default";
const secretName = (id: string) => `ai_key_connection_${id}`;

export interface ModelConnection {
  id: string;
  name: string;
  provider: AiProviderId;
  model: string;
  baseUrl: string | null;
  status: "untested" | "verified" | "error";
  checkedAt: string | null;
  lastError: string | null;
}

export interface ModelConnectionInput {
  id?: string;
  name: string;
  provider: AiProviderId;
  model: string;
  baseUrl?: string | null;
  apiKey?: string;
}

function current() {
  const cfg = aiConfigService.get();
  const raw = integrationsDao.findByProvider(AI_INTEGRATION)?.config ?? {};
  if (Array.isArray(raw.connections)) {
    return { raw, connections: raw.connections as ModelConnection[], defaultId: (raw.defaultConnectionId ?? null) as string | null };
  }
  const legacy: ModelConnection | null = cfg.provider && cfg.model ? {
    id: LEGACY_ID, name: aiProviderInfo(cfg.provider).label, provider: cfg.provider,
    model: cfg.model, baseUrl: cfg.baseUrl, status: "untested", checkedAt: null, lastError: null,
  } : null;
  return { raw, connections: legacy ? [legacy] : [], defaultId: legacy?.id ?? null };
}

function connectionKey(connection: ModelConnection) {
  return connection.id === LEGACY_ID ? aiKeyName(connection.provider) : secretName(connection.id);
}

function persist(connections: ModelConnection[], defaultId: string | null) {
  const { raw } = current();
  integrationsDao.upsert(AI_INTEGRATION, {
    // Older versions do not understand overrides. Leave their single-model settings
    // empty so a downgrade cannot silently route an explicitly local investigation to the cloud.
    config: { ...raw, connections, defaultConnectionId: defaultId, provider: null, model: null, baseUrl: null },
  });
}

function requireConnection(id: string) {
  const connection = current().connections.find((c) => c.id === id);
  if (!connection) throw new ValidationError("The selected model connection no longer exists.", { modelConnectionId: "Choose a saved connection" });
  return connection;
}

export function agentsAppReadiness() {
  const app = integrationsDao.findByProvider(AGENTS_APP.provider);
  const configured = vaultService.isAppConfigured(AGENTS_APP.vaultPrefix);
  return {
    ready: configured && app?.status === "connected",
    status: !configured ? "disconnected" : app?.status === "connected" ? "connected" : app?.status === "error" ? "error" : "untested",
  };
}

export const modelConnections = {
  choices() {
    const { connections, defaultId } = current();
    return {
      defaultId,
      connections: connections.map(({ id, name, model, provider, baseUrl, status }) => ({
        id, name, model, provider, baseUrl, status,
      })),
    };
  },

  view() {
    const { connections, defaultId } = current();
    const agents = agentsDao.findAll();
    const app = agentsAppReadiness();
    const verified = (c: ModelConnection) => c.status === "verified" &&
      (aiProviderInfo(c.provider).apiKey === "optional" || vaultService.has(connectionKey(c)));
    return {
      defaultId,
      connections: connections.map((c) => ({
        ...c,
        status: c.status === "verified" && !verified(c) ? "untested" as const : c.status,
        hasKey: vaultService.has(connectionKey(c)),
        investigationCount: agents.filter((a) => a.modelConnectionId === c.id || (!a.modelConnectionId && c.id === defaultId)).length,
      })),
      readiness: {
        model: connections.some((c) => c.id === defaultId && verified(c)),
        agentsApp: app.status,
        firstRun: agentRunsDao.hasSuccessfulRun(),
      },
    };
  },

  // Reuse a saved key only for that exact connection and destination.
  keyForDraft(id: string | undefined, provider: AiProviderId, baseUrl: string | null) {
    if (!id) return undefined;
    const stored = requireConnection(id);
    if (stored.provider !== provider || (normalizeBaseUrl(stored.baseUrl ?? undefined) ?? aiProviderInfo(provider).baseUrl?.defaultValue ?? null) !== baseUrl) return undefined;
    return vaultService.get(connectionKey(stored));
  },

  resolve(override?: string | null, forTest = false) {
    const id = override ?? current().defaultId;
    if (!id) throw new ValidationError("Add a default model connection in Settings → AI.");
    const c = requireConnection(id);
    if (c.status === "error" && !forTest) throw new ValidationError(`Model connection "${c.name}" failed verification. Test it again in Settings → AI. No other connection was used.`);
    const apiKey = vaultService.get(connectionKey(c));
    if (!apiKey && aiProviderInfo(c.provider).apiKey === "required") {
      throw new ValidationError(`The model connection "${c.name}" is missing its API key. No other connection was used.`);
    }
    return { provider: c.provider, model: c.model, baseUrl: c.baseUrl, apiKey };
  },

  assertExists(id?: string | null) {
    if (id) requireConnection(id);
  },

  async save(input: ModelConnectionInput, actor: string, test: (settings: AiModelSettings) => Promise<{ ok: boolean; error?: string }>) {
    aiConfigService.assertNoticeAccepted();
    const previous = input.id ? requireConnection(input.id) : null;
    const name = input.name.trim();
    const model = input.model.trim();
    if (!name || !model) throw new ValidationError("Enter a connection name and model.");
    const info = aiProviderInfo(input.provider);
    const baseUrl = info.baseUrl ? normalizeBaseUrl(input.baseUrl ?? undefined) ?? info.baseUrl.defaultValue ?? null : null;
    if (info.baseUrl?.required && !baseUrl) throw new ValidationError(`Enter the ${info.baseUrl.label.toLowerCase()}.`);
    // Before the test call below sends anything there (no cloud metadata / link-local).
    if (baseUrl) await assertOutboundUrl(baseUrl, "model-server", { field: "baseUrl" });
    if (previous && (previous.provider !== input.provider || (normalizeBaseUrl(previous.baseUrl ?? undefined) ?? info.baseUrl?.defaultValue ?? null) !== baseUrl)) {
      throw new ValidationError("Add a new connection to change provider or endpoint. Existing investigations will keep their current destination.");
    }
    const key = input.apiKey?.trim() || this.keyForDraft(input.id, input.provider, baseUrl);
    if (info.apiKey === "required" && !key) throw new ValidationError(`Enter a key for ${info.label}.`);
    const result = await test({ provider: input.provider, model, baseUrl, apiKey: key });
    if (!result.ok) throw new ValidationError(result.error ?? "The model test failed. Your saved connections are unchanged.");
    aiConfigService.assertNoticeAccepted();

    const next: ModelConnection = {
      id: previous?.id ?? crypto.randomUUID(), name, provider: input.provider, model, baseUrl,
      status: "verified", checkedAt: new Date().toISOString(), lastError: null,
    };
    getDb().transaction(() => {
      const { connections, defaultId } = current();
      if (previous && JSON.stringify(previous) !== JSON.stringify(requireConnection(previous.id))) {
        throw new ConflictError("This connection changed during the test. Reopen it and try again.");
      }
      const storage = connectionKey(next);
      if (key) vaultService.set(storage, key);
      else vaultService.remove(storage);
      persist(previous ? connections.map((c) => c.id === next.id ? next : c) : [...connections, next], defaultId ?? next.id);
      auditDao.record({ action: "ai.connection_saved", provider: AI_INTEGRATION, outcome: "success", detail: { actor, connectionId: next.id, provider: next.provider } });
    });
  },

  async verify(id: string, test: (settings: AiModelSettings) => Promise<{ ok: boolean; error?: string }>) {
    aiConfigService.assertNoticeAccepted();
    const previous = requireConnection(id);
    const settings = this.resolve(id, true);
    if (settings.baseUrl) await assertOutboundUrl(settings.baseUrl, "model-server", { field: "baseUrl" });
    const result = await test(settings);
    const { connections, defaultId } = current();
    if (JSON.stringify(previous) !== JSON.stringify(requireConnection(id))) throw new ConflictError("This connection changed during the test.");
    persist(connections.map((c) => c.id === id ? {
      ...c, status: result.ok ? "verified" : "error", checkedAt: new Date().toISOString(), lastError: result.ok ? null : result.error ?? "Test failed",
    } : c), defaultId);
  },

  setDefault(id: string, actor: string) {
    aiConfigService.assertNoticeAccepted();
    const { connections } = current();
    if (requireConnection(id).status !== "verified") throw new ValidationError("Verify the connection before setting it as default.");
    this.resolve(id);
    persist(connections, id);
    auditDao.record({ action: "ai.connection_default_changed", provider: AI_INTEGRATION, outcome: "success", detail: { actor, connectionId: id } });
  },

  remove(id: string, actor: string) {
    getDb().transaction(() => {
      const c = requireConnection(id);
      const { connections, defaultId } = current();
      if (agentsDao.findAll().some((a) => a.modelConnectionId === id)) {
        throw new ConflictError("This connection is assigned to an investigation. Change that investigation before removing it.");
      }
      if (defaultId === id && (connections.length > 1 || aiConfigService.get().enabled)) {
        throw new ConflictError("Set a different default first, or turn off AI investigations before removing the only connection.");
      }
      vaultService.remove(connectionKey(c));
      persist(connections.filter((item) => item.id !== id), defaultId === id ? null : defaultId);
      auditDao.record({ action: "ai.connection_removed", provider: AI_INTEGRATION, outcome: "success", detail: { actor, connectionId: id } });
    });
  },
};
