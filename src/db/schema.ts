import { sqliteTable, text, integer, real, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

/**
 * Argus schema (PRD §7). Conventions:
 * - PKs are app-generated UUIDv4 strings.
 * - JSON columns are `text({ mode: "json" })` with explicit `$type`.
 * - Timestamps are ISO-8601 UTC strings; created/updated default to now.
 * - `executions` and `logs` are append-only.
 */

const nowIso = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export type Recipients = string[];
export type Tags = string[];
export interface CachedGroupMember {
  id?: string;
  displayName: string;
  email: string;
  source: "entra" | "static";
}
export type ConditionalRules = {
  mode: "always" | "count_gt" | "count_changed" | "anomaly" | "new_items" | "metric_delta";
  threshold?: number;
  // metric_delta: fire when a named metric moves by `delta` units in `direction`
  // versus the prior successful run. metric is a key in summary.variables, or "count".
  // Delta-vs-prior is inherently per-transition (a sustained level produces delta 0),
  // so it does not re-fire on a held breach.
  metric?: string;
  direction?: "drop" | "rise" | "either";
  delta?: number;
};

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  reportType: text("report_type").notNull(),
  params: text("params", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  scheduleType: text("schedule_type", { enum: ["preset", "cron"] }).notNull(),
  schedulePreset: text("schedule_preset"),
  cronExpression: text("cron_expression"),
  templateId: text("template_id").references(() => templates.id),
  recipients: text("recipients", { mode: "json" }).$type<Recipients>().notNull().default([]),
  recipientGroupIds: text("recipient_group_ids", { mode: "json" }).$type<string[]>().notNull().default([]),
  conditionalRules: text("conditional_rules", { mode: "json" })
    .$type<ConditionalRules>()
    .notNull()
    .default({ mode: "always" }),
  tags: text("tags", { mode: "json" }).$type<Tags>().notNull().default([]),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  // "email": results are delivered by email; "none": compute-only (history, conditions,
  // webhooks) — intentionally no recipients needed (plan H4).
  deliveryMode: text("delivery_mode", { enum: ["email", "none"] }).notNull().default("email"),
  // When set and in the future, the scheduler skips this job's fires until it passes (auto-resume).
  snoozedUntil: text("snoozed_until"),
  createdAt: text("created_at").notNull().default(nowIso),
  updatedAt: text("updated_at").notNull().default(nowIso),
});

export const executions = sqliteTable("executions", {
  id: text("id").primaryKey(),
  jobId: text("job_id")
    .notNull()
    .references(() => jobs.id, { onDelete: "cascade" }),
  // "interrupted": the process stopped mid-run (reconciled at boot; never re-sent automatically).
  status: text("status", { enum: ["success", "warning", "failed", "suppressed", "interrupted"] }).notNull(),
  // What started the run (plan H3/H5). Null on rows from before this column existed.
  trigger: text("trigger", { enum: ["scheduled", "manual"] }),
  // Delivery outcome, separate from the run result: "accepted" means Graph accepted
  // the sendMail request, not that anyone received it. "unknown" after an interruption.
  deliveryStatus: text("delivery_status", { enum: ["not_attempted", "accepted", "failed", "unknown"] }),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
  recordsProcessed: integer("records_processed").notNull().default(0),
  graphApiLatencyMs: integer("graph_api_latency_ms").notNull().default(0),
  errorMessage: text("error_message"),
  outputHtml: text("output_html"),
  emailSent: integer("email_sent", { mode: "boolean" }).notNull().default(false),
  emailRecipients: text("email_recipients", { mode: "json" }).$type<Recipients>(),
  suppressionReason: text("suppression_reason"),
  baselineSnapshot: text("baseline_snapshot", { mode: "json" }).$type<Record<string, number>>(),
  // Numeric report variables (summary.variables + count) captured per run so
  // metric_delta rules can diff a named metric against the prior run (spec-alerting).
  metricsSnapshot: text("metrics_snapshot", { mode: "json" }).$type<Record<string, number>>(),
  webhookDelivered: integer("webhook_delivered", { mode: "boolean" }).notNull().default(false),
  webhookError: text("webhook_error"),
  createdAt: text("created_at").notNull().default(nowIso),
}, (t) => ({
  // Hot paths: executionsDao.forJob (by job, newest first) + recent feed (AC-DB2).
  jobStarted: index("idx_executions_job_started").on(t.jobId, t.startedAt),
  started: index("idx_executions_started").on(t.startedAt),
}));

/**
 * Failure-alert incidents (plan H7): one row per failure streak per job. Opened
 * when the streak reaches the alert threshold, closed when the job recovers.
 * Delivery attempts are tracked here; "accepted" = Graph accepted the send.
 */
export const alertIncidents = sqliteTable("alert_incidents", {
  id: text("id").primaryKey(),
  jobId: text("job_id")
    .notNull()
    .references(() => jobs.id, { onDelete: "cascade" }),
  openedAt: text("opened_at").notNull(),
  closedAt: text("closed_at"),
  failureCount: integer("failure_count").notNull().default(0),
  lastExecutionId: text("last_execution_id"),
  notifyStatus: text("notify_status", { enum: ["pending", "accepted", "failed", "suppressed"] })
    .notNull()
    .default("pending"),
  notifyAttempts: integer("notify_attempts").notNull().default(0),
  lastAttemptAt: text("last_attempt_at"),
  nextAttemptAt: text("next_attempt_at"),
  lastError: text("last_error"),
  suppressionReason: text("suppression_reason"),
}, (t) => ({
  jobOpen: index("idx_alert_incidents_job").on(t.jobId, t.closedAt),
}));

export type AlertIncident = typeof alertIncidents.$inferSelect;

export const logs = sqliteTable("logs", {
  id: text("id").primaryKey(),
  executionId: text("execution_id")
    .notNull()
    .references(() => executions.id, { onDelete: "cascade" }),
  level: text("level", { enum: ["info", "warning", "error"] }).notNull(),
  message: text("message").notNull(),
  timestamp: text("timestamp").notNull().default(nowIso),
}, (t) => ({
  // logsDao.forExecution (by execution, time-ordered) + logsDao.query (AC-DB2).
  execution: index("idx_logs_execution").on(t.executionId, t.timestamp),
  timestamp: index("idx_logs_timestamp").on(t.timestamp),
}));

/**
 * Per-execution snapshot of a report's structured result rows, keyed by a stable
 * row identity (spec-history-and-diff). Enables true row-level diff against the
 * prior run (added/removed identities) instead of count arithmetic. Append-only;
 * pruned on the same retention window as baselines. Only written when a report
 * returns `summary.rows`.
 */
export const executionRows = sqliteTable("execution_rows", {
  id: text("id").primaryKey(),
  executionId: text("execution_id")
    .notNull()
    .references(() => executions.id, { onDelete: "cascade" }),
  jobId: text("job_id")
    .notNull()
    .references(() => jobs.id, { onDelete: "cascade" }),
  rowKey: text("row_key").notNull(),
  rowData: text("row_data", { mode: "json" }).$type<Record<string, string | number>>().notNull(),
  createdAt: text("created_at").notNull().default(nowIso),
}, (t) => ({
  // diff: latest prior snapshot's keys for a job, newest first; prune by age.
  jobCreated: index("idx_execution_rows_job_created").on(t.jobId, t.createdAt),
  execution: index("idx_execution_rows_execution").on(t.executionId),
}));

export const baselines = sqliteTable("baselines", {
  id: text("id").primaryKey(),
  jobId: text("job_id")
    .notNull()
    .references(() => jobs.id, { onDelete: "cascade" }),
  metricName: text("metric_name").notNull(),
  metricValue: real("metric_value").notNull(),
  windowDays: integer("window_days").notNull().default(7),
  calculatedAt: text("calculated_at").notNull().default(nowIso),
}, (t) => ({
  // baselinesDao.history (job + metric, newest first) and prune (AC-DB2).
  jobMetricCalc: index("idx_baselines_job_metric_calc").on(t.jobId, t.metricName, t.calculatedAt),
}));

/**
 * Maintenance windows (spec-alerting): planned periods during which report sends
 * are muted. Global scope (v1). `recurring` = weekly by dayOfWeek + minute range;
 * `oneoff` = an absolute ISO start/end range. A muted run still executes and
 * persists as `suppressed` (forensic record) — it is never skipped.
 */
export const maintenanceWindows = sqliteTable("maintenance_windows", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["recurring", "oneoff"] }).notNull(),
  // recurring: 0=Sunday..6=Saturday, and minutes-from-midnight [start,end) in settings.timezone.
  dayOfWeek: integer("day_of_week"),
  startMinute: integer("start_minute"),
  endMinute: integer("end_minute"),
  // oneoff: absolute ISO-8601 UTC instants.
  startsAt: text("starts_at"),
  endsAt: text("ends_at"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull().default(nowIso),
  updatedAt: text("updated_at").notNull().default(nowIso),
});

export const templates = sqliteTable("templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  reportType: text("report_type").notNull().default("generic"),
  subject: text("subject").notNull(),
  htmlBody: text("html_body").notNull(),
  textBody: text("text_body"), // plain-text alternative (multipart email)
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  language: text("language", { enum: ["en", "he"] }).notNull().default("en"),
  // Ownership: true = Argus-managed seeded default (seed may auto-upgrade it while
  // its content still hashes to sourceHash); false = operator-owned (never touched
  // by seed); NULL = not yet classified (backfilled by classifyTemplateOwnership()).
  managed: integer("managed", { mode: "boolean" }),
  // sha256 of the Argus default content (subject/html/text) this row was seeded or
  // last upgraded from. Kept after an operator edit so "update available" is cheap.
  sourceHash: text("source_hash"),
});

export const templateVersions = sqliteTable("template_versions", {
  id: text("id").primaryKey(),
  templateId: text("template_id")
    .notNull()
    .references(() => templates.id, { onDelete: "cascade" }),
  version: integer("version").notNull(), // 1-based, monotonic per template
  subject: text("subject").notNull(),
  htmlBody: text("html_body").notNull(),
  textBody: text("text_body"),
  createdAt: text("created_at").notNull().default(nowIso),
}, (t) => ({
  // templateVersionsDao.list (by template, newest version first).
  template: index("idx_template_versions_template").on(t.templateId, t.version),
}));

export const vault = sqliteTable("vault", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  value: text("value").notNull(), // AES-256-GCM ciphertext (base64)
  iv: text("iv").notNull(), // base64
  tag: text("tag").notNull(), // base64 auth tag
  updatedAt: text("updated_at").notNull().default(nowIso),
});

export const integrations = sqliteTable("integrations", {
  id: text("id").primaryKey(),
  provider: text("provider").notNull().unique(),
  name: text("name").notNull(),
  status: text("status", { enum: ["connected", "disconnected", "error"] })
    .notNull()
    .default("disconnected"),
  config: text("config", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  lastHealthCheck: text("last_health_check"),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull().default(nowIso),
  updatedAt: text("updated_at").notNull().default(nowIso),
});

export const webhooks = sqliteTable("webhooks", {
  id: text("id").primaryKey(),
  integrationId: text("integration_id")
    .notNull()
    .references(() => integrations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  url: text("url").notNull(),
  secret: text("secret"),
  includeFullHtml: integer("include_full_html", { mode: "boolean" }).notNull().default(true),
  payloadTemplate: text("payload_template"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  lastDeliveryStatus: text("last_delivery_status", { enum: ["success", "failed"] }),
  lastDeliveryAt: text("last_delivery_at"),
  createdAt: text("created_at").notNull().default(nowIso),
  updatedAt: text("updated_at").notNull().default(nowIso),
});

export const settings = sqliteTable("settings", {
  id: text("id").primaryKey(), // singleton: "singleton"
  masterKeyHash: text("master_key_hash"),
  globalRecipients: text("global_recipients", { mode: "json" })
    .$type<Recipients>()
    .notNull()
    .default([]),
  globalRecipientGroupIds: text("global_recipient_group_ids", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default([]),
  adminContacts: text("admin_contacts", { mode: "json" })
    .$type<Recipients>()
    .notNull()
    .default([]),
  lastPermissionCheck: text("last_permission_check"),
  permissionStatus: text("permission_status", { enum: ["ok", "missing", "error"] })
    .notNull()
    .default("missing"),
  language: text("language", { enum: ["en", "he"] }).notNull().default("en"),
  timezone: text("timezone").notNull().default("UTC"),
  retentionDays: integer("retention_days").notNull().default(90),
  fromAddress: text("from_address"),
  replyTo: text("reply_to"),
  organizationDisplayName: text("organization_display_name"),
  missingPermissions: text("missing_permissions", { mode: "json" }).$type<string[]>().notNull().default([]),
  // Failure alerts: notify adminContacts after this many consecutive failures (0 = off).
  alertThreshold: integer("alert_threshold").notNull().default(0),
  // When true (default), a report run with 0 items is suppressed instead of emailed.
  suppressEmptyReports: integer("suppress_empty_reports", { mode: "boolean" }).notNull().default(true),
});

/** Operator accounts (username + password). Passwords are argon2id hashes (Bun.password). */
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: text("created_at").notNull().default(nowIso),
  updatedAt: text("updated_at").notNull().default(nowIso),
  lastLoginAt: text("last_login_at"),
  // admin: everything · operator: jobs + automations in Audit only · viewer: read-only.
  role: text("role", { enum: ["admin", "operator", "viewer"] }).notNull().default("admin"),
  // Set when an admin disables the account; disabled users are signed out on their next request.
  disabledAt: text("disabled_at"),
  // "local" signs in with a password; "entra" with Microsoft (must be invited first).
  authSource: text("auth_source", { enum: ["local", "entra"] }).notNull().default("local"),
  entraOid: text("entra_oid").unique(),
  displayName: text("display_name"),
  email: text("email"),
  // When an Entra user was invited; they are "Invited" until their first Microsoft sign-in.
  invitedAt: text("invited_at"),
  // Set when the password is a one-time password from an admin; cleared when the user sets their own.
  mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(false),
  // Sessions issued before this time are signed out (password change/reset, disable, "sign out everywhere").
  sessionsRevokedAt: text("sessions_revoked_at"),
  // Optional second address (often outside the tenant). Reset codes go here first.
  recoveryEmail: text("recovery_email"),
  // Admin opt-in: this password user may reset a forgotten password with an emailed code.
  selfResetEnabled: integer("self_reset_enabled", { mode: "boolean" }).notNull().default(false),
});

export type User = typeof users.$inferSelect;
export type UserRole = User["role"];

/**
 * API tokens for outside callers (`Authorization: Bearer argus_pat_…`). Only a
 * SHA-256 hash of the token is stored; the token itself is shown once, at creation.
 * Each token has its own role, an optional expiry, and can be revoked at any time.
 */
export const apiTokens = sqliteTable("api_tokens", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  // First characters of the token (e.g. "argus_pat_Ab12Cd34"), safe to show for identification.
  prefix: text("prefix").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  role: text("role", { enum: ["admin", "operator", "viewer"] }).notNull().default("viewer"),
  createdBy: text("created_by"),
  createdAt: text("created_at").notNull().default(nowIso),
  // Null = never expires.
  expiresAt: text("expires_at"),
  lastUsedAt: text("last_used_at"),
  revokedAt: text("revoked_at"),
  revokedBy: text("revoked_by"),
}, (t) => ({
  created: index("idx_api_tokens_created").on(t.createdAt),
}));

export type ApiToken = typeof apiTokens.$inferSelect;

export const audit = sqliteTable("audit", {
  id: text("id").primaryKey(),
  action: text("action").notNull(), // e.g. "permission_grant"
  provider: text("provider"), // e.g. "microsoft365"
  outcome: text("outcome", { enum: ["success", "partial", "error"] }).notNull(),
  detail: text("detail", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  createdAt: text("created_at").notNull().default(nowIso),
}, (t) => ({
  // auditDao.list (newest first).
  created: index("idx_audit_created").on(t.createdAt),
}));

/**
 * Managed recipient groups (Entra ID Security Groups or local distribution groups).
 * Jobs can reference groups by ID; at delivery time Argus expands static + Entra
 * transitive members into deduplicated email addresses.
 */
export const recipientGroups = sqliteTable("recipient_groups", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description").notNull().default(""),
  entraGroupId: text("entra_group_id"),
  entraDisplayName: text("entra_display_name"),
  managedByArgus: integer("managed_by_argus", { mode: "boolean" }).notNull().default(false),
  staticMembers: text("static_members", { mode: "json" }).$type<Recipients>().notNull().default([]),
  cachedEntraMembers: text("cached_entra_members", { mode: "json" })
    .$type<CachedGroupMember[]>()
    .notNull()
    .default([]),
  lastSyncedAt: text("last_synced_at"),
  lastSyncError: text("last_sync_error"),
  createdAt: text("created_at").notNull().default(nowIso),
  updatedAt: text("updated_at").notNull().default(nowIso),
});

export interface AutomationRollbackSpec {
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  description: string;
}

/**
 * Automation policies: configured instances of catalog automations (`argus.automation/v1`).
 * Defaults to `mode = "audit"` (Dry-Run / What-If) and enforces `maxActionsPerRun` as a
 * blast-radius circuit breaker before mutating Microsoft Graph.
 */
export const automationPolicies = sqliteTable("automation_policies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  automationType: text("automation_type").notNull(),
  mode: text("mode", { enum: ["audit", "enforce"] }).notNull().default("audit"),
  params: text("params", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  scheduleType: text("schedule_type", { enum: ["manual", "preset", "cron"] }).notNull().default("preset"),
  schedulePreset: text("schedule_preset"),
  cronExpression: text("cron_expression"),
  recipients: text("recipients", { mode: "json" }).$type<Recipients>().notNull().default([]),
  recipientGroupIds: text("recipient_group_ids", { mode: "json" }).$type<string[]>().notNull().default([]),
  notifyOn: text("notify_on", { enum: ["always", "changes_only", "failures_only"] })
    .notNull()
    .default("changes_only"),
  maxActionsPerRun: integer("max_actions_per_run").notNull().default(25),
  tags: text("tags", { mode: "json" }).$type<Tags>().notNull().default([]),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  snoozedUntil: text("snoozed_until"),
  createdAt: text("created_at").notNull().default(nowIso),
  updatedAt: text("updated_at").notNull().default(nowIso),
});

export const automationRuns = sqliteTable("automation_runs", {
  id: text("id").primaryKey(),
  policyId: text("policy_id")
    .notNull()
    .references(() => automationPolicies.id, { onDelete: "cascade" }),
  mode: text("mode", { enum: ["audit", "enforce", "rollback"] }).notNull(),
  trigger: text("trigger", { enum: ["manual", "schedule", "rollback"] }).notNull().default("manual"),
  // "interrupted": Argus stopped mid-run (reconciled at boot, never re-run automatically).
  status: text("status", { enum: ["success", "drift_detected", "warning", "failed", "halted", "interrupted"] }).notNull(),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
  evaluatedCount: integer("evaluated_count").notNull().default(0),
  plannedCount: integer("planned_count").notNull().default(0),
  appliedCount: integer("applied_count").notNull().default(0),
  failedCount: integer("failed_count").notNull().default(0),
  graphApiLatencyMs: integer("graph_api_latency_ms").notNull().default(0),
  errorMessage: text("error_message"),
  summaryText: text("summary_text"),
  outputHtml: text("output_html"),
  emailSent: integer("email_sent", { mode: "boolean" }).notNull().default(false),
  emailRecipients: text("email_recipients", { mode: "json" }).$type<Recipients>(),
  webhookDelivered: integer("webhook_delivered", { mode: "boolean" }).notNull().default(false),
  webhookError: text("webhook_error"),
  createdAt: text("created_at").notNull().default(nowIso),
}, (t) => ({
  policyStarted: index("idx_automation_runs_policy_started").on(t.policyId, t.startedAt),
  started: index("idx_automation_runs_started").on(t.startedAt),
}));

/**
 * Per-target planned/applied change record with mandatory pre/post JSON snapshots
 * and optional rollback payload so operators can inspect exact diffs or undo mutations.
 */
export const automationActions = sqliteTable("automation_actions", {
  id: text("id").primaryKey(),
  runId: text("run_id")
    .notNull()
    .references(() => automationRuns.id, { onDelete: "cascade" }),
  policyId: text("policy_id")
    .notNull()
    .references(() => automationPolicies.id, { onDelete: "cascade" }),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  targetLabel: text("target_label").notNull(),
  actionType: text("action_type").notNull(),
  status: text("status", { enum: ["planned", "unconfirmed", "applied", "skipped", "failed", "rolled_back"] }).notNull(),
  reason: text("reason").notNull(),
  beforeState: text("before_state", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  afterState: text("after_state", { mode: "json" }).$type<Record<string, unknown>>(),
  rollbackPayload: text("rollback_payload", { mode: "json" }).$type<AutomationRollbackSpec | null>(),
  /** A tenant change Argus cannot undo (no rollbackPayload); shown as "Irreversible" in the plan and UI. */
  irreversible: integer("irreversible", { mode: "boolean" }).notNull().default(false),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull().default(nowIso),
}, (t) => ({
  run: index("idx_automation_actions_run").on(t.runId),
  policyCreated: index("idx_automation_actions_policy").on(t.policyId, t.createdAt),
}));

export const automationLogs = sqliteTable("automation_logs", {
  id: text("id").primaryKey(),
  runId: text("run_id")
    .notNull()
    .references(() => automationRuns.id, { onDelete: "cascade" }),
  level: text("level", { enum: ["info", "warning", "error"] }).notNull(),
  message: text("message").notNull(),
  timestamp: text("timestamp").notNull().default(nowIso),
}, (t) => ({
  run: index("idx_automation_logs_run").on(t.runId, t.timestamp),
}));

/** Severity of one AI investigation finding. */
export type AgentFindingSeverity = "info" | "low" | "medium" | "high" | "critical";

export interface AgentFinding {
  severity: AgentFindingSeverity;
  title: string;
  detail: string;
  /** Concrete facts the agent saw (counts, names, timestamps). */
  evidence: string[];
  /** Users, apps, devices or groups the finding is about. */
  affected: string[];
  recommendation: string;
}

/** One tool call an agent made during a run (shown for transparency). */
export interface AgentStep {
  tool: string;
  input: Record<string, unknown>;
  /** Short preview of what the tool returned. */
  output: string;
  ok: boolean;
  ms: number;
}

/**
 * AI investigations (agents): an instruction + allowed tools + optional schedule.
 * Tools are read-only (reports, Graph GETs); a suggested tenant change becomes an
 * `agent_proposals` row an admin approves.
 */
export const agents = sqliteTable("agents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  /** Built-in catalog template this agent was created from, if any. */
  templateId: text("template_id"),
  instructions: text("instructions").notNull(),
  /** Null uses the default AI connection. Never fall back from an explicit override. */
  modelConnectionId: text("model_connection_id"),
  tools: text("tools", { mode: "json" }).$type<string[]>().notNull().default([]),
  /** Report ids the run_report tool may use; empty = any report in the catalog. */
  reportIds: text("report_ids", { mode: "json" }).$type<string[]>().notNull().default([]),
  maxSteps: integer("max_steps").notNull().default(12),
  scheduleType: text("schedule_type", { enum: ["manual", "preset", "cron"] }).notNull().default("manual"),
  schedulePreset: text("schedule_preset"),
  cronExpression: text("cron_expression"),
  recipients: text("recipients", { mode: "json" }).$type<Recipients>().notNull().default([]),
  recipientGroupIds: text("recipient_group_ids", { mode: "json" }).$type<string[]>().notNull().default([]),
  notifyOn: text("notify_on", { enum: ["always", "findings_only", "never"] }).notNull().default("findings_only"),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  createdBy: text("created_by"),
  createdAt: text("created_at").notNull().default(nowIso),
  updatedAt: text("updated_at").notNull().default(nowIso),
});

export const agentRuns = sqliteTable("agent_runs", {
  id: text("id").primaryKey(),
  agentId: text("agent_id")
    .notNull()
    .references(() => agents.id, { onDelete: "cascade" }),
  trigger: text("trigger", { enum: ["manual", "schedule"] }).notNull().default("manual"),
  triggeredBy: text("triggered_by"),
  status: text("status", { enum: ["running", "success", "failed", "interrupted"] }).notNull(),
  provider: text("provider"),
  model: text("model"),
  summary: text("summary"),
  findings: text("findings", { mode: "json" }).$type<AgentFinding[]>().notNull().default([]),
  steps: text("steps", { mode: "json" }).$type<AgentStep[]>().notNull().default([]),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  errorMessage: text("error_message"),
  emailSent: integer("email_sent", { mode: "boolean" }).notNull().default(false),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
}, (t) => ({
  agentStarted: index("idx_agent_runs_agent_started").on(t.agentId, t.startedAt),
  started: index("idx_agent_runs_started").on(t.startedAt),
}));

/** A tenant change an agent suggested: an automation run in Enforce, waiting for an admin. */
export const agentProposals = sqliteTable("agent_proposals", {
  id: text("id").primaryKey(),
  runId: text("run_id")
    .notNull()
    .references(() => agentRuns.id, { onDelete: "cascade" }),
  agentId: text("agent_id")
    .notNull()
    .references(() => agents.id, { onDelete: "cascade" }),
  automationType: text("automation_type").notNull(),
  params: text("params", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  reason: text("reason").notNull(),
  status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull().default("pending"),
  /** Automation policy created on approval (starts in Audit, like every policy). */
  policyId: text("policy_id"),
  decidedBy: text("decided_by"),
  decidedAt: text("decided_at"),
  createdAt: text("created_at").notNull().default(nowIso),
}, (t) => ({
  statusCreated: index("idx_agent_proposals_status").on(t.status, t.createdAt),
}));

// Inferred row types for use across services/DAOs.
export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
export type Execution = typeof executions.$inferSelect;
export type NewExecution = typeof executions.$inferInsert;
export type Log = typeof logs.$inferSelect;
export type NewLog = typeof logs.$inferInsert;
export type MaintenanceWindow = typeof maintenanceWindows.$inferSelect;
export type NewMaintenanceWindow = typeof maintenanceWindows.$inferInsert;
export type ExecutionRow = typeof executionRows.$inferSelect;
export type NewExecutionRow = typeof executionRows.$inferInsert;
export type Baseline = typeof baselines.$inferSelect;
export type Template = typeof templates.$inferSelect;
export type TemplateVersion = typeof templateVersions.$inferSelect;
export type VaultRow = typeof vault.$inferSelect;
export type Integration = typeof integrations.$inferSelect;
export type Webhook = typeof webhooks.$inferSelect;
export type NewWebhook = typeof webhooks.$inferInsert;
export type Settings = typeof settings.$inferSelect;
export type Audit = typeof audit.$inferSelect;
export type NewAudit = typeof audit.$inferInsert;
export type RecipientGroup = typeof recipientGroups.$inferSelect;
export type NewRecipientGroup = typeof recipientGroups.$inferInsert;
export type AutomationPolicy = typeof automationPolicies.$inferSelect;
export type NewAutomationPolicy = typeof automationPolicies.$inferInsert;
export type AutomationRun = typeof automationRuns.$inferSelect;
export type NewAutomationRun = typeof automationRuns.$inferInsert;
export type AutomationAction = typeof automationActions.$inferSelect;
export type NewAutomationAction = typeof automationActions.$inferInsert;
export type AutomationLog = typeof automationLogs.$inferSelect;
export type NewAutomationLog = typeof automationLogs.$inferInsert;
export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;
export type AgentRun = typeof agentRuns.$inferSelect;
export type AgentProposal = typeof agentProposals.$inferSelect;

/**
 * Durable run queue (review findings 2, 14, 16). The web process only inserts a
 * row; a worker claims it with a lease, runs it and records the result id. A
 * lease that is not renewed (worker stopped or crashed) is retried up to
 * `maxAttempts`. The partial unique index keeps one queued/running row per
 * target, which is the per-job lock across processes.
 */
export type RunQueueKind = "job" | "automation" | "agent";
export type RunQueueStatus = "queued" | "running" | "done" | "failed";
export const runQueue = sqliteTable("run_queue", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["job", "automation", "agent"] }).notNull(),
  targetId: text("target_id").notNull(),
  /** Run options the handler needs (trigger, deliver, mode override, actor). */
  payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  status: text("status", { enum: ["queued", "running", "done", "failed"] }).notNull().default("queued"),
  /** Higher first. "Run now" (10) goes ahead of a scheduled backlog (0). */
  priority: integer("priority").notNull().default(0),
  /**
   * Set for scheduled fires (`<kind>:<id>@<fire minute>`): the same cron boundary
   * is queued once, even with two schedulers or a catch-up after a restart.
   */
  dedupeKey: text("dedupe_key"),
  /** Incremented on each claim; also the fencing token for complete/fail/renew. */
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  /** Not claimable before this instant (retry backoff). */
  availableAt: text("available_at").notNull(),
  leaseOwner: text("lease_owner"),
  leaseExpiresAt: text("lease_expires_at"),
  /** Execution / automation run / agent run id once the handler created it. */
  resultId: text("result_id"),
  lastError: text("last_error"),
  /** ArgusError code of a final failure, so the web can answer with the same status. */
  errorCode: text("error_code"),
  createdAt: text("created_at").notNull().default(nowIso),
  startedAt: text("started_at"),
  finishedAt: text("finished_at"),
}, (t) => ({
  claim: index("idx_run_queue_claim").on(t.status, t.priority, t.availableAt),
  dedupe: uniqueIndex("uq_run_queue_dedupe").on(t.dedupeKey),
  activeTarget: uniqueIndex("uq_run_queue_active_target")
    .on(t.kind, t.targetId)
    .where(sql`status IN ('queued', 'running')`),
  finished: index("idx_run_queue_finished").on(t.finishedAt),
}));
export type RunQueueItem = typeof runQueue.$inferSelect;

/** Liveness of worker processes (health page, "is anyone picking up runs?"). */
export const workerHeartbeats = sqliteTable("worker_heartbeats", {
  id: text("id").primaryKey(),
  role: text("role").notNull(),
  pid: integer("pid").notNull(),
  hostname: text("hostname").notNull().default(""),
  startedAt: text("started_at").notNull(),
  seenAt: text("seen_at").notNull(),
});
export type WorkerHeartbeat = typeof workerHeartbeats.$inferSelect;
