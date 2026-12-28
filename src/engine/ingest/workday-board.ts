/** Workday board locator validation and scheduler metadata owned by the provider. */
export interface WorkdayBoard {
  host: string;
  tenant: string;
  site: string;
}

const WORKDAY_HOST =
  /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.(wd\d+)\.myworkdayjobs\.com$/;

export function isWorkdayHostname(host: string): boolean {
  return WORKDAY_HOST.test(host.toLowerCase());
}

/**
 * A Workday board is a host/site pair. The host carries tenant and pod; the
 * site path is a single safe segment. Every consumer uses this parser.
 */
export function parseWorkdaySlug(slug: string): WorkdayBoard | null {
  const cut = slug.indexOf("/");
  if (cut < 1) return null;
  const host = slug.slice(0, cut).toLowerCase();
  const site = slug.slice(cut + 1).replace(/^\/+|\/+$/g, "");
  const match = WORKDAY_HOST.exec(host);
  if (!match) return null;
  if (!site || !/^[A-Za-z0-9._-]+$/.test(site) || site === "." || site === "..") return null;
  return { host, tenant: match[1], site };
}

/** Scheduler policy for Workday's lower per-host concurrency cap. */
export const WORKDAY_SCHEDULER = {
  key: "workday",
  defaults: { start: 2, min: 1, max: 3 },
  env: { name: "WORKDAY_CONCURRENCY", fallback: 2, min: 1, max: 3 },
  matchesHost: isWorkdayHostname,
};
