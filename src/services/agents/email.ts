import type { Agent, AgentFinding, AgentProposal, AgentRun } from "@/db/schema";
import { escapeHtml } from "@/services/automations/helpers";

/**
 * Investigation email: same look as the Argus automation email (white card,
 * slate text), with findings sorted by severity.
 */

const SEVERITY_ORDER: AgentFinding["severity"][] = ["critical", "high", "medium", "low", "info"];

const SEVERITY_COLOR: Record<AgentFinding["severity"], { fg: string; bg: string }> = {
  critical: { fg: "#991b1b", bg: "#fee2e2" },
  high: { fg: "#b91c1c", bg: "#fef2f2" },
  medium: { fg: "#b45309", bg: "#fffbeb" },
  low: { fg: "#1d4ed8", bg: "#eff6ff" },
  info: { fg: "#475569", bg: "#f1f5f9" },
};

export function sortFindings(findings: AgentFinding[]): AgentFinding[] {
  return [...findings].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
}

export function severityCounts(findings: AgentFinding[]): Record<AgentFinding["severity"], number> {
  const c = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) c[f.severity]++;
  return c;
}

function list(items: string[], label: string): string {
  if (items.length === 0) return "";
  return `<p style="margin:8px 0 2px;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#64748b">${label}</p>
<ul style="margin:0;padding-left:18px;font-size:12px;color:#334155;line-height:1.5">${items
    .slice(0, 15)
    .map((i) => `<li>${escapeHtml(i)}</li>`)
    .join("")}${items.length > 15 ? `<li>…and ${items.length - 15} more</li>` : ""}</ul>`;
}

export function renderAgentRunEmail(opts: {
  organizationName: string;
  agent: Pick<Agent, "name">;
  run: Pick<AgentRun, "id" | "status" | "summary" | "findings" | "startedAt" | "model" | "errorMessage">;
  proposals: Pick<AgentProposal, "automationType" | "reason">[];
  runUrl?: string;
}): { subject: string; html: string } {
  const { organizationName, agent, run, proposals } = opts;
  const findings = sortFindings(run.findings);
  const counts = severityCounts(findings);
  const top = findings[0]?.severity;
  const subject =
    run.status !== "success"
      ? `[Argus] Investigation failed: ${agent.name}`
      : findings.length === 0
        ? `[Argus] ${agent.name}: nothing needs attention`
        : `[Argus] ${agent.name}: ${findings.length} finding${findings.length === 1 ? "" : "s"}${top === "critical" || top === "high" ? ` (${top})` : ""}`;

  const chips = SEVERITY_ORDER.filter((s) => counts[s] > 0)
    .map(
      (s) =>
        `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 8px;border-radius:4px;font-size:11px;font-weight:600;text-transform:uppercase;color:${SEVERITY_COLOR[s].fg};background:${SEVERITY_COLOR[s].bg}">${counts[s]} ${s}</span>`,
    )
    .join("");

  const findingBlocks = findings
    .map(
      (f) => `<tr><td style="padding:14px 0;border-top:1px solid #e2e8f0">
  <span style="display:inline-block;padding:2px 7px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:${SEVERITY_COLOR[f.severity].fg};background:${SEVERITY_COLOR[f.severity].bg}">${f.severity}</span>
  <p style="margin:6px 0 4px;font-size:14px;font-weight:600;color:#0f172a">${escapeHtml(f.title)}</p>
  <p style="margin:0;font-size:13px;line-height:1.55;color:#334155">${escapeHtml(f.detail)}</p>
  ${list(f.evidence, "Evidence")}
  ${list(f.affected, "Affected")}
  ${f.recommendation ? `<p style="margin:8px 0 0;font-size:12px;color:#0f172a"><strong>Recommendation:</strong> ${escapeHtml(f.recommendation)}</p>` : ""}
</td></tr>`,
    )
    .join("");

  const proposalBlock =
    proposals.length === 0
      ? ""
      : `<div style="margin-top:16px;padding:12px 14px;border:1px solid #fde68a;background:#fffbeb;border-radius:6px;font-size:12px;color:#78350f">
  <strong>${proposals.length} suggested automation${proposals.length === 1 ? "" : "s"} waiting for an admin.</strong> Nothing changes until an admin approves it in Argus.
  <ul style="margin:6px 0 0;padding-left:18px">${proposals.map((p) => `<li><code>${escapeHtml(p.automationType)}</code>: ${escapeHtml(p.reason)}</li>`).join("")}</ul>
</div>`;

  const body =
    run.status !== "success"
      ? `<p style="font-size:13px;color:#b91c1c;margin:0">${escapeHtml(run.errorMessage ?? "The investigation failed.")}</p>`
      : `<p style="font-size:13px;line-height:1.55;color:#334155;margin:0 0 12px">${escapeHtml(run.summary ?? "")}</p>
${chips ? `<div style="margin:0 0 4px">${chips}</div>` : `<p style="font-size:13px;color:#15803d;margin:0">Nothing needs attention.</p>`}
<table role="presentation" cellpadding="0" cellspacing="0" width="100%">${findingBlocks}</table>
${proposalBlock}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:16px;background:#f8fafc;color:#0f172a">
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:720px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
  <tr>
    <td style="padding:24px">
      <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.12em;color:#64748b">${escapeHtml(organizationName)} · Argus AI investigation</div>
      <h1 style="font-size:18px;line-height:1.3;margin:4px 0 4px;color:#0f172a">${escapeHtml(agent.name)}</h1>
      <p style="color:#475569;font-size:12px;margin:0 0 14px">${escapeHtml(run.startedAt.slice(0, 16).replace("T", " "))} UTC${run.model ? ` · ${escapeHtml(run.model)}` : ""}</p>
      ${body}
      <p style="font-size:11px;color:#64748b;margin:18px 0 0;border-top:1px solid #e2e8f0;padding-top:12px">AI-generated findings can be wrong: review them before acting.${
        opts.runUrl ? ` <a href="${escapeHtml(opts.runUrl)}" style="color:#2563eb">Open in Argus</a>` : ""
      } · Run ${escapeHtml(run.id)}</p>
    </td>
  </tr>
</table>
</body>
</html>`;
  return { subject: subject.replace(/[\r\n]+/g, " ").slice(0, 250), html };
}
