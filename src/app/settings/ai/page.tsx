"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Select, Skeleton } from "@/components/ui/primitives";
import { AI_AGENTS_SETTINGS } from "@/lib/integration-settings";
import { aiSettingsApi as api } from "@/lib/ai-settings-api";
import { useCurrentUser } from "@/lib/use-current-user";
import { isSelfHostedProvider, type AiProviderId, type AiProviderInfo } from "@/services/ai/providers";
import type { ModelConnection } from "@/services/ai/connections";

type Connection = ModelConnection & { hasKey: boolean; investigationCount: number };
interface View {
  noticeCurrent: boolean;
  providers: AiProviderInfo[];
  connections: Connection[];
  defaultId: string | null;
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
const EMPTY: Draft = { name: "", provider: "", model: "", baseUrl: "", apiKey: "", hasKey: false };
const labels = { verified: "Verified", untested: "Not verified", error: "Test failed" };

function destination(info: AiProviderInfo | undefined, baseUrl: string | null) {
  if (!info) return "No model destination selected";
  if (info.id === "ollama" || info.id === "openai-compatible") return baseUrl || "Your configured model endpoint";
  return info.endpoint ?? baseUrl ?? info.label;
}

export default function AiSettingsPage() {
  const isAdmin = useCurrentUser()?.role === "admin";
  const [view, setView] = useState<View | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [options, setOptions] = useState<Option[]>([]);
  const [modelsError, setModelsError] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const [manual, setManual] = useState(false);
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
    setDraft(connection ? { id: connection.id, name: connection.name, provider: connection.provider, model: connection.model,
      baseUrl: connection.baseUrl ?? "", apiKey: "", hasKey: connection.hasKey } : { ...EMPTY });
  }

  // Load the provider's models as soon as it has what it needs (key and/or URL): no button.
  const draftProvider = draft?.provider ?? "";
  const draftKey = draft?.apiKey ?? "";
  const draftBase = draft?.baseUrl ?? "";
  const draftId = draft?.id;
  const draftHasKey = draft?.hasKey ?? false;
  useEffect(() => {
    const info = view?.providers.find((p) => p.id === draftProvider);
    if (!info || info.modelSource !== "list") return;
    if (info.apiKey === "required" && !draftHasKey && !draftKey.trim()) return;
    if (info.baseUrl?.required && !draftBase.trim()) return;
    let stale = false;
    const timer = setTimeout(() => {
      setLoadingModels(true); setModelsError("");
      api<Option[]>("/api/ai/models", { provider: draftProvider, apiKey: draftKey, baseUrl: draftBase, connectionId: draftId, useStoredKey: !!draftId })
        .then((loaded) => { if (stale) return; setOptions(loaded); setManual(false);
          if (!loaded.length) setModelsError("No models found. Enter a model ID."); })
        .catch((e: unknown) => { if (stale) return; setOptions([]);
          setModelsError(`${e instanceof Error ? e.message : "Could not load models."} You can still enter a model ID.`); })
        .finally(() => { if (!stale) setLoadingModels(false); });
    }, draftKey ? 600 : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [view?.providers, draftProvider, draftKey, draftBase, draftId, draftHasKey]);

  if (!view) return loadError ? (
    <div role="alert" className="space-y-2"><p>{loadError}</p><Button onClick={() => void refresh()}>Retry</Button></div>
  ) : <Skeleton className="h-80" />;

  const provider = view.providers.find((p) => p.id === draft?.provider);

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
          <div><CardTitle>Model connections</CardTitle><Link href={AI_AGENTS_SETTINGS} className="mt-1 inline-block text-xs text-primary underline">Manage AI Agents</Link></div>
          {isAdmin && view.noticeCurrent && !draft && <Button size="sm" data-testid="ai-add-connection" onClick={() => open()}>Add connection</Button>}
        </CardHeader>
        <CardContent className="space-y-4">
          {error && <p role="alert" data-testid="ai-result" className="text-sm text-danger">{error}</p>}
          {feedback && <p role="status" className="text-sm text-success">{feedback}</p>}
          {!view.noticeCurrent && <p className="text-sm text-fg-muted">Before adding or editing connections, <Link href={`${AI_AGENTS_SETTINGS}#ai-investigations`} className="font-medium text-primary underline">review the data-sharing notice on the AI Agents page</Link>.</p>}
          {view.noticeCurrent && view.connections.length === 0 && <p className="text-sm text-fg-muted">No models connected. Add a connection to get started.</p>}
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
                <Label htmlFor="ai-provider">Provider</Label>
                <Select id="ai-provider" value={draft.provider} onChange={(e) => {
                  const p = view.providers.find((item) => item.id === e.target.value);
                  setDraft({ ...draft, provider: p?.id ?? "", baseUrl: p?.baseUrl?.defaultValue ?? "", model: "", apiKey: "" }); setOptions([]); setModelsError("");
                }}><option value="">Select a provider</option>
                  <optgroup label="Providers">{view.providers.filter((p) => !isSelfHostedProvider(p.id)).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
                  <optgroup label="Self-hosted">{view.providers.filter((p) => isSelfHostedProvider(p.id)).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
                </Select>
                {provider && <p className="text-xs text-fg-muted">{provider.hint}</p>}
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
                <Label htmlFor="ai-model">{provider.modelSource === "deployment" ? "Deployment name" : "Model"}</Label>
                {provider.modelSource === "list" && options.length > 0 && !manual ? (
                  <Select id="ai-model" required value={draft.model} data-testid="ai-model"
                    onChange={(e) => setDraft({ ...draft, model: e.target.value })}>
                    <option value="">Choose a model</option>
                    {draft.model && !options.some((o) => o.id === draft.model) && <option value={draft.model}>{draft.model}</option>}
                    {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </Select>
                ) : (
                  <Input id="ai-model" required maxLength={300} value={draft.model} data-testid="ai-model"
                    placeholder={provider.modelSource === "deployment" ? "e.g. gpt-4o-prod" : loadingModels ? "Loading models…" : "Model ID"}
                    onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
                )}
                {provider.modelSource === "list" && (loadingModels || modelsError) &&
                  <p role="status" className="text-xs text-fg-muted" data-testid="ai-models-status">{loadingModels ? "Loading models…" : modelsError}</p>}
                {provider.modelSource === "list" && options.length > 0 &&
                  <button type="button" className="text-xs text-primary underline" onClick={() => setManual(!manual)}>
                    {manual ? "Choose from the list" : "Enter a model ID instead"}</button>}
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
