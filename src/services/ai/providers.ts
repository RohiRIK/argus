/**
 * AI model providers Argus can use for investigations.
 *
 * Client-safe: no SDK imports here, so the settings page can render the same list.
 * The runtime adapters live in `model.ts` (Vercel AI SDK) and `models.ts` (model listing).
 */

export const AI_PROVIDER_IDS = [
  "anthropic",
  "openai",
  "google",
  "azure",
  "openrouter",
  "nvidia",
  "kilo",
  "groq",
  "mistral",
  "xai",
  "deepseek",
  "together",
  "fireworks",
  "cerebras",
  "ollama",
  "openai-compatible",
] as const;

export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export interface AiProviderInfo {
  id: AiProviderId;
  label: string;
  hint: string;
  /** "required": must have a key; "optional": local servers usually run without one. */
  apiKey: "required" | "optional";
  keyPlaceholder?: string;
  /** Where to create a key, shown next to the field. */
  keyUrl?: string;
  /** Base URL / endpoint field, when the provider needs one. */
  baseUrl?: { label: string; placeholder: string; defaultValue?: string; required: boolean };
  /** Fixed OpenAI-compatible API base for hosted gateways (models come from `${endpoint}/models`). */
  endpoint?: string;
  /** "list": models are loaded from the provider; "deployment": the admin types an Azure deployment name. */
  modelSource: "list" | "deployment";
}

/**
 * Default Ollama URL. Read on the server only (the settings page gets this list
 * from the API). The image sets ARGUS_OLLAMA_URL to host.docker.internal,
 * because localhost inside the container is the container itself.
 */
const OLLAMA_DEFAULT_URL =
  (typeof process !== "undefined" ? process.env.ARGUS_OLLAMA_URL : undefined) || "http://localhost:11434/v1";

export const AI_PROVIDERS: readonly AiProviderInfo[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    hint: "Claude models",
    apiKey: "required",
    keyPlaceholder: "sk-ant-…",
    keyUrl: "https://console.anthropic.com/settings/keys",
    modelSource: "list",
  },
  {
    id: "openai",
    label: "OpenAI",
    hint: "GPT and o-series models",
    apiKey: "required",
    keyPlaceholder: "sk-…",
    keyUrl: "https://platform.openai.com/api-keys",
    modelSource: "list",
  },
  {
    id: "google",
    label: "Google Gemini",
    hint: "Gemini models",
    apiKey: "required",
    keyPlaceholder: "AIza…",
    keyUrl: "https://aistudio.google.com/apikey",
    modelSource: "list",
  },
  {
    id: "azure",
    label: "Azure OpenAI",
    hint: "Your own Azure deployment",
    apiKey: "required",
    keyPlaceholder: "Azure OpenAI key",
    baseUrl: {
      label: "Endpoint",
      placeholder: "https://my-resource.openai.azure.com",
      required: true,
    },
    modelSource: "deployment",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    hint: "Hundreds of models, one key",
    apiKey: "required",
    keyPlaceholder: "sk-or-…",
    keyUrl: "https://openrouter.ai/keys",
    modelSource: "list",
  },
  {
    id: "nvidia",
    label: "NVIDIA NIM",
    hint: "Llama, Nemotron, DeepSeek and more",
    apiKey: "required",
    keyPlaceholder: "nvapi-…",
    keyUrl: "https://build.nvidia.com/settings/api-keys",
    endpoint: "https://integrate.api.nvidia.com/v1",
    modelSource: "list",
  },
  {
    id: "kilo",
    label: "Kilo Gateway",
    hint: "Many models through one Kilo key",
    apiKey: "required",
    keyPlaceholder: "Kilo API key",
    keyUrl: "https://app.kilo.ai",
    endpoint: "https://api.kilo.ai/api/gateway",
    modelSource: "list",
  },
  {
    id: "groq",
    label: "Groq",
    hint: "Very fast open models",
    apiKey: "required",
    keyPlaceholder: "gsk_…",
    keyUrl: "https://console.groq.com/keys",
    endpoint: "https://api.groq.com/openai/v1",
    modelSource: "list",
  },
  {
    id: "mistral",
    label: "Mistral",
    hint: "Mistral and Codestral models",
    apiKey: "required",
    keyPlaceholder: "Mistral API key",
    keyUrl: "https://console.mistral.ai/api-keys",
    endpoint: "https://api.mistral.ai/v1",
    modelSource: "list",
  },
  {
    id: "xai",
    label: "xAI",
    hint: "Grok models",
    apiKey: "required",
    keyPlaceholder: "xai-…",
    keyUrl: "https://console.x.ai",
    endpoint: "https://api.x.ai/v1",
    modelSource: "list",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    hint: "DeepSeek chat and reasoning models",
    apiKey: "required",
    keyPlaceholder: "sk-…",
    keyUrl: "https://platform.deepseek.com/api_keys",
    endpoint: "https://api.deepseek.com/v1",
    modelSource: "list",
  },
  {
    id: "together",
    label: "Together AI",
    hint: "Open models, hosted",
    apiKey: "required",
    keyPlaceholder: "Together API key",
    keyUrl: "https://api.together.ai/settings/api-keys",
    endpoint: "https://api.together.xyz/v1",
    modelSource: "list",
  },
  {
    id: "fireworks",
    label: "Fireworks AI",
    hint: "Open models, hosted",
    apiKey: "required",
    keyPlaceholder: "fw_…",
    keyUrl: "https://fireworks.ai/account/api-keys",
    endpoint: "https://api.fireworks.ai/inference/v1",
    modelSource: "list",
  },
  {
    id: "cerebras",
    label: "Cerebras",
    hint: "Very fast Llama and Qwen models",
    apiKey: "required",
    keyPlaceholder: "csk-…",
    keyUrl: "https://cloud.cerebras.ai",
    endpoint: "https://api.cerebras.ai/v1",
    modelSource: "list",
  },
  {
    id: "ollama",
    label: "Ollama",
    hint: "Local models, data stays on your server",
    apiKey: "optional",
    baseUrl: {
      label: "Server URL",
      placeholder: OLLAMA_DEFAULT_URL,
      defaultValue: OLLAMA_DEFAULT_URL,
      required: true,
    },
    modelSource: "list",
  },
  {
    id: "openai-compatible",
    label: "OpenAI-compatible",
    hint: "LM Studio, vLLM, LiteLLM and other gateways",
    apiKey: "optional",
    baseUrl: {
      label: "Base URL",
      placeholder: "https://gateway.example.com/v1",
      required: true,
    },
    modelSource: "list",
  },
];

export function isAiProviderId(v: unknown): v is AiProviderId {
  return typeof v === "string" && (AI_PROVIDER_IDS as readonly string[]).includes(v);
}

export function aiProviderInfo(id: AiProviderId): AiProviderInfo {
  const info = AI_PROVIDERS.find((p) => p.id === id);
  if (!info) throw new Error(`Unknown AI provider ${id}`);
  return info;
}

/** Bumped when the experimental-feature notice changes, so admins accept the new text. */
export const AI_NOTICE_VERSION = 1;
