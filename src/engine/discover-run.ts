import type { Db } from "../storage/db.ts";
import {
  attemptedNames,
  listBoards,
  recordAttempts,
  upsertBoards,
} from "../storage/db.ts";
import { normCompanyName } from "./company-name.ts";
import { discoverFromList, type BoardHit, type ListDiscovery } from "./discover-list.ts";
import type { CompanyListProvider, ListedCompany } from "./company-list.ts";

export interface DirectorySweepHooks {
  log?: (message: string) => void;
  warn?: (message: string) => void;
  onProgress?: (progress: { done: number; total: number; found: number }) => void;
  onCompanies?: (names: string[]) => void;
  onBoardBatch?: (boards: { ats: string; ident: string; name: string; token?: string }[]) => void;
  attemptOutcome?: string;
}

export interface CompanyListDiscoveryOptions {
  limit: number;
  /** Categories to read; caller decides whether category discovery is enabled. */
  categories?: readonly string[];
  /** Cap category-derived names when a provider supplies explicit names too. */
  categoryLimit?: number;
  /** Resolved public-list provider (injected; no provider details here). */
  provider?: CompanyListProvider;
  /** Re-probe names whose last failed attempt is older than this (default 7). */
  ttlDays?: number;
  /** Injection point for tests and the agent plan. */
  discover?: typeof discoverFromList;
  /** Provider-owned category reader; required when categories are supplied. */
  loadCategoryNames?: (category: string, fetchFn: typeof fetch) => Promise<string[]>;
  hooks?: DirectorySweepHooks;
}

export interface CompanyListDiscoveryResult extends ListDiscovery {
  /** Verified boards not already present in the directory. */
  fresh: BoardHit[];
  /** Hits whose ATS/ident already existed. */
  alreadyKnown: number;
}

/**
 * One orchestration over explicit provider names and/or category discovery:
 * skips known and recently attempted names, probes each once, stores boards
 * before recording their attempts, and streams batches to callers.
 */
export async function runCompanyListDiscovery(
  db: Db,
  options: CompanyListDiscoveryOptions,
): Promise<CompanyListDiscoveryResult> {
  const started = Date.now();
  const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
  const hooks = options.hooks ?? {};
  const log = hooks.log ?? (() => {});
  const warn = hooks.warn ?? (() => {});
  const categories = options.categories ?? [];

  const boards = listBoards(db, false);
  const known = new Set(boards.map((board) => normCompanyName(board.name)));
  const knownIds = new Set(boards.map((board) => `${board.ats}:${board.ident}`));
  const days = Math.max(0, options.ttlDays ?? 7);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const skip = new Set([...known, ...[...attemptedNames(db, since)].map(normCompanyName)]);

  let providerNames: string[] = [];
  let domains: Map<string, string> | undefined;
  if (options.provider) {
    log("company list: reading the public directory…");
    const listed: readonly ListedCompany[] = await options.provider.load();
    const seenNames = new Set<string>();
    providerNames = listed
      .map((company) => company.name)
      .filter((name) => {
        const key = normCompanyName(name);
        if (!key || skip.has(key) || seenNames.has(key)) return false;
        seenNames.add(key);
        return true;
      });
    domains = new Map(
      listed
        .filter((company) => company.domain)
        .map((company) => [normCompanyName(company.name), company.domain!] as const),
    );
    log(
      `company list: ${providerNames.length} name(s) to check · ${skip.size} known · ${listed.length} listed · ${elapsed()}`,
    );
    if (providerNames.length) {
      log(`company list: ${providerNames.length} name(s) from ${options.provider.label}`);
    }
  }

  const explicitNames = providerNames.length ? providerNames : undefined;
  const callLimit = explicitNames ? explicitNames.length : Math.max(1, options.limit);
  const categoryLimit = explicitNames
    ? Math.max(0, options.categoryLimit ?? options.limit)
    : undefined;

  let foundSoFar = 0;
  const fresh: BoardHit[] = [];
  let alreadyKnown = 0;
  const pending: { ats: string; ident: string; name: string; token?: string }[] = [];
  const seenHits = new Set<string>();
  const checkedSeen = new Set<string>();
  const checkedBuffer: string[] = [];
  const outcome = hooks.attemptOutcome ?? "probed";
  const flushBoards = () => {
    if (!pending.length) return;
    const batch = [...pending];
    upsertBoards(db, batch);
    pending.splice(0, batch.length);
    hooks.onBoardBatch?.(batch);
    hooks.onCompanies?.(batch.map((board) => board.name));
  };
  const flushAttempts = () => {
    if (!checkedBuffer.length) return;
    flushBoards();
    recordAttempts(db, checkedBuffer.splice(0), outcome);
  };
  const handleHit = (hit: BoardHit) => {
    const key = `${hit.source}:${hit.ident}`;
    if (seenHits.has(key)) return;
    seenHits.add(key);
    foundSoFar++;
    if (knownIds.has(key)) {
      alreadyKnown++;
      return;
    }
    knownIds.add(key);
    fresh.push(hit);
    pending.push({ ats: hit.source, ident: hit.ident, name: hit.name });
    if (pending.length >= 10) flushBoards();
  };
  const handleChecked = (name: string) => {
    const key = normCompanyName(name);
    if (checkedSeen.has(key)) return;
    checkedSeen.add(key);
    checkedBuffer.push(name);
    if (checkedBuffer.length >= 25) flushAttempts();
  };

  let result: ListDiscovery;
  try {
    result = await (options.discover ?? discoverFromList)({
      limit: callLimit,
      ...(explicitNames ? { names: explicitNames } : {}),
      ...(domains ? { domains } : {}),
      ...(categories.length ? { categories } : {}),
      ...(categoryLimit !== undefined ? { categoryLimit } : {}),
      ...(options.loadCategoryNames ? { loadCategoryNames: options.loadCategoryNames } : {}),
      known,
      skip,
      onHit: handleHit,
      onChecked: handleChecked,
      onProgress: (done, total) => {
        hooks.onProgress?.({ done, total, found: foundSoFar });
        if (done === 1 || done % 25 === 0 || done === total) {
          log(
            `company list: ${done}/${total} checked · ${foundSoFar} ` +
              `compan${foundSoFar === 1 ? "y" : "ies"} found · ${elapsed()}`,
          );
        }
      },
    });
  } finally {
    flushBoards();
    flushAttempts();
  }

  for (const hit of result.hits) handleHit(hit);
  for (const name of result.checked) handleChecked(name);
  flushAttempts();
  flushBoards();

  if (hooks.log) {
    log(`company list: ${result.probed} checked · ${fresh.length} new board(s) · ${elapsed()}`);
  }
  if (result.errors.length && hooks.warn) {
    warn(`company list: ${result.errors.length} name(s) failed to probe`);
  }
  return { ...result, fresh, alreadyKnown };
}
