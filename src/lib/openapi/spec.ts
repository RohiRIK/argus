import { z, type ZodTypeAny } from "zod";
import { ROLE_LABEL, requiredRole } from "@/lib/auth/roles";
import { API_OPERATIONS, API_V1_PREFIX, type ApiOperation } from "./operations";
import { isOptionalInput, zodToJsonSchema, type JsonSchema } from "./zod-json-schema";

/**
 * Build the OpenAPI 3.1 document for the external API from `API_OPERATIONS` and the
 * Zod schemas the routes already validate with. Served at GET /api/v1/openapi.json
 * and printed by `bun run openapi`.
 */

function pathParams(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/gu)].map((m) => m[1]!);
}

/** Concrete path for the role table (`{id}` → a sample segment). */
function samplePath(path: string): string {
  return `/api${path.replace(/\{[^}]+\}/gu, "x")}`;
}

function queryParameters(op: ApiOperation): JsonSchema[] {
  const out: JsonSchema[] = [];
  if (op.querySchema instanceof z.ZodObject) {
    for (const [name, schema] of Object.entries(op.querySchema.shape as Record<string, ZodTypeAny>)) {
      out.push({ name, in: "query", required: !isOptionalInput(schema), schema: zodToJsonSchema(schema) });
    }
  }
  for (const q of op.query ?? []) {
    out.push({ name: q.name, in: "query", required: false, description: q.description, schema: { type: q.type } });
  }
  return out;
}

const ERROR_RESPONSE = { $ref: "#/components/responses/Error" };

function operationObject(op: ApiOperation): JsonSchema {
  const role = requiredRole(op.method, samplePath(op.path));
  const parameters = [
    ...pathParams(op.path).map((name) => ({ name, in: "path", required: true, schema: { type: "string" } })),
    ...queryParameters(op),
  ];
  const out: JsonSchema = {
    operationId: op.operationId,
    tags: [op.tag],
    summary: op.summary,
    description: [op.description, `Minimum token role: **${ROLE_LABEL[role]}**.`].filter(Boolean).join("\n\n"),
    "x-argus-role": role,
    responses: {
      "200": { $ref: "#/components/responses/Success" },
      "400": ERROR_RESPONSE,
      "401": ERROR_RESPONSE,
      "403": ERROR_RESPONSE,
      ...(pathParams(op.path).length ? { "404": ERROR_RESPONSE } : {}),
      ...(op.method === "POST" && op.path.endsWith("/run") ? { "409": ERROR_RESPONSE } : {}),
    },
  };
  if (parameters.length) out.parameters = parameters;
  if (op.body) {
    out.requestBody = { required: true, content: { "application/json": { schema: zodToJsonSchema(op.body) } } };
  }
  if (op.path === "/health") out.security = [{}, { bearerAuth: [] }];
  return out;
}

export function buildOpenApiSpec(opts: { version: string; serverUrl?: string }): JsonSchema {
  const paths: Record<string, Record<string, JsonSchema>> = {};
  for (const op of API_OPERATIONS) {
    (paths[op.path] ??= {})[op.method.toLowerCase()] = operationObject(op);
  }
  const tags = [...new Set(API_OPERATIONS.map((o) => o.tag))].map((name) => ({ name }));
  return {
    openapi: "3.1.0",
    info: {
      title: "Argus API",
      version: opts.version,
      description:
        "External API of Argus. Authenticate with an API token from Settings → API: " +
        "`Authorization: Bearer argus_pat_…`. Each token has a role (Viewer, Operator, Admin), " +
        "an optional expiry, and can be revoked at any time. Every response uses the envelope " +
        "`{ success, data, meta? }` or `{ success: false, error: { code, message, fields? } }`.",
    },
    servers: [{ url: `${opts.serverUrl ?? ""}${API_V1_PREFIX}` }],
    security: [{ bearerAuth: [] }],
    tags,
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", description: "An API token (argus_pat_…)" },
      },
      schemas: {
        Meta: {
          type: "object",
          properties: {
            total: { type: "integer" },
            page: { type: "integer" },
            limit: { type: "integer" },
            nextCursor: { type: ["string", "null"] },
            hasMore: { type: "boolean" },
          },
        },
        Success: {
          type: "object",
          required: ["success", "data"],
          properties: { success: { const: true }, data: {}, meta: { $ref: "#/components/schemas/Meta" } },
        },
        Error: {
          type: "object",
          required: ["success", "error"],
          properties: {
            success: { const: false },
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string", examples: ["ValidationError", "NotFoundError", "ForbiddenError"] },
                message: { type: "string" },
                fields: { type: "object", additionalProperties: { type: "string" } },
                requestId: { type: "string" },
              },
            },
          },
        },
      },
      responses: {
        Success: {
          description: "Success",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Success" } } },
        },
        Error: {
          description: "Error",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    },
  };
}
