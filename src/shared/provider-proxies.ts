/** Shared request validation, upstream metadata and descriptors for feed proxies. */
import { PROVIDER_URLS } from "./provider-directory.ts";

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export const FEED_NOT_CONFIGURED_CODE = "feed_not_configured";

export const USAJOBS_PAGE_SIZE = 100;
export const USAJOBS_MAX_PAGE = 5;
export const USAJOBS_MAX_KEYWORD_LENGTH = 120;

export const FEED_PROXY_IDS = ["adzuna", "jooble", "usajobs"] as const;
export type FeedProxyId = (typeof FEED_PROXY_IDS)[number];

export type FeedCredentialKey =
  | "ADZUNA_APP_ID"
  | "ADZUNA_APP_KEY"
  | "JOOBLE_KEY"
  | "USAJOBS_API_KEY"
  | "USAJOBS_USER_AGENT";

export type FeedDailyLimitEnv =
  | "OWNER_ADZUNA_DAILY"
  | "OWNER_JOOBLE_DAILY"
  | "OWNER_USAJOBS_DAILY";

export type FeedRuntimeConfigKey = "OWNER_ADZUNA_COUNTRIES";

export interface FeedProxyRuntimeConfig {
  get(name: FeedRuntimeConfigKey): string | undefined;
}

export type FeedProxyCredentials = Readonly<Record<string, string>>;

export interface FeedProxyInput {
  params: URLSearchParams;
  body?: unknown;
}

export interface FeedProxyUpstreamRequest {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
}

export interface FeedProxyPaging {
  env: string;
  default: number;
  max: number;
  /** Number of raw upstream items on a full page; shorter pages end paging. */
  pageSize: number;
}

export interface FeedProxySchedulerDefaults {
  start: number;
  min: number;
  max: number;
}

export type FeedProxyAuthorization =
  | { ok: true }
  | { ok: false; status: number; error: string; reason?: string };

export interface FeedProxyDescriptor<TRequest> {
  id: FeedProxyId;
  label: string;
  route: string;
  method: "GET" | "POST";
  /** Engine env flag set by the hosted web worker to route through the proxy. */
  proxyEnv: string;
  schedulerKey: string;
  scheduler: FeedProxySchedulerDefaults;
  credentials: readonly FeedCredentialKey[];
  dailyLimitEnv: FeedDailyLimitEnv;
  dailyLimitDefault: number;
  paging: FeedProxyPaging;
  maxBodyBytes?: number;
  parse(input: FeedProxyInput): Parsed<TRequest>;
  authorize?(request: TRequest, config: FeedProxyRuntimeConfig): FeedProxyAuthorization;
  proxyPath(request: TRequest): string;
  upstream(request: TRequest, credentials: FeedProxyCredentials): FeedProxyUpstreamRequest;
}

export type FeedProxyResolveResult =
  | { ok: true; upstream: FeedProxyUpstreamRequest }
  | { ok: false; status: number; error: string; reason?: string };

/** Runtime-erased descriptor consumed by the generic Worker feed proxy. */
export interface WorkerFeedProxyDescriptor {
  id: FeedProxyId;
  label: string;
  route: string;
  method: "GET" | "POST";
  proxyEnv: string;
  schedulerKey: string;
  scheduler: FeedProxySchedulerDefaults;
  credentials: readonly FeedCredentialKey[];
  dailyLimitEnv: FeedDailyLimitEnv;
  dailyLimitDefault: number;
  paging: FeedProxyPaging;
  maxBodyBytes?: number;
  resolveRequest(
    input: FeedProxyInput,
    credentials: FeedProxyCredentials,
    config: FeedProxyRuntimeConfig,
  ): FeedProxyResolveResult;
}

export interface AdzunaFeedRequest {
  country: string;
  page: number;
}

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

export function joobleProxyPath(): string {
  return "/api/jooble";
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

/** Return the proxy's missing-secret message for a machine-readable 503, or null. */
export function proxyNotConfigured(status: number, body: string): string | null {
  if (status !== 503) return null;
  try {
    const parsed = JSON.parse(body) as { code?: unknown; error?: unknown };
    if (parsed.code === FEED_NOT_CONFIGURED_CODE && typeof parsed.error === "string") {
      return parsed.error;
    }
  } catch {
    // A non-JSON 503 is an upstream failure, not a missing Worker secret.
  }
  return null;
}

function feedCredential(credentials: FeedProxyCredentials, key: FeedCredentialKey): string {
  const value = credentials[key];
  if (!value) throw new Error(`missing feed credential ${key}`);
  return value;
}

function allowedAdzunaCountries(raw: string | undefined): Set<string> | null {
  const value = raw ?? "us";
  const countries = value
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (!countries.length || countries.some((entry) => !/^[a-z]{2}$/.test(entry))) return null;
  return new Set(countries);
}

const FEED_SCHEDULER_DEFAULTS: FeedProxySchedulerDefaults = { start: 2, min: 1, max: 4 };

export const ADZUNA_FEED_PROXY: FeedProxyDescriptor<AdzunaFeedRequest> = {
  id: "adzuna",
  label: "Adzuna",
  route: "/api/adzuna",
  method: "GET",
  proxyEnv: "ADZUNA_PROXY",
  schedulerKey: "adzuna",
  scheduler: FEED_SCHEDULER_DEFAULTS,
  credentials: ["ADZUNA_APP_ID", "ADZUNA_APP_KEY"],
  dailyLimitEnv: "OWNER_ADZUNA_DAILY",
  dailyLimitDefault: 300,
  paging: { env: "ADZUNA_PAGES", default: 3, max: 10, pageSize: 50 },
  parse: ({ params }) => parseAdzunaFeedQuery(params),
  authorize(request, config) {
    const countries = allowedAdzunaCountries(config.get("OWNER_ADZUNA_COUNTRIES"));
    if (!countries) {
      return {
        ok: false,
        status: 503,
        error: "Adzuna feed routing is not configured",
        reason: "OWNER_ADZUNA_COUNTRIES",
      };
    }
    if (!countries.has(request.country)) {
      return { ok: false, status: 400, error: "country is not enabled for this feed" };
    }
    return { ok: true };
  },
  proxyPath: adzunaProxyPath,
  upstream(request, credentials) {
    return {
      url: adzunaUpstreamUrl(request, {
        appId: feedCredential(credentials, "ADZUNA_APP_ID"),
        appKey: feedCredential(credentials, "ADZUNA_APP_KEY"),
      }),
      method: "GET",
      headers: { accept: "application/json", "user-agent": "jobjade/0.1" },
    };
  },
};

export const JOOBLE_FEED_PROXY: FeedProxyDescriptor<JoobleFeedRequest> = {
  id: "jooble",
  label: "Jooble",
  route: "/api/jooble",
  method: "POST",
  proxyEnv: "JOOBLE_PROXY",
  schedulerKey: "jooble",
  scheduler: FEED_SCHEDULER_DEFAULTS,
  credentials: ["JOOBLE_KEY"],
  dailyLimitEnv: "OWNER_JOOBLE_DAILY",
  dailyLimitDefault: 100,
  paging: { env: "JOOBLE_PAGES", default: 2, max: 10, pageSize: 20 },
  maxBodyBytes: 2048,
  parse: ({ body }) => parseJoobleFeedBody(body),
  proxyPath: () => joobleProxyPath(),
  upstream(request, credentials) {
    return {
      url: joobleUpstreamUrl(feedCredential(credentials, "JOOBLE_KEY")),
      method: "POST",
      headers: joobleUpstreamHeaders(),
      body: JSON.stringify(request),
    };
  },
};

export const USAJOBS_FEED_PROXY: FeedProxyDescriptor<UsaJobsFeedRequest> = {
  id: "usajobs",
  label: "USAJOBS",
  route: "/api/usajobs",
  method: "GET",
  proxyEnv: "USAJOBS_PROXY",
  schedulerKey: "usajobs",
  scheduler: FEED_SCHEDULER_DEFAULTS,
  credentials: ["USAJOBS_API_KEY", "USAJOBS_USER_AGENT"],
  dailyLimitEnv: "OWNER_USAJOBS_DAILY",
  dailyLimitDefault: 100,
  paging: { env: "USAJOBS_PAGES", default: 2, max: USAJOBS_MAX_PAGE, pageSize: USAJOBS_PAGE_SIZE },
  parse: ({ params }) => parseUsaJobsFeedQuery(params),
  proxyPath: usajobsProxyPath,
  upstream(request, credentials) {
    return {
      url: usajobsUpstreamUrl(request),
      method: "GET",
      headers: usajobsUpstreamHeaders(
        feedCredential(credentials, "USAJOBS_API_KEY"),
        feedCredential(credentials, "USAJOBS_USER_AGENT"),
      ),
    };
  },
};

function workerDescriptor<TRequest>(
  descriptor: FeedProxyDescriptor<TRequest>,
): WorkerFeedProxyDescriptor {
  return {
    id: descriptor.id,
    label: descriptor.label,
    route: descriptor.route,
    method: descriptor.method,
    proxyEnv: descriptor.proxyEnv,
    schedulerKey: descriptor.schedulerKey,
    scheduler: descriptor.scheduler,
    credentials: descriptor.credentials,
    dailyLimitEnv: descriptor.dailyLimitEnv,
    dailyLimitDefault: descriptor.dailyLimitDefault,
    paging: descriptor.paging,
    ...(descriptor.maxBodyBytes !== undefined ? { maxBodyBytes: descriptor.maxBodyBytes } : {}),
    resolveRequest(input, credentials, config) {
      const parsed = descriptor.parse(input);
      if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
      if (descriptor.authorize) {
        const authorized = descriptor.authorize(parsed.value, config);
        if (!authorized.ok) return authorized;
      }
      return { ok: true, upstream: descriptor.upstream(parsed.value, credentials) };
    },
  };
}

export const FEED_PROXY_DESCRIPTORS: readonly WorkerFeedProxyDescriptor[] = [
  workerDescriptor(ADZUNA_FEED_PROXY),
  workerDescriptor(JOOBLE_FEED_PROXY),
  workerDescriptor(USAJOBS_FEED_PROXY),
];

export function isFeedProxyId(value: string): value is FeedProxyId {
  return (FEED_PROXY_IDS as readonly string[]).includes(value);
}

export function feedProxyDescriptor(
  id: string,
  descriptors: readonly WorkerFeedProxyDescriptor[] = FEED_PROXY_DESCRIPTORS,
): WorkerFeedProxyDescriptor | undefined {
  return descriptors.find((descriptor) => descriptor.id === id);
}

export function feedProxyByRoute(
  pathname: string,
  descriptors: readonly WorkerFeedProxyDescriptor[] = FEED_PROXY_DESCRIPTORS,
): WorkerFeedProxyDescriptor | undefined {
  return descriptors.find((descriptor) => descriptor.route === pathname);
}
