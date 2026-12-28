/**
 * Browser-safe LLM provider wire adapters shared by the engine and the Worker.
 *
 * Each adapter owns its provider's endpoint, request headers, request body and
 * response normalization. Callers add transport policy (scheduling, retry,
 * budgets, Worker secret limits) without rebuilding provider protocols.
 */
import { LLM_PROVIDERS, type LlmProvider } from "./providers.ts";

/** Header used by the owner proxy contract and routing gateways. */
export const WIRE_SESSION_HEADER = "x-opencode-session";

export interface LlmWireOptions {
  apiKey: string;
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  temperature: number;
  /** Overrides the provider metadata base URL (for example a local gateway). */
  baseUrl?: string;
  /** Stable routing session for providers that advertise one. */
  session?: string;
  /** Keep the provider's default reasoning behaviour instead of disabling it. */
  allowThinking?: boolean;
}

export interface LlmWireRequest {
  url: string;
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
  };
}

/** Normalized result of one provider call, shared by engine and Worker. */
export interface ChatResult {
  text: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  /** "stop", "length", "max_tokens" — "length" means the reply was cut off. */
  finishReason?: string;
  /** Real charge when the provider reports one. */
  costUsd?: number;
  /** Subscription allowance consumed, when the provider reports it. */
  allowanceUsd?: number;
}

export interface LlmWireAdapter {
  /** A provider-specific request header that carries a routing session. */
  session?: { header: string; pattern: RegExp };
  build(options: LlmWireOptions): LlmWireRequest;
  parse(payload: unknown, options: { model: string }): ChatResult;
}

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Rec)
    : {};
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function result(fields: {
  text: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  finishReason?: unknown;
  costUsd?: unknown;
  allowanceUsd?: unknown;
}): ChatResult {
  const out: ChatResult = {
    text: fields.text,
    model: fields.model,
    tokensIn: fields.tokensIn,
    tokensOut: fields.tokensOut,
  };
  if (typeof fields.finishReason === "string") out.finishReason = fields.finishReason;
  const cost = optionalNumber(fields.costUsd);
  if (cost !== undefined) out.costUsd = cost;
  const allowance = optionalNumber(fields.allowanceUsd);
  if (allowance !== undefined) out.allowanceUsd = allowance;
  return out;
}

function jsonRequest(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): LlmWireRequest {
  return {
    url,
    init: { method: "POST", headers, body: JSON.stringify(body) },
  };
}

interface InternalOpenAiExtras {
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
}

function buildOpenAiRequest(
  options: LlmWireOptions,
  baseUrl: string,
  extras: InternalOpenAiExtras = {},
): LlmWireRequest {
  const base = baseUrl.replace(/\/+$/, "");
  return jsonRequest(
    `${base}/chat/completions`,
    {
      "content-type": "application/json",
      authorization: `Bearer ${options.apiKey}`,
      ...(extras.headers ?? {}),
    },
    {
      model: options.model,
      max_tokens: options.maxTokens,
      temperature: options.temperature,
      ...(extras.body ?? {}),
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: options.user },
      ],
    },
  );
}

function parseOpenAiResponse(payload: unknown, options: { model: string }): ChatResult {
  const data = rec(payload);
  const choice = rec(arr(data.choices)[0]);
  const message = rec(choice.message);
  const usage = rec(data.usage);
  const opencode = rec(usage.opencode);
  return result({
    text: str(message.content),
    model: options.model,
    tokensIn: count(usage.prompt_tokens),
    tokensOut: count(usage.completion_tokens),
    finishReason: choice.finish_reason,
    costUsd: usage.cost,
    allowanceUsd: opencode.allowance,
  });
}

function anthropicAdapter(): LlmWireAdapter {
  return {
    build(options) {
      return jsonRequest(
        options.baseUrl ?? LLM_PROVIDERS.anthropic.baseUrl,
        {
          "content-type": "application/json",
          "x-api-key": options.apiKey,
          "anthropic-version": "2023-06-01",
          // Anthropic blocks browser-origin calls unless the client opts in. The
          // header is harmless for the Worker's server-side calls.
          "anthropic-dangerous-direct-browser-access": "true",
        },
        {
          model: options.model,
          max_tokens: options.maxTokens,
          temperature: options.temperature,
          system: options.system,
          messages: [{ role: "user", content: options.user }],
        },
      );
    },
    parse(payload, options) {
      const data = rec(payload);
      const text = arr(data.content)
        .filter((part) => rec(part).type === "text")
        .map((part) => str(rec(part).text))
        .join("");
      const usage = rec(data.usage);
      return result({
        text,
        model: options.model,
        tokensIn: count(usage.input_tokens),
        tokensOut: count(usage.output_tokens),
        finishReason: data.stop_reason,
      });
    },
  };
}

function openAiCompatibleFor(provider: "deepseek" | "openai"): LlmWireAdapter {
  return {
    build(options) {
      return buildOpenAiRequest(
        options,
        options.baseUrl ?? LLM_PROVIDERS[provider].baseUrl,
      );
    },
    parse: parseOpenAiResponse,
  };
}

const openCodeAdapter: LlmWireAdapter = {
  session: {
    header: WIRE_SESSION_HEADER,
    pattern: /^[A-Za-z0-9._:-]{8,128}$/,
  },
  build(options) {
    return buildOpenAiRequest(options, options.baseUrl ?? LLM_PROVIDERS.opencode.baseUrl, {
      headers: {
        "user-agent": "jobjade/0.1",
        ...(options.session ? { [WIRE_SESSION_HEADER]: options.session } : {}),
      },
      body: options.allowThinking ? {} : { thinking: { type: "disabled" } },
    });
  },
  parse: parseOpenAiResponse,
};

export const LLM_WIRE_ADAPTERS: Record<LlmProvider, LlmWireAdapter> = {
  anthropic: anthropicAdapter(),
  opencode: openCodeAdapter,
  deepseek: openAiCompatibleFor("deepseek"),
  openai: openAiCompatibleFor("openai"),
};

/** Resolve or generate a provider routing session from incoming request headers. */
export function resolveWireSession(
  provider: LlmProvider,
  incoming: { get(name: string): string | null },
): string | undefined {
  const session = LLM_WIRE_ADAPTERS[provider].session;
  if (!session) return undefined;
  const value = incoming.get(session.header) ?? "";
  return session.pattern.test(value) ? value : crypto.randomUUID();
}
