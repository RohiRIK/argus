"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Select, Skeleton } from "@/components/ui/primitives";
import { useCurrentUser } from "@/lib/use-current-user";
import type { AiProviderId, AiProviderInfo } from "@/services/ai/providers";
import type { ModelConnection } from "@/services/ai/connections";

const DISCLAIMER = "https://argus.rohi-lab.org/disclaimer#ai";
const AGENTS_SETUP = "/settings/integrations#integrations-section-agents";
const FIRST_RUN = "/catalog?type=agent&firstRun=1";
type Connection = ModelConnection & { hasKey: boolean; investigationCount: number };
interface View {
  enabled: boolean;
  noticeCurrent: boolean;
  providers: AiProviderInfo[];
  connections: Connection[];
  defaultId: string | null;
  readiness: { model: boolean; agentsApp: "connected" | "disconnected" | "untested" | "error"; firstRun: boolean };
}
interface Draft {
  id?: string;
  name: string;
  provider: AiProviderId | "";
  model: string;
  baseUrl: string;
  apiKey: string;
  hasKey: boolean;
}
type Option = { id: string; label: string };
type Group = "hosted" | "self-managed" | "custom";
const EMPTY: Draft = { name: "", provider: "", model: "", baseUrl: "", apiKey: "", hasKey: false };
const labels = { verified: "Verified", untested: "Not verified", error: "Test failed" };

function group(provider: AiProviderId): Group {
  return provider === "ollama" ? "self-managed" : provider === "openai-compatible" ? "custom" : "hosted";
}
function destination(info: AiProviderInfo | undefined, baseUrl: string | null) {
  if (!info) return "No model destination selected";
  if (info.id === "ollama" || info.id === "openai-compatible") return baseUrl || "Your configured model endpoint";
  return info.endpoint ?? baseUrl ?? info.label;
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.success) throw new Error(payload?.error?.message ?? "Could not complete the request. Try again.");
  return payload.data as T;
}

export default function AiSettingsPage() {
  const isAdmin = useCurrentUser()?.role === "admin";
  const [view, setView] = useState<View | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState("");
  const [checked, setChecked] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [kind, setKind] = useState<Group>("hosted");
  const [options, setOptions] = useState<Option[]>([]);
  const [modelsError, setModelsError] = useState("");
  const [confirm, setConfirm] = useState<{ action: "default" | "remove"; connection: Connection } | null>(null);

  const refresh = useCallback(async () => {
    try { setView(await api<View>("/api/ai/connections")); setLoadError(""); }
    catch (e) { setLoadError(e instanceof Error ? e.message : "Could not load AI settings."); }
  }, []);

  useEffect(() => {
    void refresh();
    const update = () => { void refresh(); };
    window.addEventListener("focus", update);
    return () => window.removeEventListener("focus", update);
  }, [refresh]);

  async function act(label: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(label); setError(""); setFeedback("");
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "Action failed."); }
    finally { setBusy(""); }
  }

  function open(connection?: Connection) {
    setOptions([]); setModelsError(""); setConfirm(null); setError(""); setFeedback("");
    setKind(connection ? group(connection.provider) : "hosted");
    setDraft(connection ? { id: connection.id, name: connection.name, provider: connection.provider, model: connection.model,
      baseUrl: connection.baseUrl ?? "", apiKey: "", hasKey: connection.hasKey } : { ...EMPTY });
  }

  if (!view) return loadError ? (
    <div role="alert" className="space-y-2"><p>{loadError}</p><Button onClick={() => void refresh()}>Retry</Button></div>
  ) : <Skeleton className="h-80" />;

  const provider = view.providers.find((p) => p.id === draft?.provider);
  const active = view.connections.find((c) => c.id === view.defaultId);
  const appReady = view.readiness.agentsApp === "connected";
  const ready = view.noticeCurrent && view.readiness.model && appReady;
  const complete = ready && view.enabled && view.readiness.firstRun;
  const appLabel = { connected: "Connected · Read-only", disconnected: "Not connected", untested: "Not verified", error: "Needs attention" }[view.readiness.agentsApp];

  async function connectionAction(action: "default" | "remove" | "test", connection: Connection) {
    await act(action, async () => {
      const next = await api<View>("/api/ai/connections", { action, id: connection.id });
      setView(next); setConfirm(null);
      const row = next.connections.find((c) => c.id === connection.id);
      if (action === "test" && row?.status !== "verified") setError(row?.lastError ?? "The model test failed.");
      else setFeedback(action === "default" ? "Default connection updated." : action === "remove" ? "Connection removed." : "Tool calling verified.");
    });
  }

  return (
    <div className="space-y-5" data-testid="ai-panel">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>AI Investigations</CardTitle>
            <p className="mt-1 text-xs text-fg-muted">{complete
              ? `Ready · ${active?.name} · AI Agents app connected`
              : "Review Microsoft 365 findings without changing your tenant."}</p>
          </div>
          <Badge data-testid="ai-enabled-badge">{view.enabled ? (ready ? "On" : "Needs attention") : "Off"}</Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          {!complete && (
            <ol className="space-y-2 text-sm" data-testid="ai-readiness">
              <li className="flex flex-wrap items-center justify-between gap-2"><span>1. Connect a model</span>
                <Badge>{view.readiness.model ? "Verified" : active ? "Test required" : "Not configured"}</Badge></li>
              <li className="flex flex-wrap items-center justify-between gap-2">
                <span>2. AI Agents app <Badge>{appLabel}</Badge></span>
                {!appReady && isAdmin && <Link href={AGENTS_SETUP} className="text-xs font-medium text-primary underline">Set up AI Agents app</Link>}
              </li>
              <li className="flex flex-wrap items-center justify-between gap-2">
                <span>3. Run your first investigation</span>
                {view.readiness.firstRun ? <Badge>Complete</Badge> : ready && view.enabled
                  ? <Link href={FIRST_RUN} className="text-xs font-medium text-primary underline">Choose a built-in investigation</Link>
                  : <Badge>{ready ? "Turn on investigations first" : "Waiting for both connections"}</Badge>}
              </li>
            </ol>
          )}
          <div className="flex flex-wrap items-center gap-3">
            {isAdmin && (view.enabled || ready) && <Button size="sm" variant={view.enabled ? "secondary" : "primary"}
              disabled={!!busy} data-testid={view.enabled ? "ai-disable" : "ai-enable"}
              onClick={() => void act("toggle", async () => { await api("/api/ai/enable", { enabled: !view.enabled }); await refresh(); })}>
              {busy === "toggle" ? "Saving…" : view.enabled ? "Turn off" : "Turn on AI investigations"}
            </Button>}
            {complete && <Link href="/agents" className="text-xs text-primary underline">Open Investigations</Link>}
            <a href={DISCLAIMER} className="text-xs text-primary underline" target="_blank" rel="noreferrer" data-testid="ai-disclaimer-link">Data handling</a>
          </div>
        </CardContent>
      </Card>

      {!view.noticeCurrent && <section className="space-y-3 rounded-lg border border-warning/40 bg-warning/5 p-4" data-testid="ai-notice">
        <h2 className="text-sm font-semibold">AI investigations are experimental</h2>
        <p className="text-sm text-fg-muted">Investigations send selected Microsoft 365 data, such as users, sign-ins, devices and report results, to the model endpoint you configure. Review the provider’s data handling. Use an endpoint you control if tenant data must stay on your infrastructure.</p>
        <p className="text-sm text-fg-muted">The AI Agents app can only read the tenant. Findings can be wrong. Suggested changes still require admin approval and the Audit → Enforce flow.</p>
        {isAdmin ? <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="ai-accept" /> I’ve read and accept this notice.</label>
          <Button size="sm" disabled={!checked || !!busy} data-testid="ai-accept-submit"
            onClick={() => void act("accept", async () => { await api("/api/ai/notice", {}); await refresh(); })}>Accept and continue</Button>
        </div> : <p className="text-sm text-fg-muted">An admin must accept the notice before set-up.</p>}
      </section>}

      <Card>
        <CardHeader>
          <CardTitle>Model connections</CardTitle>
          {isAdmin && view.noticeCurrent && !draft && <Button size="sm" data-testid="ai-add-connection" onClick={() => open()}>Add connection</Button>}
        </CardHeader>
        <CardContent className="space-y-4">
          {error && <p role="alert" data-testid="ai-result" className="text-sm text-danger">{error}</p>}
          {feedback && <p role="status" className="text-sm text-success">{feedback}</p>}
          {view.connections.length === 0 && <p className="text-sm text-fg-muted">{view.noticeCurrent ? "No models connected. Add a connection to get started." : "Accept the notice to add your first model connection."}</p>}
          <ul className="divide-y divide-border/50">
            {view.connections.map((c) => (
              <li key={c.id} className="space-y-2 py-3" data-testid={`ai-connection-${c.id}`}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <strong>{c.name}</strong>
                  {c.id === view.defaultId && <Badge>Default</Badge>}
                  <Badge>{labels[c.status]}</Badge>
                </div>
                <p className="break-words text-xs text-fg-muted">{view.providers.find((p) => p.id === c.provider)?.label} · {c.model} · {destination(view.providers.find((p) => p.id === c.provider), c.baseUrl)} · {c.investigationCount} investigation(s)</p>
                {c.lastError && <p className="text-xs text-danger">{c.lastError}</p>}
                {isAdmin && view.noticeCurrent && <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" disabled={!!busy || !!draft} onClick={() => open(c)}>Edit</Button>
                  <Button size="sm" variant="secondary" disabled={!!busy || !!draft} onClick={() => void connectionAction("test", c)}>{busy === "test" ? "Testing…" : "Test connection"}</Button>
                  {c.id !== view.defaultId && c.status === "verified" && <Button size="sm" variant="secondary" disabled={!!busy || !!draft} onClick={() => { setConfirm({ action: "default", connection: c }); setError(""); }}>Make default</Button>}
                  <Button size="sm" variant="secondary" disabled={!!busy || !!draft} onClick={() => { setConfirm({ action: "remove", connection: c }); setError(""); }}>Remove</Button>
                </div>}
              </li>
            ))}
          </ul>

          {confirm && <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
            <p>{confirm.action === "default"
              ? `Use ${confirm.connection.name} for all investigations that follow the default? Their data will go to ${destination(view.providers.find((p) => p.id === confirm.connection.provider), confirm.connection.baseUrl)}. Explicit overrides stay unchanged.`
              : `Remove ${confirm.connection.name} and its stored key?`}</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={!!busy} onClick={() => void connectionAction(confirm.action, confirm.connection)}>Confirm</Button>
              <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => setConfirm(null)}>Cancel</Button>
            </div>
          </div>}

          {draft && <form className="space-y-4 rounded-lg border border-border p-4" onSubmit={(e) => {
            e.preventDefault();
            void act("save", async () => {
              const { hasKey: _hasKey, ...form } = draft;
              void _hasKey;
              setView(await api<View>("/api/ai/connections", { action: "save", ...form }));
              setDraft(null); setFeedback("Connection verified and saved.");
            });
          }} data-testid="ai-provider-form">
            <h3 className="font-semibold">{draft.id ? "Edit connection" : "Add model connection"}</h3>
            <fieldset disabled={!!busy} className="space-y-3">
              {!draft.id && <>
                <Label htmlFor="ai-location">Where does the model run?</Label>
                <Select id="ai-location" value={kind} onChange={(e) => {
                  setKind(e.target.value as Group); setDraft({ ...draft, provider: "", baseUrl: "", model: "", apiKey: "" }); setOptions([]); setModelsError("");
                }}><option value="hosted">Hosted provider</option><option value="self-managed">Ollama on my infrastructure</option><option value="custom">Custom endpoint</option></Select>
                <Label htmlFor="ai-provider">Provider</Label>
                <Select id="ai-provider" value={draft.provider} onChange={(e) => {
                  const p = view.providers.find((item) => item.id === e.target.value);
                  setDraft({ ...draft, provider: p?.id ?? "", baseUrl: p?.baseUrl?.defaultValue ?? "", model: "", apiKey: "" }); setOptions([]); setModelsError("");
                }}><option value="">Select a provider</option>{view.providers.filter((p) => group(p.id) === kind).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</Select>
              </>}
              {provider && <>
                <Label htmlFor="ai-connection-name">Connection name</Label>
                <Input id="ai-connection-name" value={draft.name} placeholder={provider.label} maxLength={120} required onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                {provider.baseUrl && <>
                  <Label htmlFor="ai-base-url">{provider.baseUrl.label}</Label>
                  <Input id="ai-base-url" value={draft.baseUrl} placeholder={provider.baseUrl.placeholder} readOnly={!!draft.id}
                    required={provider.baseUrl.required} onChange={(e) => { setDraft({ ...draft, baseUrl: e.target.value }); setOptions([]); setModelsError(""); }} />
                  {draft.id && <p className="text-xs text-fg-muted">Add a new connection to change this destination.</p>}
                  {provider.id === "ollama" && <p className="text-xs text-fg-muted">Use an address Argus can reach. In Docker, localhost refers to the Argus container.</p>}
                </>}
                <p className="break-words text-xs text-fg-muted">Tenant data used by this connection goes to <strong>{destination(provider, draft.baseUrl)}</strong>. The setup test sends synthetic input only.</p>
                <Label htmlFor="ai-key">API key {provider.apiKey === "optional" ? "(optional)" : ""}</Label>
                <Input id="ai-key" type="password" autoComplete="off" value={draft.apiKey}
                  placeholder={draft.hasKey ? "Key stored · leave blank to keep it" : provider.keyPlaceholder}
                  required={provider.apiKey === "required" && !draft.hasKey}
                  onChange={(e) => { setDraft({ ...draft, apiKey: e.target.value }); setOptions([]); setModelsError(""); }} data-testid="ai-key" />
                {provider.keyUrl && <a href={provider.keyUrl} target="_blank" rel="noreferrer" className="text-xs text-primary underline">Get an API key</a>}
                <Label htmlFor="ai-model">{provider.modelSource === "deployment" ? "Deployment name" : "Model ID"}</Label>
                <Input id="ai-model" required maxLength={300} value={draft.model}
                  placeholder={provider.modelSource === "deployment" ? "e.g. gpt-4o-prod" : "Enter a model ID or load models"}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })} data-testid="ai-model" />
                {options.length > 0 && <Select aria-label="Available models" value={options.some((o) => o.id === draft.model) ? draft.model : ""}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}><option value="">Choose a model from the list</option>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>}
                {provider.modelSource === "list" && <Button type="button" size="sm" variant="secondary"
                  disabled={(provider.apiKey === "required" && !draft.hasKey && !draft.apiKey.trim()) || (provider.baseUrl?.required && !draft.baseUrl.trim())}
                  onClick={() => void act("models", async () => {
                    setModelsError("");
                    const loaded = await api<Option[]>("/api/ai/models", { provider: draft.provider, apiKey: draft.apiKey,
                      baseUrl: draft.baseUrl, connectionId: draft.id, useStoredKey: !!draft.id });
                    setOptions(loaded);
                    if (!loaded.length) setModelsError("No models found. You can still enter a model ID.");
                  })}>{busy === "models" ? "Loading…" : "Load models"}</Button>}
                {modelsError && <p role="status" className="text-xs text-fg-muted">{modelsError}</p>}
              </>}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={!provider || !draft.name.trim() || !draft.model.trim()} data-testid="ai-save">{busy === "save" ? "Testing…" : "Test and save"}</Button>
                <Button type="button" variant="secondary" onClick={() => { setDraft(null); setError(""); }}>Cancel</Button>
              </div>
            </fieldset>
          </form>}
        </CardContent>
      </Card>
    </div>
  );
}
