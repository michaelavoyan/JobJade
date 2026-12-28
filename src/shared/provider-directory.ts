/**
 * Browser-safe provider metadata shared by the Worker, CSP builder and engine.
 *
 * A provider added here gets its origins, ATS proxy route rules and CSP
 * allowance without editing generic Worker or security-header code.
 */
import { LLM_PROVIDER_IDS, LLM_PROVIDERS } from "./providers.ts";

/** Fixed upstream roots used by provider adapters and CSP metadata. */
export const PROVIDER_URLS = {
  adzunaApi: "https://api.adzuna.com",
  joobleApi: "https://jooble.org",
  workableJobs: "https://jobs.workable.com",
  workableApply: "https://apply.workable.com",
  smartRecruitersApi: "https://api.smartrecruiters.com",
  smartRecruitersJobs: "https://jobs.smartrecruiters.com",
  comeetApi: "https://www.comeet.co",
  comeetWeb: "https://www.comeet.com",
  greenhouseApi: "https://boards-api.greenhouse.io",
  leverApi: "https://api.lever.co",
  leverJobs: "https://jobs.lever.co",
  ashbyApi: "https://api.ashbyhq.com",
  ashbyJobs: "https://jobs.ashbyhq.com",
  remoteokApi: "https://remoteok.com",
} as const;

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
    connectOrigins: ["https://*.supabase.co", "https://www.israelhightech.com"],
  },
  {
    id: "usaspending",
    connectOrigins: ["https://api.usaspending.gov", "https://www.usaspending.gov"],
  },
  { id: "israel_registry", connectOrigins: ["https://data.gov.il"] },
  { id: "us_registry", connectOrigins: ["https://data.ny.gov", "https://data.texas.gov"] },
  { id: "wikipedia", connectOrigins: ["https://en.wikipedia.org"] },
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

/** Provider-owned ATS allowlist, headers and discovered-page rules. */
export const ATS_PROVIDER_DESCRIPTORS: readonly AtsProviderDescriptor[] = [
  {
    id: "workable",
    connectOrigins: [PROVIDER_URLS.workableJobs, PROVIDER_URLS.workableApply],
    match(url, method) {
      if (method !== "GET") return null;
      if (url.hostname === "jobs.workable.com" && url.pathname === "/api/v1/jobs") {
        return { provider: "workable", kind: "json" };
      }
      if (url.hostname === "apply.workable.com") {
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
      if (method !== "GET" || url.hostname !== "api.smartrecruiters.com") return null;
      const match = /^\/v1\/companies\/([^/]+)\/postings(?:\/([^/]+))?$/.exec(url.pathname);
      if (!match || !safePathSegment(match[1])) return null;
      if (match[2] !== undefined && !safePathSegment(match[2])) return null;
      return { provider: "smartrecruiters", kind: "json" };
    },
  },
  {
    id: "comeet",
    connectOrigins: [PROVIDER_URLS.comeetApi, PROVIDER_URLS.comeetWeb, "https://*.comeet.com"],
    match(url, method) {
      if (method !== "GET") return null;
      const host = url.hostname;
      if (host !== "comeet.com" && !host.endsWith(".comeet.com")) return null;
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
      const match = /^([a-z0-9-]+)\.careers\.hibob\.com$/.exec(url.hostname);
      if (!match) return null;
      const headers = { companyidentifier: match[1] };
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
      if (!/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/.test(url.hostname)) return null;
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
