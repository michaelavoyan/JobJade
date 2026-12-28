import type { Comp, Job } from "../types.ts";
import { PROVIDER_URLS, urlHost } from "../../shared/provider-directory.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, companyBoardKey, getJson, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { scheduler } from "../concurrency.ts";
import { normCompanyName, sameCompany } from "../company-name.ts";
import {
  discoveryGet,
  discoveryPageTitle,
  type DiscoveryHit,
  type DiscoveryProbeContext,
} from "./discovery-probe.ts";
import type { Detection } from "./detect.ts";

function ashbyComp(raw: unknown): Comp | undefined {
  const summary = pick<unknown>(raw, ["compensationTierSummary", "compensation"]);
  if (typeof summary === "string") {
    const m = summary.replace(/,/g, "").match(/(\d{2,3}(?:\.\d+)?)\s*[kK]/);
    if (!m) return undefined;
    return { amount: Math.round(Number(m[1]) * 1000), currency: "ILS", period: "month", raw: summary };
  }
  const tiers = asArray<unknown>(pick(summary, ["compensationTiers"]));
  for (const t of tiers) {
    const components = asArray<unknown>(pick(t, ["components"]));
    for (const c of components) {
      const min = pick<number>(c, ["minValue", "min"]);
      const cur = pick<string>(c, ["currencyCode", "currency"]);
      const interval = pick<string>(c, ["interval"]);
      if (typeof min === "number" && cur) {
        return {
          amount: min,
          currency: cur,
          period: interval === "YEAR" ? "year" : "month",
        };
      }
    }
  }
  return undefined;
}

export function detectAshby(url: URL, name?: string): Detection | null {
  const host = url.hostname.replace(/^www\./, "");
  if (host !== urlHost(PROVIDER_URLS.ashbyJobs)) return null;
  const segment = url.pathname.split("/").filter(Boolean)[0];
  if (!segment) throw new Error("could not find an Ashby board in that URL");
  return { company: { name: name ?? segment, source: "ashby", slug: segment } };
}

export function ashbyBoardUrl(slug: string, includeCompensation = false): string {
  const base = `${PROVIDER_URLS.ashbyApi}/posting-api/job-board/${encodeURIComponent(slug)}`;
  return includeCompensation ? `${base}?includeCompensation=true` : base;
}

export const ashby: Source = {
  name: "ashby",
  label: "Ashby",

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const jobs: Job[] = [];
    const errors: SourceResult["errors"] = [];
    const targets = ctx.companies.filter((c) => c.source === "ashby");

    const results = await scheduler.map(targets, () => "company", async (co) => {
      const out: Job[] = [];
      let ok = true;
      const url = ashbyBoardUrl(co.slug!, true);
      try {
        const data = await getJson(url);
        const raw = pick<unknown>(data, ["jobs"]);
        if (!Array.isArray(raw)) {
          ok = false;
          errors.push({ source: "ashby", message: `${co.name}: invalid ashby response` });
          return out;
        }
        const list = asArray(raw);

        for (const j of list) {
          const title = pick<string>(j, ["title", "name"]) ?? "";
          if (!title) continue;
          const locName = pick<string>(j, ["location", "locationName"]) ?? "";
          const secondary = asArray<string>(pick(j, ["secondaryLocations"]))
            .map((s) => (typeof s === "string" ? s : pick<string>(s, ["location"]) ?? ""))
            .filter(Boolean);

          out.push(
            buildJob(
              {
                source: "ashby",
                company: co.name,
                title,
                url: pick<string>(j, ["jobUrl", "applyUrl", "url"]) ?? "",
                locations: [locName, ...secondary].filter(Boolean),
                remote: Boolean(pick<boolean>(j, ["isRemote"])) || /remote/i.test(locName),
                description: pick<string>(j, ["descriptionPlain", "descriptionHtml", "description"]) ?? "",
                postedAt: pick<string>(j, ["publishedAt", "updatedAt"]) ?? undefined,
                comp: ashbyComp(j),
              },
              ctx.market,
            ),
          );
        }
      } catch (err) {
        ok = false;
        errors.push({ source: "ashby", message: `${co.name}: ${(err as Error).message}` });
      } finally {
        ctx.onBoardOutcome?.({ ident: companyBoardKey(co), ok, fetched: out.length });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};

export async function probeAshbySlug(
  { name, slug, fetchFn }: DiscoveryProbeContext,
): Promise<DiscoveryHit | null> {
  const ashby = await discoveryGet(fetchFn, ashbyBoardUrl(slug));
  if (!ashby?.ok) return null;
  const data = (await ashby.json()) as { jobs?: unknown[] };
  const count = data.jobs?.length ?? 0;
  if (!count) return null;
  const title = await discoveryPageTitle(fetchFn, `${PROVIDER_URLS.ashbyJobs}/${slug}`);
  if (title ? sameCompany(name, title) : normCompanyName(name) === slug) {
    return { name, source: "ashby", ident: slug, openRoles: count };
  }
  return null;
}
