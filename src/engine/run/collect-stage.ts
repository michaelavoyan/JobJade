import type { Db } from "../../storage/db.ts";
import {
  collectionFreshness,
  dueFeedSources,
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
  type CollectResult,
} from "../ingest/index.ts";
import { loadPlan, planInputKey, planRun, savePlan } from "../plan.ts";
import { prefilterJobs } from "../filter/prefilter.ts";
import { boardToCompany } from "../discovery.ts";
import { markScorePending } from "./score-pending.ts";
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
  /** True only when every enabled eligible board was fetched successfully. */
  candidatesComplete?: boolean;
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

interface CollectionTotals {
  fetched: number;
  inserted: number;
  updated: number;
  rescored: number;
  errors: SourceError[];
  perSource: Record<string, number>;
  perSourceMs: Record<string, number>;
  changedIds: string[];
  jobs: Job[];
  fetchedBoards: Record<string, number>;
  outcomes: BoardCollectionOutcome[];
  timings: { fetchMs?: number; deactivateMs?: number; upsertMs?: number };
}

function emptyTotals(): CollectionTotals {
  return {
    fetched: 0,
    inserted: 0,
    updated: 0,
    rescored: 0,
    errors: [],
    perSource: {},
    perSourceMs: {},
    changedIds: [],
    jobs: [],
    fetchedBoards: {},
    outcomes: [],
    timings: {},
  };
}

function applyCollectResult(db: Db, totals: CollectionTotals, result: CollectResult): void {
  const batchChanged: string[] = [];
  const upsertStarted = Date.now();
  const counts = upsertJobs(db, result.jobs, (id) => batchChanged.push(id));
  const upsertMs = Date.now() - upsertStarted;
  // Persisted postings are unscored until the scorer saves them. Marking the
  // pass here survives a closed tab between a committed batch and scoring.
  if (batchChanged.length) markScorePending(db);
  totals.fetched += result.jobs.length;
  totals.inserted += counts.inserted;
  totals.updated += counts.updated;
  totals.rescored += counts.rescored;
  totals.changedIds.push(...batchChanged);
  totals.jobs.push(...result.jobs);
  for (const job of result.jobs) {
    const key = `${job.source}\u0000${job.company.trim().toLowerCase()}`;
    totals.fetchedBoards[key] = (totals.fetchedBoards[key] ?? 0) + 1;
  }
  totals.errors.push(...result.errors);
  for (const [name, count] of Object.entries(result.perSource)) {
    totals.perSource[name] = (totals.perSource[name] ?? 0) + count;
  }
  for (const [name, ms] of Object.entries(result.perSourceMs ?? {})) {
    totals.perSourceMs[name] = (totals.perSourceMs[name] ?? 0) + ms;
  }
  recordBoardBatch(db, result.boards ?? []);
  totals.outcomes.push(...(result.boards ?? []));
  totals.timings.upsertMs = (totals.timings.upsertMs ?? 0) + upsertMs;
  if (result.timings?.fetchMs !== undefined) {
    totals.timings.fetchMs = (totals.timings.fetchMs ?? 0) + result.timings.fetchMs;
  }
  if (result.timings?.deactivateMs !== undefined) {
    totals.timings.deactivateMs = (totals.timings.deactivateMs ?? 0) + result.timings.deactivateMs;
  }
}

function summaryFromTotals(
  totals: CollectionTotals,
  extra: Partial<CollectSummary> = {},
): CollectSummary {
  return {
    fetched: totals.fetched,
    inserted: totals.inserted,
    updated: totals.updated,
    rescored: totals.rescored,
    errors: totals.errors,
    perSource: totals.perSource,
    perSourceMs: totals.perSourceMs,
    changedIds: totals.changedIds,
    jobs: totals.jobs,
    fetchedBoards: totals.fetchedBoards,
    timings: totals.timings,
    ...extra,
  };
}

async function collectFeedsInto(
  db: Db,
  d: PipelineDeps,
  totals: CollectionTotals,
  sync: CollectionSyncOptions,
): Promise<void> {
  const market = d.loadMarket();
  const feedNames = enabledSourceNames(market, "feeds");
  if (!feedNames.length) return;
  const dueFeeds = dueFeedSources(db, feedNames, sync);
  if (!dueFeeds.length) return;
  const plan = loadPlan();
  const keywords = plan ? [plan.field.label, ...plan.tracks.map((track) => track.label)] : [];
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
      d.events?.progress?.({ stage: "collect", done, total: dueFeeds.length, postings });
    },
    "feeds",
    dueFeeds,
  );
  applyCollectResult(db, totals, collected);
  recordFeedBatch(db, market, collected);
  if (collected.jobs.length) {
    d.events?.batch?.({ companies: 0, postings: collected.jobs.length, scored: 0 });
  }
}

export interface BoundedCollectionOptions {
  segments?: readonly string[];
  batchSize: number;
  maxBoards: number;
  timeBudgetMs: number;
  staleAfterMs?: number;
  retryAfterMs?: number;
  signal?: AbortSignal;
  /** Emit this stage only when at least one board is due. */
  stage?: string;
  /** Preserve the legacy empty-directory collection call for stubs/CLI. */
  emptyDirectoryFallback?: boolean;
}

/** Collect due enabled boards in bounded, committed, resumable batches. */
export async function collectDueBoardsBounded(
  db: Db,
  d: PipelineDeps,
  options: BoundedCollectionOptions,
): Promise<CollectSummary> {
  const market = d.loadMarket();
  const plan = loadPlan();
  const segments = options.segments ?? plan?.segments ?? [];
  const keywords = plan ? [plan.field.label, ...plan.tracks.map((track) => track.label)] : [];
  const totals = emptyTotals();
  const onSourceProgress = (_name: string, _count: number): void => {};
  const boardSources = enabledSourceNames(market, "boards");
  const collectionPolicy = {
    segments,
    sources: boardSources,
    staleAfterMs: options.staleAfterMs,
    retryAfterMs: options.retryAfterMs,
  };
  const due = listBoardsForCollection(db, collectionPolicy);
  const selected = due.slice(0, Math.max(1, options.maxBoards));
  const batchSize = Math.max(1, options.batchSize);
  const deadline = Date.now() + Math.max(0, options.timeBudgetMs);
  let processed = 0;
  if (options.stage && selected.length) d.events?.stage?.(options.stage);

  if (!selected.length) {
    const directoryEmpty = listBoardsForSegments(db, segments).length === 0;
    if (options.emptyDirectoryFallback && directoryEmpty) {
      const result = await d.collect([], market, db, keywords, onSourceProgress, "boards");
      applyCollectResult(db, totals, result);
      if (result.jobs.length) {
        d.events?.batch?.({ companies: 0, postings: result.jobs.length, scored: 0 });
      }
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
    applyCollectResult(db, totals, result);
    processed += batchBoards.length;
    d.events?.progress?.({
      stage: "collect",
      done: processed,
      total: selected.length,
      postings: totals.jobs.length,
    });
    if (result.jobs.length || batchBoards.length) {
      d.events?.batch?.({ companies: batchBoards.length, postings: result.jobs.length, scored: 0 });
    }
    log(
      `collect batch: ${batchBoards.length} board(s) · ${result.jobs.length} posting(s) · ` +
        `${((Date.now() - batchStarted) / 1000).toFixed(1)}s`,
    );
  }

  const coverage = collectionFreshness(db, { segments, sources: boardSources });
  const remainingBoards = listBoardsForCollection(db, collectionPolicy).length;
  const partial = remainingBoards > 0;
  const boardsSucceeded = totals.outcomes.filter((outcome) => outcome.ok).length;
  const boardsFailed = totals.outcomes.length - boardsSucceeded;
  const candidatesComplete =
    remainingBoards === 0 &&
    due.length === coverage.total &&
    selected.length === due.length &&
    processed === due.length &&
    boardsFailed === 0;
  return summaryFromTotals(totals, {
    boardsAttempted: processed,
    boardsSucceeded,
    boardsFailed,
    remainingBoards,
    partial,
    candidatesComplete,
  });
}

function mergeSummaries(a: CollectSummary, b: CollectSummary): CollectSummary {
  const perSource = { ...a.perSource };
  for (const [name, count] of Object.entries(b.perSource)) {
    perSource[name] = (perSource[name] ?? 0) + count;
  }
  const perSourceMs = { ...(a.perSourceMs ?? {}) };
  for (const [name, ms] of Object.entries(b.perSourceMs ?? {})) {
    perSourceMs[name] = (perSourceMs[name] ?? 0) + ms;
  }
  const fetchedBoards = { ...(a.fetchedBoards ?? {}) };
  for (const [key, count] of Object.entries(b.fetchedBoards ?? {})) {
    fetchedBoards[key] = (fetchedBoards[key] ?? 0) + count;
  }
  const addMs = (x?: number, y?: number) =>
    x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0);
  const timings = {
    ...(addMs(a.timings?.fetchMs, b.timings?.fetchMs) !== undefined
      ? { fetchMs: addMs(a.timings?.fetchMs, b.timings?.fetchMs) }
      : {}),
    ...(addMs(a.timings?.deactivateMs, b.timings?.deactivateMs) !== undefined
      ? { deactivateMs: addMs(a.timings?.deactivateMs, b.timings?.deactivateMs) }
      : {}),
    ...(addMs(a.timings?.upsertMs, b.timings?.upsertMs) !== undefined
      ? { upsertMs: addMs(a.timings?.upsertMs, b.timings?.upsertMs) }
      : {}),
  };
  return {
    fetched: a.fetched + b.fetched,
    inserted: a.inserted + b.inserted,
    updated: a.updated + b.updated,
    rescored: a.rescored + b.rescored,
    errors: [...a.errors, ...b.errors],
    perSource,
    perSourceMs,
    changedIds: [...(a.changedIds ?? []), ...(b.changedIds ?? [])],
    jobs: [...(a.jobs ?? []), ...(b.jobs ?? [])],
    fetchedBoards,
    timings,
    boardsAttempted: b.boardsAttempted ?? a.boardsAttempted ?? 0,
    boardsSucceeded: b.boardsSucceeded ?? a.boardsSucceeded ?? 0,
    boardsFailed: b.boardsFailed ?? a.boardsFailed ?? 0,
    remainingBoards: b.remainingBoards ?? a.remainingBoards ?? 0,
    partial: b.partial ?? a.partial ?? false,
    candidatesComplete: b.candidatesComplete ?? a.candidatesComplete,
  };
}

export async function runCollect(
  db: Db,
  deps: Partial<PipelineDeps> = {},
): Promise<CollectSummary> {
  const d = withDeps(deps);
  const options = optionsOf(d, "search");
  const plan = loadPlan();
  d.events?.stage?.("collect");
  reviveProductiveBoards(db);
  const feedSummary = await collectFeeds(db, d, {
    staleAfterMs: options.collectionStaleMs,
    retryAfterMs: options.collectionRetryMs,
  });
  const boardSummary = await collectDueBoardsBounded(db, d, {
    segments: plan?.segments ?? [],
    batchSize: options.collectionBatchSize,
    maxBoards: options.collectionMaxBoards,
    timeBudgetMs: options.collectionTimeBudgetMs,
    staleAfterMs: options.collectionStaleMs,
    retryAfterMs: options.collectionRetryMs,
    signal: options.signal,
    emptyDirectoryFallback: true,
  });
  const summary = mergeSummaries(feedSummary, boardSummary);
  log(
    `collected ${summary.fetched} postings · ${summary.boardsAttempted ?? 0} board(s) attempted this run · ` +
      `${summary.remainingBoards ?? 0} board(s) remain`,
  );
  log(`  new ${summary.inserted} · updated ${summary.updated} · needs re-score ${summary.rescored}`);
  if (summary.errors.length) {
    warn(`${summary.errors.length} source error(s):`);
    for (const error of summary.errors.slice(0, 10)) warn(`  ${error.source}: ${error.message}`);
  }
  return summary;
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
  const totals = emptyTotals();
  applyCollectResult(db, totals, result);
  const boardsSucceeded = totals.outcomes.filter((outcome) => outcome.ok).length;
  return summaryFromTotals(totals, {
    boardsAttempted: totals.outcomes.length,
    boardsSucceeded,
    boardsFailed: totals.outcomes.length - boardsSucceeded,
    remainingBoards: 0,
    partial: false,
  });
}

/** Fetch due market feeds once, separately from board batches. */
export async function collectFeeds(
  db: Db,
  d: PipelineDeps,
  sync: CollectionSyncOptions = {},
): Promise<CollectSummary> {
  const totals = emptyTotals();
  await collectFeedsInto(db, d, totals, sync);
  return summaryFromTotals(totals);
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
