/** Canonical model-provider metadata shared by the engine, page and Worker. */
export const LLM_PROVIDER_IDS = ["anthropic", "opencode", "deepseek", "openai"] as const;

export type LlmProvider = (typeof LLM_PROVIDER_IDS)[number];

export interface LlmProviderInfo {
  id: LlmProvider;
  label: string;
  envKey: string;
  /** Anthropic is a full messages endpoint; OpenAI-compatible entries are API roots. */
  baseUrl: string;
  /** Optional environment override for compatible endpoints. */
  baseUrlEnv?: string;
}

export const LLM_PROVIDERS: Record<LlmProvider, LlmProviderInfo> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    envKey: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com/v1/messages",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode Go",
    envKey: "OPENCODE_API_KEY",
    baseUrl: "https://opencode.ai/inference/go/v1",
    baseUrlEnv: "OPENCODE_BASE_URL",
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    envKey: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com",
    baseUrlEnv: "DEEPSEEK_BASE_URL",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    envKey: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
    baseUrlEnv: "OPENAI_BASE_URL",
  },
};

/** Order used by settings and `.env` import. */
export const LLM_PROVIDER_DISPLAY_ORDER: readonly LlmProvider[] = [
  "deepseek",
  "openai",
  "anthropic",
  "opencode",
];

export const DEFAULT_LLM_PROVIDER: LlmProvider = "deepseek";

export function isLlmProvider(value: unknown): value is LlmProvider {
  return typeof value === "string" && (LLM_PROVIDER_IDS as readonly string[]).includes(value);
}
