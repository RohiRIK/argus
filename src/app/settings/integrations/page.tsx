import { redirect } from "next/navigation";
import { dedicatedConsentPath, REPORTING_SETTINGS } from "@/lib/integration-settings";
import { IntegrationOverview } from "./_components/overview";

type Search = Record<string, string | string[] | undefined>;

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const query = await searchParams;
  // Legacy Entra consent redirect URI must stay registered; route its result to Reporting.
  if (query.authorized || query.admin_consent || query.error) {
    const params = new URLSearchParams();
    for (const key of ["authorized", "partial", "reason", "admin_consent", "tenant", "error", "error_description"]) {
      const value = query[key];
      if (typeof value === "string") params.set(key, value);
    }
    const target = query.authorized ? REPORTING_SETTINGS : dedicatedConsentPath(query.state) ?? REPORTING_SETTINGS;
    redirect(`${target}?${params}`);
  }
  return <IntegrationOverview />;
}
