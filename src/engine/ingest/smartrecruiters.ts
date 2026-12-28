import type { Job } from "../types.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, companyBoardKey, getJson, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { canonicalLocation } from "../enrich/location.ts";
import { locationsInMarket } from "../filter/location.ts";
import { scheduler } from "../concurrency.ts";
import { numEnv } from "../util.ts";
import { PROVIDER_URLS } from "../../shared/provider-directory.ts";
import { sameCompany } from "../company-name.ts";
import {
  discoveryBoardJson,
  type DiscoveryHit,
  type DiscoveryProbeContext,
} from "./discovery-probe.ts";

const BASE = `${PROVIDER_URLS.smartRecruitersApi}/v1/companies`;
const PAGE_SIZE = 100;
const DEFAULT_DETAILS = 100;
const DEFAULT_MAX_PAGES = 5;

export function smartRecruitersPostingsUrl(
  slug: string,
  limit = PAGE_SIZE,
  offset?: number,
): string {
  const query = new URLSearchParams({ limit: String(limit) });
  if (offset !== undefined) query.set("offset", String(offset));
  return `${BASE}/${encodeURIComponent(slug)}/postings?${query}`;
}

export function smartRecruitersPostingUrl(slug: string, id: string): string {
  return `${BASE}/${encodeURIComponent(slug)}/postings/${encodeURIComponent(id)}`;
}

function postingPlace(posting: Record<string, unknown>): { where: string; remote: boolean } {
  const location = pick<Record<string, unknown>>(posting, ["location"]);
  const where =
    pick<string>(location, ["fullLocation"]) ??
    [pick<string>(location, ["city"]), pick<string>(location, ["region"]), pick<string>(location, ["country"])]
      .filter(Boolean)
      .join(", ");
  const remote = pick<boolean>(location, ["remote"]) === true || /\bremote\b/i.test(where);
  return { where, remote };
}

/** True when the posting could survive the location filter, so its detail is worth requesting. */
function inMarket(posting: Record<string, unknown>, market: IngestCtx["market"]): boolean {
  const { where, remote } = postingPlace(posting);
  if (remote) return true;
  const canonical = canonicalLocation(where ? [where] : [], market.city_aliases);
  if (canonical.remote) return true;
  return locationsInMarket(canonical.cities, market);
}

/**
 * SmartRecruiters publishes every company's postings at a public API. The list
 * carries the title and location; descriptions need one request per posting,
 * so detail reads are bounded (`SMART_RECRUITERS_DETAILS`, default 100) while
 * the list pages through `SMART_RECRUITERS_MAX_PAGES` (default 5) pages of 100.
 */
export const smartrecruiters: Source = {
  name: "smartrecruiters",
  label: "SmartRecruiters",
  defaultOn: true,

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const jobs: Job[] = [];
    const errors: SourceResult["errors"] = [];
    const targets = ctx.companies.filter((c) => c.source === "smartrecruiters");
    const detailsLimit = Math.max(0, numEnv("SMART_RECRUITERS_DETAILS", DEFAULT_DETAILS));
    const maxPages = Math.max(1, numEnv("SMART_RECRUITERS_MAX_PAGES", DEFAULT_MAX_PAGES));

    const results = await scheduler.map(targets, () => "company", async (co) => {
      const out: Job[] = [];
      let ok = true;
      const slug = co.slug ?? co.uid;
      if (!slug) {
        errors.push({ source: "smartrecruiters", message: `${co.name}: missing board slug` });
        ctx.onBoardOutcome?.({ ident: companyBoardKey(co), ok: false, fetched: 0 });
        return out;
      }
      try {
        const postings: Record<string, unknown>[] = [];
        let totalFound: number | null = null;
        for (let page = 0; page < maxPages; page++) {
          let list: { content?: unknown; totalFound?: unknown } | null;
          try {
            list = (await getJson(
              smartRecruitersPostingsUrl(slug, PAGE_SIZE, page * PAGE_SIZE),
            )) as { content?: unknown; totalFound?: unknown } | null;
          } catch (error) {
            if (page === 0) throw error;
            ok = false;
            errors.push({ source: "smartrecruiters", message: `${co.name}: ${(error as Error).message}` });
            break;
          }
          if (!list || typeof list !== "object" || !Array.isArray(list.content)) {
            ok = false;
            errors.push({ source: "smartrecruiters", message: `${co.name}: invalid smartrecruiters response` });
            if (page === 0) return out;
            break;
          }
          const content = asArray<Record<string, unknown>>(list.content);
          postings.push(...content);
          if (typeof list.totalFound === "number" && Number.isFinite(list.totalFound)) {
            totalFound = list.totalFound;
          }
          if (
            content.length < PAGE_SIZE ||
            (totalFound !== null && postings.length >= totalFound)
          ) {
            break;
          }
        }

        const descriptions = new Map<string, string>();
        // A posting outside the market is dropped after collection; fetching
        // its description first only spent a detail request on it.
        const wanted = postings.filter((posting) => inMarket(posting, ctx.market)).slice(0, detailsLimit);
        // Detail calls are bounded by the scheduler's per-host key inside
        // getJson. They must not re-enter the outer "company" key: when all
        // company slots are held by boards waiting for their details, nested
        // same-key tasks starve and the whole source deadlocks.
        await Promise.all(
          wanted.map(async (posting) => {
            const id = pick<string>(posting, ["id", "uuid"]) ?? "";
            if (!id) return;
            try {
              const detail = (await getJson(
                smartRecruitersPostingUrl(slug, id),
              )) as Record<string, unknown>;
              const ad = pick<Record<string, unknown>>(detail, ["jobAd"]);
              const sections = pick<Record<string, unknown>>(ad, ["sections"]);
              const text = ["companyDescription", "jobDescription", "qualifications", "additionalInformation"]
                .map((key) => pick<string>(pick(sections, [key]), ["text"]) ?? "")
                .filter(Boolean)
                .join("\n\n");
              descriptions.set(id, text);
            } catch {
              /* the posting is still worth listing without its text */
            }
          }),
        );

        for (const posting of postings) {
          const title = pick<string>(posting, ["name", "title"]) ?? "";
          const id = pick<string>(posting, ["id", "uuid"]) ?? "";
          if (!title || !id) continue;

          const { where, remote } = postingPlace(posting);

          out.push(
            buildJob(
              {
                source: "smartrecruiters",
                company: co.name,
                title,
                url: `${PROVIDER_URLS.smartRecruitersJobs}/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`,
                locations: where ? [where] : [],
                remote,
                description: descriptions.get(id) ?? "",
                postedAt: pick<string>(posting, ["releasedDate"]) ?? undefined,
              },
              ctx.market,
            ),
          );
        }
      } catch (err) {
        ok = false;
        errors.push({ source: "smartrecruiters", message: `${co.name}: ${(err as Error).message}` });
      } finally {
        ctx.onBoardOutcome?.({ ident: companyBoardKey(co), ok, fetched: out.length });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};

export async function probeSmartRecruitersSlug(
  { name, slug, fetchFn }: DiscoveryProbeContext,
): Promise<DiscoveryHit | null> {
  const sr = (await discoveryBoardJson(
    fetchFn,
    smartRecruitersPostingsUrl(slug),
  )) as { totalFound?: number; content?: { company?: { name?: string } }[] } | null;
  if (!sr) return null;
  const count = Number(sr.totalFound ?? sr.content?.length ?? 0);
  const actual = sr.content?.[0]?.company?.name ?? "";
  if (count > 0 && actual && sameCompany(name, actual)) {
    return { name: actual, source: "smartrecruiters", ident: slug, openRoles: count };
  }
  return null;
}
