import type { Job } from "../types.ts";
import { PROVIDER_URLS, urlHost } from "../../shared/provider-directory.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, companyBoardKey, getJson, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { scheduler } from "../concurrency.ts";
import { sameCompany } from "../company-name.ts";
import {
  discoveryGet,
  type DiscoveryHit,
  type DiscoveryProbeContext,
} from "./discovery-probe.ts";
import type { Detection } from "./detect.ts";

export function detectGreenhouse(url: URL, name?: string): Detection | null {
  const host = url.hostname.replace(/^www\./, "");
  if (
    host !== urlHost(PROVIDER_URLS.greenhouseWeb) &&
    host !== urlHost(PROVIDER_URLS.greenhouseJobBoards)
  ) {
    return null;
  }
  const segment = url.pathname.split("/").filter(Boolean)[0];
  if (!segment) throw new Error("could not find a Greenhouse board in that URL");
  return { company: { name: name ?? segment, source: "greenhouse", slug: segment } };
}

export function greenhouseBoardUrl(slug: string): string {
  return `${PROVIDER_URLS.greenhouseApi}/v1/boards/${encodeURIComponent(slug)}`;
}

export function greenhouseJobsUrl(slug: string, content = true): string {
  return `${greenhouseBoardUrl(slug)}/jobs?content=${content}`;
}

export const greenhouse: Source = {
  name: "greenhouse",
  label: "Greenhouse",

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const jobs: Job[] = [];
    const errors: SourceResult["errors"] = [];
    const targets = ctx.companies.filter((c) => c.source === "greenhouse");

    const results = await scheduler.map(targets, () => "company", async (co) => {
      const out: Job[] = [];
      let ok = true;
      const url = greenhouseJobsUrl(co.slug!);
      try {
        const data = await getJson(url);
        const raw = pick<unknown>(data, ["jobs"]);
        if (!Array.isArray(raw)) {
          ok = false;
          errors.push({ source: "greenhouse", message: `${co.name}: invalid greenhouse response` });
          return out;
        }
        const list = asArray(raw);

        for (const j of list) {
          const title = pick<string>(j, ["title", "name"]) ?? "";
          if (!title) continue;

          const locObj = pick<unknown>(j, ["location"]);
          const locName =
            typeof locObj === "string" ? locObj : pick<string>(locObj, ["name"]) ?? "";
          const offices = asArray<unknown>(pick(j, ["offices", "departments"]))
            .map((o) => pick<string>(o, ["name"]) ?? "")
            .filter(Boolean);

          out.push(
            buildJob(
              {
                source: "greenhouse",
                company: co.name,
                title,
                url: pick<string>(j, ["absolute_url", "url"]) ?? "",
                locations: [locName, ...offices].filter(Boolean),
                remote: /remote/i.test(locName),
                description:
                  pick<string>(j, ["content", "description", "content_plain"]) ?? "",
                postedAt: pick<string>(j, ["updated_at", "created_at"]) ?? undefined,
              },
              ctx.market,
            ),
          );
        }
      } catch (err) {
        ok = false;
        errors.push({
          source: "greenhouse",
          message: `${co.name}: ${(err as Error).message}`,
        });
      } finally {
        ctx.onBoardOutcome?.({ ident: companyBoardKey(co), ok, fetched: out.length });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};

export async function probeGreenhouseSlug(
  { name, slug, fetchFn }: DiscoveryProbeContext,
): Promise<DiscoveryHit | null> {
  const gh = await discoveryGet(fetchFn, greenhouseBoardUrl(slug));
  if (!gh?.ok) return null;
  const board = (await gh.json()) as { name?: string };
  if (!sameCompany(name, board.name ?? "")) return null;
  const jobs = await discoveryGet(fetchFn, greenhouseJobsUrl(slug, false));
  const list = jobs?.ok ? ((await jobs.json()) as { jobs?: unknown[] }).jobs ?? [] : [];
  if (list.length === 0) return null;
  return { name: board.name ?? name, source: "greenhouse", ident: slug, openRoles: list.length };
}
