/**
 * Browser-safe provider metadata shared by the Worker, CSP builder and engine.
 *
 * Canonical roots, domains, host/tenant rules and CSP origins live here; a
 * provider added here gets its origins, ATS proxy routes and identity rules
 * without editing generic Worker, engine or security-header code.
 */
import { LLM_PROVIDER_IDS, LLM_PROVIDERS } from "./providers.ts";

/** Provider registrable domains/suffixes shared by adapters and routes. */
export const PROVIDER_DOMAINS = {
  workable: "workable.com",
  comeet: "comeet.com",
  hibobCareers: "careers.hibob.com",
  workday: "myworkdayjobs.com",
  supabase: "supabase.co",
} as const;

/** Fixed upstream roots used by provider adapters and CSP metadata. */
export const PROVIDER_URLS = {
  adzunaApi: "https://api.adzuna.com",
  joobleApi: "https://jooble.org",
  usajobsApi: "https://data.usajobs.gov",
  workableJobs: `https://jobs.${PROVIDER_DOMAINS.workable}`,
  workableApply: `https://apply.${PROVIDER_DOMAINS.workable}`,
  smartRecruitersApi: "https://api.smartrecruiters.com",
  smartRecruitersJobs: "https://jobs.smartrecruiters.com",
  comeetApi: "https://www.comeet.co",
  comeetWeb: `https://www.${PROVIDER_DOMAINS.comeet}`,
  greenhouseApi: "https://boards-api.greenhouse.io",
  greenhouseWeb: "https://boards.greenhouse.io",
  greenhouseJobBoards: "https://job-boards.greenhouse.io",
  leverApi: "https://api.lever.co",
  leverJobs: "https://jobs.lever.co",
  ashbyApi: "https://api.ashbyhq.com",
  ashbyJobs: "https://jobs.ashbyhq.com",
  remoteokApi: "https://remoteok.com",
  usaspendingApi: "https://api.usaspending.gov",
  usaspendingWeb: "https://www.usaspending.gov",
  israelRegistry: "https://data.gov.il",
  nyRegistry: "https://data.ny.gov",
  txRegistry: "https://data.texas.gov",
  israelHighTech: "https://www.israelhightech.com",
  wikipedia: "https://en.wikipedia.org",
} as const;

/** Hostname of a canonical URL constant. */
export function urlHost(url: string): string {
  return new URL(url).hostname;
}

/** Canonical HiBob tenant rule; empty or malformed values are rejected. */
export function normalizeHibobTenant(value: string): string | null {
  const tenant = value.trim().toLowerCase();
  if (tenant.length > 63) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(tenant)) return null;
  return tenant;
}

export function hibobProviderUrl(tenant: string, path = "/"): string {
  const safe = normalizeHibobTenant(tenant);
  if (!safe) return "";
  return `https://${safe}.${PROVIDER_DOMAINS.hibobCareers}${path}`;
}

/** The tenant owned by a HiBob careers hostname, or null when not HiBob. */
export function parseHibobCareersHost(host: string): string | null {
  const suffix = `.${PROVIDER_DOMAINS.hibobCareers}`;
  const normalized = host.toLowerCase();
  if (!normalized.endsWith(suffix)) return null;
  return normalizeHibobTenant(normalized.slice(0, -suffix.length));
}

/** Comeet hosts include the apex and company/content subdomains, never lookalikes. */
export function isComeetHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return (
    normalized === PROVIDER_DOMAINS.comeet ||
    normalized.endsWith(`.${PROVIDER_DOMAINS.comeet}`)
  );
}

export interface WorkdayHostParts {
  host: string;
  tenant: string;
  pod: string;
}

const WORKDAY_HOST = new RegExp(
  `^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\\.(wd\\d+)\\.${PROVIDER_DOMAINS.workday.replaceAll(".", "\\.")}$`,
);

/** Canonical Workday host rule shared by the board parser and Worker route match. */
export function parseWorkdayHost(host: string): WorkdayHostParts | null {
  const normalized = host.toLowerCase();
  const match = normalized.match(WORKDAY_HOST);
  if (!match) return null;
  return { host: normalized, tenant: match[1], pod: match[2] };
}

export function isWorkdayHost(host: string): boolean {
  return parseWorkdayHost(host) !== null;
}

export function isWorkdayDomainHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return (
    normalized === PROVIDER_DOMAINS.workday ||
    normalized.endsWith(`.${PROVIDER_DOMAINS.workday}`)
  );
}

export function supabaseProjectOrigin(ref: string): string {
  return `https://${ref}.${PROVIDER_DOMAINS.supabase}`;
}

export interface ProviderOriginDescriptor {
  id: string;
  connectOrigins: readonly string[];
}

/** Non-ATS providers whose origins are allowed in the page CSP. */
export const PROVIDER_CONNECT_DESCRIPTORS: readonly ProviderOriginDescriptor[] = [
  { id: "greenhouse", connectOrigins: [PROVIDER_URLS.greenhouseApi] },
  { id: "lever", connectOrigins: [PROVIDER_URLS.leverApi, PROVIDER_URLS.leverJobs] },
  { id: "ashby", connectOrigins: [PROVIDER_URLS.ashbyApi, PROVIDER_URLS.ashbyJobs] },
  { id: "remoteok", connectOrigins: [PROVIDER_URLS.remoteokApi] },
  { id: "adzuna", connectOrigins: [PROVIDER_URLS.adzunaApi] },
  { id: "jooble", connectOrigins: [PROVIDER_URLS.joobleApi] },
  {
    id: "israel_high_tech",
    connectOrigins: [
      `https://*.${PROVIDER_DOMAINS.supabase}`,
      PROVIDER_URLS.israelHighTech,
    ],
  },
  {
    id: "usaspending",
    connectOrigins: [PROVIDER_URLS.usaspendingApi, PROVIDER_URLS.usaspendingWeb],
  },
  { id: "israel_registry", connectOrigins: [PROVIDER_URLS.israelRegistry] },
  { id: "us_registry", connectOrigins: [PROVIDER_URLS.nyRegistry, PROVIDER_URLS.txRegistry] },
  { id: "wikipedia", connectOrigins: [PROVIDER_URLS.wikipedia] },
];

export interface AtsRouteMatch {
  provider: string;
  /** "html" routes relay one bounded discovery page; "json" routes relay APIs. */
  kind: "html" | "json";
  headers?: Record<string, string>;
}

export interface AtsProviderDescriptor {
  id: string;
  connectOrigins: readonly string[];
  match(url: URL, method: string): AtsRouteMatch | null;
}

function safePathSegment(segment: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(segment) && segment !== "." && segment !== "..";
}

const WORKABLE_JOBS_HOST = urlHost(PROVIDER_URLS.workableJobs);
const WORKABLE_APPLY_HOST = urlHost(PROVIDER_URLS.workableApply);
const SMART_RECRUITERS_API_HOST = urlHost(PROVIDER_URLS.smartRecruitersApi);

/** Provider-owned ATS allowlist, headers and discovered-page rules. */
export const ATS_PROVIDER_DESCRIPTORS: readonly AtsProviderDescriptor[] = [
  {
    id: "workable",
    connectOrigins: [PROVIDER_URLS.workableJobs, PROVIDER_URLS.workableApply],
    match(url, method) {
      if (method !== "GET") return null;
      if (url.hostname === WORKABLE_JOBS_HOST && url.pathname === "/api/v1/jobs") {
        return { provider: "workable", kind: "json" };
      }
      if (url.hostname === WORKABLE_APPLY_HOST) {
        const match = /^\/api\/v1\/widget\/accounts\/([^/]+)$/.exec(url.pathname);
        if (match && safePathSegment(match[1])) {
          return { provider: "workable", kind: "json" };
        }
      }
      return null;
    },
  },
  {
    id: "smartrecruiters",
    connectOrigins: [PROVIDER_URLS.smartRecruitersApi, PROVIDER_URLS.smartRecruitersJobs],
    match(url, method) {
      if (method !== "GET" || url.hostname !== SMART_RECRUITERS_API_HOST) return null;
      const match = /^\/v1\/companies\/([^/]+)\/postings(?:\/([^/]+))?$/.exec(url.pathname);
      if (!match || !safePathSegment(match[1])) return null;
      if (match[2] !== undefined && !safePathSegment(match[2])) return null;
      return { provider: "smartrecruiters", kind: "json" };
    },
  },
  {
    id: "comeet",
    connectOrigins: [PROVIDER_URLS.comeetApi, PROVIDER_URLS.comeetWeb, `https://*.${PROVIDER_DOMAINS.comeet}`],
    match(url, method) {
      if (method !== "GET") return null;
      if (!isComeetHost(url.hostname)) return null;
      if (url.pathname.startsWith("/careers-api/")) return null;
      return { provider: "comeet", kind: "html" };
    },
  },
  {
    id: "hibob",
    // Proxied by /api/ats; the browser never connects to tenant hosts directly.
    connectOrigins: [],
    match(url, method) {
      if (method !== "GET") return null;
      const tenant = parseHibobCareersHost(url.hostname);
      if (!tenant) return null;
      const headers = { companyidentifier: tenant };
      if (url.pathname === "/") return { provider: "hibob", kind: "html", headers };
      if (url.pathname === "/api/job-ad") return { provider: "hibob", kind: "json", headers };
      return null;
    },
  },
  {
    id: "workday",
    // Proxied by /api/ats; the browser never connects to Workday hosts directly.
    connectOrigins: [],
    match(url, method) {
      if (!parseWorkdayHost(url.hostname)) return null;
      const parts = url.pathname.split("/");
      if (parts[1] !== "wday" || parts[2] !== "cxs") return null;
      if (!safePathSegment(parts[3] ?? "") || !safePathSegment(parts[4] ?? "")) return null;
      if (method === "POST") {
        if (parts.length === 6 && parts[5] === "jobs") {
          return { provider: "workday", kind: "json" };
        }
        return null;
      }
      if (
        method === "GET" &&
        parts[5] === "job" &&
        parts.length >= 7 &&
        parts.slice(6).every(safePathSegment)
      ) {
        return { provider: "workday", kind: "json" };
      }
      return null;
    },
  },
];

/** Match one URL against the provider route descriptors (fixture override for tests). */
export function matchAtsRoute(
  url: URL,
  method: string,
  descriptors: readonly AtsProviderDescriptor[] = ATS_PROVIDER_DESCRIPTORS,
): AtsRouteMatch | null {
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  for (const descriptor of descriptors) {
    const match = descriptor.match(url, method);
    if (match) return match;
  }
  return null;
}

/** Every origin the page needs in `connect-src`, derived from provider metadata. */
export function providerConnectOrigins(
  atsDescriptors: readonly AtsProviderDescriptor[] = ATS_PROVIDER_DESCRIPTORS,
): string[] {
  const origins = [
    ...LLM_PROVIDER_IDS.map((id) => new URL(LLM_PROVIDERS[id].baseUrl).origin),
    ...PROVIDER_CONNECT_DESCRIPTORS.flatMap((descriptor) => descriptor.connectOrigins),
    ...atsDescriptors.flatMap((descriptor) => descriptor.connectOrigins),
  ];
  return Array.from(new Set(origins));
}
