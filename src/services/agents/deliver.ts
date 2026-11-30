import { agentProposalsDao, agentRunsDao } from "@/db/dao/agents";
import { auditDao } from "@/db/dao/audit";
import { integrationsDao } from "@/db/dao/integrations";
import { maintenanceWindowsDao } from "@/db/dao/maintenance-windows";
import { settingsDao } from "@/db/dao/settings";
import type { Agent, AgentRun } from "@/db/schema";
import { resolveOrganizationName } from "@/lib/org-name";
import { liveEmailTransport, type EmailTransport } from "@/services/dispatch/email";
import { effectiveSender } from "@/services/graph/capabilities";
import { resolveJobRecipients } from "@/services/graph/groups";
import { deliveryPreflight } from "@/services/job-readiness";
import { isMuted } from "@/services/report-engine/maintenance";
import { renderAgentRunEmail } from "./email";

export interface DeliverDeps {
  email?: EmailTransport;
  resolveRecipients?: typeof resolveJobRecipients;
  canSendEmail?: boolean;
  now?: () => Date;
}

/** Whether this run should be emailed under the agent's notifyOn rule. */
export function shouldEmail(agent: Pick<Agent, "notifyOn">, run: Pick<AgentRun, "status" | "findings">): boolean {
  if (agent.notifyOn === "never") return false;
  if (agent.notifyOn === "always") return true;
  return run.status !== "success" || run.findings.length > 0;
}

/**
 * Email an investigation's findings with the same sender, recipients and
 * maintenance-window rules as report jobs. Returns whether it was sent.
 */
export async function deliverAgentRun(agent: Agent, run: AgentRun, deps: DeliverDeps = {}): Promise<boolean> {
  if (!shouldEmail(agent, run)) return false;
  const s = settingsDao.get();
  const skip = (reason: string) => {
    auditDao.record({ action: "agent.email_skipped", provider: "ai", outcome: "partial", detail: { agentId: agent.id, runId: run.id, reason } });
    return false;
  };
  if (isMuted(maintenanceWindowsDao.listEnabled(), (deps.now ?? (() => new Date()))(), s.timezone || "UTC").muted) {
    return skip("maintenance window");
  }
  const preflight = deliveryPreflight(s);
  if (!(deps.canSendEmail ?? preflight.canDeliver)) return skip(preflight.reason ?? "delivery is not ready");
  const sender = effectiveSender(s).address;
  if (!sender) return skip("no sender mailbox");

  const resolved = await (deps.resolveRecipients ?? resolveJobRecipients)({
    directRecipients: agent.recipients,
    groupIds: agent.recipientGroupIds,
    globalRecipients: s.globalRecipients,
    globalGroupIds: s.globalRecipientGroupIds,
    syncLive: false,
  });
  if (resolved.emails.length === 0) return skip("no recipients");

  const m365 = (integrationsDao.findByProvider("microsoft365")?.config ?? {}) as { tenantDisplayName?: unknown; primaryDomain?: unknown };
  const rendered = renderAgentRunEmail({
    organizationName: resolveOrganizationName({
      settingsOrgName: s.organizationDisplayName,
      tenantDisplayName: m365.tenantDisplayName,
      primaryDomain: m365.primaryDomain,
    }),
    agent,
    run,
    proposals: agentProposalsDao.forRun(run.id),
  });
  try {
    await (deps.email ?? liveEmailTransport).send({
      from: sender,
      replyTo: s.replyTo ?? undefined,
      to: resolved.emails,
      subject: rendered.subject,
      html: rendered.html,
    });
  } catch (err) {
    auditDao.record({
      action: "agent.email_failed",
      provider: "ai",
      outcome: "error",
      detail: { agentId: agent.id, runId: run.id, error: err instanceof Error ? err.message : String(err) },
    });
    return false;
  }
  agentRunsDao.markEmailed(run.id);
  return true;
}
