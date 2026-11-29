"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { IconMicrosoft365 } from "@/components/icons";
import { Button, Card, LinkButton, Skeleton } from "@/components/ui/primitives";
import { integrationStatus, M365_INTEGRATIONS, type IntegrationHealth } from "@/lib/integration-settings";
import { IntegrationStatusBadge } from "./integration-layout";

interface VaultStatus {
  configured: boolean;
  apps?: Record<string, { configured: boolean }>;
}

interface RegistryRow {
  provider: string;
  status: IntegrationHealth;
}

async function load<T>(path: string): Promise<T> {
  const res = await fetch(path);
  const body = await res.json();
  if (!res.ok || !body.success) throw new Error("Could not load integration status.");
  return body.data as T;
}

const LEGACY_FRAGMENTS: Record<string, string> = {
  "#integrations-section-reporting": M365_INTEGRATIONS[0].href,
  "#integrations-section-automation": M365_INTEGRATIONS[1].href,
  "#integrations-section-agents": M365_INTEGRATIONS[2].href,
};

export function IntegrationOverview() {
  const router = useRouter();
  const [data, setData] = useState<{ vault: VaultStatus; rows: RegistryRow[] } | null>(null);
  const [error, setError] = useState(false);
  const refresh = useCallback(async () => {
    setError(false);
    try {
      const [vault, rows] = await Promise.all([load<VaultStatus>("/api/vault"), load<RegistryRow[]>("/api/integrations")]);
      setData({ vault, rows });
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    const href = LEGACY_FRAGMENTS[window.location.hash];
    if (href) {
      router.replace(href);
      return;
    }
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh, router]);

  return (
    <div className="space-y-3" data-testid="integrations-panel">
      <h2 className="text-lg font-semibold text-fg">Integrations</h2>
      {error && <div className="flex flex-wrap items-center gap-3" role="alert">
        <p className="text-sm text-danger">Could not load integration status.</p>
        <Button variant="outline" size="sm" onClick={() => void refresh()}>Retry</Button>
      </div>}
      {M365_INTEGRATIONS.map((integration) => {
        const configured = integration.id === "reporting" ? Boolean(data?.vault.configured)
          : Boolean(data?.vault.apps?.[integration.provider]?.configured);
        const health = data?.rows.find((row) => row.provider === integration.provider)?.status ?? "disconnected";
        const { action } = integrationStatus(configured, health);
        return (
          <Card key={integration.id} className="flex flex-wrap items-center justify-between gap-3 p-4" data-testid={`${integration.id}-integration-overview`}>
            <h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-fg">
              <IconMicrosoft365 className="h-5 w-5 shrink-0" />{integration.title}
            </h3>
            {data && !error ? <div className="flex flex-wrap items-center gap-2">
              <IntegrationStatusBadge configured={configured} health={health} />
              <LinkButton href={integration.href} variant={configured ? "outline" : "primary"} size="sm"
                aria-label={`${action} ${integration.title}`}>{action}</LinkButton>
            </div> : !error && <Skeleton className="h-7 w-28" />}
          </Card>
        );
      })}
    </div>
  );
}
