import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { IconMicrosoft365 } from "@/components/icons";
import { integrationStatus, INTEGRATIONS_SETTINGS, type IntegrationHealth, type M365_INTEGRATIONS } from "@/lib/integration-settings";

const TONES = {
  neutral: "",
  success: "border-success/20 bg-success/10 text-success",
  danger: "border-danger/20 bg-danger/10 text-danger",
  warning: "border-warning/20 bg-warning/10 text-warning",
};

export function IntegrationStatusBadge({ configured, health, testId }: { configured: boolean; health: IntegrationHealth; testId?: string }) {
  const { label, tone } = integrationStatus(configured, health);
  return <Badge className={TONES[tone]} data-testid={testId}>{label}</Badge>;
}

export function IntegrationDetail({ integration, children }: { integration: (typeof M365_INTEGRATIONS)[number]; children: ReactNode }) {
  return (
    <div className="space-y-4" data-testid={`${integration.id}-integration-detail`}>
      <div className="space-y-2">
        <Link href={INTEGRATIONS_SETTINGS} className="text-xs font-medium text-primary hover:underline">← All integrations</Link>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-fg">
          <IconMicrosoft365 className="h-5 w-5 shrink-0" />
          {integration.title}
        </h2>
      </div>
      {children}
    </div>
  );
}

export function ConnectionPanel({
  configured, health, ready, reason, testId, actions, children,
}: {
  configured: boolean;
  health: IntegrationHealth;
  ready: boolean;
  reason?: string | null;
  testId: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Connection</CardTitle>
        {ready && <IntegrationStatusBadge configured={configured} health={health} testId={testId} />}
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="break-words text-xs text-fg-muted">
          {!ready ? "Loading connection…" : !configured ? "Set up this integration to connect it to Microsoft 365."
            : health === "error" ? reason || "The last connection check failed. Test the connection for details."
            : health === "disconnected" ? "Credentials are saved. Test the connection to verify them."
            : "The last connection check passed."}
        </p>
        {ready && actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        {children}
      </CardContent>
    </Card>
  );
}
