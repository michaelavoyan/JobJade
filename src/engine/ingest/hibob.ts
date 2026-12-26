import type { Job } from "../types.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, pick } from "./types.ts";
import { atsJson } from "./ats-fetch.ts";
import { buildJob } from "../enrich/index.ts";
import { scheduler } from "../concurrency.ts";
import { normalizeHibobTenant } from "../boards.ts";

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
      const tenant = normalizeHibobTenant(company.slug!);
      if (!tenant) {
        errors.push({ source: "hibob", message: `${company.name}: invalid hibob tenant` });
        return out;
      }
      const url = `https://${tenant}.careers.hibob.com/api/job-ad`;
      try {
        const data = (await atsJson(url, { companyidentifier: tenant })) as {
          jobAdDetails?: unknown;
        } | null;
        if (!data || typeof data !== "object" || !Array.isArray(data.jobAdDetails)) {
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

          out.push(
            buildJob(
              {
                source: "hibob",
                company: company.name,
                title,
                url: `https://${tenant}.careers.hibob.com/jobs/${id}`,
                locations: locations.length
                  ? locations
                  : [site, countryName].filter(Boolean),
                remote: pick<string>(raw, ["workspaceType"]) === "remote",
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
        errors.push({ source: "hibob", message: `${company.name}: ${(err as Error).message}` });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};
