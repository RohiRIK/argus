"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Segmented, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { PRESET_KEYS, describeSchedule } from "@/lib/schedule";
import { cn } from "@/lib/utils";
import { agentApi, type Agent, type AgentsIndex, type AgentToolId } from "./shared";

type ScheduleType = "manual" | "preset" | "cron";

interface FormState {
  modelConnectionId: string;
  name: string;
  description: string;
  instructions: string;
  tools: AgentToolId[];
  reportIds: string[];
  maxSteps: number;
  scheduleType: ScheduleType;
  schedulePreset: string;
  cronExpression: string;
  recipients: string;
  recipientGroupIds: string[];
  notifyOn: Agent["notifyOn"];
}

const EMPTY: FormState = {
  modelConnectionId: "",
  name: "",
  description: "",
  instructions: "",
  tools: ["run_report", "graph_get"],
  reportIds: [],
  maxSteps: 12,
  scheduleType: "manual",
  schedulePreset: "weekly",
  cronExpression: "0 8 * * 1",
  recipients: "",
  recipientGroupIds: [],
  notifyOn: "findings_only",
};

function chip(selected: boolean) {
  return cn(
    "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
    selected ? "border-primary bg-primary/15 text-fg" : "border-border/60 bg-surface text-fg-muted hover:border-border hover:text-fg",
  );
}

/** Create or edit an investigation. */
export function AgentForm({ agentId }: { agentId?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [meta, setMeta] = useState<AgentsIndex | null>(null);
  const [groups, setGroups] = useState<{ id: string; name: string; memberCount: number }[]>([]);
  const [v, setV] = useState<FormState>(EMPTY);
  const [loaded, setLoaded] = useState(!agentId);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    void agentApi<AgentsIndex>("/api/agents").then(setMeta).catch(() => undefined);
    void agentApi<{ id: string; name: string; memberCount: number }[]>("/api/recipient-groups").then(setGroups).catch(() => undefined);
    if (agentId) {
      void agentApi<{ agent: Agent }>(`/api/agents/${agentId}`).then(({ agent: a }) => {
        setV({
          modelConnectionId: a.modelConnectionId ?? "",
          name: a.name,
          description: a.description,
          instructions: a.instructions,
          tools: a.tools as AgentToolId[],
          reportIds: a.reportIds,
          maxSteps: a.maxSteps,
          scheduleType: a.scheduleType,
          schedulePreset: a.schedulePreset ?? "weekly",
          cronExpression: a.cronExpression ?? "0 8 * * 1",
          recipients: a.recipients.join(", "),
          recipientGroupIds: a.recipientGroupIds,
          notifyOn: a.notifyOn,
        });
        setLoaded(true);
      });
    }
  }, [agentId]);

  const set = <K extends keyof FormState>(k: K, val: FormState[K]) => setV((s) => ({ ...s, [k]: val }));
  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  async function save() {
    setSaving(true);
    setErrors({});
    const body = {
      modelConnectionId: v.modelConnectionId || null,
      name: v.name,
      description: v.description,
      instructions: v.instructions,
      tools: v.tools,
      reportIds: v.tools.includes("run_report") ? v.reportIds : [],
      maxSteps: v.maxSteps,
      scheduleType: v.scheduleType,
      schedulePreset: v.scheduleType === "preset" ? v.schedulePreset : null,
      cronExpression: v.scheduleType === "cron" ? v.cronExpression : null,
      recipients: v.recipients.split(",").map((s) => s.trim()).filter(Boolean),
      recipientGroupIds: v.recipientGroupIds,
      notifyOn: v.notifyOn,
    };
    try {
      const res = await fetch(agentId ? `/api/agents/${agentId}` : "/api/agents", {
        method: agentId ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const b = await res.json();
      if (!b.success) {
        setErrors(b.error?.fields ?? {});
        toast.push(b.error?.message ?? "Save failed", "danger");
        return;
      }
      toast.push(agentId ? "Investigation saved" : "Investigation created", "success");
      router.push(`/agents/${b.data.id}`);
    } finally {
      setSaving(false);
    }
  }

  if (!loaded || !meta) return <Skeleton className="h-96" />;
  const err = (k: string) => errors[k] && <p className="mt-1 text-[11px] text-danger">{errors[k]}</p>;

  return (
    <div className="mx-auto max-w-3xl space-y-5" data-testid="agent-form">
      <Card>
        <CardHeader>
          <CardTitle>What to investigate</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="agent-name">Name</Label>
            <Input id="agent-name" value={v.name} onChange={(e) => set("name", e.target.value)} placeholder="Weekly admin access review" data-testid="agent-name" />
            {err("name")}
          </div>
          <div>
            <Label htmlFor="agent-description">Short description <span className="text-fg-muted/50">(optional)</span></Label>
            <Input id="agent-description" value={v.description} onChange={(e) => set("description", e.target.value)} />
          </div>
          <div>
            <Label htmlFor="agent-instructions">Instructions</Label>
            <Textarea
              id="agent-instructions"
              value={v.instructions}
              onChange={(e) => set("instructions", e.target.value)}
              className="min-h-[180px] font-sans text-sm"
              placeholder={"Find admins without MFA and admins who have not signed in for 60 days.\nRank: no MFA = critical, stale = medium."}
              data-testid="agent-instructions"
            />
            <p className="mt-1 text-[11px] text-fg-muted/60">
              Write it like a task for a colleague: what to check, which data to use, and how serious each kind of issue is.
            </p>
            {err("instructions")}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Tools</CardTitle>
          <span className="text-[11px] text-fg-muted">Everything is read-only</span>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="agent-model-connection">Model connection</Label>
            <Select id="agent-model-connection" value={v.modelConnectionId} onChange={(e) => set("modelConnectionId", e.target.value)}>
              <option value="">Use default{meta.modelConnections.find((c) => c.id === meta.defaultConnectionId)?.name ? ` · ${meta.modelConnections.find((c) => c.id === meta.defaultConnectionId)!.name}` : ""}</option>
              {v.modelConnectionId && !meta.modelConnections.some((c) => c.id === v.modelConnectionId) && <option value={v.modelConnectionId}>Missing connection</option>}
              {meta.modelConnections.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.model}{c.status !== "verified" ? " (not verified)" : ""}</option>)}
            </Select>
            <p className="mt-1 text-xs text-fg-muted">Tenant data for this investigation goes to {(() => {
              const connection = meta.modelConnections.find((c) => c.id === (v.modelConnectionId || meta.defaultConnectionId));
              return connection?.baseUrl ?? connection?.provider ?? "the selected model endpoint";
            })()}. There is no fallback to a different connection.</p>
            {err("modelConnectionId")}
          </div>
          <div className="space-y-2">
            {(Object.keys(meta.tools) as AgentToolId[]).map((t) => (
              <label key={t} className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={v.tools.includes(t)}
                  onChange={() => set("tools", toggle(v.tools, t))}
                  className="mt-0.5 h-4 w-4 accent-accent"
                  data-testid={`agent-tool-${t}`}
                />
                <span>
                  <span className="text-sm text-fg">{meta.tools[t].label}</span>
                  <span className="mt-0.5 block text-[11px] text-fg-muted/70">{meta.tools[t].description}</span>
                </span>
              </label>
            ))}
            {err("tools")}
          </div>
          {v.tools.includes("run_report") && (
            <div>
              <Label className="mb-1">Reports it may run</Label>
              <p className="mb-2 text-[11px] text-fg-muted/60">None selected means any report.</p>
              <div className="flex flex-wrap gap-1.5" data-testid="agent-reports">
                {meta.reports.map((r) => (
                  <button key={r.id} type="button" className={chip(v.reportIds.includes(r.id))} onClick={() => set("reportIds", toggle(v.reportIds, r.id))}>
                    {r.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="max-w-[200px]">
            <Label htmlFor="agent-steps">Max steps per run</Label>
            <Input
              id="agent-steps"
              type="number"
              min={2}
              max={30}
              value={v.maxSteps}
              onChange={(e) => set("maxSteps", Number(e.target.value) || 12)}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Schedule and email</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2.5 rounded-lg border border-border/50 bg-surface-2/30 p-3.5">
            <div className="flex items-center justify-between">
              <Label className="mb-0">Schedule</Label>
              <Segmented<ScheduleType>
                value={v.scheduleType}
                onChange={(t) => set("scheduleType", t)}
                testIdPrefix="agent-"
                options={[
                  { value: "manual", label: "On demand" },
                  { value: "preset", label: "Preset" },
                  { value: "cron", label: "Custom cron" },
                ]}
              />
            </div>
            {v.scheduleType === "preset" && (
              <Select value={v.schedulePreset} onChange={(e) => set("schedulePreset", e.target.value)} data-testid="agent-preset">
                {PRESET_KEYS.map((p) => (
                  <option key={p} value={p}>
                    {p.replace(/_/g, " ")}
                  </option>
                ))}
              </Select>
            )}
            {v.scheduleType === "cron" && (
              <Input value={v.cronExpression} onChange={(e) => set("cronExpression", e.target.value)} className="font-mono text-xs" placeholder="0 8 * * 1-5" />
            )}
            <p className="text-xs font-medium text-fg">
              {v.scheduleType === "manual" ? "Runs only when someone clicks Run now." : describeSchedule(v.scheduleType, v.schedulePreset, v.cronExpression)}
            </p>
            {err("schedulePreset")}
            {err("cronExpression")}
          </div>

          <div>
            <Label htmlFor="agent-notify">Email the findings</Label>
            <Select id="agent-notify" value={v.notifyOn} onChange={(e) => set("notifyOn", e.target.value as FormState["notifyOn"])}>
              <option value="findings_only">Only when something is found (or the run fails)</option>
              <option value="always">After every run</option>
              <option value="never">Never</option>
            </Select>
          </div>
          {v.notifyOn !== "never" && (
            <>
              <div>
                <Label htmlFor="agent-recipients">Recipients <span className="text-fg-muted/50">(comma-separated)</span></Label>
                <Input id="agent-recipients" value={v.recipients} onChange={(e) => set("recipients", e.target.value)} placeholder="secops@contoso.com" />
                <p className="mt-1 text-[11px] text-fg-muted/60">Empty uses the global default recipients from Settings.</p>
                {err("recipients")}
              </div>
              {groups.length > 0 && (
                <div>
                  <Label className="mb-1.5">Recipient groups</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {groups.map((g) => (
                      <button key={g.id} type="button" className={chip(v.recipientGroupIds.includes(g.id))} onClick={() => set("recipientGroupIds", toggle(v.recipientGroupIds, g.id))}>
                        {g.name} ({g.memberCount})
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <div className="flex items-center gap-2">
        <Button onClick={() => void save()} disabled={saving} data-testid="agent-save">
          {saving ? "Saving…" : agentId ? "Save changes" : "Create investigation"}
        </Button>
        <Button variant="ghost" onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
