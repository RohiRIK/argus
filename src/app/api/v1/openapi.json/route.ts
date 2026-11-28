import { NextResponse } from "next/server";
import { fail } from "@/lib/api";
import { buildOpenApiSpec } from "@/lib/openapi/spec";
import { getPublicOrigin } from "@/lib/request-origin";
import pkg from "../../../../../package.json";

export const dynamic = "force-dynamic";

/** GET /api/v1/openapi.json — OpenAPI 3.1 description of the external API (any signed-in role). */
export async function GET(req: Request) {
  try {
    return NextResponse.json(buildOpenApiSpec({ version: pkg.version, serverUrl: getPublicOrigin(req) }));
  } catch (err) {
    return fail(err);
  }
}
