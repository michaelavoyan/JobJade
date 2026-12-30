import type { Comp, Job, Period } from "../types.ts";
import type { Market } from "../config.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, getJson, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { anySignal, env, getRunSignal, numEnv } from "../util.ts";
import { HttpError, retryAfterMs, scheduler } from "../concurrency.ts";
import {
  USAJOBS_MAX_PAGE,
  USAJOBS_PAGE_SIZE,
  proxyNotConfigured,
  usajobsProxyPath,
  usajobsUpstreamHeaders,
  usajobsUpstreamUrl,
  type UsaJobsFeedRequest,
} from "../../shared/provider-proxies.ts";

/**
 * USAJOBS is the official US federal job feed: a bounded, keyword-driven
 * source. Hosted runs use the narrow Worker proxy; local runs use the API key
 * and contact email from `.env`; missing configuration skips with a warning.
 */
const MAX_KEYWORDS = 4;

function asText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** USAJOBS mixes plain strings with `{ Name }` objects such as WhoMayApply. */
function textOf(value: unknown): string {
  if (typeof value === "string") return asText(value);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return asText((value as Record<string, unknown>).Name);
  }
  return "";
}

function urlsOf(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  return asArray<unknown>(value).map(asText).filter(Boolean);
}

function locationsOf(value: unknown): string[] {
  const out: string[] = [];
  for (const entry of asArray<unknown>(value)) {
    if (typeof entry === "string") {
      if (entry.trim()) out.push(entry.trim());
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const name =
      asText(row.LocationName) ||
      [asText(row.CityName), asText(row.CountrySubdivisionCode)].filter(Boolean).join(", ");
    if (name) out.push(name);
  }
  return [...new Set(out)];
}

function isRemote(descriptor: Record<string, unknown>, locations: string[]): boolean {
  const userArea = pick<Record<string, unknown>>(descriptor, ["UserArea"]);
  const details = pick<Record<string, unknown>>(userArea, ["Details"]);
  const flags = [descriptor.RemoteIndicator, details?.RemoteIndicator, details?.RemoteJob];
  if (flags.some((value) => value === true || /^(true|yes)$/i.test(asText(value)))) {
    return true;
  }
  const locationText = [locations.join(" "), asText(descriptor.PositionLocationDisplay)].join(" ");
  return /\b(remote|anywhere|nationwide)\b/i.test(locationText);
}

/** USAJOBS uses PA/PD/PH/PM plus written descriptions; unknown intervals are skipped. */
function periodOf(interval: string): Period | null {
  if (/\bph\b|hour|\bhr\b/.test(interval)) return "hour";
  if (/\bpd\b|\bday\b|daily/.test(interval)) return "day";
  if (/\bpm\b|month/.test(interval)) return "month";
  if (/\bpa\b|year|annual|\bannum\b/.test(interval)) return "year";
  return null;
}

function compOf(descriptor: Record<string, unknown>, market: Market): Comp | undefined {
  for (const entry of asArray<unknown>(descriptor.PositionRemuneration)) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const min = Number(row.MinimumRange);
    const max = Number(row.MaximumRange);
    const amount = Number.isFinite(min) && min > 0 ? min : Number.isFinite(max) && max > 0 ? max : 0;
    if (!amount) continue;
    const raw = asText(row.Description);
    const interval = `${asText(row.RateIntervalCode)} ${raw}`.toLowerCase();
    const period = periodOf(interval);
    if (!period) continue;
    return {
      amount: Math.round(amount),
      currency: market.currency,
      period,
      ...(raw ? { raw } : {}),
    };
  }
  return undefined;
}

function descriptionOf(descriptor: Record<string, unknown>): string {
  const userArea = pick<Record<string, unknown>>(descriptor, ["UserArea"]);
  const details = pick<Record<string, unknown>>(userArea, ["Details"]);
  const parts: string[] = [];
  for (const value of [
    descriptor.QualificationSummary,
    details?.JobSummary,
    details?.MajorDuties,
    details?.Requirements,
    details?.WhoMayApply,
  ]) {
    if (Array.isArray(value)) {
      for (const item of value) {
        const text = textOf(item);
        if (text) parts.push(text);
      }
    } else {
      const text = textOf(value);
      if (text) parts.push(text);
    }
  }
  return [...new Set(parts)].join("\n\n");
}

export function mapResults(data: unknown, market: Market): Job[] {
  const search = pick<Record<string, unknown>>(data, ["SearchResult"]);
  const items = asArray<unknown>(search?.SearchResultItems);
  const jobs: Job[] = [];
  for (const entry of items) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const descriptor = pick<Record<string, unknown>>(item, ["MatchedObjectDescriptor"]);
    if (!descriptor) continue;
    const title = asText(descriptor.PositionTitle);
    if (!title) continue;
    const urls = urlsOf(descriptor.ApplyURI);
    const url = urls[0] ?? asText(descriptor.PositionURI);
    if (!url) continue;
    const company =
      asText(descriptor.OrganizationName) || asText(descriptor.DepartmentName) || "Unknown";
    const locations = locationsOf(descriptor.PositionLocation);
    jobs.push(
      buildJob(
        {
          source: "usajobs",
          company,
          title,
          url,
          locations,
          remote: isRemote(descriptor, locations),
          description: descriptionOf(descriptor),
          postedAt: asText(descriptor.PublicationStartDate) || undefined,
          comp: compOf(descriptor, market),
        },
        market,
      ),
    );
  }
  return jobs;
}

class UsaJobsNotConfigured extends Error {}

async function fetchPage(request: UsaJobsFeedRequest): Promise<unknown> {
  if (env("USAJOBS_PROXY")) {
    return scheduler.run(
      "usajobs",
      async () => {
        const res = await fetch(usajobsProxyPath(request), {
          headers: { accept: "application/json" },
          signal: anySignal(AbortSignal.timeout(20_000), getRunSignal()),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          const notConfigured = proxyNotConfigured(res.status, text);
          if (notConfigured) throw new UsaJobsNotConfigured(notConfigured);
          throw new HttpError(
            res.status,
            `USAJOBS proxy HTTP ${res.status}: ${text.slice(0, 300)}`,
            retryAfterMs(res.headers.get("retry-after")),
          );
        }
        return res.json();
      },
      getRunSignal(),
    );
  }
  const apiKey = env("USAJOBS_API_KEY");
  const userAgent = env("USAJOBS_USER_AGENT");
  if (!apiKey || !userAgent) {
    throw new UsaJobsNotConfigured("USAJOBS credentials are not configured");
  }
  return getJson(
    usajobsUpstreamUrl(request),
    usajobsUpstreamHeaders(apiKey, userAgent),
    "usajobs",
    "manual",
  );
}

export const usajobs: Source = {
  name: "usajobs",
  label: "USAJOBS",
  feed: true,

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const errors: SourceResult["errors"] = [];
    const jobs: Job[] = [];
    if (ctx.market.country !== "US") {
      ctx.warn("usajobs: US-only source; skipped");
      return { jobs, errors };
    }
    if (!env("USAJOBS_PROXY") && (!env("USAJOBS_API_KEY") || !env("USAJOBS_USER_AGENT"))) {
      ctx.warn("usajobs: USAJOBS credentials are not configured; skipped");
      return { jobs, errors };
    }
    const keywords = (ctx.keywords ?? [])
      .map((word) => word.trim())
      .filter(Boolean)
      .slice(0, MAX_KEYWORDS);
    if (!keywords.length) {
      return { jobs, errors: [{ source: "usajobs", message: "no plan keywords" }] };
    }
    const requestedPages = Math.trunc(numEnv("USAJOBS_PAGES", 2));
    const pages = Math.min(USAJOBS_MAX_PAGE, Math.max(1, requestedPages));
    const seen = new Set<string>();
    for (const keyword of keywords) {
      for (let page = 1; page <= pages; page++) {
        try {
          const data = await fetchPage({ keyword, page });
          const mapped = mapResults(data, ctx.market);
          for (const job of mapped) {
            if (seen.has(job.id)) continue;
            seen.add(job.id);
            jobs.push(job);
          }
          if (mapped.length < USAJOBS_PAGE_SIZE) break;
        } catch (err) {
          if (err instanceof UsaJobsNotConfigured) {
            ctx.warn(`usajobs: ${err.message}; skipped`);
            return { jobs, errors };
          }
          const message = `${keyword} page ${page}: ${(err as Error).message}`;
          errors.push({ source: "usajobs", message });
          break;
        }
      }
    }
    return { jobs, errors };
  },
};
