import { AppShell } from "@/components/app-shell";
import { AgentForm } from "@/components/agents/agent-form";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <AppShell title="Edit investigation">
      <AgentForm agentId={id} />
    </AppShell>
  );
}
