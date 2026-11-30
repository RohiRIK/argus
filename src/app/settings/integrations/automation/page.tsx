import { DedicatedIntegration } from "../_components/dedicated-integration";
import { dedicatedConsentMessage, M365_INTEGRATIONS } from "@/lib/integration-settings";
import { IntegrationDetail } from "../_components/integration-layout";

export default async function AutomationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const consent = dedicatedConsentMessage(await searchParams);
  return (
    <IntegrationDetail integration={M365_INTEGRATIONS[1]}>
      <DedicatedIntegration variant="automation" consent={consent} />
    </IntegrationDetail>
  );
}
