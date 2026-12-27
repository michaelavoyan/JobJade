/**
 * Live health checks for curated public board seeds.
 *
 * Read-only: asks each public endpoint whether the board still exists and how
 * many postings it returns. A valid response with zero roles is a live empty
 * board, not a dead seed; only definitive missing/forbidden statuses are dead.
 * Transient network/rate-limit/invalid responses never drop a healthy seed.
 */
import type { CatalogBoardInput } from "./catalog.ts";
import { loadSeedBoards } from "./seeds.ts";
import { normalizeHibobTenant, parseWorkdaySlug } from "../boards.ts";
import { MARKET_MANIFEST, type MarketManifestEntry } from "../../shared/market-manifest.ts";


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

export function defaultSeedSearchText(
  market: string,
  entries: readonly Pick<MarketManifestEntry, "code" | "seedSearchText">[] = MARKET_MANIFEST,
): string {
  const code = market.toUpperCase();
  return entries.find((entry) => entry.code === code)?.seedSearchText ?? code;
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
        : data && typeof data === "object"
          ? (["positions", "data", "jobs"] as const)
              .map((key) => (data as Record<string, unknown>)[key])
              .find((value): value is unknown[] => Array.isArray(value))
          : undefined;
      if (!rows) return { ...base, error: "invalid comeet response" };
      return { ...base, ok: true, roles: rows.length };
    }
    if (board.ats === "hibob") {
      const slug = normalizeHibobTenant(board.ident);
      if (!slug) return { ...base, error: "bad hibob tenant" };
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
      if (!data || typeof data !== "object" || !Array.isArray(data.jobAdDetails)) {
        return { ...base, error: "invalid hibob response" };
      }
      return { ...base, ok: true, roles: data.jobAdDetails.length };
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
        if (data.total === undefined) return data.jobPostings.length;
        return typeof data.total === "number" &&
          Number.isInteger(data.total) &&
          data.total >= 0
          ? data.total
          : null;
      };

      const res = await query(searchText);
      if (!res.ok) return { ...base, status: res.status, error: `HTTP ${res.status}` };
      const roles = await readTotal(res);
      if (roles === null) return { ...base, error: "invalid workday response" };
      if (roles > 0) return { ...base, ok: true, roles };
      if (!searchText) return { ...base, ok: true, roles: 0 };

      // A market search can hide every role on a live global board. Ask once
      // without the filter for the board's total. The market response already
      // proved the endpoint alive, so a transient fallback failure must not
      // downgrade it to unhealthy; totalRoles is only diagnostic.
      let unfiltered: Response | null = null;
      try {
        unfiltered = await query("");
      } catch {
        /* keep the valid zero-market result */
      }
      if (!unfiltered || !unfiltered.ok) return { ...base, ok: true, roles: 0 };
      const totalRoles = await readTotal(unfiltered);
      if (totalRoles === null) return { ...base, ok: true, roles: 0 };
      return { ...base, ok: true, roles: 0, totalRoles };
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
  const checkOptions =
    options.searchText === undefined
      ? { ...options, searchText: defaultSeedSearchText(market) }
      : options;
  const entries: SeedHealthEntry[] = [];
  for (const board of boards) {
    entries.push(await checkSeedBoard(board, checkOptions));
  }
  return {
    total: entries.length,
    healthy: entries.filter((entry) => entry.ok).length,
    unhealthy: entries.filter((entry) => !entry.ok).length,
    entries,
  };
}

/** Only a definitive missing/forbidden endpoint is a dead seed; a valid empty
 *  board is alive with no roles. */
export function isDefinitelyUnhealthySeed(entry: SeedHealthEntry): boolean {
  if (entry.ok) return false;
  return entry.status === 401 || entry.status === 403 || entry.status === 404 || entry.status === 410;
}
