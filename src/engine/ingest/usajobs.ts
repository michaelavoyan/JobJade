import type { Comp, Job, Period } from "../types.ts";
import type { Market } from "../config.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { USAJOBS_FEED_PROXY } from "../../shared/provider-proxies.ts";
import {
  collectFeedPages,
  feedConfigured,
  feedNotConfiguredWarning,
  planFeedKeywords,
} from "./feed-client.ts";

/**
 * USAJOBS is the public US federal job feed: a bounded, keyword-driven
 * source. Hosted runs use the narrow Worker proxy; local runs use the API key
 * and contact email from `.env`; missing configuration skips with a warning.
 */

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

function itemsOf(data: unknown): unknown[] {
  const search = pick<Record<string, unknown>>(data, ["SearchResult"]);
  return asArray<unknown>(search?.SearchResultItems);
}

function mapItems(items: unknown[], market: Market): Job[] {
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

export function mapResults(data: unknown, market: Market): Job[] {
  return mapItems(itemsOf(data), market);
}

function mapPage(data: unknown, market: Market) {
  const items = itemsOf(data);
  return { jobs: mapItems(items, market), rawCount: items.length };
}

export const usajobs: Source = {
  name: "usajobs",
  label: "USAJOBS",
  feed: true,

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    if (ctx.market.country !== "US") {
      ctx.warn("usajobs: US-only source; skipped");
      return { jobs: [], errors: [] };
    }
    if (!feedConfigured(USAJOBS_FEED_PROXY)) {
      ctx.warn(feedNotConfiguredWarning(USAJOBS_FEED_PROXY));
      return { jobs: [], errors: [] };
    }
    const keywords = planFeedKeywords(ctx.keywords);
    if (!keywords.length) {
      return { jobs: [], errors: [{ source: "usajobs", message: "no plan keywords" }] };
    }
    return collectFeedPages({
      descriptor: USAJOBS_FEED_PROXY,
      queries: keywords.map((keyword) => ({
        label: keyword,
        requestFor: (page) => ({ keyword, page }),
      })),
      mapPage: (data) => mapPage(data, ctx.market),
      warn: ctx.warn,
    });
  },
};
