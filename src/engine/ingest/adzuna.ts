import type { Comp, Job } from "../types.ts";
import type { Market } from "../config.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, getJson, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { anySignal, env, getRunSignal } from "../util.ts";
import { HttpError, retryAfterMs, scheduler } from "../concurrency.ts";

const BASE = "https://api.adzuna.com/v1/api/jobs";

/**
 * Adzuna is the only aggregator here that answers "what is open across this
 * country" without a company list. It covers 16 markets and does not cover
 * Israel, so this source stays disabled unless the market names a country and
 * the hosted Worker proxy (or local .env credentials) is available.
 */
export function mapResults(data: unknown, market: Market): Job[] {
  const items = asArray<Record<string, unknown>>(pick(data, ["results"]));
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

class AdzunaNotConfigured extends Error {}

async function fetchPage(country: string, page: number): Promise<unknown> {
  if (env("ADZUNA_PROXY")) {
    return scheduler.run(
      "adzuna",
      async () => {
        const res = await fetch(
          `/api/adzuna?country=${encodeURIComponent(country)}&page=${page}`,
          {
            headers: { accept: "application/json" },
            signal: anySignal(AbortSignal.timeout(20_000), getRunSignal()),
          },
        );
        if (res.status === 503) {
          const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
          throw new AdzunaNotConfigured(String(body?.error ?? "Adzuna proxy is not configured"));
        }
        if (!res.ok) {
          throw new HttpError(
            res.status,
            `adzuna proxy HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`,
            retryAfterMs(res.headers.get("retry-after")),
          );
        }
        return res.json();
      },
      getRunSignal(),
    );
  }

  const appId = env("ADZUNA_APP_ID");
  const appKey = env("ADZUNA_APP_KEY");
  if (!appId || !appKey) throw new AdzunaNotConfigured("Adzuna keys are not configured");
  const url =
    `${BASE}/${encodeURIComponent(country)}/search/${page}` +
    `?app_id=${encodeURIComponent(appId)}` +
    `&app_key=${encodeURIComponent(appKey)}` +
    "&results_per_page=50&content-type=application/json";
  return getJson(url, {}, "adzuna");
}

export const adzuna: Source = {
  name: "adzuna",
  label: "Adzuna",
  feed: true,

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const errors: SourceResult["errors"] = [];
    const jobs: Job[] = [];

    const country = (ctx.market as Market & { adzuna_country?: string }).adzuna_country;
    if (!country) {
      ctx.warn("adzuna: market has no adzuna_country; skipped");
      return { jobs, errors };
    }
    const pages = Math.max(1, Math.min(10, Number(env("ADZUNA_PAGES") ?? 3)));
    for (let page = 1; page <= pages; page++) {
      try {
        const data = await fetchPage(country, page);
        const mapped = mapResults(data, ctx.market);
        jobs.push(...mapped);
        if (mapped.length < 50) break;
      } catch (err) {
        if (err instanceof AdzunaNotConfigured) {
          ctx.warn(`adzuna: ${err.message}; skipped`);
          return { jobs, errors };
        }
        errors.push({ source: "adzuna", message: `page ${page}: ${(err as Error).message}` });
        break;
      }
    }

    return { jobs, errors };
  },
};
