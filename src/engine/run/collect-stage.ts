import type { Db } from "../../storage/db.ts";
import {
  dueFeedSources,
  listBoards,
  listBoardsForCollection,
  listBoardsForSegments,
  recordBoardSync,
  type CollectionSyncOptions,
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
import {
  collect,
  enabledSources,
  enabledSourceNames,
  SOURCES,
  type BoardCollectionOutcome,
} from "../ingest/index.ts";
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
  boardsAttempted?: number;
  boardsSucceeded?: number;
  boardsFailed?: number;
  remainingBoards?: number;
  partial?: boolean;
}

function recordBoardBatch(
  db: Db,
  outcomes: readonly BoardCollectionOutcome[],
  at = nowIso(),
): void {
  if (!outcomes.length) return;
  recordBoardSync(
    db,
    outcomes.map((outcome) => ({
      ats: outcome.ats,
      ident: outcome.ident,
      ok: outcome.ok,
      fetched: outcome.fetched,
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
  const options = optionsOf(d, "search");
  const plan = loadPlan();
  const segments = plan?.segments ?? [];
  const keywords = plan ? [plan.field.label, ...plan.tracks.map((track) => track.label)] : [];

  d.events?.stage?.("collect");
  // A board retired by the old rule has postings but was disabled; re-enable it
  // before reading the directory, so this run collects it.
  reviveProductiveBoards(db);

  const collectStarted = Date.now();
  const feedSummary = await collectFeeds(db, d, {
    staleAfterMs: options.collectionStaleMs,
    retryAfterMs: options.collectionRetryMs,
  });

  let fetched = feedSummary.fetched;
  let inserted = feedSummary.inserted;
  let updated = feedSummary.updated;
  let rescored = feedSummary.rescored;
  const errors: SourceError[] = [...feedSummary.errors];
  const perSource: Record<string, number> = { ...feedSummary.perSource };
  const perSourceMs: Record<string, number> = { ...(feedSummary.perSourceMs ?? {}) };
  const changedIds: string[] = [...(feedSummary.changedIds ?? [])];
  const jobs: Job[] = [...(feedSummary.jobs ?? [])];
  const fetchedBoards: Record<string, number> = { ...(feedSummary.fetchedBoards ?? {}) };
  const outcomes: BoardCollectionOutcome[] = [];
  let processed = 0;

  const onSourceProgress = (_name: string, _count: number): void => {};

  const mergeBoardResult = async (
    boards: { ats: string; ident: string; name: string; token?: string }[],
    result: Awaited<ReturnType<typeof d.collect>>,
  ): Promise<void> => {
    const batchChanged: string[] = [];
    const counts = upsertJobs(db, result.jobs, (id) => batchChanged.push(id));
    recordBoardBatch(db, result.boards ?? []);
    outcomes.push(...(result.boards ?? []));
    fetched += result.jobs.length;
    inserted += counts.inserted;
    updated += counts.updated;
    rescored += counts.rescored;
    changedIds.push(...batchChanged);
    jobs.push(...result.jobs);
    for (const job of result.jobs) {
      const key = `${job.source}\u0000${job.company.trim().toLowerCase()}`;
      fetchedBoards[key] = (fetchedBoards[key] ?? 0) + 1;
    }
    for (const error of result.errors) errors.push(error);
    for (const [name, count] of Object.entries(result.perSource)) {
      perSource[name] = (perSource[name] ?? 0) + count;
    }
    for (const [name, ms] of Object.entries(result.perSourceMs ?? {})) {
      perSourceMs[name] = (perSourceMs[name] ?? 0) + ms;
    }
    if (result.jobs.length || boards.length) {
      d.events?.batch?.({ companies: boards.length, postings: result.jobs.length, scored: 0 });
    }
  };

  const boardSources = enabledSourceNames(market, "boards");
  const due = listBoardsForCollection(db, {
    segments,
    sources: boardSources,
    staleAfterMs: options.collectionStaleMs,
    retryAfterMs: options.collectionRetryMs,
  });
  const selected = due.slice(0, Math.max(1, options.collectionMaxBoards));
  const batchSize = Math.max(1, options.collectionBatchSize);
  const deadline = Date.now() + Math.max(0, options.collectionTimeBudgetMs);
  const collectionPolicy = {
    segments,
    sources: boardSources,
    staleAfterMs: options.collectionStaleMs,
    retryAfterMs: options.collectionRetryMs,
  };

  if (!selected.length) {
    const directoryEmpty = listBoardsForSegments(db, segments).length === 0;
    if (directoryEmpty && feedSummary.fetched === 0 && feedSummary.errors.length === 0) {
      const result = await d.collect([], market, db, keywords, onSourceProgress, "boards");
      await mergeBoardResult([], result);
    } else if (!directoryEmpty && !feedSummary.fetched) {
      log("all enabled boards are fresh — skipping board collection");
    }
  }

  for (let i = 0; i < selected.length; i += batchSize) {
    if (i > 0 && Date.now() >= deadline) break;
    stopIfCancelled(options.signal);
    const batchBoards = selected.slice(i, i + batchSize);
    const batchStarted = Date.now();
    const result = await d.collect(
      batchBoards.map((board) => boardToCompany(board)),
      market,
      db,
      keywords,
      onSourceProgress,
      "boards",
    );
    await mergeBoardResult(batchBoards, result);
    processed += batchBoards.length;
    d.events?.progress?.({
      stage: "collect",
      done: processed,
      total: selected.length,
      postings: jobs.length,
    });
    log(
      `collect batch: ${batchBoards.length} board(s) · ${result.jobs.length} posting(s) · ` +
        `${((Date.now() - batchStarted) / 1000).toFixed(1)}s`,
    );
  }

  const remainingBoards = listBoardsForCollection(db, collectionPolicy).length;
  const partial = remainingBoards > 0;
  const boardsSucceeded = outcomes.filter((outcome) => outcome.ok).length;
  const boardsFailed = outcomes.length - boardsSucceeded;
  log(
    `collected ${fetched} postings · ${processed} board(s) attempted this run · ` +
      `${remainingBoards} board(s) remain`,
  );
  log(`  new ${inserted} · updated ${updated} · needs re-score ${rescored}`);
  if (errors.length) {
    warn(`${errors.length} source error(s):`);
    for (const error of errors.slice(0, 10)) warn(`  ${error.source}: ${error.message}`);
  }

  return {
    fetched,
    inserted,
    updated,
    rescored,
    errors,
    perSource,
    perSourceMs,
    changedIds,
    jobs,
    fetchedBoards,
    timings: { upsertMs: 0, fetchMs: Date.now() - collectStarted },
    boardsAttempted: processed,
    boardsSucceeded,
    boardsFailed,
    remainingBoards,
    partial,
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
  const result = await d.collect(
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
  const { jobs, errors, perSource, perSourceMs = {} } = result;
  const changedIds: string[] = [];
  const { inserted, updated, rescored } = upsertJobs(db, jobs, (id) => {
    changedIds.push(id);
  });
  recordBoardBatch(db, result.boards ?? []);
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
  sync: CollectionSyncOptions = {},
): Promise<CollectSummary> {
  const empty: CollectSummary = {
    fetched: 0,
    inserted: 0,
    updated: 0,
    rescored: 0,
    errors: [],
    perSource: {},
    changedIds: [],
    jobs: [],
    fetchedBoards: {},
  };
  const market = d.loadMarket();
  const feedNames = enabledSourceNames(market, "feeds");
  if (!feedNames.length) return empty;
  const dueFeeds = dueFeedSources(db, feedNames, sync);
  if (!dueFeeds.length) return empty;
  const plan = loadPlan();
  const keywords = plan ? [plan.field.label, ...plan.tracks.map((track) => track.label)] : [];
  const sources = dueFeeds.length;
  let done = 0;
  let postings = 0;
  log(`feed collection: ${dueFeeds.join(", ")}`);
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
    dueFeeds,
  );
  const { jobs, errors, perSource, perSourceMs = {} } = collected;
  const changedIds: string[] = [];
  const { inserted, updated, rescored } = upsertJobs(db, jobs, (id) => {
    changedIds.push(id);
  });
  const fetchedBoards: Record<string, number> = {};
  for (const job of jobs) {
    const key = `${job.source}\u0000${job.company.trim().toLowerCase()}`;
    fetchedBoards[key] = (fetchedBoards[key] ?? 0) + 1;
  }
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
    jobs,
    fetchedBoards,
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
