"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Skeleton } from "@/components/ui/primitives";
import { aiSettingsApi } from "@/lib/ai-settings-api";
import { useCurrentUser } from "@/lib/use-current-user";

const DISCLAIMER = "https://argus.griffin31.com/disclaimer#ai";

interface InvestigationView {
  enabled: boolean;
  noticeCurrent: boolean;
  readiness: { model: boolean; agentsApp: "connected" | "disconnected" | "untested" | "error"; firstRun: boolean };
}

export function AiInvestigationSetup({ refreshKey }: { refreshKey: string }) {
  const isAdmin = useCurrentUser()?.role === "admin";
  const [view, setView] = useState<InvestigationView | null>(null);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setView(await aiSettingsApi<InvestigationView>("/api/ai/connections"));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load AI settings.");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh, refreshKey]);

  async function change(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await aiSettingsApi(path, body);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update AI settings.");
    } finally {
      setBusy(false);
    }
  }

  const ready = Boolean(view?.noticeCurrent && view.readiness.model && view.readiness.agentsApp === "connected");
  return (
    <Card id="ai-investigations">
      <CardHeader>
        <CardTitle className="text-sm">AI investigations</CardTitle>
        {view && <Badge data-testid="ai-enabled-badge">{view.enabled ? (ready ? "On" : "Needs attention") : "Off"}</Badge>}
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
          <p>{error}</p><Button size="sm" variant="outline" onClick={() => void refresh()}>Retry</Button>
        </div>}
        {!view && !error && <Skeleton className="h-20" />}
        {view && <>
          {!view.noticeCurrent && <section className="space-y-3 rounded-lg border border-warning/40 bg-warning/5 p-4" data-testid="ai-notice" aria-labelledby="ai-notice-title">
            <h3 id="ai-notice-title" className="text-sm font-semibold">AI investigations are experimental</h3>
            <p className="text-sm text-fg-muted">Investigations can send selected Microsoft 365 data, including users, sign-ins, devices and report results, to your selected model provider. Review the provider’s data handling. Use an endpoint you control if tenant data must stay on your infrastructure.</p>
            <p className="text-sm text-fg-muted">The AI Agents app can only read Microsoft 365. Findings can be wrong. Suggested changes still require admin approval and the Audit → Enforce flow.</p>
            {isAdmin ? <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="ai-accept" />
                I understand that investigations can send tenant data to the selected provider.
              </label>
              <Button size="sm" disabled={!checked || busy} data-testid="ai-accept-submit"
                onClick={() => void change("/api/ai/notice", {})}>Accept and continue</Button>
            </div> : <p className="text-sm text-fg-muted">An admin must acknowledge this notice.</p>}
          </section>}
          {view.noticeCurrent && !view.readiness.model && (
            <p className="text-sm text-fg-muted">Before you turn on investigations, <Link href="/settings/ai" className="font-medium text-primary underline">set up and verify a default model connection</Link>.</p>
          )}
          {view.noticeCurrent && view.readiness.agentsApp !== "connected" && (
            <p className="text-sm text-fg-muted">Set up and test the Microsoft 365 AI Agents connection on this page.</p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            {isAdmin && (view.enabled || ready) && <Button size="sm" variant={view.enabled ? "secondary" : "primary"}
              disabled={busy} data-testid={view.enabled ? "ai-disable" : "ai-enable"}
              onClick={() => void change("/api/ai/enable", { enabled: !view.enabled })}>
              {busy ? "Saving…" : view.enabled ? "Turn off" : "Turn on AI investigations"}
            </Button>}
            {view.enabled && ready && <Link href={view.readiness.firstRun ? "/agents" : "/catalog?type=agent&firstRun=1"} className="text-xs text-primary underline">
              {view.readiness.firstRun ? "Open Investigations" : "Choose a built-in investigation"}
            </Link>}
            <a href={DISCLAIMER} className="text-xs text-primary underline" target="_blank" rel="noreferrer" data-testid="ai-disclaimer-link">Data handling</a>
          </div>
        </>}
      </CardContent>
    </Card>
  );
}
