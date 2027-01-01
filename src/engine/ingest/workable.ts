import type { Company, Market } from "../config.ts";
import type { Job } from "../types.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, companyBoardKey, pick } from "./types.ts";
import { atsJson } from "./ats-fetch.ts";
import { buildJob } from "../enrich/index.ts";
import { scheduler } from "../concurrency.ts";
import { numEnv } from "../util.ts";
import type { Detection } from "./detect.ts";
import { PROVIDER_DOMAINS, PROVIDER_URLS, urlHost } from "../../shared/provider-directory.ts";

const DEFAULT_MAX_PAGES = 40;

export function workableFeedUrl(country: string, pageToken?: string): URL {
  const url = new URL(`${PROVIDER_URLS.workableJobs}/api/v1/jobs`);
  url.searchParams.set("location", country);
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  return url;
}

export function workableWidgetUrl(slug: string): string {
  return `${PROVIDER_URLS.workableApply}/api/v1/widget/accounts/${encodeURIComponent(slug)}?details=true`;
}

export function detectWorkable(url: URL, name?: string): Detection | null {
  const host = url.hostname.replace(/^www\./, "");
  const segments = url.pathname.split("/").filter(Boolean);
  let slug = "";
  const suffix = `.${PROVIDER_DOMAINS.workable}`;
  if (host === urlHost(PROVIDER_URLS.workableApply)) slug = segments[0] ?? "";
  else if (host.endsWith(suffix) && host !== urlHost(PROVIDER_URLS.workableJobs)) {
    slug = host.slice(0, -suffix.length);
  } else return null;
  if (!slug || !/^[a-z0-9][a-z0-9-]{0,62}$/i.test(slug)) {
    throw new Error("could not find a Workable board in that URL");
  }
  return { company: { name: name ?? slug, source: "workable", slug } };
}

function widgetJob(
  raw: Record<string, unknown>,
  company: Company,
  slug: string,
  market: Market,
): Job | null {
  const title = pick<string>(raw, ["title", "name"]) ?? "";
  const id = pick<string>(raw, ["shortcode", "code", "id"]) ?? "";
  if (!title) return null;
  const url =
    pick<string>(raw, ["url", "application_url", "shortlink"]) ??
    (id ? `${PROVIDER_URLS.workableApply}/${encodeURIComponent(slug)}/j/${encodeURIComponent(id)}/` : "");
  const location = pick<Record<string, unknown>>(raw, ["location"]);
  const locations = asArray<string>(pick(raw, ["locations"]));
  const place = [
    pick<string>(location, ["city"]),
    pick<string>(location, ["region"]),
    pick<string>(location, ["country"]),
  ]
    .filter(Boolean)
    .join(", ");
  const workplace = String(pick<string>(raw, ["workplace"]) ?? "").toLowerCase();
  const remote =
    pick<boolean>(raw, ["remote"]) === true ||
    pick<boolean>(location, ["remote"]) === true ||
    workplace === "remote" ||
    /\bremote\b/i.test(workplace);
  const description = [
    pick<string>(raw, ["description"]),
    pick<string>(raw, ["requirements"]),
    pick<string>(raw, ["benefits"]),
  ]
    .filter(Boolean)
    .join("\n\n");
  return buildJob(
    {
      source: "workable",
      company: company.name,
      title,
      url,
      locations: locations.length ? locations : place ? [place] : [],
      remote,
      hybrid: workplace === "hybrid",
      description,
      postedAt: pick<string>(raw, ["published_on", "published", "created_at"]) ?? undefined,
    },
    market,
  );
}

/**
 * One global feed filtered by country, plus per-company widgets for stored
 * Workable boards the feed has not seen. The feed reaches employers outside
 * the directory; widgets deepen coverage for known companies.
 */
export const workable: Source = {
  name: "workable",
  label: "Workable",
  feed: true,
  boards: true,

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const jobs: Job[] = [];
    const errors: SourceResult["errors"] = [];
    const seen = new Set<string>();
    const add = (job: Job | null, providerId?: string) => {
      if (!job) return;
      const keys = [`job:${job.id}`];
      if (providerId) keys.push(`provider:${providerId}`);
      if (keys.some((key) => seen.has(key))) return;
      for (const key of keys) seen.add(key);
      jobs.push(job);
    };
    const country = ctx.market.country_names?.[0] ?? ctx.market.country;
    const maxPages = Math.max(1, numEnv("WORKABLE_MAX_PAGES", DEFAULT_MAX_PAGES));

    if (ctx.includeMarketFeed !== false) {
      let token: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const url = workableFeedUrl(country, token);

        try {
          const data = (await atsJson(url.toString())) as {
            jobs?: unknown[];
            nextPageToken?: string;
          };
          for (const raw of asArray<unknown>(data.jobs)) {
            const title = pick<string>(raw, ["title"]) ?? "";
            const company = pick<string>(pick(raw, ["company"]), ["title"]) ?? "";
            const id = pick<string>(raw, ["id"]) ?? "";
            if (!title || !company || !id) continue;

            const location = pick<Record<string, string>>(raw, ["location"]);
            const locations = asArray<string>(pick(raw, ["locations"]));
            const city = pick<string>(location, ["city"]) ?? "";
            const countryName = pick<string>(location, ["countryName"]) ?? "";
            const place = [city, countryName].filter(Boolean).join(", ");

            add(
              buildJob(
                {
                  source: "workable",
                  company,
                  title,
                  url: pick<string>(raw, ["url"]) ?? "",
                  locations: locations.length ? locations : place ? [place] : [],
                  remote: String(pick<string>(raw, ["workplace"]) ?? "").toLowerCase() === "remote",
                  hybrid: String(pick<string>(raw, ["workplace"]) ?? "").toLowerCase() === "hybrid",
                  description: pick<string>(raw, ["description"]) ?? "",
                  postedAt: pick<string>(raw, ["created", "updated"]) ?? undefined,
                },
                ctx.market,
              ),
              id,
            );
          }
          token = data.nextPageToken;
          if (!token || !data.jobs?.length) break;
        } catch (err) {
          errors.push({ source: "workable", message: (err as Error).message });
          break;
        }
      }

    }

    const targets =
      ctx.includeCompanyBoards === false
        ? []
        : ctx.companies.filter((c) => c.source === "workable" && c.slug);
    const widgetResults = await scheduler.map(targets, () => "company", async (company) => {
      const slug = company.slug!;
      let ok = true;
      let entries: { job: Job; providerId?: string }[] = [];
      try {
        const data = (await atsJson(workableWidgetUrl(slug))) as {
          jobs?: unknown[];
        } | null;
        if (!data || typeof data !== "object" || !Array.isArray(data.jobs)) {
          ok = false;
          errors.push({ source: "workable", message: `${company.name}: invalid workable widget response` });
          return entries;
        }
        for (const raw of asArray<Record<string, unknown>>(data.jobs)) {
          const job = widgetJob(raw, company, slug, ctx.market);
          if (!job) continue;
          const providerId = pick<string>(raw, ["shortcode", "code", "id"]) ?? undefined;
          entries.push({ job, providerId });
        }
        return entries;
      } catch (err) {
        ok = false;
        errors.push({ source: "workable", message: `${company.name}: ${(err as Error).message}` });
        return entries;
      } finally {
        ctx.onBoardOutcome?.({ ident: companyBoardKey(company), ok, fetched: entries.length });
      }
    });
    for (const batch of widgetResults) {
      for (const { job, providerId } of batch) add(job, providerId);
    }

    return { jobs, errors };
  },
};
