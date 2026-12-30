import type { Company, Market } from "../config.ts";
import type { Job, SourceError } from "../types.ts";
import { companyBoardKey, type BoardOutcome, type IngestCtx, type Source } from "./types.ts";
import { comeet } from "./comeet.ts";
import { greenhouse } from "./greenhouse.ts";
import { lever } from "./lever.ts";
import { ashby } from "./ashby.ts";
import { remoteok } from "./remoteok.ts";
import { workable } from "./workable.ts";
import { hibob } from "./hibob.ts";
import { adzuna } from "./adzuna.ts";
import { jooble } from "./jooble.ts";
import { usajobs } from "./usajobs.ts";
import { smartrecruiters } from "./smartrecruiters.ts";
import { workday } from "./workday.ts";
import { deactivateMissing, type Db } from "../../storage/db.ts";
import { warn } from "../util.ts";

export const SOURCES: Source[] = [
  comeet,
  greenhouse,
  lever,
  ashby,
  adzuna,
  jooble,
  usajobs,
  remoteok,
  workable,
  hibob,
  smartrecruiters,
  workday,
];

export type CollectScope = "all" | "boards" | "feeds";

export interface BoardCollectionOutcome {
  ats: string;
  ident: string;
  ok: boolean;
  fetched: number;
}

export interface CollectResult {
  jobs: Job[];
  errors: SourceError[];
  perSource: Record<string, number>;
  /** Wall time per source in milliseconds, for bottleneck diagnostics. */
  perSourceMs?: Record<string, number>;
  /** Fetch and deactivation wall times, for bottleneck diagnostics. */
  timings?: { fetchMs: number; deactivateMs: number };
  /** Explicit per-board attempts from sources that actually ran. */
  boards: BoardCollectionOutcome[];
}

/** The adapters a run uses: every platform the market enables, plus the ones
 *  that need no key, unless the market explicitly turns them off. */
export function sourceInScope(source: Source, scope: CollectScope): boolean {
  if (scope === "boards") return source.boards ?? source.feed !== true;
  if (scope === "feeds") return source.feed === true;
  return true;
}

export function enabledSources(
  market: Market,
  scope: CollectScope = "all",
): { name: string; label: string }[] {
  return SOURCES.filter((source) => {
    if (!sourceInScope(source, scope)) return false;
    const setting = market.sources?.[source.name];
    if (setting) return setting.enabled === true;
    return source.defaultOn === true;
  }).map((source) => ({ name: source.name, label: source.label }));
}

export function enabledSourceNames(market: Market, scope: CollectScope = "all"): string[] {
  return enabledSources(market, scope).map((source) => source.name);
}

export async function collect(
  companies: Company[],
  market: Market,
  db?: Db,
  keywords?: string[],
  /** Called as each platform finishes, for a live collection count. */
  onSource?: (name: string, postings: number) => void,
  scope: CollectScope = "all",
  onlySources?: readonly string[],
): Promise<CollectResult> {
  const names = enabledSourceNames(market, scope).filter(
    (name) => !onlySources || onlySources.includes(name),
  );
  const enabledSources = SOURCES.filter((source) => names.includes(source.name));

  const ctx: IngestCtx = {
    companies: scope === "feeds" ? [] : companies,
    market,
    keywords,
    includeMarketFeed: scope !== "boards",
    includeCompanyBoards: scope !== "feeds",
    warn: (m) => warn(m),
  };

  const errors: SourceError[] = [];
  const jobs: Job[] = [];
  const perSource: Record<string, number> = {};
  const perSourceMs: Record<string, number> = {};
  const boards: BoardCollectionOutcome[] = [];

  // Sources are independent: one dying must not take the run down.
  const fetchStarted = Date.now();
  const results = await Promise.all(
    enabledSources.map(async (source) => {
      const started = Date.now();
      const outcomes: BoardOutcome[] = [];
      const sourceCtx: IngestCtx = {
        ...ctx,
        onBoardOutcome: (outcome) => outcomes.push(outcome),
      };
      try {
        const result = await source.fetch(sourceCtx);
        onSource?.(source.name, result.jobs.length);
        return { source, result, outcomes, ms: Date.now() - started };
      } catch (err) {
        onSource?.(source.name, 0);
        return {
          source,
          result: { jobs: [], errors: [{ source: source.name, message: (err as Error).message }] },
          outcomes,
          ms: Date.now() - started,
        };
      }
    }),
  );

  const fetchMs = Date.now() - fetchStarted;
  const deactivateStarted = Date.now();
  for (const { source, result, outcomes, ms } of results) {
    jobs.push(...result.jobs);
    errors.push(...result.errors);
    perSource[source.name] = result.jobs.length;
    perSourceMs[source.name] = ms;

    const sourceCompanies = ctx.companies.filter((company) => company.source === source.name);
    const sourceOutcomes = [...outcomes];
    const reported = new Set(sourceOutcomes.map((outcome) => outcome.ident));
    const boardCapable = source.boards ?? source.feed !== true;
    if (boardCapable) {
      // A source that died or skipped a target before reporting still marks the
      // scoped targets it was given as attempted and failed.
      for (const company of sourceCompanies) {
        const ident = companyBoardKey(company);
        if (!reported.has(ident)) {
          sourceOutcomes.push({ ident, ok: false, fetched: 0 });
        }
      }
    }
    for (const outcome of sourceOutcomes) {
      boards.push({ ats: source.name, ...outcome });
    }

    // Only company-scoped sources can infer removal from absence. A feed
    // returns a slice of the market, so an unseen posting is not a closed one.
    // A batch deactivates only the companies it fetched, and any failed target
    // skips deactivation so cached postings survive transient errors.
    if (db && source.feed !== true) {
      const sourceFailed =
        result.errors.some((error) => error.source === source.name) ||
        sourceOutcomes.some((outcome) => !outcome.ok);
      if (sourceCompanies.length && !sourceFailed) {
        const ids = result.jobs.filter((j) => j.source === source.name).map((j) => j.id);
        deactivateMissing(
          db,
          source.name,
          ids,
          sourceCompanies.map((company) => company.name),
        );
      }
    }
  }
  const deactivateMs = Date.now() - deactivateStarted;

  return { jobs, errors, perSource, perSourceMs, timings: { fetchMs, deactivateMs }, boards };
}
