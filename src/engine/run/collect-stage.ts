import type { Db } from "../../storage/db.ts";
import {
  DEFAULT_COLLECTION_RETRY_MS,
  DEFAULT_COLLECTION_STALE_MS,
  getFeedSync,
  listBoards,
  listBoardsForSegments,
  recordBoardSync,
  recordFeedSync,
  finishRun,
  markEvaluated,
  recordLearningRun,
  recordRejects,
  saveScores,
  getMeta,
  setMeta,
  saveShadowScores,
  shadowedJobIds,
  startRun,
  stats,
  topScored,
  unscoredJobs,
  upsertJobs,
} from "../../storage/db.ts";
import { reviveProductiveBoards } from "../boards.ts";
import {
  enabledTracksForFields,
  fieldsForProfile,
  loadMarket,
  loadProfile,
  loadTracks,
  profileHash,
} from "../config.ts";
import { collect, enabledSources, enabledSourceNames, SOURCES } from "../ingest/index.ts";
import { loadPlan, planInputKey, planRun, savePlan } from "../plan.ts";
import { prefilterJobs } from "../filter/prefilter.ts";
import { boardToCompany } from "../discovery.ts";
import { combineScoreOutcomes } from "../score/merge.ts";
import { scoreJobs } from "../score/rerank.ts";
import type { ScoreRequest } from "../score/rerank.ts";
import { provider } from "../score/llm.ts";
import { BoundedQueue, withRetry } from "../run/queue.ts";
import {
  defaultOptions,
  type RunEvents,
  type RunMode,
  type RunOptions,
} from "../run/types.ts";
import { configureScheduler, scheduler } from "../concurrency.ts";
import { buildLearning, hasLearning, LEARNING_VERSION, renderLearning } from "../learn.ts";
import { renderDigest, writeDigest } from "../deliver/digest.ts";
import { pushTelegram } from "../deliver/telegram.ts";
import { configDir, log, nowIso, setRunSignal, warn } from "../util.ts";
import { runCompanyListDiscovery } from "../discover-run.ts";
import { resolveCompanyListProvider, wikipediaCategoryNames } from "../company-list.ts";
import { join } from "node:path";
import type { Job, Score, SourceError } from "../types.ts";

/**
 * The seams the run path is built from. Production passes nothing and gets the
 * real implementations; tests pass stubs, which is why this file can now be
 * exercised without a network, a model key or a real market.
 */
/** Thrown when the caller aborts a run; not a failure of the engine. */
import {
  isRunAbort,
  optionsOf,
  stopIfCancelled,
  withDeps,
  type PipelineDeps,
} from "./deps.ts";

export interface CollectSummary {
  fetched: number;
  inserted: number;
  updated: number;
  rescored: number;
  errors: SourceError[];
  perSource: Record<string, number>;
  perSourceMs?: Record<string, number>;
  /** New or description-changed posting ids, for incremental scoring. */
  changedIds?: string[];
  /** The full postings fetched in this pass, reusable by the scorer. */
  jobs?: Job[];
  /** Counts of fetched postings by source + lowercased company, for board yield. */
  fetchedBoards?: Record<string, number>;
  timings?: { fetchMs?: number; deactivateMs?: number; upsertMs?: number };
}

function fetchedByBoard(jobs: readonly Job[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const key = `${job.source}\u0000${job.company.trim().toLowerCase()}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function recordBoardBatch(
  db: Db,
  boards: readonly { ats: string; ident: string; name: string }[],
  result: { jobs: readonly Job[]; errors: readonly SourceError[] },
  at = nowIso(),
): void {
  if (!boards.length) return;
  const counts = fetchedByBoard(result.jobs);
  recordBoardSync(
    db,
    boards.map((board) => ({
      ats: board.ats,
      ident: board.ident,
      ok: !result.errors.some((error) => error.source === board.ats),
      fetched: counts.get(`${board.ats}\u0000${board.name.trim().toLowerCase()}`) ?? 0,
    })),
    at,
  );
}

function recordFeedBatch(
  db: Db,
  market: ReturnType<PipelineDeps["loadMarket"]>,
  result: { errors: readonly SourceError[]; perSource: Readonly<Record<string, number>> },
  at = nowIso(),
): void {
  for (const name of enabledSourceNames(market, "feeds")) {
    if (!(name in result.perSource)) continue;
    recordFeedSync(
      db,
      name,
      !result.errors.some((error) => error.source === name),
      result.perSource[name] ?? 0,
      at,
    );
  }
}

export async function runCollect(
  db: Db,
  deps: Partial<PipelineDeps> = {},
): Promise<CollectSummary> {
  const d = withDeps(deps);
  const market = d.loadMarket();

  d.events?.stage?.("collect");
  // A board retired by the old rule has postings but was disabled; re-enable it
  // before reading the directory, so this run collects it.
  reviveProductiveBoards(db);

  // The tenant directory is the only source: filled by discovery, never edited
  // by hand. Boards are narrowed to the CV plan's employer segments when it
  // names any; unclassified boards stay eligible.
  const plan = loadPlan();
  const boards = listBoardsForSegments(db, plan?.segments ?? []);
  const companies = boards.map((board) => boardToCompany(board));

  if (!companies.length) {
    warn("the tenant directory is empty — nothing to collect.");
    warn("Refresh the company list from Settings or run: npm run scan");
  }

  // Every adapter the market enables is read; the plan cannot narrow it.
  // Keyword-driven feeds still need the model's own words, not a list here.
  const keywords = plan ? [plan.field.label, ...plan.tracks.map((track) => track.label)] : [];
  const sources = enabledSources(market).length;
  let done = 0;
  let postings = 0;
  const collectStarted = Date.now();
  const collected = await d.collect(
    companies,
    market,
    db,
    keywords,
    (_name, count) => {
      done++;
      postings += count;
      d.events?.progress?.({ stage: "collect", done, total: sources, postings });
    },
  );
  const { jobs, errors, perSource, perSourceMs = {}, timings: collectTimings } = collected;
  const changedIds: string[] = [];
  const fetchedBoards: Record<string, number> = {};
  for (const job of jobs) {
    const key = `${job.source}\u0000${job.company.trim().toLowerCase()}`;
    fetchedBoards[key] = (fetchedBoards[key] ?? 0) + 1;
  }
  const upsertStarted = Date.now();
  const { inserted, updated, rescored } = upsertJobs(db, jobs, (id) => {
    changedIds.push(id);
  });
  const upsertMs = Date.now() - upsertStarted;
  recordBoardBatch(db, boards, collected);
  recordFeedBatch(db, market, collected);
  log(
    `collect db: sources ${((collectTimings?.fetchMs ?? 0) / 1000).toFixed(1)}s · ` +
      `deactivate ${((collectTimings?.deactivateMs ?? 0) / 1000).toFixed(1)}s · ` +
      `upsert ${(upsertMs / 1000).toFixed(1)}s · wall ${((Date.now() - collectStarted) / 1000).toFixed(1)}s`,
  );
  if (jobs.length || companies.length) {
    d.events?.batch?.({ companies: companies.length, postings: jobs.length, scored: 0 });
  }

  log(`collected ${jobs.length} postings from ${Object.keys(perSource).length} source(s)`);
  for (const [name, count] of Object.entries(perSource)) {
    const ms = perSourceMs[name];
    log(`  ${name.padEnd(12)} ${count}${ms !== undefined ? ` · ${(ms / 1000).toFixed(1)}s` : ""}`);
  }
  log(`  new ${inserted} · updated ${updated} · needs re-score ${rescored}`);

  if (errors.length) {
    warn(`${errors.length} source error(s):`);
    for (const e of errors.slice(0, 10)) warn(`  ${e.source}: ${e.message}`);
  }

  return {
    fetched: jobs.length,
    inserted,
    updated,
    rescored,
    errors,
    perSource,
    perSourceMs,
    changedIds,
    jobs,
    fetchedBoards,
    timings: {
      fetchMs: collectTimings?.fetchMs,
      deactivateMs: collectTimings?.deactivateMs,
      upsertMs,
    },
  };
}

/** Collect from a known set of boards; the sweep uses it batch by batch. */
export async function collectBoards(
  db: Db,
  d: PipelineDeps,
  boards: { ats: string; ident: string; name: string; token?: string }[],
): Promise<CollectSummary> {
  const market = d.loadMarket();
  reviveProductiveBoards(db);
  const plan = loadPlan();
  const keywords = plan ? [plan.field.label, ...plan.tracks.map((track) => track.label)] : [];
  const sources = enabledSources(market, "boards").length;
  let done = 0;
  let postings = 0;
  const { jobs, errors, perSource, perSourceMs = {} } = await d.collect(
    boards.map((board) => boardToCompany(board)),
    market,
    db,
    keywords,
    (_name, count) => {
      done++;
      postings += count;
      d.events?.progress?.({ stage: "collect", done, total: sources, postings });
    },
    "boards",
  );
  const changedIds: string[] = [];
  const { inserted, updated, rescored } = upsertJobs(db, jobs, (id) => {
    changedIds.push(id);
  });
  recordBoardBatch(db, boards, { jobs, errors });
  return {
    fetched: jobs.length,
    inserted,
    updated,
    rescored,
    errors,
    perSource,
    perSourceMs,
    changedIds,
  };
}

/** Fetch due market feeds once, separately from board batches. */
export async function collectFeeds(
  db: Db,
  d: PipelineDeps,
): Promise<CollectSummary> {
  const empty: CollectSummary = {
    fetched: 0,
    inserted: 0,
    updated: 0,
    rescored: 0,
    errors: [],
    perSource: {},
    changedIds: [],
  };
  const market = d.loadMarket();
  const feedNames = enabledSourceNames(market, "feeds");
  if (!feedNames.length) return empty;
  const now = Date.now();
  const due = feedNames.some((name) => {
    const sync = getFeedSync(db, name);
    if (!sync) return true;
    const attempt = Date.parse(sync.lastAttemptAt);
    if (sync.status === "error" && Number.isFinite(attempt) && now - attempt < DEFAULT_COLLECTION_RETRY_MS) {
      return false;
    }
    if (!sync.lastSuccessAt) return true;
    const success = Date.parse(sync.lastSuccessAt);
    return !Number.isFinite(success) || now - success >= DEFAULT_COLLECTION_STALE_MS;
  });
  if (!due) return empty;
  const plan = loadPlan();
  const keywords = plan ? [plan.field.label, ...plan.tracks.map((track) => track.label)] : [];
  const sources = enabledSources(market, "feeds").length;
  let done = 0;
  let postings = 0;
  const collected = await d.collect(
    [],
    market,
    db,
    keywords,
    (_name, count) => {
      done++;
      postings += count;
      d.events?.progress?.({ stage: "collect", done, total: sources, postings });
    },
    "feeds",
  );
  const { jobs, errors, perSource, perSourceMs = {} } = collected;
  const changedIds: string[] = [];
  const { inserted, updated, rescored } = upsertJobs(db, jobs, (id) => {
    changedIds.push(id);
  });
  recordFeedBatch(db, market, collected);
  if (jobs.length) {
    d.events?.batch?.({ companies: 0, postings: jobs.length, scored: 0 });
  }
  return {
    fetched: jobs.length,
    inserted,
    updated,
    rescored,
    errors,
    perSource,
    perSourceMs,
    changedIds,
  };
}

export async function growCompanyDirectory(
  db: Db,
  d: PipelineDeps,
  options: RunOptions,
): Promise<string[]> {
  if (!options.companyList && options.discoverOnRun <= 0) return [];
  try {
    const market = d.loadMarket();
    const provider =
      options.companyList && market.company_list
        ? resolveCompanyListProvider(market.company_list, market.company_list_categories ?? [], {
            israelHighTech: d.companyList,
            usWikipedia: d.usCompanyList,
          })
        : null;
    if (options.companyList && market.company_list && !provider) {
      warn(`company list provider "${market.company_list}" is not registered; skipped`);
    }
    const includeCategories =
      options.discoverOnRun > 0 &&
      !provider?.coversCategories &&
      (market.company_list_categories?.length ?? 0) > 0;
    await runCompanyListDiscovery(db, {
      limit: options.discoverLimit,
      categories: includeCategories ? market.company_list_categories ?? [] : [],
      categoryLimit: options.discoverLimit,
      provider: provider ?? undefined,
      ttlDays: options.companyListTtlDays,
      discover: d.discoverFromList,
      loadCategoryNames: wikipediaCategoryNames,
      hooks: {
        log,
        warn,
        onProgress: (progress) => d.events?.progress?.({ stage: "directory", ...progress }),
        onCompanies: (names) => d.events?.companies?.({ names }),
        onBoardBatch: (boards) => d.onBoards?.(boards),
        attemptOutcome: "company-list",
      },
    });
    return [];
  } catch (error) {
    if (isRunAbort(options.signal, error)) throw error;
    const message = (error as Error).message;
    warn(`company list skipped: ${message}`);
    return [message];
  }
}
