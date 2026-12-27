import type { Job } from "../types.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, getJson, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { scheduler } from "../concurrency.ts";
import { normCompanyName, sameCompany } from "../company-name.ts";
import {
  discoveryGet,
  discoveryPageTitle,
  type DiscoveryHit,
  type DiscoveryProbeContext,
} from "./discovery-probe.ts";

export const lever: Source = {
  name: "lever",
  label: "Lever",

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const jobs: Job[] = [];
    const errors: SourceResult["errors"] = [];
    const targets = ctx.companies.filter((c) => c.source === "lever");

    const results = await scheduler.map(targets, () => "company", async (co) => {
      const out: Job[] = [];
      const url = `https://api.lever.co/v0/postings/${encodeURIComponent(co.slug!)}?mode=json`;
      try {
        const data = await getJson(url);
        if (!Array.isArray(data)) {
          errors.push({ source: "lever", message: `${co.name}: invalid lever response` });
          return out;
        }
        const list = data as unknown[];

        for (const p of list) {
          const title = pick<string>(p, ["text", "title"]) ?? "";
          if (!title) continue;

          const categories = pick<unknown>(p, ["categories"]);
          const locName = pick<string>(categories, ["location", "allLocations"]) ?? "";

          out.push(
            buildJob(
              {
                source: "lever",
                company: co.name,
                title,
                url: pick<string>(p, ["hostedUrl", "applyUrl"]) ?? "",
                locations: locName ? [locName] : [],
                remote: /remote/i.test(locName),
                description:
                  [
                    pick<string>(p, ["descriptionPlain", "description"]),
                    pick<string>(p, ["additionalPlain", "additional"]),
                  ]
                    .filter(Boolean)
                    .join("\n\n") ?? "",
                postedAt: p && typeof p === "object" && "createdAt" in p
                  ? new Date(Number((p as Record<string, unknown>).createdAt)).toISOString()
                  : undefined,
              },
              ctx.market,
            ),
          );
        }
      } catch (err) {
        errors.push({ source: "lever", message: `${co.name}: ${(err as Error).message}` });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};

export async function probeLeverSlug(
  { name, slug, fetchFn }: DiscoveryProbeContext,
): Promise<DiscoveryHit | null> {
  const lever = await discoveryGet(
    fetchFn,
    `https://api.lever.co/v0/postings/${slug}?mode=json`,
  );
  if (!lever?.ok) return null;
  const data = await lever.json();
  const count = Array.isArray(data) ? data.length : 0;
  if (!count) return null;
  const title = await discoveryPageTitle(fetchFn, `https://jobs.lever.co/${slug}`);
  if (title ? sameCompany(name, title) : normCompanyName(name) === slug) {
    return { name, source: "lever", ident: slug, openRoles: count };
  }
  return null;
}
