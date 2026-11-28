"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, CardContent, EmptyState, LinkButton, Skeleton } from "@/components/ui/primitives";
import { RelativeTime } from "@/components/ui/relative-time";
import { useToast } from "@/components/ui/toast";
import { useCurrentUser } from "@/lib/use-current-user";
import { cn } from "@/lib/utils";
import { RunView } from "./run-view";
import {
  agentApi,
  RunStatus,
  scheduleLabel,
  SeverityCounts,
  type Agent,
  type AgentProposal,
  type AgentRun,
  type AgentRunSummary,
} from "./shared";

const TOOL_LABEL: Record<string, string> = {
  run_report: "Reports",
  graph_get: "Graph (read)",
  propose_automation: "Suggest automations",
};

interface DetailData {
  agent: Agent;
  running: boolean;
  runs: AgentRunSummary[];
}

/** /agents/:id — runs on the left, the selected run's findings on the right. */
export function AgentDetail({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const me = useCurrentUser();
  const [data, setData] = useState<DetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [run, setRun] = useState<{ run: AgentRun; proposals: AgentProposal[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [armedDelete, setArmedDelete] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await agentApi<DetailData>(`/api/agents/${id}`);
      setData(d);
      setSelected((s) => s ?? d.runs[0]?.id ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    void agentApi<{ run: AgentRun; proposals: AgentProposal[] }>(`/api/agents/runs/${selected}`)
      .then((r) => active && setRun(r))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selected, data]);

  const running = Boolean(data?.running || data?.runs.some((r) => r.status === "running"));
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [running, load]);

  async function act(key: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(key);
    try {
      await fn();
      if (done) toast.push(done, "success");
      await load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Failed", "danger");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!data) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  const { agent } = data;
  const canEdit = me?.role === "admin" || me?.role === "operator";

  return (
    <div className="space-y-5" data-testid="agent-detail">
      <Card>
        <CardContent className="flex flex-wrap items-start justify-between gap-4 py-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-fg">{agent.name}</h2>
              {agent.status === "disabled" && <Badge>Disabled</Badge>}
            </div>
            {agent.description && <p className="text-xs text-fg-muted">{agent.description}</p>}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
              <Badge>{scheduleLabel(agent)}</Badge>
              {agent.tools.map((t) => (
                <Badge key={t}>{TOOL_LABEL[t] ?? t}</Badge>
              ))}
              <Badge>
                Email: {agent.notifyOn === "findings_only" ? "when something is found" : agent.notifyOn}
              </Badge>
            </div>
          </div>
          {canEdit && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                disabled={running || busy !== null}
                onClick={() =>
                  void act("run", () => agentApi(`/api/agents/${agent.id}/run`, { method: "POST" }).then((r) => setSelected((r as AgentRun).id)), "Investigation started")
                }
                data-testid="agent-run-now"
              >
                {running ? "Running…" : "Run now"}
              </Button>
              <LinkButton href={`/agents/${agent.id}/edit`} size="sm" variant="secondary">
                Edit
              </LinkButton>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() =>
                  void act(
                    "toggle",
                    () =>
                      agentApi(`/api/agents/${agent.id}`, {
                        method: "PUT",
                        body: JSON.stringify({ status: agent.status === "active" ? "disabled" : "active" }),
                      }),
                    agent.status === "active" ? "Schedule paused" : "Schedule resumed",
                  )
                }
              >
                {agent.status === "active" ? "Disable" : "Enable"}
              </Button>
              <Button
                size="sm"
                variant={armedDelete ? "danger" : "ghost"}
                className={armedDelete ? "" : "text-danger"}
                disabled={busy !== null || running}
                onBlur={() => setArmedDelete(false)}
                onClick={() => {
                  if (!armedDelete) return setArmedDelete(true);
                  void act("delete", async () => {
                    await agentApi(`/api/agents/${agent.id}`, { method: "DELETE" });
                    router.push("/agents");
                  });
                }}
                data-testid="agent-delete"
              >
                {armedDelete ? "Confirm delete" : "Delete"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {data.runs.length === 0 ? (
        <EmptyState title="No runs yet" hint="Run it now, or wait for its schedule. Results show up here and by email." />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
          <Card className="h-fit">
            <ul className="divide-y divide-border/50" data-testid="agent-runs">
              {data.runs.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(r.id)}
                    className={cn(
                      "flex w-full flex-col gap-1.5 px-4 py-3 text-left transition-colors hover:bg-surface-2/40",
                      selected === r.id && "bg-primary/5",
                    )}
                  >
                    <span className="flex items-center justify-between gap-2 text-xs">
                      <RelativeTime iso={r.startedAt} className="text-fg" />
                      <span className="text-[10px] text-fg-muted">{r.trigger === "schedule" ? "scheduled" : r.triggeredBy ?? "manual"}</span>
                    </span>
                    {r.status === "success" ? <SeverityCounts findings={r.findings} /> : <RunStatus status={r.status} />}
                  </button>
                </li>
              ))}
            </ul>
          </Card>
          <div>{run && run.run.id === selected ? <RunView run={run.run} proposals={run.proposals} /> : <Skeleton className="h-64" />}</div>
        </div>
      )}
    </div>
  );
}
