import { AppShell } from "@/components/app-shell";
import { ProposalsClient } from "@/components/agents/proposals-client";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <AppShell title="Suggested changes">
      <ProposalsClient />
    </AppShell>
  );
}
