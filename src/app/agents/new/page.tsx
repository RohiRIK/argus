import { AppShell } from "@/components/app-shell";
import { AgentForm } from "@/components/agents/agent-form";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <AppShell title="New investigation">
      <AgentForm />
    </AppShell>
  );
}
