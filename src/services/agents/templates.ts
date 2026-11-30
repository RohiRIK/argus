import type { PluginIconKey } from "@/services/reports/types";
import type { AgentToolId } from "./tools";

/**
 * Built-in investigations shown in the Catalog once AI is on. Adding one creates
 * an ordinary agent the operator can edit.
 */
export interface AgentTemplate {
  id: string;
  name: string;
  description: string;
  icon: PluginIconKey;
  category: "identity" | "security" | "licensing" | "governance";
  tools: AgentToolId[];
  reportIds: string[];
  schedulePreset: "daily" | "weekly" | "monthly";
  maxSteps: number;
  instructions: string;
}

export const AGENT_TEMPLATES: readonly AgentTemplate[] = [
  {
    id: "sign-in-risk-triage",
    name: "Sign-in risk triage",
    description: "Looks at risky users, risk detections and unusual sign-ins, and ranks what needs a human first.",
    icon: "entra",
    category: "security",
    tools: ["run_report", "graph_get"],
    reportIds: ["risky-users", "risk-detections", "sign-in-anomalies", "conditional-access-failures"],
    schedulePreset: "daily",
    maxSteps: 12,
    instructions: `Triage identity risk from the last 24 hours.
1. Run the risky users, risk detections and sign-in anomalies reports.
2. For each risky user, check whether the risk is still active and whether the account is an admin (graph_get /directoryRoles?$expand=members if needed).
3. Group related signals for the same user into one finding.
Rank findings: active high risk on an admin = critical; active high risk = high; medium risk or repeated failed sign-ins = medium. Skip remediated or dismissed risk.`,
  },
  {
    id: "privileged-access-review",
    name: "Privileged access review",
    description: "Finds admins without MFA, stale admin accounts and too many Global Administrators.",
    icon: "credentials",
    category: "identity",
    tools: ["run_report", "graph_get", "propose_automation"],
    reportIds: ["mfa-registration"],
    schedulePreset: "weekly",
    maxSteps: 14,
    instructions: `Review who holds privileged directory roles.
1. List directory roles with members: graph_get /directoryRoles?$expand=members($select=id,displayName,userPrincipalName).
2. Run the MFA registration report and match admins without MFA.
3. For admins, check last sign-in: graph_get /users/{id}?$select=displayName,signInActivity,accountEnabled (beta if needed).
Findings: admin without MFA = critical; more than 4 Global Administrators = high; admin with no sign-in for 60+ days or disabled but still assigned = medium.
If an automation in list_automations clearly fixes an issue, propose it with the evidence.`,
  },
  {
    id: "license-waste-hunter",
    name: "License waste hunter",
    description: "Finds licenses assigned to disabled, dormant or departed users and estimates what can be reclaimed.",
    icon: "licenses",
    category: "licensing",
    tools: ["run_report", "graph_get", "propose_automation"],
    reportIds: ["dormant-licensed-users", "license-utilization"],
    schedulePreset: "monthly",
    maxSteps: 10,
    instructions: `Find Microsoft 365 licenses that can be reclaimed.
1. Run the license reclamation and license utilization reports.
2. Group reclaimable licenses by SKU and count them.
Findings: one finding per SKU with reclaimable seats (medium when 10+ seats, low otherwise), listing the affected users. Add an info finding with overall utilization.
If a license-removal automation exists in list_automations, propose it for the clearest cases only.`,
  },
  {
    id: "app-credential-hygiene",
    name: "App credential hygiene",
    description: "Checks app secrets and certificates about to expire and risky service principals.",
    icon: "credentials",
    category: "security",
    tools: ["run_report", "graph_get"],
    reportIds: ["app-secrets-expiry", "risky-service-principals", "sp-risk-detections"],
    schedulePreset: "weekly",
    maxSteps: 10,
    instructions: `Review application credentials and risky workload identities.
1. Run the app secrets / certificates expiry report.
2. Run the risky service principals and service principal risk detections reports.
Findings: credential already expired on an app with recent sign-ins = high; expiring within 14 days = medium; within 30 days = low; any risky service principal = high. Name the app and the owner when known.`,
  },
  {
    id: "guest-access-cleanup",
    name: "Guest access cleanup",
    description: "Finds inactive guests and guests with access they no longer need.",
    icon: "groups",
    category: "governance",
    tools: ["run_report", "graph_get", "propose_automation"],
    reportIds: ["inactive-guest-users"],
    schedulePreset: "monthly",
    maxSteps: 10,
    instructions: `Review guest (B2B) accounts.
1. Run the inactive guest users report.
2. For the oldest inactive guests, check group memberships: graph_get /users/{id}/memberOf?$select=displayName.
Findings: inactive guests in privileged or sensitive groups = high; guests never signed in after 90+ days = medium; other inactive guests = low (one grouped finding).
Propose a guest-cleanup automation from list_automations only if one exists.`,
  },
  {
    id: "weekly-security-digest",
    name: "Weekly security digest",
    description: "A short weekly summary of security alerts, Secure Score, device compliance and notable changes.",
    icon: "defender",
    category: "security",
    tools: ["run_report", "graph_get"],
    reportIds: ["security-alerts-digest", "secure-score", "device-compliance", "audit-log-summary"],
    schedulePreset: "weekly",
    maxSteps: 10,
    instructions: `Write a weekly security digest for the IT team.
1. Run the security alerts digest, Secure Score, device compliance and audit log summary reports.
2. Keep only what changed or needs action this week.
Findings: open high-severity alerts = high; Secure Score drop of 5+ points = medium; noncompliant devices above 10% = medium; notable admin changes in the audit log = info. The summary should read like a short briefing.`,
  },
];

export function getAgentTemplate(id: string): AgentTemplate | undefined {
  return AGENT_TEMPLATES.find((t) => t.id === id);
}
