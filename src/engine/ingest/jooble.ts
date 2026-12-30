import type { Job } from "../types.ts";
import type { Market } from "../config.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { JOOBLE_FEED_PROXY } from "../../shared/provider-proxies.ts";
import {
  collectFeedPages,
  feedConfigured,
  feedNotConfiguredWarning,
  planFeedKeywords,
} from "./feed-client.ts";

/**
 * Jooble is an aggregator with a partner API, so it reaches boards this build
 * has never discovered without scraping anybody. The keywords are the model's
 * own field and tracks; the location is the market's country. The key belongs
 * to the deployment: hosted runs use the Worker proxy, local runs use
 * JOOBLE_KEY from .env, and missing configuration skips with a warning.
 */
function itemsOf(data: unknown): Record<string, unknown>[] {
  return asArray<Record<string, unknown>>(pick(data, ["jobs"]));
}

function mapItems(items: Record<string, unknown>[], market: Market): Job[] {
  const jobs: Job[] = [];
  for (const item of items) {
    const title = pick<string>(item, ["title"]) ?? "";
    const link = pick<string>(item, ["link"]) ?? "";
    if (!title || !link) continue;

    const company = pick<string>(item, ["company"]) ?? "Unknown";
    const where = pick<string>(item, ["location"]) ?? "";
    const salary = pick<string>(item, ["salary"]) ?? "";
    const snippet = pick<string>(item, ["snippet"]) ?? "";

    jobs.push(
      buildJob(
        {
          source: "jooble",
          company,
          title,
          url: link,
          locations: where ? [where] : [],
          remote: /\bremote\b|work from home/i.test(where),
          description: [salary ? `Salary: ${salary}` : "", snippet].filter(Boolean).join("\n\n"),
          postedAt: pick<string>(item, ["updated"]) ?? undefined,
        },
        market,
      ),
    );
  }
  return jobs;
}

function mapPage(data: unknown, market: Market) {
  const items = itemsOf(data);
  return { jobs: mapItems(items, market), rawCount: items.length };
}

export const jooble: Source = {
  name: "jooble",
  label: "Jooble",
  feed: true,

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    if (!feedConfigured(JOOBLE_FEED_PROXY)) {
      ctx.warn(feedNotConfiguredWarning(JOOBLE_FEED_PROXY));
      return { jobs: [], errors: [] };
    }

    // A run always has a plan, so the keywords are the model's, not a list in
    // this file. Without one the feed would be an unfiltered dump.
    const keywords = planFeedKeywords(ctx.keywords);
    if (!keywords.length) {
      return { jobs: [], errors: [{ source: "jooble", message: "no plan keywords" }] };
    }

    const location = ctx.market.country_names?.[0] ?? ctx.market.country;
    return collectFeedPages({
      descriptor: JOOBLE_FEED_PROXY,
      queries: keywords.map((keyword) => ({
        label: keyword,
        requestFor: (page) => ({ keywords: keyword, location, page }),
      })),
      mapPage: (data) => mapPage(data, ctx.market),
      warn: ctx.warn,
    });
  },
};
