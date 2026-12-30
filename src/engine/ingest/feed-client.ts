import type { Job } from "../types.ts";
import type { SourceResult } from "./types.ts";
import { proxyNotConfigured, type FeedProxyDescriptor } from "../../shared/provider-proxies.ts";
import { anySignal, env, getRunSignal, numEnv } from "../util.ts";
import { HttpError, retryAfterMs, scheduler } from "../concurrency.ts";

const MAX_FEED_KEYWORDS = 4;

export class FeedNotConfigured extends Error {
  readonly feedId: string;

  constructor(feedId: string, message: string) {
    super(message);
    this.name = "FeedNotConfigured";
    this.feedId = feedId;
  }
}

export interface FeedPageData {
  jobs: Job[];
  rawCount: number;
}

export interface FeedQueryPlan<TRequest> {
  /** Keyword shown in per-page errors; omit for a single non-keyword feed. */
  label?: string;
  requestFor(page: number): TRequest;
}

export interface CollectFeedPagesOptions<TRequest> {
  descriptor: FeedProxyDescriptor<TRequest>;
  queries: readonly FeedQueryPlan<TRequest>[];
  mapPage(data: unknown): FeedPageData;
  warn: (message: string) => void;
}

function localCredentials<TRequest>(
  descriptor: FeedProxyDescriptor<TRequest>,
): Record<string, string> | null {
  const credentials: Record<string, string> = {};
  for (const key of descriptor.credentials) {
    const value = env(key);
    if (!value) return null;
    credentials[key] = value;
  }
  return credentials;
}

/** True when hosted proxy mode is enabled or every local credential exists. */
export function feedConfigured<TRequest>(descriptor: FeedProxyDescriptor<TRequest>): boolean {
  return Boolean(env(descriptor.proxyEnv)) || localCredentials(descriptor) !== null;
}

export function feedNotConfiguredWarning<TRequest>(
  descriptor: FeedProxyDescriptor<TRequest>,
): string {
  return `${descriptor.id}: ${descriptor.label} credentials are not configured; skipped`;
}

export function planFeedKeywords(keywords: string[] | undefined): string[] {
  const planned: string[] = [];
  const seen = new Set<string>();
  for (const raw of keywords ?? []) {
    const word = raw.trim();
    if (!word || seen.has(word)) continue;
    seen.add(word);
    planned.push(word);
    if (planned.length === MAX_FEED_KEYWORDS) break;
  }
  return planned;
}

export function feedPageLimit<TRequest>(descriptor: FeedProxyDescriptor<TRequest>): number {
  const requested = Math.trunc(numEnv(descriptor.paging.env, descriptor.paging.default));
  return Math.min(descriptor.paging.max, Math.max(1, requested));
}

async function fetchFeedPage<TRequest>(
  descriptor: FeedProxyDescriptor<TRequest>,
  request: TRequest,
): Promise<unknown> {
  if (env(descriptor.proxyEnv)) {
    const path = descriptor.proxyPath(request);
    const headers: Record<string, string> = { accept: "application/json" };
    let body: string | undefined;
    if (descriptor.method === "POST") {
      headers["content-type"] = "application/json";
      body = JSON.stringify(request);
    }
    return scheduler.run(
      descriptor.schedulerKey,
      async () => {
        const res = await fetch(path, {
          method: descriptor.method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: anySignal(AbortSignal.timeout(20_000), getRunSignal()),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          const notConfigured = proxyNotConfigured(res.status, text);
          if (notConfigured) throw new FeedNotConfigured(descriptor.id, notConfigured);
          throw new HttpError(
            res.status,
            `${descriptor.id} proxy HTTP ${res.status}: ${text.slice(0, 300)}`,
            retryAfterMs(res.headers.get("retry-after")),
          );
        }
        return res.json();
      },
      getRunSignal(),
    );
  }

  const credentials = localCredentials(descriptor);
  if (!credentials) {
    throw new FeedNotConfigured(
      descriptor.id,
      `${descriptor.label} credentials are not configured`,
    );
  }
  const upstream = descriptor.upstream(request, credentials);
  return scheduler.run(
    descriptor.schedulerKey,
    async () => {
      const res = await fetch(upstream.url, {
        method: upstream.method,
        headers: upstream.headers,
        ...(upstream.body !== undefined ? { body: upstream.body } : {}),
        redirect: "manual",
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

/**
 * Shared keyword/page loop for keyed feeds. Paging stops on the raw upstream
 * page size, so one malformed row cannot hide later pages; overlapping pages
 * are deduped by job id. A missing proxy secret skips with a warning, while
 * other page failures are recorded and end only that query's paging.
 */
export async function collectFeedPages<TRequest>(
  options: CollectFeedPagesOptions<TRequest>,
): Promise<SourceResult> {
  const { descriptor, queries, mapPage, warn } = options;
  const errors: SourceResult["errors"] = [];
  const jobs: Job[] = [];
  const seen = new Set<string>();
  const pages = feedPageLimit(descriptor);

  for (const query of queries) {
    for (let page = 1; page <= pages; page++) {
      try {
        const data = await fetchFeedPage(descriptor, query.requestFor(page));
        const mapped = mapPage(data);
        for (const job of mapped.jobs) {
          if (seen.has(job.id)) continue;
          seen.add(job.id);
          jobs.push(job);
        }
        if (mapped.rawCount < descriptor.paging.pageSize) break;
      } catch (err) {
        if (err instanceof FeedNotConfigured) {
          warn(`${descriptor.id}: ${err.message}; skipped`);
          return { jobs, errors };
        }
        const prefix = query.label ? `${query.label} ` : "";
        errors.push({
          source: descriptor.id,
          message: `${prefix}page ${page}: ${(err as Error).message}`,
        });
        break;
      }
    }
  }

  return { jobs, errors };
}
