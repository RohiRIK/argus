import { generateText, tool, type LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createAzure } from "@ai-sdk/azure";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { AiProviderError, ValidationError } from "@/lib/errors";
import { z } from "zod";
import { modelConnections } from "./connections";
import { aiProviderInfo, type AiProviderId } from "./providers";

/** Everything needed to call one model. */
export interface AiModelSettings {
  provider: AiProviderId;
  model: string;
  baseUrl: string | null;
  apiKey: string | undefined;
}

// A configured endpoint must not redirect a request to a different data destination.
const endpointFetch: typeof fetch = Object.assign(
  (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => fetch(input, { ...init, redirect: "error" }),
  { preconnect: fetch.preconnect },
);

/** Build a Vercel AI SDK model for these settings. */
export function languageModel(s: AiModelSettings): LanguageModel {
  const apiKey = s.apiKey ?? "";
  const info = aiProviderInfo(s.provider);
  if (info.endpoint) return createOpenAICompatible({ name: s.provider, baseURL: info.endpoint, apiKey })(s.model);
  switch (s.provider) {
    case "anthropic":
      return createAnthropic({ apiKey })(s.model);
    case "openai":
      return createOpenAI({ apiKey })(s.model);
    case "google":
      return createGoogleGenerativeAI({ apiKey })(s.model);
    case "azure": {
      // The SDK appends /v1 to an ".../openai" base URL and uses ".../openai/v1" as is.
      const endpoint = (s.baseUrl ?? "").replace(/\/+$/u, "");
      const baseURL = /\/openai(\/v1)?$/u.test(endpoint) ? endpoint : `${endpoint}/openai`;
      return createAzure({ apiKey, baseURL, fetch: endpointFetch })(s.model);
    }
    case "openrouter":
      return createOpenAICompatible({ name: "openrouter", baseURL: "https://openrouter.ai/api/v1", apiKey })(s.model);
    default:
      return createOpenAICompatible({
        name: s.provider,
        baseURL: s.baseUrl ?? info.baseUrl?.defaultValue ?? "",
        fetch: endpointFetch,
        ...(apiKey ? { apiKey } : {}),
      })(s.model);
  }
}

/** The saved provider + model with its key, or a ValidationError naming what is missing. */
export function savedModelSettings(connectionId?: string | null): AiModelSettings {
  return modelConnections.resolve(connectionId);
}

export interface ModelTestResult {
  ok: boolean;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export interface ModelTestDeps {
  generate?: (model: LanguageModel) => Promise<string>;
}

const defaultGenerate = async (model: LanguageModel) => {
  const res = await generateText({
    model,
    prompt: "Reply with the single word OK.",
    maxOutputTokens: 16,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(30_000),
  });
  return res.text;
};

/** Safe one-line reason from a provider error (no keys, no stack). */
export function providerErrorMessage(err: unknown): string {
  if (err instanceof AiProviderError || err instanceof ValidationError) return err.message;
  const e = err as { statusCode?: number; message?: string; name?: string };
  if (e?.statusCode === 401 || e?.statusCode === 403) return "The provider rejected the API key.";
  if (e?.statusCode === 404) return "The provider does not know this model or deployment.";
  if (e?.statusCode === 429) return "The provider is rate limiting this key, or it has no credit left.";
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "The provider did not answer within 30 seconds.";
  const msg = typeof e?.message === "string" ? e.message : "The provider call failed.";
  return msg.length > 300 ? `${msg.slice(0, 300)}…` : msg;
}

/** Send one tiny prompt to the model, so the admin knows the setup works end to end. */
export async function testModel(s: AiModelSettings, deps: ModelTestDeps = {}): Promise<ModelTestResult> {
  const started = Date.now();
  try {
    const reply = await (deps.generate ?? defaultGenerate)(languageModel(s));
    return { ok: true, latencyMs: Date.now() - started, reply: reply.trim().slice(0, 80) };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: providerErrorMessage(err) };
  }
}

/** Verify tool calling with synthetic input only. No tenant data or Graph tools are used. */
const checkInput = z.object({ code: z.literal("argus-test") });

export async function testInvestigationModel(s: AiModelSettings, model = languageModel(s)): Promise<ModelTestResult> {
  const started = Date.now();
  try {
    const res = await generateText({
      model,
      prompt: "Call the check_connection tool with the code argus-test.",
      tools: { check_connection: tool({ description: "Check this model connection", inputSchema: checkInput }) },
      toolChoice: { type: "tool", toolName: "check_connection" },
      maxOutputTokens: 128,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(30_000),
    });
    const called = res.toolCalls.some((c) => c.toolName === "check_connection" && !c.invalid && checkInput.safeParse(c.input).success);
    return { ok: called, latencyMs: Date.now() - started, ...(!called ? { error: "The model did not return the expected tool call. Try another model." } : {}) };
  } catch (err) {
    // SDK response details may carry credentials or private endpoints. Do not echo them here.
    const failure = err as { statusCode?: number; name?: string };
    const known = [401, 403, 404, 429].includes(failure?.statusCode ?? 0) || failure?.name === "TimeoutError" || failure?.name === "AbortError";
    return { ok: false, latencyMs: Date.now() - started, error: known ? providerErrorMessage(err) : "Could not verify tool calling. Check the endpoint, key, and the model’s tool support." };
  }
}
