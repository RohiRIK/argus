import { AppShell } from "@/components/app-shell";
import { AgentsClient } from "@/components/agents/agents-client";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <AppShell title="Investigations">
      <AgentsClient />
    </AppShell>
  );
}
