import type { Job } from "../types.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, companyBoardKey, pick, readJsonResponse } from "./types.ts";
import { atsJson, atsPost } from "./ats-fetch.ts";
import { buildJob } from "../enrich/index.ts";
import { numEnv } from "../util.ts";
import { scheduler } from "../concurrency.ts";
import { locationsInMarket } from "../filter/location.ts";
import { parseWorkdaySlug, type WorkdayBoard } from "./workday-board.ts";
import { isWorkdayDomainHost, parseWorkdayHost } from "../../shared/provider-directory.ts";
import type { Detection } from "./detect.ts";
import type { SeedHealthCheckContext, SeedHealthCheckResult, SeedValidationInput } from "./provider-registry.ts";

export { parseWorkdaySlug, type WorkdayBoard } from "./workday-board.ts";

/** Workday caps a page at 20 postings; a larger limit is rejected. */
const PAGE = 20;
/**
 * Current IL seeds measure up to 348 matching roles on one board (18 pages),
 * so 20 pages / 400 details covers them with headroom.
 */
const DEFAULT_MAX_PAGES = 20;
const DEFAULT_DETAILS = 400;

function cxs(board: WorkdayBoard): string {
  return `https://${board.host}/wday/cxs/${encodeURIComponent(board.tenant)}/${encodeURIComponent(board.site)}`;
}

export function workdayListUrl(board: WorkdayBoard): string {
  return `${cxs(board)}/jobs`;
}

export function detectWorkday(url: URL, name?: string): Detection | null {
  const host = url.hostname.replace(/^www\./, "");
  if (!isWorkdayDomainHost(host)) return null;
  const parsedHost = parseWorkdayHost(host);
  if (!parsedHost) throw new Error("not a Workday career-site host");
  const workdayHost = parsedHost.host;
  const segments = url.pathname.split("/").filter(Boolean);
  const site = /^[a-z]{2}-[A-Z]{2}$/.test(segments[0] ?? "") ? segments[1] : segments[0];
  if (!site) throw new Error("could not find a Workday career site in that URL");
  const parsed = parseWorkdaySlug(`${workdayHost}/${site}`);
  if (!parsed) throw new Error("invalid Workday career-site path");
  return {
    company: {
      name: name ?? parsed.tenant,
      source: "workday",
      slug: `${parsed.host}/${parsed.site}`,
    },
  };
}

function workdayDetailUrl(board: WorkdayBoard, externalPath: string): string {
  return `${cxs(board)}${externalPath}`;
}

function workdayJobUrl(board: WorkdayBoard, externalPath: string): string {
  return `https://${board.host}/${board.site}${externalPath}`;
}

interface WorkdayPosting {
  title?: string;
  externalPath?: string;
  locationsText?: string;
  postedOn?: string;
}

function marketSearchText(market: IngestCtx["market"]): string {
  return market.country_names?.[0]?.trim() ?? "";
}

/**
 * A Workday board is global. Skip detail requests for postings whose list
 * location has no evidence of the selected country. An empty or purely
 * generic-remote summary stays unknown and may still reveal a country in the
 * detail payload.
 */
function postingCouldBeInMarket(
  posting: WorkdayPosting,
  market: IngestCtx["market"],
): boolean {
  const where = pick<string>(posting, ["locationsText"]) ?? "";
  if (!where.trim()) return true;
  if (locationsInMarket([where], market)) return true;
  return (
    where
      .replace(
        /\b(?:remote|work from home|work remotely|work remote|remote work|hybrid|anywhere|worldwide|global)\b/gi,
        " ",
      )
      .replace(/[^a-z0-9]+/gi, "")
      .trim() === ""
  );
}

/** One page of the public posting list. The endpoint is POST-only. */
export async function workdayPage(
  board: WorkdayBoard,
  offset: number,
  searchText = "",
): Promise<{ total: number; postings: WorkdayPosting[] }> {
  const data = (await atsPost(workdayListUrl(board), {
    appliedFacets: {},
    limit: PAGE,
    offset,
    searchText,
  })) as { total?: unknown; jobPostings?: unknown } | null;
  if (!data || typeof data !== "object" || !Array.isArray(data.jobPostings)) {
    throw new Error("invalid Workday response");
  }
  if (
    data.total !== undefined &&
    !(typeof data.total === "number" && Number.isInteger(data.total) && data.total >= 0)
  ) {
    throw new Error("invalid Workday response");
  }
  return {
    total: data.total ?? data.jobPostings.length,
    postings: asArray<WorkdayPosting>(data.jobPostings),
  };
}

interface WorkdayDetail {
  jobDescription?: string;
  location?: string;
  startDate?: string;
  externalUrl?: string;
}

export const workday: Source = {
  name: "workday",
  label: "Workday",
  defaultOn: true,

  async fetch(ctx: IngestCtx): Promise<SourceResult> {
    const jobs: Job[] = [];
    const errors: SourceResult["errors"] = [];
    const targets = ctx.companies.filter((c) => c.source === "workday" && c.slug);
    const pages = Math.max(1, numEnv("WORKDAY_PAGES", DEFAULT_MAX_PAGES));
    const details = Math.max(0, numEnv("WORKDAY_DETAILS", DEFAULT_DETAILS));
    const searchText = marketSearchText(ctx.market);

    const results = await scheduler.map(targets, () => "company", async (company) => {
      const out: Job[] = [];
      let ok = true;
      const board = parseWorkdaySlug(company.slug!);
      if (!board) {
        errors.push({ source: "workday", message: `${company.name}: bad board "${company.slug}"` });
        ctx.onBoardOutcome?.({ ident: companyBoardKey(company), ok: false, fetched: 0 });
        return out;
      }

      let seen = 0;
      let detailsRead = 0;
      try {
        for (let page = 0; page < pages; page++) {
          const { total, postings } = await workdayPage(board, page * PAGE, searchText);
          if (!postings.length) break;
          seen += postings.length;

          const valid = postings.filter(
            (posting) =>
              pick<string>(posting, ["title"]) &&
              pick<string>(posting, ["externalPath"]) &&
              postingCouldBeInMarket(posting, ctx.market),
          );
          const wanted = valid.slice(0, Math.max(0, details - detailsRead));
          detailsRead += wanted.length;
          const detailByPath = new Map<string, WorkdayDetail>();
          // atsJson already bounds requests per host; do not nest the same
          // "company" scheduler key inside an outer company task, or 40
          // waiting boards starve their own detail calls.
          await Promise.all(
            wanted.map(async (posting) => {
              const path = pick<string>(posting, ["externalPath"]) ?? "";
              try {
                const data = (await atsJson(workdayDetailUrl(board, path))) as {
                  jobPostingInfo?: WorkdayDetail;
                };
                detailByPath.set(path, data.jobPostingInfo ?? {});
              } catch {
                /* the posting is still worth listing without its text */
              }
            }),
          );

          for (const posting of valid) {
            const title = pick<string>(posting, ["title"]) ?? "";
            const path = pick<string>(posting, ["externalPath"]) ?? "";
            const detail = detailByPath.get(path) ?? {};

            const where = pick<string>(detail, ["location"]) ?? pick<string>(posting, ["locationsText"]) ?? "";
            out.push(
              buildJob(
                {
                  source: "workday",
                  company: company.name,
                  title,
                  url: pick<string>(detail, ["externalUrl"]) ?? workdayJobUrl(board, path),
                  locations: where ? [where] : [],
                  remote: /\bremote\b/i.test(where),
                  description: pick<string>(detail, ["jobDescription"]) ?? "",
                  postedAt: pick<string>(detail, ["startDate"]) ?? undefined,
                },
                ctx.market,
              ),
            );
          }

          if (seen >= total) break;
        }
      } catch (err) {
        ok = false;
        errors.push({ source: "workday", message: `${company.name}: ${(err as Error).message}` });
      } finally {
        ctx.onBoardOutcome?.({ ident: companyBoardKey(company), ok, fetched: out.length });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};

export function validateWorkdaySeed(entry: SeedValidationInput): string | null {
  return parseWorkdaySlug(entry.ident) ? null : "workday ident must be host/site";
}

export async function checkWorkdaySeedHealth(
  board: { ident: string },
  ctx: SeedHealthCheckContext,
): Promise<SeedHealthCheckResult> {
  const parsed = parseWorkdaySlug(board.ident);
  if (!parsed) return { ok: false, error: "bad workday host/site" };
  const url = workdayListUrl(parsed);
  const searchText = ctx.searchText ?? "";
  const query = async (text: string): Promise<Response> =>
    ctx.fetchFn(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "JobJade/0.1",
      },
      body: JSON.stringify({
        appliedFacets: {},
        limit: 1,
        offset: 0,
        searchText: text,
      }),
      signal: AbortSignal.timeout(ctx.timeoutMs),
    });
  const readTotal = async (res: Response): Promise<number | null> => {
    if (!res.ok) return null;
    const data = (await readJsonResponse(res)) as { total?: unknown; jobPostings?: unknown } | null;
    if (!data || !Array.isArray(data.jobPostings)) return null;
    if (data.total === undefined) return data.jobPostings.length;
    return typeof data.total === "number" && Number.isInteger(data.total) && data.total >= 0
      ? data.total
      : null;
  };

  const res = await query(searchText);
  if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  const roles = await readTotal(res);
  if (roles === null) return { ok: false, error: "invalid workday response" };
  if (roles > 0) return { ok: true, roles };
  if (!searchText) return { ok: true, roles: 0 };

  let unfiltered: Response | null = null;
  try {
    unfiltered = await query("");
  } catch {
    /* keep the valid zero-market result */
  }
  if (!unfiltered || !unfiltered.ok) return { ok: true, roles: 0 };
  const totalRoles = await readTotal(unfiltered);
  if (totalRoles === null) return { ok: true, roles: 0 };
  return { ok: true, roles: 0, totalRoles };
}
