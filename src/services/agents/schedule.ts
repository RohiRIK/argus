import { auditDao } from "@/db/dao/audit";
import { aiConfigService } from "@/services/ai/config";
import { deliverAgentRun } from "./deliver";
import { isAgentRunning, runAgent } from "./runner";

/** Cron entry point for one investigation. Skips (with an audit note) while AI is off or a run is in progress. */
export async function runScheduledAgent(agentId: string): Promise<void> {
  const skip = (reason: string) =>
    auditDao.record({ action: "agent.run_skipped", provider: "ai", outcome: "partial", detail: { agentId, reason } });
  if (!aiConfigService.get().enabled) return void skip("AI investigations are turned off");
  if (isAgentRunning(agentId)) return void skip("previous run still in progress");
  await runAgent(agentId, { trigger: "schedule", actor: null }, { onFinished: deliverAgentRun });
}
