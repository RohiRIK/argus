"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Badge, Button, Card, CardContent, EmptyState, LinkButton, Skeleton } from "@/components/ui/primitives";
import { RelativeTime } from "@/components/ui/relative-time";
import { useToast } from "@/components/ui/toast";
import { IconSpark, WorkloadIcon } from "@/components/icons";
import { useCurrentUser } from "@/lib/use-current-user";
import { agentApi, RunStatus, scheduleLabel, SeverityCounts, type AgentListItem, type AgentsIndex } from "./shared";

/** /agents: every AI investigation with its last result. */
export function AgentsClient() {
  const toast = useToast();
  const me = useCurrentUser();
  const [data, setData] = useState<AgentsIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await agentApi<AgentsIndex>("/api/agents"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // While something runs, refresh every few seconds.
  const anyRunning = Boolean(data?.agents.some((a) => a.running || a.latestRun?.status === "running"));
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [anyRunning, load]);

  async function run(a: AgentListItem) {
    setBusy(a.id);
    try {
      await agentApi(`/api/agents/${a.id}/run`, { method: "POST" });
      toast.push(`"${a.name}" started`, "success");
      await load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Could not start", "danger");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!data) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-10" />
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>
    );
  }

  const canEdit = me?.role === "admin" || me?.role === "operator";

  return (
    <div className="space-y-5" data-testid="agents-page">
      <nav className="flex flex-wrap items-center justify-between gap-3" aria-label="Investigations sections">
        <div className="flex items-center gap-1.5">
          <Link
            href="/agents"
            aria-current="page"
            className="rounded-md border border-primary/45 bg-primary/12 px-2.5 py-1 text-xs font-medium text-fg"
          >
            Investigations ({data.agents.length})
          </Link>
          <Link
            href="/agents/proposals"
            data-testid="agents-tab-proposals"
            className="rounded-md border border-border/60 px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:text-fg"
          >
            Suggested changes{data.pendingProposals > 0 ? ` (${data.pendingProposals})` : ""}
          </Link>
        </div>
        {data.ai.enabled && (
          <div className="flex items-center gap-2">
            <LinkButton href="/catalog?type=agent" size="sm" variant="secondary" data-testid="agents-catalog-link">
              Browse built-in investigations →
            </LinkButton>
            {canEdit && (
              <LinkButton href="/agents/new" size="sm" variant="primary" data-testid="agents-new">
                New investigation
              </LinkButton>
            )}
          </div>
        )}
      </nav>

      {!data.ai.enabled ? (
        <Card className="border-warning/30">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="text-sm">
              <p className="font-semibold text-fg">AI investigations are turned off</p>
              <p className="mt-0.5 text-xs text-fg-muted">
                An admin turns this on in the AI Agents integration after verifying a model provider.
              </p>
            </div>
            <LinkButton href="/settings/integrations/ai-agents#ai-investigations" size="sm" data-testid="agents-enable-link">
              Open AI settings
            </LinkButton>
          </CardContent>
        </Card>
      ) : (
        <p className="text-xs text-fg-muted">
          Using <span className="text-fg">{data.ai.model}</span> ({data.ai.provider}) · read-only through the AI agents app
        </p>
      )}

      {data.agents.length === 0 ? (
        <EmptyState
          title="No investigations yet"
          hint="An investigation is an AI agent that runs reports and read-only Graph queries on a schedule, then reports what it found here and by email."
          action={
            data.ai.enabled ? (
              <LinkButton href="/catalog?type=agent" variant="primary" size="sm">
                Add a built-in investigation
              </LinkButton>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-3">
          {data.agents.map((a) => {
            const template = data.templates.find((t) => t.id === a.templateId);
            const running = a.running || a.latestRun?.status === "running";
            return (
              <Card key={a.id} data-testid={`agent-${a.id}`}>
                <CardContent className="flex flex-wrap items-center gap-4 py-4">
                  {template ? (
                    <WorkloadIcon icon={template.icon} className="h-8 w-8 shrink-0" />
                  ) : (
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-surface-2 text-accent">
                      <IconSpark className="h-4 w-4" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/agents/${a.id}`} className="truncate text-sm font-semibold text-fg hover:underline">
                        {a.name}
                      </Link>
                      {a.status === "disabled" && <Badge>Disabled</Badge>}
                    </div>
                    <p className="mt-1 truncate text-xs text-fg-muted">
                      {scheduleLabel(a)} · {a.description || a.instructions.split("\n")[0]}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-fg-muted">
                    {a.latestRun ? (
                      <>
                        {a.latestRun.status === "success" ? (
                          <SeverityCounts findings={a.latestRun.findings} />
                        ) : (
                          <RunStatus status={a.latestRun.status} />
                        )}
                        <RelativeTime iso={a.latestRun.startedAt} />
                      </>
                    ) : (
                      "never run"
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <LinkButton href={`/agents/${a.id}`} size="sm" variant="ghost">
                      Results
                    </LinkButton>
                    {canEdit && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!data.ai.enabled || running || busy !== null}
                        onClick={() => void run(a)}
                        data-testid={`agent-run-${a.id}`}
                      >
                        {running || busy === a.id ? "Running…" : "Run now"}
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
