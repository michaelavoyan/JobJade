import type { Db } from "../storage/db.ts";
import {
  attemptedNames,
  listBoards,
  recordAttempts,
  upsertBoards,
} from "../storage/db.ts";
import { discoverFromList, type BoardHit, type ListDiscovery } from "./discover-list.ts";

export interface CompanyListDiscoveryOptions {
  limit: number;
  /** Wiki categories for list-based discovery when the caller supplies them. */
  categories?: readonly string[];
  /** Injection point for tests and the agent plan. */
  discover?: typeof discoverFromList;
}

export interface CompanyListDiscoveryResult extends ListDiscovery {
  /** Verified boards not already present in the directory. */
  fresh: BoardHit[];
  /** Hits whose ATS/ident already existed. */
  alreadyKnown: number;
}

const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Sweep the public company lists, remember every probed name and store only
 * verified new boards. Shared by the CLI command and the agent's discover step.
 */
export async function runCompanyListDiscovery(
  db: Db,
  options: CompanyListDiscoveryOptions,
): Promise<CompanyListDiscoveryResult> {
  const boards = listBoards(db, false);
  const known = new Set(boards.map((board) => norm(board.name)));
  const knownIds = new Set(boards.map((board) => `${board.ats}:${board.ident}`));
  const skip = new Set([...known, ...[...attemptedNames(db)].map(norm)]);

  const result = await (options.discover ?? discoverFromList)({
    limit: options.limit,
    known,
    skip,
    ...(options.categories ? { categories: options.categories } : {}),
  });
  const fresh = result.hits.filter((hit) => !knownIds.has(`${hit.source}:${hit.ident}`));
  if (fresh.length) {
    upsertBoards(
      db,
      fresh.map((hit) => ({ ats: hit.source, ident: hit.ident, name: hit.name })),
    );
  }
  // Record only after boards are stored, so an upsert failure never skips a
  // discovered company on the next sweep.
  recordAttempts(db, result.checked);
  return { ...result, fresh, alreadyKnown: result.hits.length - fresh.length };
}
