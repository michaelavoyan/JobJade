import type { Company, Market } from "../config.ts";
import type { Job, SourceError } from "../types.ts";
import { anySignal, getRunSignal } from "../util.ts";
import { HttpError, keyForUrl, retryAfterMs, scheduler } from "../concurrency.ts";

export interface BoardOutcome {
  ident: string;
  ok: boolean;
  fetched: number;
}

/** Stable board key for per-board results, including manual/legacy firms. */
export function companyBoardKey(company: Company): string {
  return company.ident ?? company.slug ?? company.uid ?? company.name;
}

export interface IngestCtx {
  companies: Company[];
  market: Market;
  /** What the model decided to search for, used by keyword-driven feeds. */
  keywords?: string[];
  /** Fetch market-wide feeds; false for a board-only batch. */
  includeMarketFeed?: boolean;
  /** Fetch per-company board widgets; false for a feed-only pass. */
  includeCompanyBoards?: boolean;
  /** Called once for each attempted per-company target with its outcome. */
  onBoardOutcome?: (outcome: BoardOutcome) => void;
  warn: (msg: string) => void;
}

export interface SourceResult {
  jobs: Job[];
  errors: SourceError[];
}

export interface Source {
  name: string;
  /** What a person calls the platform, shown in the page. */
  label: string;
  /** A market-wide feed: absence of a posting says nothing about closure. */
  feed?: boolean;
  /**
   * Reads per-company boards. Defaults to true for non-feed sources; a source
   * with both a feed and per-company widgets sets this explicitly.
   */
  boards?: boolean;
  /** Read without a key or a tenant list, so a config written before the
   *  adapter shipped still uses it unless it says `enabled: false`. */
  defaultOn?: boolean;
  fetch(ctx: IngestCtx): Promise<SourceResult>;
}

/** Read the first defined key. Upstream renames degrade to undefined instead
 *  of throwing and taking a whole run down. */
export function pick<T = unknown>(obj: unknown, keys: string[]): T | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (v !== undefined && v !== null && v !== "") return v as T;
  }
  return undefined;
}

export function asArray<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export async function getJson(
  url: string,
  headers: Record<string, string> = {},
  key = keyForUrl(url),
  redirect: "follow" | "error" | "manual" = "follow",
): Promise<unknown> {
  return scheduler.run(
    key,
    async () => {
      const res = await fetch(url, {
        headers: { accept: "application/json", "user-agent": "JobJade/0.1", ...headers },
        redirect,
        signal: anySignal(AbortSignal.timeout(20_000), getRunSignal()),
      });
      if (!res.ok) {
        throw new HttpError(
          res.status,
          `HTTP ${res.status} ${res.statusText}`,
          retryAfterMs(res.headers.get("retry-after")),
        );
      }
      return res.json();
    },
    getRunSignal(),
  );
}

export async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  key = keyForUrl(url),
): Promise<unknown> {
  return scheduler.run(
    key,
    async () => {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "user-agent": "JobJade/0.1",
          ...headers,
        },
        body: JSON.stringify(body),
        signal: anySignal(AbortSignal.timeout(20_000), getRunSignal()),
      });
      if (!res.ok) {
        throw new HttpError(
          res.status,
          `HTTP ${res.status} ${res.statusText}`,
          retryAfterMs(res.headers.get("retry-after")),
        );
      }
      return res.json();
    },
    getRunSignal(),
  );
}

/** Parse JSON from a provider response without throwing on malformed bodies. */
export async function readJsonResponse(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}
