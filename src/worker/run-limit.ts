/**
 * A daily counter per caller, for owner-funded model and search requests.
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
  search: number;
  adzuna: number;
  jooble: number;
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
      kindParam === "search" || kindParam === "adzuna" || kindParam === "jooble"
        ? kindParam
        : "llm";
    const limit = Math.max(0, Number(url.searchParams.get("limit") ?? 0));
    const day = today();
    const stored = await this.state.storage.get<Partial<Counts>>("counts");
    const counts: Counts =
      stored?.day === day
        ? {
            day,
            llm: stored.llm ?? 0,
            search: stored.search ?? 0,
            adzuna: stored.adzuna ?? 0,
            jooble: stored.jooble ?? 0,
          }
        : { day, llm: 0, search: 0, adzuna: 0, jooble: 0 };

    if (limit > 0 && counts[kind] >= limit) {
      return Response.json(
        {
          allowed: false,
          retryAfter: secondsUntilTomorrow(),
          error:
            kind === "adzuna"
              ? "Daily Adzuna proxy limit reached for this address."
              : kind === "jooble"
                ? "Daily Jooble proxy limit reached for this address."
                : `Daily free ${kind} limit reached for this address. ` +
                  "Add your own key in Settings to continue without it.",
        },
        { status: 429, headers: { "retry-after": String(secondsUntilTomorrow()) } },
      );
    }

    counts[kind]++;
    await this.state.storage.put("counts", counts);
    return Response.json({ allowed: true });
  }
}
