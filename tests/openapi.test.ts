import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { API_OPERATIONS, findApiOperation, hasApiPath, pathPattern } from "../src/lib/openapi/operations";
import { buildOpenApiSpec } from "../src/lib/openapi/spec";
import { zodToJsonSchema } from "../src/lib/openapi/zod-json-schema";
import { jobInputSchema } from "../src/lib/validation";

const API_DIR = join(import.meta.dir, "..", "src", "app", "api");

/** `/jobs/{id}/run` → src/app/api/jobs/[id]/run/route.ts */
function routeFile(path: string): string {
  return join(API_DIR, ...path.split("/").filter(Boolean).map((s) => s.replace(/^\{(.+)\}$/u, "[$1]")), "route.ts");
}

describe("v1 operations", () => {
  test("every operation has a real handler for its method", () => {
    for (const op of API_OPERATIONS) {
      const file = routeFile(op.path);
      expect(existsSync(file), `${op.method} ${op.path} → ${file}`).toBe(true);
      expect(readFileSync(file, "utf8"), `${op.method} ${op.path}`).toMatch(new RegExp(`export (async function|const) ${op.method}\\b`, "u"));
    }
  });

  test("operation ids and method+path pairs are unique", () => {
    const ids = API_OPERATIONS.map((o) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = API_OPERATIONS.map((o) => `${o.method} ${o.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("never exposes admin-only secrets or account management", () => {
    for (const op of API_OPERATIONS) {
      expect(op.path).not.toMatch(/^\/(users|vault|api-tokens|auth|backup|db-backups|settings|integrations|ai)(\/|$)/u);
    }
  });

  test("matching", () => {
    expect(pathPattern("/jobs/{id}/run").test("/jobs/abc/run")).toBe(true);
    expect(pathPattern("/jobs/{id}/run").test("/jobs/a/b/run")).toBe(false);
    expect(findApiOperation("POST", "/jobs/abc/run")?.operationId).toBe("runJob");
    expect(findApiOperation("HEAD", "/jobs")?.operationId).toBe("listJobs");
    expect(findApiOperation("GET", "/automations/catalog")?.operationId).toBe("listAutomationTypes");
    expect(findApiOperation("PATCH", "/jobs/abc")).toBeUndefined();
    expect(hasApiPath("/jobs/abc")).toBe(true);
    expect(hasApiPath("/users")).toBe(false);
  });
});

describe("OpenAPI document", () => {
  const spec = buildOpenApiSpec({ version: "1.2.3", serverUrl: "https://argus.example" }) as {
    openapi: string;
    info: { version: string };
    servers: { url: string }[];
    paths: Record<string, Record<string, { operationId: string; "x-argus-role": string; requestBody?: unknown; parameters?: { name: string; in: string }[] }>>;
  };

  test("is OpenAPI 3.1 with one entry per operation", () => {
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.version).toBe("1.2.3");
    expect(spec.servers[0]!.url).toBe("https://argus.example/api/v1");
    const count = Object.values(spec.paths).reduce((n, p) => n + Object.keys(p).length, 0);
    expect(count).toBe(API_OPERATIONS.length);
  });

  test("request bodies come from the Zod schemas", () => {
    const create = spec.paths["/jobs"]!.post!;
    expect(create.requestBody).toEqual({ required: true, content: { "application/json": { schema: zodToJsonSchema(jobInputSchema) } } });
    const schema = zodToJsonSchema(jobInputSchema) as { required: string[]; properties: Record<string, { enum?: string[] }> };
    expect(schema.required).toEqual(expect.arrayContaining(["name", "reportType", "scheduleType"]));
    expect(schema.required).not.toContain("description"); // has a default
    expect(schema.properties.scheduleType!.enum).toEqual(["preset", "cron"]);
  });

  test("path and query parameters, and the minimum role", () => {
    const run = spec.paths["/jobs/{id}/run"]!.post!;
    expect(run.parameters).toEqual([{ name: "id", in: "path", required: true, schema: { type: "string" } }] as never);
    expect(run["x-argus-role"]).toBe("operator");
    expect(spec.paths["/jobs"]!.get!["x-argus-role"]).toBe("viewer");
    const runs = spec.paths["/runs"]!.get!.parameters!.map((p) => p.name);
    expect(runs).toEqual(["source", "outcome", "from", "to", "limit", "cursor"]);
  });
});

describe("zod → JSON Schema", () => {
  test("covers the kinds used in validation.ts", () => {
    const s = z.object({
      a: z.string().email().max(10),
      b: z.number().int().min(1).max(5).default(2),
      c: z.array(z.string()).max(3).optional(),
      d: z.enum(["x", "y"]).nullable(),
      e: z.record(z.string(), z.unknown()),
      f: z.discriminatedUnion("k", [z.object({ k: z.literal("one") }), z.object({ k: z.literal("two"), v: z.boolean() })]),
      g: z.string().refine((v) => v.length > 0),
      h: z.coerce.number().int(),
    });
    expect(zodToJsonSchema(s)).toEqual({
      type: "object",
      properties: {
        a: { type: "string", format: "email", maxLength: 10 },
        b: { type: "integer", minimum: 1, maximum: 5, default: 2 },
        c: { type: "array", items: { type: "string" }, maxItems: 3 },
        d: { type: ["string", "null"], enum: ["x", "y"] },
        e: { type: "object", additionalProperties: {} },
        f: {
          oneOf: [
            { type: "object", properties: { k: { const: "one" } }, required: ["k"] },
            { type: "object", properties: { k: { const: "two" }, v: { type: "boolean" } }, required: ["k", "v"] },
          ],
          discriminator: { propertyName: "k" },
        },
        g: { type: "string" },
        h: { type: "integer" },
      },
      required: ["a", "d", "e", "f", "g", "h"],
    });
  });
});
