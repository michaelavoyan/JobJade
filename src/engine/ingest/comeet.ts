import type { Job } from "../types.ts";
import type { Company, Market } from "../config.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, companyBoardKey, getJson, pick, readJsonResponse } from "./types.ts";
import { buildJob } from "../enrich/index.ts";
import { scheduler } from "../concurrency.ts";
import { discoveryPageHtml } from "./discovery-probe.ts";
import { isComeetHost, PROVIDER_URLS } from "../../shared/provider-directory.ts";
import type { Detection } from "./detect.ts";
import type { SeedHealthCheckContext, SeedHealthCheckResult, SeedValidationInput } from "./provider-registry.ts";

const BASE = `${PROVIDER_URLS.comeetApi}/careers-api/2.0/company`;

export function comeetPositionsUrl(uid: string, token: string, details = true): string {
  return `${BASE}/${encodeURIComponent(uid)}/positions?token=${encodeURIComponent(token)}&details=${details}`;
}

function comeetTokenFromPage(html: string): string | undefined {
  const direct = html.match(/positions\?token=([A-Za-z0-9_-]{6,})/);
  if (direct) return direct[1];
  const quoted = html.match(/["']token["']\s*:\s*["']([A-Za-z0-9_-]{6,})["']/);
  return quoted?.[1];
}

async function findComeetToken(pageUrl: string): Promise<string | undefined> {
  try {
    const html = await discoveryPageHtml(fetch, pageUrl, { viaProxy: true });
    return comeetTokenFromPage(html);
  } catch {
    return undefined;
  }
}

export async function detectComeet(url: URL, name?: string): Promise<Detection | null> {
  const host = url.hostname.replace(/^www\./, "");
  if (!isComeetHost(host)) return null;
  if (url.protocol !== "https:") throw new Error("Comeet detection requires an https URL");
  const uid = (url.pathname.match(/\/([A-Z0-9]{1,4}\.[A-Z0-9]{3})\b/i) ?? [])[1];
  if (!uid) throw new Error("could not find a Comeet company UID in that URL");
  const token = await findComeetToken(url.toString());
  if (!token) {
    throw new Error(
      `found Comeet UID ${uid} but no public token on the page. ` +
        "Open the careers page in a browser and verify that its public token is visible.",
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
    const isHybrid = workplace.includes("hybrid") || Boolean(pick<boolean>(loc, ["is_hybrid"]));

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
      (company.uid ? `${PROVIDER_URLS.comeetWeb}/jobs/${company.uid}/${uid}` : "");

    jobs.push(
      buildJob(
        {
          source: "comeet",
          company: company.name,
          title,
          url,
          locations: locName ? [locName] : [],
          remote: isRemote,
          hybrid: isHybrid,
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
      let ok = true;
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
          ok = false;
          errors.push({ source: "comeet", message: `${co.name}: invalid comeet response` });
          return out;
        }
        out.push(...mapPositions(data, co, ctx.market));
      } catch (err) {
        ok = false;
        errors.push({ source: "comeet", message: `${co.name}: ${(err as Error).message}` });
      } finally {
        ctx.onBoardOutcome?.({ ident: companyBoardKey(co), ok, fetched: out.length });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};

export function validateComeetSeed(entry: SeedValidationInput): string | null {
  return entry.token ? null : "comeet entry needs its public company token";
}

export async function checkComeetSeedHealth(
  board: { ident: string; token?: string },
  ctx: SeedHealthCheckContext,
): Promise<SeedHealthCheckResult> {
  const url = comeetPositionsUrl(board.ident, board.token ?? "", false);
  const res = await ctx.fetchFn(url, {
    headers: { accept: "application/json", "user-agent": "JobJade/0.1" },
    signal: AbortSignal.timeout(ctx.timeoutMs),
  });
  if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  const data = await readJsonResponse(res);
  const rows = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? (["positions", "data", "jobs"] as const)
          .map((key) => (data as Record<string, unknown>)[key])
          .find((value): value is unknown[] => Array.isArray(value))
      : undefined;
  if (!rows) return { ok: false, error: "invalid comeet response" };
  return { ok: true, roles: rows.length };
}
