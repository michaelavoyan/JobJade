import type { Comp, Job } from "../types.ts";
import type { Market } from "../config.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { ADZUNA_FEED_PROXY } from "../../shared/provider-proxies.ts";
import {
  collectFeedPages,
  feedConfigured,
  feedNotConfiguredWarning,
} from "./feed-client.ts";

/**
 * Adzuna is the only aggregator here that answers "what is open across this
 * country" without a company list. It covers 16 markets and does not cover
 * Israel, so this source stays disabled unless the market names a country and
 * the hosted Worker proxy (or local .env credentials) is available.
 */
function itemsOf(data: unknown): Record<string, unknown>[] {
  return asArray<Record<string, unknown>>(pick(data, ["results"]));
}

function mapItems(items: Record<string, unknown>[], market: Market): Job[] {
  const jobs: Job[] = [];

  for (const item of items) {
    const title = pick<string>(item, ["title"]) ?? "";
    if (!title) continue;

    const company = pick<unknown>(item, ["company"]);
    const companyName = pick<string>(company, ["display_name"]) ?? "Unknown";
    const location = pick<unknown>(item, ["location"]);
    const locationName = pick<string>(location, ["display_name"]) ?? "";

    const min = pick<number>(item, ["salary_min"]);
    const max = pick<number>(item, ["salary_max"]);
    const amount = typeof min === "number" ? min : typeof max === "number" ? max : undefined;
    const comp: Comp | undefined =
      amount && amount > 1000
        ? { amount: Math.round(amount), currency: market.currency, period: "year" }
        : undefined;

    jobs.push(
      buildJob(
        {
          source: "adzuna",
          company: companyName,
          title,
          url: pick<string>(item, ["redirect_url"]) ?? "",
          locations: locationName ? [locationName] : [],
          remote: /\bremote\b/i.test(locationName),
          description: pick<string>(item, ["description"]) ?? "",
          postedAt: pick<string>(item, ["created"]) ?? undefined,
          comp,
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

export const adzuna: Source = {
  name: "adzuna",
  label: "Adzuna",
  feed: true,

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const country = (ctx.market as Market & { adzuna_country?: string }).adzuna_country;
    if (!country) {
      ctx.warn("adzuna: market has no adzuna_country; skipped");
      return { jobs: [], errors: [] };
    }
    if (!feedConfigured(ADZUNA_FEED_PROXY)) {
      ctx.warn(feedNotConfiguredWarning(ADZUNA_FEED_PROXY));
      return { jobs: [], errors: [] };
    }
    return collectFeedPages({
      descriptor: ADZUNA_FEED_PROXY,
      queries: [{ requestFor: (page) => ({ country, page }) }],
      mapPage: (data) => mapPage(data, ctx.market),
      warn: ctx.warn,
    });
  },
};
