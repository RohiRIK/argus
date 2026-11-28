"use client";

import { cn } from "@/lib/utils";
import type { Agent, AgentFinding, AgentProposal, AgentRun, AgentStep } from "@/db/schema";
import type { AgentRunSummary } from "@/db/dao/agents";
import type { AgentTemplate } from "@/services/agents/templates";

export type { Agent, AgentFinding, AgentProposal, AgentRun, AgentStep, AgentRunSummary, AgentTemplate };

export type AgentToolId = "run_report" | "graph_get" | "propose_automation";

export interface AgentListItem extends Agent {
  running: boolean;
  latestRun: AgentRunSummary | null;
}

export interface AgentsIndex {
  ai: { enabled: boolean; provider: string | null; model: string | null };
  modelConnections: { id: string; name: string; provider: string; model: string; status: string; baseUrl: string | null }[];
  defaultConnectionId: string | null;
  agents: AgentListItem[];
  pendingProposals: number;
  templates: AgentTemplate[];
  tools: Record<AgentToolId, { label: string; description: string }>;
  reports: { id: string; name: string; category: string }[];
}

export async function agentApi<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as { data?: T; error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  return body.data as T;
}

export const SEVERITIES: AgentFinding["severity"][] = ["critical", "high", "medium", "low", "info"];

export const SEVERITY_CLS: Record<AgentFinding["severity"], string> = {
  critical: "bg-danger/15 text-danger border-danger/30",
  high: "bg-danger/8 text-danger border-danger/20",
  medium: "bg-warning/8 text-warning border-warning/20",
  low: "bg-info/8 text-info border-info/20",
  info: "bg-surface-2 text-fg-muted border-border/50",
};

export function SeverityBadge({ severity, count }: { severity: AgentFinding["severity"]; count?: number }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
        SEVERITY_CLS[severity],
      )}
      data-testid={`severity-${severity}`}
    >
      {count !== undefined ? `${count} ${severity}` : severity}
    </span>
  );
}

/** One chip per severity that has findings, highest first; "Clear" when there are none. */
export function SeverityCounts({ findings }: { findings: AgentFinding[] }) {
  if (findings.length === 0) {
    return (
      <span className="inline-flex items-center rounded-md border border-success/20 bg-success/8 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-success">
        Clear
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap gap-1">
      {SEVERITIES.map((s) => {
        const n = findings.filter((f) => f.severity === s).length;
        return n > 0 ? <SeverityBadge key={s} severity={s} count={n} /> : null;
      })}
    </span>
  );
}

const RUN_STATUS_CLS: Record<AgentRun["status"], string> = {
  running: "bg-info/8 text-info border-info/15",
  success: "bg-success/8 text-success border-success/15",
  failed: "bg-danger/8 text-danger border-danger/15",
  interrupted: "bg-warning/8 text-warning border-warning/15",
};

export function RunStatus({ status }: { status: AgentRun["status"] }) {
  return (
    <span className={cn("inline-flex rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase", RUN_STATUS_CLS[status])}>
      {status === "running" ? "Running…" : status}
    </span>
  );
}

export function scheduleLabel(a: Pick<Agent, "scheduleType" | "schedulePreset" | "cronExpression">): string {
  if (a.scheduleType === "manual") return "Run on demand";
  if (a.scheduleType === "cron") return `Cron ${a.cronExpression}`;
  return (a.schedulePreset ?? "").replace("_", " ").replace(/^\w/u, (c) => c.toUpperCase());
}

export function sortFindings(findings: AgentFinding[]): AgentFinding[] {
  return [...findings].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
}
