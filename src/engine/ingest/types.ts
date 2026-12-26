import { normalizeHibobTenant, parseWorkdaySlug } from "../boards.ts";
import type { Company, Market } from "../config.ts";
import type { Job, SourceError } from "../types.ts";
import { anySignal, getRunSignal } from "../util.ts";
import { HttpError, keyForUrl, retryAfterMs, scheduler } from "../concurrency.ts";

export interface IngestCtx {
  companies: Company[];
  market: Market;
  /** What the model decided to search for, used by keyword-driven feeds. */
  keywords?: string[];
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
): Promise<unknown> {
  return scheduler.run(
    key,
    async () => {
      const res = await fetch(url, {
        headers: { accept: "application/json", "user-agent": "JobJade/0.1", ...headers },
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

/** Central place so `dump` and the adapters cannot drift apart. */
export function apiUrl(company: Company): string {
  switch (company.source) {
    case "comeet":
      return `https://www.comeet.co/careers-api/2.0/company/${encodeURIComponent(company.uid ?? "")}/positions?token=${encodeURIComponent(company.token ?? "")}&details=true`;
    case "greenhouse":
      return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(company.slug ?? "")}/jobs?content=true`;
    case "lever":
      return `https://api.lever.co/v0/postings/${encodeURIComponent(company.slug ?? "")}?mode=json`;
    case "ashby":
      return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(company.slug ?? "")}?includeCompensation=true`;
    case "workable":
      return `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(company.slug ?? "")}?details=true`;
    case "hibob": {
      const tenant = normalizeHibobTenant(company.slug ?? "");
      return tenant ? `https://${tenant}.careers.hibob.com/api/job-ad` : "";
    }
    case "remoteok":
      return "https://remoteok.com/api";
    case "smartrecruiters":
      return `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(company.slug ?? "")}/postings?limit=100`;
    case "workday": {
      const board = parseWorkdaySlug(company.slug ?? "");
      return board
        ? `https://${board.host}/wday/cxs/${encodeURIComponent(board.tenant)}/${encodeURIComponent(board.site)}/jobs`
        : "";
    }
    default:
      return "";
  }
}
