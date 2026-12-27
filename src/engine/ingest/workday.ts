import type { Job } from "../types.ts";
import type { Source, SourceResult, IngestCtx } from "./types.ts";
import { asArray, pick } from "./types.ts";
import { atsJson, atsPost } from "./ats-fetch.ts";
import { buildJob } from "../enrich/index.ts";
import { numEnv } from "../util.ts";
import { scheduler } from "../concurrency.ts";
import { locationsInMarket } from "../filter/location.ts";
import { parseWorkdaySlug, type WorkdayBoard } from "../boards.ts";
import type { Detection } from "./detect.ts";

export { parseWorkdaySlug, type WorkdayBoard } from "../boards.ts";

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
  if (!host.endsWith(".myworkdayjobs.com")) return null;
  const workdayHost = host.match(/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/)?.[0];
  if (!workdayHost) throw new Error("not a Workday career-site host");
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
 * location is outside the selected market; unknown or remote locations still
 * fetch details because the full location may differ from the list summary.
 */
function postingCouldBeInMarket(
  posting: WorkdayPosting,
  market: IngestCtx["market"],
): boolean {
  const where = pick<string>(posting, ["locationsText"]) ?? "";
  if (!where.trim()) return true;
  if (/\bremote\b/i.test(where)) return true;
  return locationsInMarket([where], market);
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
      const board = parseWorkdaySlug(company.slug!);
      if (!board) {
        errors.push({ source: "workday", message: `${company.name}: bad board "${company.slug}"` });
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
        errors.push({ source: "workday", message: `${company.name}: ${(err as Error).message}` });
      }
      return out;
    });
    for (const batch of results) jobs.push(...batch);

    return { jobs, errors };
  },
};
