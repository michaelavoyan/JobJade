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
import { SEED_HEALTH_CHECKERS } from "../ingest/provider-registry.ts";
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

export async function checkSeedBoard(
  board: CatalogBoardInput,
  options: SeedHealthOptions = {},
): Promise<SeedHealthEntry> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const base: SeedHealthEntry = { ats: board.ats, ident: board.ident, name: board.name, ok: false };
  try {
    const checker = SEED_HEALTH_CHECKERS[board.ats];
    if (!checker) return { ...base, error: `no health check for ${board.ats}` };
    const outcome = await checker(board, {
      fetchFn,
      timeoutMs,
      searchText: options.searchText ?? "",
    });
    return { ...base, ...outcome };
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
