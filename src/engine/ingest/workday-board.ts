import {
  isWorkdayHost,
  parseWorkdayHost,
} from "../../shared/provider-directory.ts";

/** Workday board locator validation and scheduler metadata owned by the provider. */
export interface WorkdayBoard {
  host: string;
  tenant: string;
  site: string;
}

/**
 * A Workday board is a host/site pair. The host carries tenant and pod; the
 * site path is a single safe segment. Every consumer uses this parser.
 */
export function parseWorkdaySlug(slug: string): WorkdayBoard | null {
  const cut = slug.indexOf("/");
  if (cut < 1) return null;
  const site = slug.slice(cut + 1).replace(/^\/+|\/+$/g, "");
  const parsed = parseWorkdayHost(slug.slice(0, cut));
  if (!parsed) return null;
  if (!site || !/^[A-Za-z0-9._-]+$/.test(site) || site === "." || site === "..") return null;
  return { host: parsed.host, tenant: parsed.tenant, site };
}

/** Scheduler policy for Workday's lower per-host concurrency cap. */
export const WORKDAY_SCHEDULER = {
  key: "workday",
  defaults: { start: 2, min: 1, max: 3 },
  env: { name: "WORKDAY_CONCURRENCY", min: 1, max: 3 },
  matchesHost: isWorkdayHost,
};
