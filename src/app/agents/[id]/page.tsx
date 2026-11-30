import { AppShell } from "@/components/app-shell";
import { AgentDetail } from "@/components/agents/agent-detail";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <AppShell title="Investigation">
      <AgentDetail id={id} />
    </AppShell>
  );
}
