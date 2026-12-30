/** Shared request validation and upstream URLs for the Worker feed proxies. */
import { PROVIDER_URLS } from "./provider-directory.ts";

export interface AdzunaFeedRequest {
  country: string;
  page: number;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Validate `/api/adzuna?country=us&page=1` before touching upstream. */
export function parseAdzunaFeedQuery(params: URLSearchParams): Parsed<AdzunaFeedRequest> {
  const country = (params.get("country") ?? "").trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(country)) {
    return { ok: false, error: "country must be a two-letter code" };
  }
  const pageRaw = params.get("page") ?? "1";
  if (!/^\d+$/.test(pageRaw)) {
    return { ok: false, error: "page must be an integer from 1 to 10" };
  }
  const page = Number(pageRaw);
  if (page < 1 || page > 10) {
    return { ok: false, error: "page must be an integer from 1 to 10" };
  }
  return { ok: true, value: { country, page } };
}

export function adzunaProxyPath(request: AdzunaFeedRequest): string {
  return `/api/adzuna?country=${encodeURIComponent(request.country)}&page=${request.page}`;
}

export function adzunaUpstreamUrl(
  request: AdzunaFeedRequest,
  credentials: { appId: string; appKey: string },
): string {
  const url = new URL(
    `${PROVIDER_URLS.adzunaApi}/v1/api/jobs/${encodeURIComponent(request.country)}/search/${encodeURIComponent(String(request.page))}`,
  );
  url.searchParams.set("app_id", credentials.appId);
  url.searchParams.set("app_key", credentials.appKey);
  url.searchParams.set("results_per_page", "50");
  url.searchParams.set("content-type", "application/json");
  return url.toString();
}

export interface JoobleFeedRequest {
  keywords: string;
  location: string;
  page: number;
}

/** Validate one `/api/jooble` JSON body with the same rules upstream receives. */
export function parseJoobleFeedBody(value: unknown): Parsed<JoobleFeedRequest> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const body = value as Record<string, unknown>;
  for (const name of Object.keys(body)) {
    if (!["keywords", "location", "page"].includes(name)) {
      return { ok: false, error: "unknown field" };
    }
  }
  const keywords = typeof body.keywords === "string" ? body.keywords.trim() : "";
  const location = typeof body.location === "string" ? body.location.trim() : "";
  if (!keywords || keywords.length > 120) return { ok: false, error: "invalid keywords" };
  if (!location || location.length > 120) return { ok: false, error: "invalid location" };
  const pageRaw = body.page ?? 1;
  if (
    typeof pageRaw !== "number" ||
    !Number.isInteger(pageRaw) ||
    pageRaw < 1 ||
    pageRaw > 10
  ) {
    return { ok: false, error: "page must be an integer from 1 to 10" };
  }
  return { ok: true, value: { keywords, location, page: pageRaw } };
}

export function joobleUpstreamUrl(key: string): string {
  return `${PROVIDER_URLS.joobleApi}/api/${encodeURIComponent(key)}`;
}

export function joobleUpstreamHeaders(): Record<string, string> {
  return {
    accept: "application/json",
    "content-type": "application/json",
    "user-agent": "jobjade/0.1",
  };
}

export const USAJOBS_PAGE_SIZE = 100;
export const USAJOBS_MAX_PAGE = 5;
export const USAJOBS_MAX_KEYWORD_LENGTH = 120;

export interface UsaJobsFeedRequest {
  keyword: string;
  page: number;
}

/** Validate `/api/usajobs?keyword=...&page=1` before touching upstream. */
export function parseUsaJobsFeedQuery(params: URLSearchParams): Parsed<UsaJobsFeedRequest> {
  const keyword = (params.get("keyword") ?? "").trim();
  if (
    !keyword ||
    keyword.length > USAJOBS_MAX_KEYWORD_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(keyword)
  ) {
    return {
      ok: false,
      error: `keyword is required (1-${USAJOBS_MAX_KEYWORD_LENGTH} characters)`,
    };
  }
  const pageRaw = params.get("page") ?? "1";
  const pageError = `page must be an integer from 1 to ${USAJOBS_MAX_PAGE}`;
  if (!/^\d+$/.test(pageRaw)) return { ok: false, error: pageError };
  const page = Number(pageRaw);
  if (page < 1 || page > USAJOBS_MAX_PAGE) return { ok: false, error: pageError };
  return { ok: true, value: { keyword, page } };
}

export function usajobsProxyPath(request: UsaJobsFeedRequest): string {
  return `/api/usajobs?keyword=${encodeURIComponent(request.keyword)}&page=${request.page}`;
}

export function usajobsUpstreamUrl(request: UsaJobsFeedRequest): string {
  const url = new URL(`${PROVIDER_URLS.usajobsApi}/api/search`);
  url.searchParams.set("Keyword", request.keyword);
  url.searchParams.set("Page", String(request.page));
  url.searchParams.set("ResultsPerPage", String(USAJOBS_PAGE_SIZE));
  url.searchParams.set("WhoMayApply", "public");
  url.searchParams.set("Fields", "Full");
  return url.toString();
}

export function usajobsUpstreamHeaders(apiKey: string, userAgent: string): Record<string, string> {
  // The fetch implementation sets the required Host header from the fixed URL.
  return {
    accept: "application/json",
    "authorization-key": apiKey,
    "user-agent": userAgent,
  };
}

/** Return the proxy's missing-secret message for a 503, or null for any other failure. */
export function proxyNotConfigured(status: number, body: string): string | null {
  if (status !== 503) return null;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed?.error === "string" && /not configured/i.test(parsed.error)) {
      return parsed.error;
    }
  } catch {
    // A non-JSON 503 is an upstream failure, not a missing Worker secret.
  }
  return null;
}
