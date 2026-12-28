import type { Db } from "../../storage/db.ts";
import {
  listBoards,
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
  upsertJobs,
} from "../../storage/db.ts";
import {
  enabledTracksForFields,
  fieldsForProfile,
  loadMarket,
  loadProfile,
  loadTracks,
  profileHash,
} from "../config.ts";
import { collect, enabledSourceNames, SOURCES } from "../ingest/index.ts";
import { loadPlan, planInputKey, planRun, savePlan } from "../plan.ts";
import { prefilterJobs } from "../filter/prefilter.ts";
import { jobAllowedInMarket, jobMatchesRegions, selectedRegions } from "../filter/location.ts";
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
import { backupIfNeeded } from "../backup.ts";
import { BOARD_RETIRE_RUNS, recordBoardYield } from "../boards.ts";
import { join } from "node:path";
import type { Score, SourceError } from "../types.ts";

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
import {
  collectBoards,
  collectDueBoardsBounded,
  collectFeeds,
  growCompanyDirectory,
  runCollect,
} from "./collect-stage.ts";
import { runScore } from "./score-stage.ts";
import { isScorePending } from "./score-pending.ts";

/** Requests and throttling by host, the usual cause of a slow sweep. */
function logSchedulerStats(): void {
  const calls = scheduler.stats().filter((entry) => entry.peak > 0);
  if (calls.length) {
    log(
      `calls · ${calls
        .slice(0, 12)
        .map((entry) => `${entry.key} ${entry.peak}/${entry.limit}`)
        .join(" · ")}`,
    );
  }
  const throttled = calls.filter((entry) => entry.throttled > 0);
  if (throttled.length) {
    log(
      `throttled · ${throttled
        .map((entry) => `${entry.key} limit ${entry.limit} after ${entry.throttled} pause(s)`)
        .join(" · ")}`,
    );
  }
}

export async function runScan(
  db: Db,
  deps: Partial<PipelineDeps> = {},
): Promise<{ added: number; matchedRoles: number; seconds: number }> {
  const d = withDeps(deps);
  const options = optionsOf(d, "scan");
  configureScheduler();
  setRunSignal(options.signal ?? null);
  const started = Date.now();
  try {
    stopIfCancelled(options.signal);
    const before = listBoards(db, false).length;
    d.events?.stage?.("directory");
    const directoryStarted = Date.now();
    const directoryErrors = await growCompanyDirectory(db, d, options);
    if (directoryErrors.length) {
      throw new Error(`Could not build the company list: ${directoryErrors[0]}`);
    }
    stopIfCancelled(options.signal);
    const matchedRoles = 0;
    setMeta(db, "scan.at", nowIso());
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    log(
      `stage times · directory ${((Date.now() - directoryStarted) / 1000).toFixed(1)}s · total ${seconds.toFixed(1)}s`,
    );
    logSchedulerStats();
    return {
      added: Math.max(0, listBoards(db, false).length - before),
      matchedRoles,
      seconds,
    };
  } finally {
    setRunSignal(null);
  }
}

/**
 * Plan the run before anything is fetched. A failure keeps the previous plan;
 * a run without any plan is refused instead of spending a collection on a
 * search nobody defined.
 */
async function ensurePlan(db: Db, d: PipelineDeps, options: RunOptions): Promise<void> {
  let planFailed: string | null = null;
  try {
    const profile = d.loadProfile();
    const market = d.loadMarket();
    const key = planInputKey(profile, market, enabledSourceNames(market));
    const previous = loadPlan();
    const reuse = previous !== null && getMeta(db, "plan.key") === key && !options.replan;
    if (reuse) {
      // Same CV, same market, same prompt: asking again would buy the same
      // answer and cost a minute.
      log("plan: reused · the CV and the market are unchanged");
    } else {
      const plan = await d.plan(profile, market, {
        sources: SOURCES.map((source) => source.name),
        countries: [market.country],
      });
      savePlan(plan);
      setMeta(db, "plan.key", key);
      setMeta(db, "plan.error", "");
      log(`plan: ${plan.field.label} · ${plan.tracks.map((t) => t.label).join(" · ")}`);
    }
  } catch (err) {
    // A stop is not a plan failure: the previous plan is still the right one,
    // and "signal is aborted" must never reach the page as a planner error.
    if (isRunAbort(options.signal, err)) throw err;
    planFailed = (err as Error).message;
    warn(`run plan not generated: ${planFailed}`);
    setMeta(db, "plan.error", `${new Date().toISOString()} ${planFailed}`);
  }

  if (!loadPlan()) {
    throw new Error(`no plan — the run needs a target${planFailed ? `: ${planFailed}` : ""}`);
  }
}

export interface FollowSummary {
  added: number;
  collected: number;
  inserted: number;
  scored: number;
  failed: number;
  failure?: string;
  errors: SourceError[];
  /** True when the run stopped at its token/cost budget or collection remains due. */
  partial: boolean;
  boardsAttempted: number;
  boardsSucceeded: number;
  boardsFailed: number;
  remainingBoards: number;
  seconds: number;
}

/**
 * The early search, interleaved: what the directory already has is searched
 * first, then three things run at once — the sweep probes names, a collector
 * fetches each batch of boards it finds, and one scoring worker consumes the
 * postings that arrive. Collection never waits for scoring, and the visitor
 * sees jobs while the sweep is still running.
 */
export async function runFollow(
  db: Db,
  deps: Partial<PipelineDeps> = {},
): Promise<FollowSummary> {
  const d = withDeps(deps);
  const options = optionsOf(d, "follow");
  configureScheduler();
  setRunSignal(options.signal ?? null);
  const started = Date.now();
  const before = listBoards(db, false).length;
  let collected = 0;
  let inserted = 0;
  let scored = 0;
  let failed = 0;
  let failure: string | undefined;
  const errors: SourceError[] = [];
  let tokens = 0;
  let costUsd = 0;
  let partial = false;
  let boardsAttempted = 0;
  let boardsSucceeded = 0;
  let boardsFailed = 0;
  let remainingBoards = 0;
  let backlogPending = isScorePending(db);

  const overBudget = (): boolean => {
    if (options.budget.maxTokens !== undefined && tokens >= options.budget.maxTokens) return true;
    if (options.budget.maxCostUsd !== undefined && costUsd >= options.budget.maxCostUsd) return true;
    return false;
  };

  let collectorDone = false;
  let pendingScore = false;
  const pendingIds = new Set<string>();
  let wake: (() => void) | null = null;
  const notify = () => {
    wake?.();
    wake = null;
  };
  const waitForWork = () =>
    new Promise<void>((resolve) => {
      wake = resolve;
    });

  const collectBatch = async (
    boards: { ats: string; ident: string; name: string; token?: string }[],
  ): Promise<number> => {
    if (!boards.length) return 0;
    const startedMs = Date.now();
    const c = await collectBoards(db, d, boards);
    collected += c.fetched;
    inserted += c.inserted;
    boardsAttempted += c.boardsAttempted ?? 0;
    boardsSucceeded += c.boardsSucceeded ?? 0;
    boardsFailed += c.boardsFailed ?? 0;
    errors.push(...c.errors);
    if (c.changedIds?.length) {
      for (const id of c.changedIds) pendingIds.add(id);
      pendingScore = true;
    }
    d.events?.batch?.({ companies: boards.length, postings: c.fetched, scored: 0 });
    const slowest = Object.entries(c.perSourceMs ?? {}).sort((a, b) => b[1] - a[1])[0];
    log(
      `batch: ${boards.length} compan${boards.length === 1 ? "y" : "ies"} · ` +
        `${c.fetched} posting(s) · ${((Date.now() - startedMs) / 1000).toFixed(1)}s` +
        (slowest ? ` · slowest ${slowest[0]} ${(slowest[1] / 1000).toFixed(1)}s` : ""),
    );
    if (pendingScore) notify();
    return c.fetched;
  };

  const scoreNew = async (ids?: ReadonlySet<string>): Promise<number> => {
    if (!d.provider()) {
      warn("no LLM key configured — nothing scored.");
      return 0;
    }
    if (overBudget()) {
      partial = true;
      return 0;
    }
    const s = await runScore(db, d, {
      newOnly: true,
      pendingBacklog: backlogPending,
      ...(ids ? { onlyIds: ids } : {}),
    });
    backlogPending = Boolean(s.pending);
    scored += s.scored;
    failed += s.failed;
    if (s.failure && !failure) failure = s.failure;
    tokens += s.tokensIn + s.tokensOut;
    costUsd += s.costUsd;
    return s.scored;
  };

  try {
    stopIfCancelled(options.signal);
    // The plan is one long model call. Wait for it before selecting stored
    // boards because the plan's segments narrow that selection.
    d.events?.stage?.("prepare");
    await ensurePlan(db, d, options);
    stopIfCancelled(options.signal);
    const feedSummary = await collectFeeds(db, d, {
      staleAfterMs: options.collectionStaleMs,
      retryAfterMs: options.collectionRetryMs,
    });
    collected += feedSummary.fetched;
    inserted += feedSummary.inserted;
    errors.push(...feedSummary.errors);
    for (const id of feedSummary.changedIds ?? []) pendingIds.add(id);
    if (feedSummary.changedIds?.length) pendingScore = true;
    stopIfCancelled(options.signal);
    const existing = await collectDueBoardsBounded(db, d, {
      segments: loadPlan()?.segments ?? [],
      batchSize: options.collectionBatchSize,
      maxBoards: options.collectionMaxBoards,
      timeBudgetMs: options.collectionTimeBudgetMs,
      staleAfterMs: options.collectionStaleMs,
      retryAfterMs: options.collectionRetryMs,
      signal: options.signal,
      stage: "existing",
    });
    boardsAttempted += existing.boardsAttempted ?? 0;
    boardsSucceeded += existing.boardsSucceeded ?? 0;
    boardsFailed += existing.boardsFailed ?? 0;
    remainingBoards = existing.remainingBoards ?? 0;
    if (remainingBoards > 0 || existing.partial) partial = true;
    collected += existing.fetched;
    inserted += existing.inserted;
    errors.push(...existing.errors);
    for (const id of existing.changedIds ?? []) pendingIds.add(id);
    if (existing.changedIds?.length || backlogPending) {
      const firstIds = new Set(pendingIds);
      pendingIds.clear();
      pendingScore = false;
      await scoreNew(firstIds);
      stopIfCancelled(options.signal);
    }

    // 2. Three workers: the sweep, one collector, one scorer.
    const queue = new BoundedQueue<{ ats: string; ident: string; name: string; token?: string }[]>(
      4,
    );
    d.events?.stage?.("sweep");
    let sweepMs = 0;
    let collectorMs = 0;
    let scorerMs = 0;
    const sweep = (async () => {
      const startedMs = Date.now();
      try {
        const directoryErrors = await growCompanyDirectory(
          db,
          {
            ...d,
            onBoards: (boards) => {
              if (boards.length) void queue.push(boards);
            },
          },
          options,
        );
        for (const message of directoryErrors) errors.push({ source: "directory", message });
      } finally {
        queue.close();
        sweepMs = Date.now() - startedMs;
      }
    })();

    const collector = (async () => {
      const startedMs = Date.now();
      try {
        for (;;) {
          const batch = await queue.take();
          if (!batch) return;
          stopIfCancelled(options.signal);
          try {
            await withRetry(() => collectBatch(batch), {
              signal: options.signal,
              onRetry: (error, attempt, wait) =>
                warn(
                  `batch retry ${attempt} in ${wait}ms: ${(error as Error).message}`,
                ),
            });
          } catch (error) {
            if (isRunAbort(options.signal, error)) throw error;
            warn(`batch skipped: ${(error as Error).message}`);
          } finally {
            notify();
          }
        }
      } finally {
        collectorDone = true;
        collectorMs = Date.now() - startedMs;
        notify();
      }
    })();

    const scorer = (async () => {
      const startedMs = Date.now();
      try {
        for (;;) {
          stopIfCancelled(options.signal);
          if (pendingScore) {
            pendingScore = false;
            const ids = new Set(pendingIds);
            pendingIds.clear();
            const before = scored;
            await scoreNew(ids);
            if (overBudget()) {
              warn("budget reached — remaining postings stay unscored.");
              partial = true;
              return;
            }
            if (scored === before && !d.provider()) return;
            continue;
          }
          if (collectorDone) return;
          await waitForWork();
        }
      } finally {
        scorerMs = Date.now() - startedMs;
      }
    })();

    await Promise.all([sweep, collector, scorer]);
    stopIfCancelled(options.signal);

    // The follow sweep now runs alongside the collector and scorer; a plain
    // search disables directory growth through its options.
    setMeta(db, "scan.at", nowIso());
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    log(
      `stage times · sweep ${(sweepMs / 1000).toFixed(1)}s · collector ${(collectorMs / 1000).toFixed(1)}s` +
        ` · scorer ${(scorerMs / 1000).toFixed(1)}s · total ${seconds.toFixed(1)}s`,
    );
    logSchedulerStats();
    return {
      added: Math.max(0, listBoards(db, false).length - before),
      collected,
      inserted,
      scored,
      failed,
      ...(failure ? { failure } : {}),
      errors,
      partial,
      boardsAttempted,
      boardsSucceeded,
      boardsFailed,
      remainingBoards,
      seconds,
    };
  } finally {
    setRunSignal(null);
  }
}

export interface DigestSummary {
  matches: number;
  path?: string;
  pushed: boolean;
}

export async function runDigest(db: Db, deps: Partial<PipelineDeps> = {}): Promise<DigestSummary> {
  const d = withDeps(deps);
  const profile = d.loadProfile();
  const plan = loadPlan();
  const tracks = plan
    ? plan.tracks.filter((track) => track.enabled)
    : enabledTracksForFields(d.loadTracks(), fieldsForProfile(profile));
  const digestTuning = optionsOf(d, "search");
  const minScore = digestTuning.minScore;
  const maxRows = digestTuning.maxDigestRows;

  const market = loadMarket();
  const regions = selectedRegions(profile, market);
  const locationOptions = { includeRemoteAbroad: Boolean(profile.locations.remote_abroad_ok) };
  const jobs = topScored(db, {
    minScore,
    limit: 200,
    eligible: (job) =>
      jobAllowedInMarket(job, market, locationOptions) &&
      jobMatchesRegions(job, regions, market, locationOptions),
  });
  const markdown = d.renderDigest(jobs, tracks, { minScore, maxRows });
  const path = d.writeDigest(markdown);
  const pushed = await d.pushTelegram(
    [...jobs].sort((a, b) => b.score - a.score).slice(0, 5),
    5,
  );

  log(`${jobs.length} match(es) at or above ${minScore}${pushed ? " · pushed to telegram" : ""}`);
  return { matches: jobs.length, path, pushed };
}

/**
 * Add companies from the public Israeli directory and the search sweep.
 * Used by a full run and by the scan-only action; it never fetches postings.
 */
export async function runAll(
  db: Db,
  deps: Partial<PipelineDeps> = {},
): Promise<{
  collected: number;
  inserted: number;
  evaluated: number;
  eligible: number;
  scored: number;
  failed: number;
  failure?: string;
  errors: SourceError[];
  costUsd: number;
  matches: number;
  digest?: string;
  seconds: number;
  sources: number;
  boardsAttempted: number;
  boardsSucceeded: number;
  boardsFailed: number;
  remainingBoards: number;
  partial: boolean;
}> {
  const d = withDeps(deps);
  const options = optionsOf(d, "search");
  configureScheduler();
  const startedAt = nowIso();
  const startedAtMs = Date.now();
  const stage: Record<string, number> = {};
  let mark = startedAtMs;
  const lap = (name: string) => {
    const now = Date.now();
    stage[name] = now - mark;
    mark = now;
  };
  const runId = startRun(db);
  let collected = 0;
  let inserted = 0;
  let filtered = 0;
  let evaluated = 0;
  let eligible = 0;
  let scored = 0;
  let failed = 0;
  let failure: string | undefined;
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;
  let errors: SourceError[] = [];
  let digestMatches = 0;
  let digestPath: string | undefined;
  let sourcesRead: Record<string, number> = {};
  let boardsAttempted = 0;
  let boardsSucceeded = 0;
  let boardsFailed = 0;
  let remainingBoards = 0;
  let partial = false;

  // Every HTTP call of this run reads the signal, so a stop cancels the request
  // in flight instead of waiting for the stage to finish.
  setRunSignal(options.signal ?? null);
  try {
    stopIfCancelled(options.signal);
    await ensurePlan(db, d, optionsOf(d, "search"));
    lap("plan");
    // One consistent snapshot, kept only when the candidate's decisions or
    // confirmed rules changed, with a weekly floor. Jobs are refetchable and
    // scores recomputed, so a copy of those on every run was mostly waste.
    if (options.backup !== false) {
      const backup = backupIfNeeded(db, join(configDir(), "backups"));
      if (backup.path) log(`backup: ${backup.path} (${backup.reason})`);
      else log("backup: not needed · decisions unchanged");
    } else {
      log("backup: skipped in browser (Export data is the backup)");
    }
    stopIfCancelled(options.signal);

    // Optional: grow the directory before collecting, so a new board is used
    // in the same run. Names probed before are skipped, so this is a one-off
    // cost rather than a daily sweep of every company ever seen.
    const directoryErrors = await growCompanyDirectory(db, d, options);
    for (const message of directoryErrors) errors.push({ source: "directory", message });

    stopIfCancelled(options.signal);
    lap("board");
    const pendingBacklog = isScorePending(db);
    const c = await runCollect(db, d);
    lap("collect");
    collected = c.fetched;
    inserted = c.inserted;
    errors = c.errors;
    sourcesRead = c.perSource;
    boardsAttempted = c.boardsAttempted ?? 0;
    boardsSucceeded = c.boardsSucceeded ?? 0;
    boardsFailed = c.boardsFailed ?? 0;
    remainingBoards = c.remainingBoards ?? 0;
    partial = c.partial ?? false;

    stopIfCancelled(options.signal);
    const s = await runScore(db, d, {
      pendingBacklog,
      ...(c.candidatesComplete ? { candidates: c.jobs } : {}),
      ...(c.changedIds ? { changedIds: c.changedIds } : {}),
    });
    lap("score");
    filtered = s.evaluated - s.eligible;
    evaluated = s.evaluated;
    eligible = s.eligible;
    scored = s.scored;
    failed = s.failed;
    failure = s.failure;
    tokensIn = s.tokensIn;
    tokensOut = s.tokensOut;
    costUsd = s.costUsd;

    stopIfCancelled(options.signal);
    const digest = await runDigest(db, d);
    lap("digest");
    digestMatches = digest.matches;
    digestPath = digest.path;

    const yields = recordBoardYield(db, {
      at: nowIso(),
      runStart: startedAt,
      threshold: options.minScore,
      scored: scored > 0,
      fetched: c.fetchedBoards,
    });
    if (yields.retired.length) {
      warn(
        `${yields.retired.length} board(s) retired after ${BOARD_RETIRE_RUNS} runs with no postings fetched: ` +
          yields.retired.slice(0, 5).join(", "),
      );
    }

    const st = stats(db);
    const seconds = ((Date.now() - startedAtMs) / 1000).toFixed(1);
    const parts = Object.entries(stage).map(([name, ms]) => `${name} ${(ms / 1000).toFixed(1)}s`);
    log(`\nstage times · ${parts.join(" · ")} · total ${seconds}s`);
    logSchedulerStats();
    log(
      `\nrun complete · ${st.jobs} postings known · ${st.scored} scores · ${st.decisions} labelled`,
    );
  } catch (err) {
    warn(`run failed: ${(err as Error).message}`);
    finishRun(db, runId, {
      collected,
      newJobs: inserted,
      filtered,
      scored,
      tokensIn,
      tokensOut,
      costUsd,
      errors: [...errors, { source: "run", message: (err as Error).message }],
    });
    setRunSignal(null);
    throw err;
  }

  setRunSignal(null);
  finishRun(db, runId, {
    collected,
    newJobs: inserted,
    filtered,
    scored,
    tokensIn,
    tokensOut,
    costUsd,
    errors,
  });

  return {
    collected,
    inserted,
    evaluated,
    eligible,
    scored,
    failed,
    ...(failure ? { failure } : {}),
    errors,
    costUsd,
    matches: digestMatches,
    digest: digestPath,
    seconds: (Date.now() - startedAtMs) / 1000,
    sources: Object.keys(sourcesRead).length,
    boardsAttempted,
    boardsSucceeded,
    boardsFailed,
    remainingBoards,
    partial,
  };
}
