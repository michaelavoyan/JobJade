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
  /** Coarse default price estimate in USD per million tokens. */
  pricing: { input: number; output: number };
}

export const LLM_PROVIDERS: Record<LlmProvider, LlmProviderInfo> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    envKey: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com/v1/messages",
    pricing: { input: 3, output: 15 },
  },
  opencode: {
    id: "opencode",
    label: "OpenCode Go",
    envKey: "OPENCODE_API_KEY",
    baseUrl: "https://opencode.ai/inference/go/v1",
    baseUrlEnv: "OPENCODE_BASE_URL",
    pricing: { input: 3, output: 15 },
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    envKey: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com",
    baseUrlEnv: "DEEPSEEK_BASE_URL",
    pricing: { input: 0.3, output: 1.2 },
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    envKey: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
    baseUrlEnv: "OPENAI_BASE_URL",
    pricing: { input: 0.5, output: 1.5 },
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
