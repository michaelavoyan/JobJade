import { randomUUID } from "node:crypto";
import { anySignal, env, getRunSignal, numEnv, sleep, warn } from "../util.ts";
import { HttpError, retryAfterMs, scheduler } from "../concurrency.ts";
import { marketHeader } from "../config.ts";
import {
  LLM_PROVIDER_IDS,
  LLM_PROVIDERS,
  type LlmProvider,
} from "../../shared/providers.ts";

export type Provider = LlmProvider | "proxy";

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

/** OpenCode Go requires a stable session header to route efficiently. */
const OPENCODE_SESSION = randomUUID();

/**
 * Provider selection is by which key is present. OpenCode Go sits just below
 * Anthropic because it is a gateway that can serve many models.
 */
export function provider(): Provider | null {
  // Owner mode: the key lives in the Worker, never in this bundle.
  if (env("LLM_PROXY")) return "proxy";
  for (const id of LLM_PROVIDER_IDS) {
    if (env(LLM_PROVIDERS[id].envKey)) return id;
  }
  return null;
}

function baseUrl(id: LlmProvider): string {
  const info = LLM_PROVIDERS[id];
  return (info.baseUrlEnv ? env(info.baseUrlEnv) : undefined) ?? info.baseUrl;
}

export function requireModel(): string {
  const model = env("LLM_MODEL");
  if (!model) {
    throw new Error(
      "LLM_MODEL is not set. Add it to .env (see .env.example). " +
        "No default is assumed because a wrong model id fails at request time, not at startup.",
    );
  }
  return model;
}

/**
 * Scoring is a measurement, not a writing task, so the default is greedy.
 *
 * Some reasoning models reject any temperature but their own default; set
 * LLM_TEMPERATURE to that value when the provider answers 400.
 */
function temperature(): number {
  const n = Number(env("LLM_TEMPERATURE") ?? 0);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * Reasoning models spend output tokens on hidden thinking before writing the
 * answer. Too small a budget yields an empty reply, which looks like a broken
 * model rather than a truncated one.
 */
export function maxOutputTokens(): number {
  const n = Number(env("LLM_MAX_TOKENS") ?? 4096);
  return Number.isFinite(n) && n > 0 ? Math.min(32_000, Math.round(n)) : 4096;
}

/** The request dies with the run or the upload that started it. */
function requestSignal(extra?: AbortSignal): AbortSignal | undefined {
  return anySignal(extra, getRunSignal());
}

/**
 * One model request occupies an `llm` slot; retry sleeps do not. The timeout
 * starts only when the slot is acquired: creating it before the scheduler
 * queue charged queued requests for queue time and aborted them in bursts.
 */
function llmFetch(input: string, init: RequestInit): Promise<Response> {
  const external = init.signal ?? undefined;
  const cancel = anySignal(external, getRunSignal());
  return scheduler.run(
    "llm",
    async () => {
      const timeoutMs = Math.max(1, numEnv("LLM_TIMEOUT_MS", 120_000));
      const signal = anySignal(AbortSignal.timeout(timeoutMs), external, getRunSignal());
      const res = await fetch(input, { ...init, signal });
      if (!res.ok) {
        // Throwing inside the scheduled task lets the scheduler see 429/5xx,
        // halve this key's limit and pause it instead of treating the HTTP
        // error response as a success and hammering the provider.
        const body = (await res.text()).slice(0, 300);
        throw new HttpError(
          res.status,
          `HTTP ${res.status}: ${body}`,
          retryAfterMs(res.headers.get("retry-after")),
        );
      }
      return res;
    },
    cancel,
  );
}

/** OpenCode Go reasoning models can spend an entire JSON budget on hidden
 * reasoning and return empty content. Disable thinking by default; set
 * LLM_THINKING=enabled to keep the provider default. */
function openCodeThinking(): Record<string, unknown> {
  const value = (env("LLM_THINKING") ?? "disabled").trim().toLowerCase();
  if (value === "enabled" || value === "on" || value === "default") return {};
  return { thinking: { type: "disabled" } };
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if ((err as Error).name === "AbortError" || getRunSignal()?.aborted) throw err;
      const message = String((err as Error).message ?? "");
      const retryable =
        /\b(429|500|502|503|504|overloaded|timeout)\b|load failed|failed to fetch|networkerror|network request failed|fetch failed|econnreset|enotfound/i.test(
          message,
        );
      if (!retryable || i === attempts - 1) throw err;
      await sleep(800 * (i + 1));
    }
  }
  throw last;
}

export async function chat(
  system: string,
  user: string,
  maxTokens = maxOutputTokens(),
  opts: { signal?: AbortSignal } = {},
): Promise<ChatResult> {
  const p = provider();
  if (!p) {
    throw new Error(
      "No LLM key. Set OPENCODE_API_KEY, ANTHROPIC_API_KEY, DEEPSEEK_API_KEY or OPENAI_API_KEY in .env",
    );
  }
  if (p === "proxy") {
    const call = async (budget: number): Promise<ChatResult> => {
      const res = await withRetry(() =>
        llmFetch("/api/llm", {
          method: "POST",
          // The owner proxy forwards this to OpenCode Go, which routes on it.
          headers: {
            "content-type": "application/json",
            "x-opencode-session": OPENCODE_SESSION,
            ...marketHeader(),
          },
          body: JSON.stringify({ system, user, maxTokens: budget }),
          signal: opts.signal,
        }),
      );
      if (!res.ok) {
        throw new HttpError(
          res.status,
          `llm proxy HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`,
          retryAfterMs(res.headers.get("retry-after")),
        );
      }
      return (await res.json()) as ChatResult;
    };
    let budget = maxTokens;
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await call(budget);
      if (result.text.trim()) return result;
      if (result.tokensOut === 0 && result.finishReason !== "length") return result;
      if (budget >= 32_000) {
        throw new Error(
          `${result.model || "the model"} returned no content even with a ${budget}-token budget. ` +
            "Try a different LLM_MODEL.",
        );
      }
      budget = Math.min(32_000, budget * 2);
      warn(`${result.model || "the model"} answered with reasoning only; retrying with ${budget} output tokens`);
    }
    throw new Error("the model returned no content after three attempts");
  }
  const model = requireModel();

  const call = (budget: number): Promise<ChatResult> =>
    p === "anthropic"
      ? anthropic(system, user, model, budget, opts.signal)
      : p === "opencode"
        ? openAiCompatible({
            label: "opencode",
            baseUrl: baseUrl("opencode"),
            apiKey: env(LLM_PROVIDERS.opencode.envKey)!,
            model,
            system,
            user,
            maxTokens: budget,
            signal: opts.signal,
            extraHeaders: {
              "user-agent": "jobjade/0.1",
              "x-opencode-session": OPENCODE_SESSION,
            },
            extraBody: openCodeThinking(),
            reportsCost: true,
          })
        : p === "deepseek"
          ? openAiCompatible({
              label: "deepseek",
              baseUrl: baseUrl("deepseek"),
              apiKey: env(LLM_PROVIDERS.deepseek.envKey)!,
              model,
              system,
              user,
              maxTokens: budget,
              signal: opts.signal,
            })
          : openAiCompatible({
              label: "openai",
              baseUrl: baseUrl("openai"),
              apiKey: env(LLM_PROVIDERS.openai.envKey)!,
              model,
              system,
              user,
              maxTokens: budget,
              signal: opts.signal,
            });

  // Reasoning models can spend the whole budget thinking and answer with
  // nothing. Escalating the budget is cheaper and more reliable than failing,
  // and far better than silently treating an empty reply as "no match".
  let budget = maxTokens;
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await call(budget);
    if (result.text.trim()) return result;
    // Truncated while thinking is not an empty answer: the budget was too
    // small. Usage is unreliable here (some providers report 0 on a cut), so
    // the finish reason decides.
    if (result.tokensOut === 0 && result.finishReason !== "length") return result;
    if (budget >= 32_000) {
      throw new Error(
        `${result.model} returned no content even with a ${budget}-token budget. ` +
          "Try a different LLM_MODEL.",
      );
    }
    budget = Math.min(32_000, budget * 2);
    warn(`${result.model} answered with reasoning only; retrying with ${budget} output tokens`);
  }
  throw new Error(`${model} returned no content after three attempts`);
}

async function anthropic(
  system: string,
  user: string,
  model: string,
  maxTokens: number,
  extraSignal?: AbortSignal,
): Promise<ChatResult> {
  const res = await withRetry(() =>
    llmFetch(LLM_PROVIDERS.anthropic.baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env(LLM_PROVIDERS.anthropic.envKey)!,
        "anthropic-version": "2023-06-01",
        // Anthropic blocks browser-origin calls unless the client opts in. The
        // key belongs to the person using the page and never touches a server.
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature: temperature(),
        system,
        messages: [{ role: "user", content: user }],
      }),
      signal: extraSignal,
    }),
  );
  if (!res.ok) {
    throw new HttpError(
      res.status,
      `anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`,
      retryAfterMs(res.headers.get("retry-after")),
    );
  }
  const data = (await res.json()) as {
    content?: { type: string; text?: string }[];
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const text = (data.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("");
  return {
    text,
    model,
    tokensIn: data.usage?.input_tokens ?? 0,
    tokensOut: data.usage?.output_tokens ?? 0,
    finishReason: data.stop_reason,
  };
}

/** Shared by DeepSeek, OpenAI and OpenCode Go: same request and response shape. */
async function openAiCompatible(opts: {
  label: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  signal?: AbortSignal;
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  reportsCost?: boolean;
}): Promise<ChatResult> {
  const url = opts.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const res = await withRetry(() =>
    llmFetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${opts.apiKey}`,
        ...(opts.extraHeaders ?? {}),
      },
      signal: opts.signal,
      body: JSON.stringify({
        model: opts.model,
        max_tokens: opts.maxTokens,
        temperature: temperature(),
        ...(opts.extraBody ?? {}),
        messages: [
          { role: "system", content: opts.system },
          { role: "user", content: opts.user },
        ],
      }),
    }),
  );
  if (!res.ok) {
    throw new HttpError(
      res.status,
      `${opts.label} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`,
      retryAfterMs(res.headers.get("retry-after")),
    );
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[];
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      cost?: number;
      opencode?: { allowance?: number };
    };
  };
  return {
    text: data.choices?.[0]?.message?.content ?? "",
    model: opts.model,
    tokensIn: data.usage?.prompt_tokens ?? 0,
    tokensOut: data.usage?.completion_tokens ?? 0,
    finishReason: data.choices?.[0]?.finish_reason,
    costUsd: opts.reportsCost ? data.usage?.cost : undefined,
    allowanceUsd: data.usage?.opencode?.allowance,
  };
}

/**
 * Coarse, clearly-labelled estimate. Override with LLM_PRICE_IN / LLM_PRICE_OUT
 * (USD per million tokens). Check your provider's current pricing; these are
 * only good enough to spot a runaway bill.
 */
export function estimateCost(tokensIn: number, tokensOut: number): number {
  const p = provider();
  const defaults =
    p === "openai"
      ? { in: 0.5, out: 1.5 }
      : p === "deepseek"
        ? { in: 0.3, out: 1.2 }
        : { in: 3, out: 15 };
  const inPrice = Number(env("LLM_PRICE_IN") ?? defaults.in);
  const outPrice = Number(env("LLM_PRICE_OUT") ?? defaults.out);
  const cost = (tokensIn / 1e6) * inPrice + (tokensOut / 1e6) * outPrice;
  if (cost > 5) warn(`unusually high estimated scoring cost: $${cost.toFixed(2)}`);
  return cost;
}
