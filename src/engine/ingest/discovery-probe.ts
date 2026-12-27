import { anySignal, env, getRunSignal } from "../util.ts";
import { keyForUrl, scheduler } from "../concurrency.ts";
import { atsJson, atsText } from "./ats-fetch.ts";

export type DiscoverySource =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "smartrecruiters"
  | "hibob";

export interface DiscoveryHit {
  name: string;
  source: DiscoverySource;
  ident: string;
  openRoles: number;
}

export interface DiscoveryProbeContext {
  name: string;
  slug: string;
  fetchFn: typeof fetch;
}

/** Provider-owned slug probe returns one verified board hit or null. */
export type DiscoveryProbe = (
  ctx: DiscoveryProbeContext,
) => Promise<DiscoveryHit | null>;

/** Wikipedia answers 429 without a descriptive agent; the ATS APIs do not care. */
const AGENT = "JobJade/0.1 (+https://github.com/michaelavoyan/JobJade)";

export async function discoveryGet(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string> = {},
  init: RequestInit = {},
): Promise<Response | null> {
  try {
    return await scheduler.run(keyForUrl(url), () =>
      fetchFn(url, {
        ...init,
        headers: { "user-agent": AGENT, ...headers },
        signal: anySignal(AbortSignal.timeout(12_000), getRunSignal()),
      }),
      getRunSignal(),
    );
  } catch {
    return null;
  }
}

/** JSON that works behind the Worker proxy on the site, where a host may not
 *  send CORS headers. In Node the injected fetcher stays in charge. */
export async function discoveryBoardJson(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string> = {},
): Promise<unknown | null> {
  if (env("ATS_PROXY")) {
    try {
      return await atsJson(url, headers);
    } catch {
      return null;
    }
  }
  const res = await discoveryGet(fetchFn, url, headers);
  if (!res?.ok) return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function discoveryPageHtml(
  fetchFn: typeof fetch,
  url: string,
  options: { viaProxy?: boolean } = {},
): Promise<string> {
  if (options.viaProxy && env("ATS_PROXY")) {
    try {
      return await atsText(url);
    } catch {
      return "";
    }
  }
  const res = await discoveryGet(fetchFn, url, {}, { redirect: "manual" });
  if (!res?.ok || (res.status >= 300 && res.status < 400)) return "";
  return res.text();
}

export async function discoveryPageTitle(
  fetchFn: typeof fetch,
  url: string,
  options: { viaProxy?: boolean } = {},
): Promise<string> {
  const html = await discoveryPageHtml(fetchFn, url, options);
  return html.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() ?? "";
}
