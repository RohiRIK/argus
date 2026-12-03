import type { ZodTypeAny } from "zod";

/**
 * Minimal Zod (v4) → JSON Schema (OpenAPI 3.1 dialect) converter for the schemas in
 * `src/lib/validation.ts`. It describes the *input* side: fields with a default are
 * optional, refinements are documented by their inner type. Unknown Zod kinds fall
 * back to `{}` (any), so a new schema never breaks the spec, it is just less precise.
 */
export type JsonSchema = Record<string, unknown>;

interface CheckDef {
  check?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  length?: number;
  value?: unknown;
  inclusive?: boolean;
  pattern?: RegExp;
}

interface RawCheck {
  _zod?: { def?: CheckDef };
}

// Zod v4's internal `_zod.def` differs per kind; read it loosely.
type Def = Record<string, unknown> & { type?: string };

function defOf(schema: ZodTypeAny | undefined): Def {
  return (schema as unknown as { _zod?: { def?: Def } } | undefined)?._zod?.def ?? {};
}

function checksOf(def: Def): CheckDef[] {
  const raw = (def.checks as RawCheck[] | undefined) ?? [];
  return raw.map((c) => c._zod?.def).filter((c): c is CheckDef => Boolean(c));
}

/** True when the field may be left out of an input object. */
export function isOptionalInput(schema: ZodTypeAny): boolean {
  const def = defOf(schema);
  switch (def.type) {
    case "optional":
    case "default":
    case "catch":
      return true;
    case "nullable":
    case "readonly":
      return isOptionalInput(def.innerType as ZodTypeAny);
    case "pipe":
      return isOptionalInput(def.in as ZodTypeAny);
    default:
      return false;
  }
}

function withDescription(out: JsonSchema, schema: ZodTypeAny): JsonSchema {
  return schema.description ? { ...out, description: schema.description } : out;
}

function stringSchema(def: Def): JsonSchema {
  const out: JsonSchema = { type: "string" };
  for (const c of checksOf(def)) {
    if (c.check === "min_length" && c.minimum !== undefined) out.minLength = c.minimum;
    else if (c.check === "max_length" && c.maximum !== undefined) out.maxLength = c.maximum;
    else if (c.check === "length_equals" && c.length !== undefined) out.minLength = out.maxLength = c.length;
    else if (c.check === "string_format") {
      if (c.format === "email") out.format = "email";
      else if (c.format === "url") out.format = "uri";
      else if (c.format === "uuid") out.format = "uuid";
      else if (c.format === "datetime") out.format = "date-time";
      else if (c.format === "regex" && c.pattern) out.pattern = c.pattern.source;
    }
  }
  return out;
}

function numberSchema(def: Def, forceInt = false): JsonSchema {
  const out: JsonSchema = { type: forceInt ? "integer" : "number" };
  for (const c of checksOf(def)) {
    if (c.check === "number_format" && c.format && c.format.includes("int")) out.type = "integer";
    else if (c.check === "greater_than" && c.value !== undefined) {
      out[c.inclusive === false ? "exclusiveMinimum" : "minimum"] = c.value;
    } else if (c.check === "less_than" && c.value !== undefined) {
      out[c.inclusive === false ? "exclusiveMaximum" : "maximum"] = c.value;
    }
  }
  return out;
}

export function zodToJsonSchema(schema: ZodTypeAny): JsonSchema {
  const def = defOf(schema);
  switch (def.type) {
    case "string":
      return withDescription(stringSchema(def), schema);
    case "number":
      return withDescription(numberSchema(def), schema);
    case "int":
      return withDescription(numberSchema(def, true), schema);
    case "bigint":
      return { type: "integer" };
    case "boolean":
      return withDescription({ type: "boolean" }, schema);
    case "date":
      return { type: "string", format: "date-time" };
    case "null":
      return { type: "null" };
    case "literal": {
      const values = (def.values as unknown[] | undefined) ?? [];
      const out: JsonSchema = values.length === 1 ? { const: values[0] } : { enum: values };
      return withDescription(out, schema);
    }
    case "enum": {
      const entries = (def.entries as Record<string, unknown> | undefined) ?? {};
      const values = Object.values(entries);
      const allStrings = values.every((v) => typeof v === "string");
      return withDescription(allStrings ? { type: "string", enum: values } : { enum: values }, schema);
    }
    case "array": {
      const out: JsonSchema = { type: "array", items: zodToJsonSchema(def.element as ZodTypeAny) };
      for (const c of checksOf(def)) {
        if (c.check === "min_length" && c.minimum !== undefined) out.minItems = c.minimum;
        else if (c.check === "max_length" && c.maximum !== undefined) out.maxItems = c.maximum;
        else if (c.check === "length_equals" && c.length !== undefined) out.minItems = out.maxItems = c.length;
      }
      return withDescription(out, schema);
    }
    case "object": {
      const shape = (def.shape as Record<string, ZodTypeAny> | undefined) ?? {};
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = zodToJsonSchema(value);
        if (!isOptionalInput(value)) required.push(key);
      }
      const out: JsonSchema = { type: "object", properties };
      if (required.length) out.required = required;
      if (defOf(def.catchall as ZodTypeAny | undefined).type === "never") {
        out.additionalProperties = false;
      }
      return withDescription(out, schema);
    }
    case "record":
      return withDescription({ type: "object", additionalProperties: zodToJsonSchema(def.valueType as ZodTypeAny) }, schema);
    case "union": {
      const options = (def.options as ZodTypeAny[] | undefined) ?? [];
      if (typeof def.discriminator === "string") {
        return withDescription(
          { oneOf: options.map(zodToJsonSchema), discriminator: { propertyName: def.discriminator } },
          schema,
        );
      }
      return withDescription({ anyOf: options.map(zodToJsonSchema) }, schema);
    }
    case "intersection":
      return { allOf: [zodToJsonSchema(def.left as ZodTypeAny), zodToJsonSchema(def.right as ZodTypeAny)] };
    case "optional":
      return withDescription(zodToJsonSchema(def.innerType as ZodTypeAny), schema);
    case "nullable": {
      const inner = zodToJsonSchema(def.innerType as ZodTypeAny);
      return withDescription(
        typeof inner.type === "string" ? { ...inner, type: [inner.type, "null"] } : { anyOf: [inner, { type: "null" }] },
        schema,
      );
    }
    case "default": {
      const defaultVal = typeof def.defaultValue === "function" ? (def.defaultValue as () => unknown)() : def.defaultValue;
      return withDescription({ ...zodToJsonSchema(def.innerType as ZodTypeAny), default: defaultVal }, schema);
    }
    case "catch":
    case "readonly":
      return zodToJsonSchema(def.innerType as ZodTypeAny);
    case "pipe":
      return zodToJsonSchema(def.in as ZodTypeAny);
    case "lazy":
      return zodToJsonSchema((def.getter as () => ZodTypeAny)());
    default:
      return {};
  }
}
