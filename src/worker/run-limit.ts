/**
 * A daily counter per caller, for owner-funded model requests and job feeds.
 *
 * One Durable Object instance per address holds the day and the counts, so two
 * requests cannot race past the limit. Reaching it returns 429 with the seconds
 * until UTC midnight; the client can still use its own key.
 *
 * This is abuse control, not a donation gate: nothing about support changes it.
 */

interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

interface State {
  storage: Storage;
}

interface Counts {
  day: string;
  llm: number;
  /** Reserved model tokens for the day (input estimate + output ceiling). */
  llmTokens: number;
  adzuna: number;
  jooble: number;
  usajobs: number;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function secondsUntilTomorrow(): number {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

export class RunLimit {
  private readonly state: State;

  constructor(state: State) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const kindParam = url.searchParams.get("kind");
    const kind =
      kindParam === "adzuna" || kindParam === "jooble" || kindParam === "usajobs"
        ? kindParam
        : "llm";
    const limit = Math.max(0, Number(url.searchParams.get("limit") ?? 0));
    const tokenLimit = Math.max(0, Number(url.searchParams.get("tokenLimit") ?? 0));
    const tokens = Math.max(0, Number(url.searchParams.get("tokens") ?? 0));
    const day = today();
    const stored = await this.state.storage.get<Partial<Counts>>("counts");
    const counts: Counts =
      stored?.day === day
        ? {
            day,
            llm: stored.llm ?? 0,
            llmTokens: stored.llmTokens ?? 0,
            adzuna: stored.adzuna ?? 0,
            jooble: stored.jooble ?? 0,
            usajobs: stored.usajobs ?? 0,
          }
        : { day, llm: 0, llmTokens: 0, adzuna: 0, jooble: 0, usajobs: 0 };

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

    if (limit > 0 && counts[kind] >= limit) {
      return reject(
        kind === "adzuna"
          ? "Daily Adzuna proxy limit reached for this address."
          : kind === "jooble"
            ? "Daily Jooble proxy limit reached for this address."
            : kind === "usajobs"
              ? "Daily USAJOBS proxy limit reached for this address."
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

    counts[kind]++;
    if (kind === "llm" && tokens > 0) counts.llmTokens += tokens;
    await this.state.storage.put("counts", counts);
    return Response.json({ allowed: true });
  }
}
