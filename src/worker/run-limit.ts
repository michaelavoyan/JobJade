/**
 * A daily counter per caller, for owner-funded model requests and job feeds.
 *
 * One Durable Object instance per address holds the day and the counts, so two
 * requests cannot race past the limit. Reaching it returns 429 with the seconds
 * until UTC midnight; the client can still use its own key.
 *
 * This is abuse control, not a donation gate: nothing about support changes it.
 */
import { feedProxyDescriptor, isFeedProxyId } from "../shared/provider-proxies.ts";

interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

interface State {
  storage: Storage;
}

interface StoredCounts {
  day?: string;
  calls?: Record<string, number>;
  /** Reserved model tokens for the day (input estimate + output ceiling). */
  llmTokens?: number;
  /** Legacy/rollback mirror: top-level per-kind counters. */
  [kind: string]: unknown;
}

interface Counts {
  day: string;
  calls: Record<string, number>;
  llmTokens: number;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function secondsUntilTomorrow(): number {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

function normalizeCounts(stored: StoredCounts | undefined, day: string): Counts {
  if (!stored || stored.day !== day) return { day, calls: {}, llmTokens: 0 };
  const calls: Record<string, number> = {};
  if (stored.calls && typeof stored.calls === "object") {
    for (const [kind, value] of Object.entries(stored.calls)) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) calls[kind] = value;
    }
  }
  for (const [kind, value] of Object.entries(stored)) {
    if (kind === "day" || kind === "calls" || kind === "llmTokens") continue;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      calls[kind] = Math.max(calls[kind] ?? 0, value);
    }
  }
  const llmTokens =
    typeof stored.llmTokens === "number" && Number.isFinite(stored.llmTokens)
      ? Math.max(0, stored.llmTokens)
      : 0;
  return { day, calls, llmTokens };
}

function storedCounts(counts: Counts): Record<string, unknown> {
  const out: Record<string, unknown> = {
    day: counts.day,
    calls: { ...counts.calls },
    llmTokens: counts.llmTokens,
  };
  // Expand/contract rollout: older Worker versions read the top-level counters.
  for (const [kind, value] of Object.entries(counts.calls)) out[kind] = value;
  return out;
}

export class RunLimit {
  private readonly state: State;

  constructor(state: State) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const kindParam = url.searchParams.get("kind") ?? "llm";
    const kind = kindParam === "llm" || isFeedProxyId(kindParam) ? kindParam : "llm";
    const limit = Math.max(0, Number(url.searchParams.get("limit") ?? 0));
    const tokenLimit = Math.max(0, Number(url.searchParams.get("tokenLimit") ?? 0));
    const tokens = Math.max(0, Number(url.searchParams.get("tokens") ?? 0));
    const day = today();
    const counts = normalizeCounts(
      await this.state.storage.get<StoredCounts>("counts"),
      day,
    );

    const retryAfter = secondsUntilTomorrow();
    const reject = (error: string) =>
      Response.json(
        { allowed: false, retryAfter, error },
        {
          status: 429,
          headers: {
            "retry-after": String(retryAfter),
            "cache-control": "no-store",
          },
        },
      );

    const used = counts.calls[kind] ?? 0;
    if (limit > 0 && used >= limit) {
      const feed = kind === "llm" ? undefined : feedProxyDescriptor(kind);
      return reject(
        feed
          ? `Daily ${feed.label} proxy limit reached for this address.`
          : `Daily free ${kind} limit reached for this address. ` +
              "Add your own key in Settings to continue without it.",
      );
    }
    if (kind === "llm" && tokenLimit > 0 && tokens > 0 && counts.llmTokens + tokens > tokenLimit) {
      return reject(
        "Daily free model token budget reached for this address. " +
          "Add your own key in Settings to continue without it.",
      );
    }

    counts.calls[kind] = used + 1;
    if (kind === "llm" && tokens > 0) counts.llmTokens += tokens;
    await this.state.storage.put("counts", storedCounts(counts));
    return Response.json({ allowed: true });
  }
}
