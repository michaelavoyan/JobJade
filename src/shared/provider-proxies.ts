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
    `${PROVIDER_URLS.adzunaApi}/v1/api/jobs/${request.country}/search/${request.page}`,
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

export function joobleRequestPayload(request: JoobleFeedRequest): JoobleFeedRequest {
  return { keywords: request.keywords, location: request.location, page: request.page };
}
