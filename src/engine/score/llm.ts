import { randomUUID } from "node:crypto";
import { anySignal, env, getRunSignal, numEnv, sleep, warn } from "../util.ts";
import { HttpError, retryAfterMs, scheduler } from "../concurrency.ts";
import { marketHeader } from "../config.ts";
import { LLM_WIRE_ADAPTERS, WIRE_SESSION_HEADER } from "../../shared/llm-wire.ts";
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

/** Stable routing session for providers that advertise a session header. */
const WIRE_SESSION = randomUUID();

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

/** Reasoning models can spend an entire JSON budget on hidden reasoning and
 * return empty content. Disable thinking by default; set LLM_THINKING=enabled
 * to keep the provider default. */
function allowProviderThinking(): boolean {
  const value = (env("LLM_THINKING") ?? "disabled").trim().toLowerCase();
  return value === "enabled" || value === "on" || value === "default";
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
      `No LLM key. Set ${LLM_PROVIDER_IDS.map((id) => LLM_PROVIDERS[id].envKey).join(", ")} in .env`,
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
            [WIRE_SESSION_HEADER]: WIRE_SESSION,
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
    callProvider(p, model, system, user, budget, opts.signal);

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

async function callProvider(
  provider: LlmProvider,
  model: string,
  system: string,
  user: string,
  maxTokens: number,
  signal?: AbortSignal,
): Promise<ChatResult> {
  const adapter = LLM_WIRE_ADAPTERS[provider];
  const request = adapter.build({
    apiKey: env(LLM_PROVIDERS[provider].envKey)!,
    baseUrl: baseUrl(provider),
    model,
    system,
    user,
    maxTokens,
    temperature: temperature(),
    session: WIRE_SESSION,
    allowThinking: allowProviderThinking(),
  });
  const res = await withRetry(() =>
    llmFetch(request.url, { ...request.init, signal }),
  );
  return adapter.parse(await res.json(), { model });
}

/**
 * Coarse, clearly-labelled estimate. Override with LLM_PRICE_IN / LLM_PRICE_OUT
 * (USD per million tokens). Check your provider's current pricing; these are
 * only good enough to spot a runaway bill.
 */
export function estimateCost(tokensIn: number, tokensOut: number): number {
  const p = provider();
  const defaults =
    p !== null && p !== "proxy" ? LLM_PROVIDERS[p].pricing : { input: 3, output: 15 };
  const inPrice = Number(env("LLM_PRICE_IN") ?? defaults.input);
  const outPrice = Number(env("LLM_PRICE_OUT") ?? defaults.output);
  const cost = (tokensIn / 1e6) * inPrice + (tokensOut / 1e6) * outPrice;
  if (cost > 5) warn(`unusually high estimated scoring cost: $${cost.toFixed(2)}`);
  return cost;
}
