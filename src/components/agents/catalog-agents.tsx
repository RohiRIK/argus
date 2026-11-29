"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, LinkButton } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { WorkloadIcon } from "@/components/icons";
import { useCurrentUser } from "@/lib/use-current-user";
import type { PluginIconKey } from "@/services/reports/types";
import { agentApi } from "./shared";

export interface CatalogAgentTemplate {
  id: string;
  name: string;
  description: string;
  icon: PluginIconKey;
  category: string;
  schedulePreset: string;
  tools: string[];
}

const CATEGORY_LABEL: Record<string, string> = {
  identity: "Identity",
  security: "Security",
  licensing: "Licensing",
  governance: "Governance",
};

/** Text the catalog search box matches against. */
export function agentTemplateMatches(t: CatalogAgentTemplate, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [t.name, t.description, t.id, t.category, "ai investigation agent"].join(" ").toLowerCase().includes(q);
}

/**
 * Built-in AI investigations in the Catalog. Cards match the report/automation cards;
 * "Add" creates an ordinary investigation the operator can then edit or run.
 */
export function CatalogAgents({
  aiEnabled,
  templates,
  addedByTemplate,
  heading,
  firstRun = false,
}: {
  aiEnabled: boolean;
  templates: CatalogAgentTemplate[];
  /** templateId → investigations already created from it. */
  addedByTemplate: Record<string, { id: string; name: string }[]>;
  heading?: boolean;
  firstRun?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const me = useCurrentUser();
  const [busy, setBusy] = useState<string | null>(null);
  const canAdd = aiEnabled && (me?.role === "admin" || me?.role === "operator");

  async function add(t: CatalogAgentTemplate) {
    setBusy(t.id);
    try {
      const created = await agentApi<{ id: string }>("/api/agents", { method: "POST", body: JSON.stringify({ templateId: t.id, manual: firstRun }) });
      toast.push(firstRun ? `"${t.name}" added. Run it manually when you’re ready.` : `"${t.name}" added. Run it now or wait for its schedule.`, "success");
      router.push(`/agents/${created.id}`);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Could not add", "danger");
      setBusy(null);
    }
  }

  return (
    <section className="space-y-3" data-testid="catalog-agents">
      {heading && (
        <div className="flex items-center justify-between pt-2">
          <h2 className="text-sm font-semibold text-fg">AI investigations</h2>
          <Link href="/agents" className="text-[11px] font-medium text-primary hover:underline">
            Open Investigations →
          </Link>
        </div>
      )}
      {firstRun && aiEnabled && <p className="text-sm text-fg-muted">Choose a template to run on demand. Nothing will be scheduled until you choose a schedule.</p>}
      {!aiEnabled && (
        <p className="rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-fg-muted" data-testid="catalog-agents-off">
          <span className="font-medium text-warning">AI investigations are turned off.</span> An admin turns them on in{" "}
          <Link href="/settings/integrations/ai-agents#ai-investigations" className="font-medium text-primary hover:underline">
            Settings → Integrations → AI Agents
          </Link>{" "}
          before any of these can be added.
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3" data-testid="catalog-agents-grid">
        {templates.map((t) => {
          const added = addedByTemplate[t.id] ?? [];
          return (
            <div
              key={t.id}
              data-testid={`catalog-agent-${t.id}`}
              className="group flex h-full flex-col gap-2.5 rounded-xl border border-border/60 bg-surface p-4 transition-colors duration-150 hover:border-primary/45"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-surface-2/70 transition-colors group-hover:border-primary/35">
                    <WorkloadIcon icon={t.icon} className="h-[18px] w-[18px]" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold leading-snug text-fg">{t.name}</h3>
                    <p className="truncate text-[11px] text-fg-muted">
                      AI investigation · {CATEGORY_LABEL[t.category] ?? t.category} · {firstRun ? "Run on demand" : `runs ${t.schedulePreset}`}
                    </p>
                  </div>
                </div>
                {added.length > 0 && (
                  <span className="shrink-0 rounded-md border border-success/25 bg-success/10 px-1.5 py-0.5 text-[10px] font-medium text-success">
                    Added
                  </span>
                )}
              </div>
              <p className="line-clamp-2 flex-1 text-xs leading-relaxed text-fg-muted">{t.description}</p>
              <div className="flex items-center justify-between gap-2 text-[11px] text-fg-muted">
                <span className="min-w-0 truncate">
                  {t.tools.includes("propose_automation") ? "Read-only · can suggest fixes" : "Read-only · findings by email"}
                </span>
                {added.length > 0 ? (
                  <LinkButton href={`/agents/${added[0].id}`} size="sm" variant="secondary">
                    Open
                  </LinkButton>
                ) : (
                  <Button
                    size="sm"
                    disabled={!canAdd || busy !== null}
                    onClick={() => void add(t)}
                    data-testid={`catalog-agent-add-${t.id}`}
                    title={!aiEnabled ? "Turn on AI in Settings → AI first" : undefined}
                  >
                    {busy === t.id ? "Adding…" : firstRun ? "Add for manual run" : "Add"}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
