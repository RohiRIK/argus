import type { ZodTypeAny } from "zod";
import {
  automationPolicyInputSchema,
  automationPolicyUpdateSchema,
  automationRunSchema,
  jobInputSchema,
  jobUpdateSchema,
  runsQuerySchema,
} from "@/lib/validation";

/**
 * The external API (`/api/v1/…`): which existing route handlers outside callers may
 * use, and how they are documented in the OpenAPI spec. This one list drives both
 * the spec (`GET /api/v1/openapi.json`) and the proxy, which only forwards
 * `/api/v1/<path>` to `/api/<path>` for an operation listed here. Anything else
 * under `/api/v1` is a 404, so adding an endpoint to the public API is a deliberate,
 * reviewed change. `tests/openapi.test.ts` checks every entry has a real handler.
 */
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface QueryParam {
  name: string;
  description: string;
  type: "string" | "integer";
}

export interface ApiOperation {
  method: HttpMethod;
  /** OpenAPI-style path under /api/v1 (and /api), e.g. `/jobs/{id}`. */
  path: string;
  operationId: string;
  tag: string;
  summary: string;
  description?: string;
  /** Zod schema of the JSON body (from src/lib/validation.ts). */
  body?: ZodTypeAny;
  /** Zod object schema of the query string. */
  querySchema?: ZodTypeAny;
  /** Hand-written query params where the route doesn't parse with Zod. */
  query?: QueryParam[];
}

const LIMIT: QueryParam = { name: "limit", type: "integer", description: "Maximum number of items to return" };

export const API_OPERATIONS: readonly ApiOperation[] = [
  {
    method: "GET",
    path: "/health",
    operationId: "getHealth",
    tag: "System",
    summary: "Health and status",
    description: "Database, vault and integration status. Without a token only `status` is returned.",
  },

  // Report jobs
  { method: "GET", path: "/jobs", operationId: "listJobs", tag: "Jobs", summary: "List report jobs with their latest execution" },
  {
    method: "POST",
    path: "/jobs",
    operationId: "createJob",
    tag: "Jobs",
    summary: "Create a report job",
    body: jobInputSchema,
  },
  { method: "GET", path: "/jobs/{id}", operationId: "getJob", tag: "Jobs", summary: "Get a report job" },
  {
    method: "PUT",
    path: "/jobs/{id}",
    operationId: "updateJob",
    tag: "Jobs",
    summary: "Update a report job (any subset of fields)",
    body: jobUpdateSchema,
  },
  { method: "DELETE", path: "/jobs/{id}", operationId: "deleteJob", tag: "Jobs", summary: "Delete a report job" },
  {
    method: "POST",
    path: "/jobs/{id}/run",
    operationId: "runJob",
    tag: "Jobs",
    summary: "Run a report job now",
    description: "Returns the execution. 409 if the job is already running. A paused job runs without sending email.",
  },
  {
    method: "GET",
    path: "/jobs/{id}/executions",
    operationId: "listJobExecutions",
    tag: "Jobs",
    summary: "Recent executions of a job",
    query: [LIMIT],
  },
  { method: "GET", path: "/executions/{id}", operationId: "getExecution", tag: "Executions", summary: "Get an execution" },

  // Activity
  {
    method: "GET",
    path: "/runs",
    operationId: "listRuns",
    tag: "Activity",
    summary: "Report executions and automation runs, newest first",
    description: "Keyset-paginated: pass `meta.nextCursor` back as `cursor` for the next page.",
    querySchema: runsQuerySchema,
  },
  {
    method: "GET",
    path: "/logs",
    operationId: "listLogs",
    tag: "Activity",
    summary: "Report and automation log entries, newest first",
    query: [
      { name: "source", type: "string", description: "all (default), report, automation or event" },
      { name: "level", type: "string", description: "info, warning or error" },
      { name: "executionId", type: "string", description: "Only this report execution" },
      { name: "runId", type: "string", description: "Only this automation run" },
      { name: "from", type: "string", description: "ISO-8601 start time" },
      { name: "to", type: "string", description: "ISO-8601 end time" },
      LIMIT,
      { name: "cursor", type: "string", description: "`meta.nextCursor` of the previous page" },
    ],
  },
  {
    method: "GET",
    path: "/alerts/incidents",
    operationId: "listAlertIncidents",
    tag: "Activity",
    summary: "Failure alert incidents",
    query: [LIMIT],
  },

  // Catalog and templates
  { method: "GET", path: "/catalog", operationId: "listReports", tag: "Catalog", summary: "Report catalog" },
  { method: "GET", path: "/templates", operationId: "listTemplates", tag: "Catalog", summary: "Email templates" },

  // Automations
  { method: "GET", path: "/automations", operationId: "listAutomations", tag: "Automations", summary: "List automation policies" },
  {
    method: "POST",
    path: "/automations",
    operationId: "createAutomation",
    tag: "Automations",
    summary: "Create an automation policy (always starts in Audit)",
    body: automationPolicyInputSchema,
  },
  {
    method: "GET",
    path: "/automations/catalog",
    operationId: "listAutomationTypes",
    tag: "Automations",
    summary: "Available automation types",
  },
  { method: "GET", path: "/automations/{id}", operationId: "getAutomation", tag: "Automations", summary: "Get an automation policy" },
  {
    method: "PUT",
    path: "/automations/{id}",
    operationId: "updateAutomation",
    tag: "Automations",
    summary: "Update an automation policy",
    description: "Switching to Enforce needs an admin token and a recent audit run.",
    body: automationPolicyUpdateSchema,
  },
  {
    method: "DELETE",
    path: "/automations/{id}",
    operationId: "deleteAutomation",
    tag: "Automations",
    summary: "Delete an automation policy",
  },
  {
    method: "POST",
    path: "/automations/{id}/run",
    operationId: "runAutomation",
    tag: "Automations",
    summary: "Run an automation policy now",
    description: "Audit by default. An Enforce run needs an admin token.",
    body: automationRunSchema,
  },
  {
    method: "GET",
    path: "/automations/runs/{runId}",
    operationId: "getAutomationRun",
    tag: "Automations",
    summary: "Get an automation run with its actions",
  },

  // AI investigations
  { method: "GET", path: "/agents", operationId: "listAgents", tag: "Investigations", summary: "List AI investigations" },
  {
    method: "POST",
    path: "/agents/{id}/run",
    operationId: "runAgent",
    tag: "Investigations",
    summary: "Start an AI investigation now",
    description:
      'Asynchronous by design: an investigation can take minutes, so this returns the run record as soon as the worker has started it, normally with status "running". Poll GET /agents/runs/{runId} until status is "success", "failed" or "interrupted" to read the result. 409 if already queued or running.',
  },
  {
    method: "GET",
    path: "/agents/runs/{runId}",
    operationId: "getAgentRun",
    tag: "Investigations",
    summary: "Get an investigation run",
  },
];

/** Regex for an OpenAPI path template (`{id}` matches one segment). */
export function pathPattern(path: string): RegExp {
  const src = path
    .split("/")
    .map((seg) => (/^\{[^}]+\}$/u.test(seg) ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")))
    .join("/");
  return new RegExp(`^${src}$`, "u");
}

const COMPILED = API_OPERATIONS.map((op) => ({ op, re: pathPattern(op.path) }));

/** The v1 operation for this method and path (relative to /api/v1), if it is public. */
export function findApiOperation(method: string, path: string): ApiOperation | undefined {
  const m = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  return COMPILED.find(({ op, re }) => op.method === m && re.test(path))?.op;
}

/** True when some v1 operation exists for this path (any method), for 405 vs 404. */
export function hasApiPath(path: string): boolean {
  return COMPILED.some(({ re }) => re.test(path));
}

/** Where the OpenAPI document is served. Not an operation itself. */
export const OPENAPI_PATH = "/api/v1/openapi.json";
export const API_V1_PREFIX = "/api/v1";
