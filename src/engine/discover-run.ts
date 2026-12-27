import type { Db } from "../storage/db.ts";
import {
  attemptedNames,
  listBoards,
  recordAttempts,
  upsertBoards,
} from "../storage/db.ts";
import { normCompanyName } from "./company-name.ts";
import { discoverFromList, type BoardHit, type ListDiscovery } from "./discover-list.ts";
import type { Market } from "./config.ts";
import {
  ISRAEL_HIGH_TECH_DIRECTORY,
  US_COMPANY_LIST,
  israelHighTechCompanies,
  usTechCompanies,
  type ListedCompany,
} from "./company-list.ts";
import type { RunEvents } from "./run/types.ts";

export interface CompanyListSources {
  companyList: typeof israelHighTechCompanies;
  usCompanyList: typeof usTechCompanies;
}

interface CompanyListProvider {
  label: string;
  load: (sources: CompanyListSources, categories: readonly string[]) => Promise<ListedCompany[]>;
}

/** Explicit company-list providers selectable by market config. */
const COMPANY_LIST_PROVIDERS: Record<string, CompanyListProvider> = {
  israel_high_tech: {
    label: ISRAEL_HIGH_TECH_DIRECTORY,
    load: (sources) => sources.companyList(),
  },
  us_wikipedia: {
    label: US_COMPANY_LIST,
    load: (sources, categories) => sources.usCompanyList(undefined, categories),
  },
};

const DEFAULT_SOURCES: CompanyListSources = {
  companyList: israelHighTechCompanies,
  usCompanyList: usTechCompanies,
};

export interface CompanyListDiscoveryOptions {
  limit: number;
  /** Categories for list-based discovery when the caller supplies them. */
  categories?: readonly string[];
  /** Re-probe names whose last failed attempt is older than this (default 7). */
  ttlDays?: number;
  /** Injection point for tests and the agent plan. */
  discover?: typeof discoverFromList;
  /** Market config; when `companyList` is enabled its registry provider is loaded. */
  market?: Market;
  companyList?: boolean;
  discoverOnRun?: number;
  discoverLimit?: number;
  sources?: CompanyListSources;
  log?: (message: string) => void;
  warn?: (message: string) => void;
  events?: Pick<RunEvents, "progress" | "companies">;
  onBoards?: (boards: { ats: string; ident: string; name: string; token?: string }[]) => void;
  attemptOutcome?: string;
}

export interface CompanyListDiscoveryResult extends ListDiscovery {
  /** Verified boards not already present in the directory. */
  fresh: BoardHit[];
  /** Hits whose ATS/ident already existed. */
  alreadyKnown: number;
}

/**
 * One orchestration for public-list and category discovery: skips known and
 * recently attempted names, probes each once, streams/stores new boards and
 * remembers attempts. Shared by CLI, agent, scan and follow runs.
 */
export async function runCompanyListDiscovery(
  db: Db,
  options: CompanyListDiscoveryOptions,
): Promise<CompanyListDiscoveryResult> {
  const started = Date.now();
  const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
  const log = options.log ?? (() => {});
  const warn = options.warn ?? (() => {});
  const market = options.market;
  const categories = options.categories ?? market?.company_list_categories ?? [];
  const providerKey = market?.company_list;
  let provider: CompanyListProvider | undefined;
  if (options.companyList && market) {
    if (providerKey) {
      provider = COMPANY_LIST_PROVIDERS[providerKey];
      if (!provider) warn(`company list provider "${providerKey}" is not registered; skipped`);
    }
  }

  const boards = listBoards(db, false);
  const known = new Set(boards.map((board) => normCompanyName(board.name)));
  const knownIds = new Set(boards.map((board) => `${board.ats}:${board.ident}`));
  const days = Math.max(0, options.ttlDays ?? 7);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const skip = new Set([...known, ...[...attemptedNames(db, since)].map(normCompanyName)]);

  let providerNames: string[] = [];
  let domains: Map<string, string> | undefined;
  if (provider) {
    log("company list: reading the public directory…");
    const listed = await provider.load(options.sources ?? DEFAULT_SOURCES, categories);
    const seenNames = new Set<string>();
    const eligible = listed
      .map((company) => company.name)
      .filter((name) => {
        const key = normCompanyName(name);
        if (!key || skip.has(key) || seenNames.has(key)) return false;
        seenNames.add(key);
        return true;
      });
    providerNames = eligible;
    domains = new Map(
      listed
        .filter((company) => company.domain)
        .map((company) => [normCompanyName(company.name), company.domain!] as const),
    );
    log(
      `company list: ${eligible.length} name(s) to check · ${skip.size} known · ${listed.length} listed · ${elapsed()}`,
    );
    if (eligible.length) log(`company list: ${eligible.length} name(s) from ${provider.label}`);
  }

  const useCategories = market
    ? (options.discoverOnRun ?? 0) > 0 && categories.length > 0
    : categories.length > 0;
  const explicitNames = providerNames.length ? providerNames : undefined;
  const callLimit =
    explicitNames ? explicitNames.length : Math.max(1, options.discoverLimit ?? options.limit);
  const categoryLimit = explicitNames
    ? Math.max(0, options.discoverLimit ?? options.limit)
    : undefined;

  let foundSoFar = 0;
  const fresh: BoardHit[] = [];
  let alreadyKnown = 0;
  const pending: { ats: string; ident: string; name: string; token?: string }[] = [];
  const seenHits = new Set<string>();
  const checkedSeen = new Set<string>();
  const checkedBuffer: string[] = [];
  const outcome = options.attemptOutcome ?? "probed";
  const flushBoards = () => {
    if (!pending.length) return;
    const batch = pending.splice(0);
    upsertBoards(db, batch);
    options.onBoards?.(batch);
    options.events?.companies?.({ names: batch.map((board) => board.name) });
  };
  const flushAttempts = () => {
    if (checkedBuffer.length) recordAttempts(db, checkedBuffer.splice(0), outcome);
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
    if (checkedSeen.has(name)) return;
    checkedSeen.add(name);
    checkedBuffer.push(name);
    if (checkedBuffer.length >= 25) flushAttempts();
  };

  let result: ListDiscovery;
  try {
    result = await (options.discover ?? discoverFromList)({
      limit: callLimit,
      ...(explicitNames ? { names: explicitNames } : {}),
      ...(domains ? { domains } : {}),
      ...(useCategories ? { categories } : {}),
      ...(categoryLimit !== undefined ? { categoryLimit } : {}),
      known,
      skip,
      onHit: handleHit,
      onChecked: handleChecked,
      onProgress: (done, total) => {
        options.events?.progress?.({ stage: "directory", done, total, found: foundSoFar });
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
  flushBoards();
  flushAttempts();

  if (provider) {
    log(`company list: ${result.probed} checked · ${fresh.length} new board(s) · ${elapsed()}`);
  }
  if (result.errors.length && options.warn) {
    warn(`company list: ${result.errors.length} name(s) failed to probe`);
  }
  return { ...result, fresh, alreadyKnown };
}
