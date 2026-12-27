import type { Job } from "../types.ts";
import type { Company, Market } from "../config.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, getJson, pick } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { keyForUrl, scheduler } from "../concurrency.ts";
import { env, getRunSignal } from "../util.ts";
import { atsJson } from "./ats-fetch.ts";
import type { Detection } from "./detect.ts";

const BASE = "https://www.comeet.co/careers-api/2.0/company";

export function comeetPositionsUrl(uid: string, token: string, details = true): string {
  return `${BASE}/${encodeURIComponent(uid)}/positions?token=${encodeURIComponent(token)}&details=${details}`;
}

async function findComeetToken(pageUrl: string): Promise<string | undefined> {
  if (env("ATS_PROXY")) {
    try {
      const data = (await atsJson(pageUrl)) as { token?: unknown } | null;
      return typeof data?.token === "string" && data.token ? data.token : undefined;
    } catch {
      return undefined;
    }
  }
  try {
    const res = await scheduler.run(
      keyForUrl(pageUrl),
      () =>
        fetch(pageUrl, {
          headers: { "user-agent": "JobJade/0.1" },
          redirect: "manual",
          signal: AbortSignal.timeout(20_000),
        }),
      getRunSignal(),
    );
    if (!res.ok || (res.status >= 300 && res.status < 400)) return undefined;
    const html = await res.text();
    const direct = html.match(/positions\?token=([A-Za-z0-9_-]{6,})/);
    if (direct) return direct[1];
    const quoted = html.match(/["']token["']\s*:\s*["']([A-Za-z0-9_-]{6,})["']/);
    return quoted?.[1];
  } catch {
    return undefined;
  }
}

export async function detectComeet(url: URL, name?: string): Promise<Detection | null> {
  const host = url.hostname.replace(/^www\./, "");
  if (host !== "comeet.com" && !host.endsWith(".comeet.com")) return null;
  if (url.protocol !== "https:") throw new Error("Comeet detection requires an https URL");
  const uid = (url.pathname.match(/\/([A-Z0-9]{1,4}\.[A-Z0-9]{3})\b/i) ?? [])[1];
  if (!uid) throw new Error("could not find a Comeet company UID in that URL");
  const token = await findComeetToken(url.toString());
  if (!token) {
    throw new Error(
      `found Comeet UID ${uid} but no public token on the page. ` +
        "Open the careers page, view source, and search for 'token=' — then add it with npm run boards -- add.",
    );
  }
  return {
    company: { name: name ?? `comeet-${uid}`, source: "comeet", uid, token },
    note: "token scraped from the careers page; verify it still works",
  };
}

interface ComeetDetail {
  name?: string;
  value?: string;
}

/**
 * The Careers API returns a JSON array at the top level, not an object with a
 * `positions` key. It also has no `description` field: the text lives in a
 * `details` array of named sections. Both shaped the first version of this
 * adapter into silently returning zero jobs.
 */
export function mapPositions(data: unknown, company: Company, market: Market): Job[] {
  const positions = Array.isArray(data)
    ? data
    : asArray(pick<unknown[]>(data, ["positions", "data", "jobs"]));

  const jobs: Job[] = [];
  for (const p of positions) {
    const title = pick<string>(p, ["name", "title", "position_name"]) ?? "";
    if (!title) continue;

    const loc = pick<unknown>(p, ["location", "locations"]);
    const locName =
      typeof loc === "string" ? loc : (pick<string>(loc, ["name", "city"]) ?? "");

    const workplace = String(pick<string>(p, ["workplace_type"]) ?? "").toLowerCase();
    const isRemote = workplace.includes("remote") || Boolean(pick<boolean>(loc, ["is_remote"]));

    const description = asArray<ComeetDetail>(pick(p, ["details", "description_details"]))
      .map((d) => {
        if (!d?.value) return "";
        // "Description" is the body; anything else is a section heading worth keeping.
        return d.name && !/^description$/i.test(d.name) ? `## ${d.name}\n${d.value}` : d.value;
      })
      .filter(Boolean)
      .join("\n");

    const uid = pick<string>(p, ["uid", "id", "position_uid"]) ?? "";
    const url =
      pick<string>(p, ["url_active_page", "url_comeet_hosted_page", "url"]) ??
      (company.uid ? `https://www.comeet.com/jobs/${company.uid}/${uid}` : "");

    jobs.push(
      buildJob(
        {
          source: "comeet",
          company: company.name,
          title,
          url,
          locations: locName ? [locName] : [],
          remote: isRemote,
          description,
          postedAt:
            pick<string>(p, ["time_updated", "updated_at", "created_at"]) ?? undefined,
        },
        market,
      ),
    );
  }
  return jobs;
}

export const comeet: Source = {
  name: "comeet",
  label: "Comeet",

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const jobs: Job[] = [];
    const errors: SourceResult["errors"] = [];

    const targets = ctx.companies.filter((c) => c.source === "comeet");
    const results = await scheduler.map(targets, () => "company", async (co) => {
      const out: Job[] = [];
      const url = comeetPositionsUrl(co.uid!, co.token!);
      try {
        const data = await getJson(url);
        const positions = Array.isArray(data)
          ? data
          : data && typeof data === "object"
            ? (["positions", "data", "jobs"] as const)
                .map((key) => (data as Record<string, unknown>)[key])
                .find((value): value is unknown[] => Array.isArray(value))
            : undefined;
        if (!positions) {
          errors.push({ source: "comeet", message: `${co.name}: invalid comeet response` });
          return out;
        }
        out.push(...mapPositions(data, co, ctx.market));
      } catch (err) {
        errors.push({ source: "comeet", message: `${co.name}: ${(err as Error).message}` });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};
