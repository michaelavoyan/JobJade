import type { Job } from "../types.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, companyBoardKey, pick, readJsonResponse } from "./types.ts";
import { hibobProviderUrl, normalizeHibobTenant } from "../../shared/provider-directory.ts";

export { normalizeHibobTenant };
import { atsJson } from "./ats-fetch.ts";
import { buildJob } from "../enrich/index.ts";
import { scheduler } from "../concurrency.ts";
import { normCompanyName, sameCompany } from "../company-name.ts";
import {
  discoveryBoardJson,
  discoveryPageTitle,
  type DiscoveryHit,
  type DiscoveryProbeContext,
} from "./discovery-probe.ts";
import type { SeedHealthCheckContext, SeedHealthCheckResult, SeedValidationInput } from "./provider-registry.ts";

/** Provider-owned URLs and identity verification for HiBob discovery/ingest. */
export function hibobJobAdUrl(tenant: string): string {
  return hibobProviderUrl(tenant, "/api/job-ad");
}

export function hibobCareersUrl(tenant: string): string {
  return hibobProviderUrl(tenant, "/");
}

/** HiBob has no company name in its job-ad payload; verify the tenant directly or by page title. */
export function hibobIdentityMatches(name: string, tenant: string, pageTitle = ""): boolean {
  const normalized = normalizeHibobTenant(tenant);
  if (!normalized) return false;
  if (normCompanyName(name) === normalized) return true;
  return Boolean(pageTitle && sameCompany(name, pageTitle));
}

/**
 * HiBob is Israeli and its careers module is JSON, but it needs a per-tenant
 * header and sends no CORS headers; the Worker route supplies both.
 */
export const hibob: Source = {
  name: "hibob",
  label: "HiBob",

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const jobs: Job[] = [];
    const errors: SourceResult["errors"] = [];
    const targets = ctx.companies.filter((c) => c.source === "hibob" && c.slug);

    const results = await scheduler.map(targets, () => "company", async (company) => {
      const out: Job[] = [];
      let ok = true;
      const tenant = normalizeHibobTenant(company.slug!);
      if (!tenant) {
        errors.push({ source: "hibob", message: `${company.name}: invalid hibob tenant` });
        ctx.onBoardOutcome?.({ ident: companyBoardKey(company), ok: false, fetched: 0 });
        return out;
      }
      const url = hibobJobAdUrl(tenant);
      try {
        const data = (await atsJson(url, { companyidentifier: tenant })) as {
          jobAdDetails?: unknown;
        } | null;
        if (!data || typeof data !== "object" || !Array.isArray(data.jobAdDetails)) {
          ok = false;
          errors.push({ source: "hibob", message: `${company.name}: invalid hibob response` });
          return out;
        }
        for (const raw of asArray<unknown>(data.jobAdDetails)) {
          const title = pick<string>(raw, ["title"]) ?? "";
          const id = pick<string>(raw, ["id"]) ?? "";
          if (!title || !id) continue;

          const posting = asArray<Record<string, unknown>>(pick(raw, ["postingLocations"]));
          const locations = posting
            .map((place) => {
              const city = pick<string>(place, ["city"]) ?? "";
              const country = pick<string>(place, ["country"]) ?? "";
              return [city, country].filter(Boolean).join(", ");
            })
            .filter(Boolean);
          const site = pick<string>(raw, ["site"]) ?? "";
          const countryName = pick<string>(raw, ["country"]) ?? "";
          const workspace = String(pick<string>(raw, ["workspaceType"]) ?? "").toLowerCase();

          out.push(
            buildJob(
              {
                source: "hibob",
                company: company.name,
                title,
                url: hibobProviderUrl(tenant, `/jobs/${id}`),
                locations: locations.length
                  ? locations
                  : [site, countryName].filter(Boolean),
                remote: workspace === "remote",
                hybrid: workspace === "hybrid",
                description: [
                  pick<string>(raw, ["description"]),
                  pick<string>(raw, ["requirements"]),
                  pick<string>(raw, ["responsibilities"]),
                ]
                  .filter(Boolean)
                  .join("\n"),
                postedAt: pick<string>(raw, ["publishedAt"]) ?? undefined,
              },
              ctx.market,
            ),
          );
        }
      } catch (err) {
        ok = false;
        errors.push({ source: "hibob", message: `${company.name}: ${(err as Error).message}` });
      } finally {
        ctx.onBoardOutcome?.({ ident: companyBoardKey(company), ok, fetched: out.length });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};

export async function probeHibobSlug(
  { name, slug, fetchFn }: DiscoveryProbeContext,
): Promise<DiscoveryHit | null> {
  const hb = (await discoveryBoardJson(
    fetchFn,
    hibobJobAdUrl(slug),
    { companyidentifier: slug },
  )) as { jobAdDetails?: unknown[] } | null;
  if (!hb) return null;
  const count = hb.jobAdDetails?.length ?? 0;
  if (!count) return null;
  const title = hibobIdentityMatches(name, slug)
    ? ""
    : await discoveryPageTitle(fetchFn, hibobCareersUrl(slug), { viaProxy: true });
  if (!hibobIdentityMatches(name, slug, title)) return null;
  return { name, source: "hibob", ident: slug, openRoles: count };
}

export function validateHibobSeed(entry: SeedValidationInput): string | null {
  return normalizeHibobTenant(entry.ident) ? null : "hibob ident must be a tenant slug";
}

export async function checkHibobSeedHealth(
  board: { ident: string },
  ctx: SeedHealthCheckContext,
): Promise<SeedHealthCheckResult> {
  const slug = normalizeHibobTenant(board.ident);
  if (!slug) return { ok: false, error: "bad hibob tenant" };
  const url = hibobJobAdUrl(slug);
  const res = await ctx.fetchFn(url, {
    headers: {
      accept: "application/json",
      "user-agent": "JobJade/0.1",
      companyidentifier: slug,
    },
    signal: AbortSignal.timeout(ctx.timeoutMs),
  });
  if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  const data = (await readJsonResponse(res)) as { jobAdDetails?: unknown } | null;
  if (!data || typeof data !== "object" || !Array.isArray(data.jobAdDetails)) {
    return { ok: false, error: "invalid hibob response" };
  }
  return { ok: true, roles: data.jobAdDetails.length };
}
