import { M365_INTEGRATIONS } from "@/lib/integration-settings";
import { IntegrationDetail } from "../_components/integration-layout";
import { ReportingIntegration } from "../_components/reporting-integration";

export default async function ReportingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  return (
    <IntegrationDetail integration={M365_INTEGRATIONS[0]}>
      <ReportingIntegration showConsent={Boolean(query.authorized || query.admin_consent || query.error)} />
    </IntegrationDetail>
  );
}
