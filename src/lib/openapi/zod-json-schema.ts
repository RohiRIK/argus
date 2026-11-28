import type { ZodTypeAny } from "zod";

/**
 * Minimal Zod (v3) → JSON Schema (OpenAPI 3.1 dialect) converter for the schemas in
 * `src/lib/validation.ts`. It describes the *input* side: fields with a default are
 * optional, refinements are documented by their inner type. Unknown Zod kinds fall
 * back to `{}` (any), so a new schema never breaks the spec, it is just less precise.
 */
export type JsonSchema = Record<string, unknown>;

interface Check {
  kind: string;
  value?: unknown;
  inclusive?: boolean;
  regex?: RegExp;
}

// Zod's internal `_def` differs per kind; read it loosely.
type Def = Record<string, unknown> & { typeName?: string; description?: string };

function defOf(schema: ZodTypeAny): Def {
  return (schema as unknown as { _def: Def })._def;
}

/** True when the field may be left out of an input object. */
export function isOptionalInput(schema: ZodTypeAny): boolean {
  const def = defOf(schema);
  switch (def.typeName) {
    case "ZodOptional":
    case "ZodDefault":
    case "ZodCatch":
      return true;
    case "ZodNullable":
    case "ZodReadonly":
    case "ZodBranded":
      return isOptionalInput((def.innerType ?? def.type) as ZodTypeAny);
    case "ZodEffects":
      return isOptionalInput(def.schema as ZodTypeAny);
    default:
      return false;
  }
}

function withDescription(out: JsonSchema, def: Def): JsonSchema {
  return def.description ? { ...out, description: def.description } : out;
}

function stringSchema(def: Def): JsonSchema {
  const out: JsonSchema = { type: "string" };
  for (const c of (def.checks as Check[] | undefined) ?? []) {
    if (c.kind === "min") out.minLength = c.value;
    else if (c.kind === "max") out.maxLength = c.value;
    else if (c.kind === "length") out.minLength = out.maxLength = c.value;
    else if (c.kind === "email") out.format = "email";
    else if (c.kind === "url") out.format = "uri";
    else if (c.kind === "uuid") out.format = "uuid";
    else if (c.kind === "datetime") out.format = "date-time";
    else if (c.kind === "regex" && c.regex) out.pattern = c.regex.source;
  }
  return out;
}

function numberSchema(def: Def): JsonSchema {
  const out: JsonSchema = { type: "number" };
  for (const c of (def.checks as Check[] | undefined) ?? []) {
    if (c.kind === "int") out.type = "integer";
    else if (c.kind === "min") out[c.inclusive === false ? "exclusiveMinimum" : "minimum"] = c.value;
    else if (c.kind === "max") out[c.inclusive === false ? "exclusiveMaximum" : "maximum"] = c.value;
  }
  return out;
}

export function zodToJsonSchema(schema: ZodTypeAny): JsonSchema {
  const def = defOf(schema);
  switch (def.typeName) {
    case "ZodString":
      return withDescription(stringSchema(def), def);
    case "ZodNumber":
      return withDescription(numberSchema(def), def);
    case "ZodBigInt":
      return { type: "integer" };
    case "ZodBoolean":
      return withDescription({ type: "boolean" }, def);
    case "ZodDate":
      return { type: "string", format: "date-time" };
    case "ZodNull":
      return { type: "null" };
    case "ZodLiteral":
      return withDescription({ const: def.value }, def);
    case "ZodEnum":
      return withDescription({ type: "string", enum: def.values as string[] }, def);
    case "ZodNativeEnum":
      return { enum: Object.values(def.values as Record<string, unknown>) };
    case "ZodArray": {
      const out: JsonSchema = { type: "array", items: zodToJsonSchema(def.type as ZodTypeAny) };
      if (def.minLength) out.minItems = (def.minLength as { value: number }).value;
      if (def.maxLength) out.maxItems = (def.maxLength as { value: number }).value;
      if (def.exactLength) out.minItems = out.maxItems = (def.exactLength as { value: number }).value;
      return withDescription(out, def);
    }
    case "ZodObject": {
      const shape = (def.shape as () => Record<string, ZodTypeAny>)();
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = zodToJsonSchema(value);
        if (!isOptionalInput(value)) required.push(key);
      }
      const out: JsonSchema = { type: "object", properties };
      if (required.length) out.required = required;
      if (defOf(def.catchall as ZodTypeAny)?.typeName === "ZodNever" && def.unknownKeys === "strict") {
        out.additionalProperties = false;
      }
      return withDescription(out, def);
    }
    case "ZodRecord":
      return withDescription({ type: "object", additionalProperties: zodToJsonSchema(def.valueType as ZodTypeAny) }, def);
    case "ZodUnion":
      return withDescription({ anyOf: (def.options as ZodTypeAny[]).map(zodToJsonSchema) }, def);
    case "ZodDiscriminatedUnion": {
      const options = Array.isArray(def.options) ? (def.options as ZodTypeAny[]) : [...(def.options as Map<unknown, ZodTypeAny>).values()];
      return withDescription({ oneOf: options.map(zodToJsonSchema), discriminator: { propertyName: def.discriminator } }, def);
    }
    case "ZodIntersection":
      return { allOf: [zodToJsonSchema(def.left as ZodTypeAny), zodToJsonSchema(def.right as ZodTypeAny)] };
    case "ZodOptional":
      return withDescription(zodToJsonSchema(def.innerType as ZodTypeAny), def);
    case "ZodNullable": {
      const inner = zodToJsonSchema(def.innerType as ZodTypeAny);
      return withDescription(typeof inner.type === "string" ? { ...inner, type: [inner.type, "null"] } : { anyOf: [inner, { type: "null" }] }, def);
    }
    case "ZodDefault":
      return withDescription({ ...zodToJsonSchema(def.innerType as ZodTypeAny), default: (def.defaultValue as () => unknown)() }, def);
    case "ZodCatch":
    case "ZodReadonly":
      return zodToJsonSchema(def.innerType as ZodTypeAny);
    case "ZodBranded":
      return zodToJsonSchema(def.type as ZodTypeAny);
    case "ZodEffects":
      return withDescription(zodToJsonSchema(def.schema as ZodTypeAny), def);
    case "ZodPipeline":
      return zodToJsonSchema(def.in as ZodTypeAny);
    case "ZodLazy":
      return zodToJsonSchema((def.getter as () => ZodTypeAny)());
    default:
      return {};
  }
}
