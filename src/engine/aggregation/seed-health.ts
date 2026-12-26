/**
 * Live health checks for curated public board seeds.
 *
 * Read-only: asks each public endpoint whether the board still exists and how
 * many postings it returns. Transient network/rate-limit errors are reported
 * separately from definitive missing/empty boards so callers do not drop a
 * healthy seed on a temporary 429.
 */
import type { CatalogBoardInput } from "./catalog.ts";
import { loadSeedBoards } from "./seeds.ts";
import { parseWorkdaySlug } from "../ingest/workday.ts";


export interface SeedHealthEntry {
  ats: string;
  ident: string;
  name: string;
  ok: boolean;
  /** Roles matching the market filter (or all roles when no filter applies). */
  roles?: number;
  /** Unfiltered board size, set when a market filter hides every role. */
  totalRoles?: number;
  status?: number;
  error?: string;
}

export interface SeedHealthOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  searchText?: string;
  /** Only check these ATS names; omitted checks every seed. */
  ats?: string[];
}

export interface SeedHealthReport {
  total: number;
  healthy: number;
  unhealthy: number;
  entries: SeedHealthEntry[];
}

export function defaultSeedSearchText(market: string): string {
  const code = market.toUpperCase();
  if (code === "IL") return "Israel";
  if (code === "US") return "United States";
  return code;
}

async function responseJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function checkSeedBoard(
  board: CatalogBoardInput,
  options: SeedHealthOptions = {},
): Promise<SeedHealthEntry> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const base: SeedHealthEntry = { ats: board.ats, ident: board.ident, name: board.name, ok: false };
  try {
    if (board.ats === "comeet") {
      const url = `https://www.comeet.co/careers-api/2.0/company/${encodeURIComponent(board.ident)}/positions?token=${encodeURIComponent(board.token ?? "")}&details=false`;
      const res = await fetchFn(url, {
        headers: { accept: "application/json", "user-agent": "JobJade/0.1" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return { ...base, status: res.status, error: `HTTP ${res.status}` };
      const data = await responseJson(res);
      const rows = Array.isArray(data)
        ? data
        : Array.isArray((data as { positions?: unknown[] } | null)?.positions)
          ? (data as { positions: unknown[] }).positions
          : [];
      const roles = rows.length;
      return roles > 0
        ? { ...base, ok: true, roles }
        : { ...base, roles: 0, error: "returned 0 positions" };
    }
    if (board.ats === "hibob") {
      const slug = board.ident.trim().toLowerCase();
      const url = `https://${encodeURIComponent(slug)}.careers.hibob.com/api/job-ad`;
      const res = await fetchFn(url, {
        headers: {
          accept: "application/json",
          "user-agent": "JobJade/0.1",
          companyidentifier: slug,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return { ...base, status: res.status, error: `HTTP ${res.status}` };
      const data = (await responseJson(res)) as { jobAdDetails?: unknown } | null;
      const rows = Array.isArray(data?.jobAdDetails) ? data.jobAdDetails : [];
      return rows.length > 0
        ? { ...base, ok: true, roles: rows.length }
        : { ...base, roles: 0, error: "returned 0 postings" };
    }
    if (board.ats === "workday") {
      const parsed = parseWorkdaySlug(board.ident);
      if (!parsed) return { ...base, error: "bad workday host/site" };
      const url = `https://${parsed.host}/wday/cxs/${encodeURIComponent(parsed.tenant)}/${encodeURIComponent(parsed.site)}/jobs`;
      const searchText = options.searchText ?? "";
      const query = async (text: string): Promise<Response> =>
        fetchFn(url, {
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
          signal: AbortSignal.timeout(timeoutMs),
        });
      const readTotal = async (res: Response): Promise<number | null> => {
        if (!res.ok) return null;
        const data = (await responseJson(res)) as { total?: unknown; jobPostings?: unknown } | null;
        if (!data || !Array.isArray(data.jobPostings)) return null;
        return Number(data.total ?? data.jobPostings.length);
      };

      const res = await query(searchText);
      if (!res.ok) return { ...base, status: res.status, error: `HTTP ${res.status}` };
      const roles = await readTotal(res);
      if (roles === null) return { ...base, error: "invalid workday response" };
      if (roles > 0) return { ...base, ok: true, roles };
      if (!searchText) return { ...base, roles: 0, error: "returned 0 postings" };

      // A market search can hide every role on a live global board. Ask once
      // without the filter so a temporary zero-market seed is not treated as
      // dead; only a board empty without the filter is definitely empty.
      const unfiltered = await query("");
      if (!unfiltered.ok) {
        return { ...base, status: unfiltered.status, error: `HTTP ${unfiltered.status}` };
      }
      const totalRoles = await readTotal(unfiltered);
      if (totalRoles === null) return { ...base, error: "invalid workday response" };
      return totalRoles > 0
        ? { ...base, ok: true, roles: 0, totalRoles }
        : { ...base, roles: 0, totalRoles: 0, error: "returned 0 postings" };
    }
    return { ...base, error: `no health check for ${board.ats}` };
  } catch (error) {
    const name = (error as Error)?.name;
    return { ...base, error: name === "TimeoutError" ? "timeout" : (error as Error).message };
  }
}

export async function checkSeedBoards(
  market: string,
  options: SeedHealthOptions & { boards?: CatalogBoardInput[] } = {},
): Promise<SeedHealthReport> {
  const allBoards = options.boards ?? loadSeedBoards(market);
  const boards = options.ats?.length
    ? allBoards.filter((board) => options.ats!.includes(board.ats))
    : allBoards;
  const entries: SeedHealthEntry[] = [];
  for (const board of boards) {
    entries.push(await checkSeedBoard(board, options));
  }
  return {
    total: entries.length,
    healthy: entries.filter((entry) => entry.ok).length,
    unhealthy: entries.filter((entry) => !entry.ok).length,
    entries,
  };
}

/** Only definitely dead/empty seeds should disappear from the index. */
export function isDefinitelyUnhealthySeed(entry: SeedHealthEntry): boolean {
  if (entry.ok) return false;
  if (entry.status === 401 || entry.status === 403 || entry.status === 404 || entry.status === 410) {
    return true;
  }
  return entry.roles === 0;
}
