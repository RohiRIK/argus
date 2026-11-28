/**
 * Print the OpenAPI 3.1 document of the external API (/api/v1).
 * Usage: bun run openapi > openapi.json
 */
import { buildOpenApiSpec } from "../src/lib/openapi/spec";
import pkg from "../package.json";

console.log(JSON.stringify(buildOpenApiSpec({ version: pkg.version }), null, 2));
