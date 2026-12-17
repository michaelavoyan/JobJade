import type { Db } from "../../storage/db.ts";
import {
  listBoards,
  finishRun,
  markEvaluated,
  recordLearningRun,
  recordRejects,
  attemptedNames,
  recordAttempts,
  recordBoardYield,
  reviveProductiveBoards,
  saveScores,
  getMeta,
  setMeta,
  saveShadowScores,
  shadowedJobIds,
  startRun,
  stats,
  topScored,
  unscoredJobs,
  upsertBoards,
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
import { discoverBeforeRun } from "../auto-discover.ts";
import { boardToCompany } from "../discovery.ts";
import { combineScoreOutcomes } from "../score/merge.ts";
import { scoreJobs } from "../score/rerank.ts";
import type { ScoreRequest } from "../score/rerank.ts";
import { provider } from "../score/llm.ts";
import { discoverFromList } from "../discover-list.ts";
import { BoundedQueue, withRetry } from "../run/queue.ts";
import {
  defaultOptions,
  type RunEvents,
  type RunMode,
  type RunOptions,
} from "../run/types.ts";
import { israelHighTechCompanies, usTechCompanies, ISRAEL_HIGH_TECH_DIRECTORY } from "../company-list.ts";
import { configureScheduler, scheduler } from "../concurrency.ts";
import { buildLearning, hasLearning, LEARNING_VERSION, renderLearning } from "../learn.ts";
import { renderDigest, writeDigest } from "../deliver/digest.ts";
import { pushTelegram } from "../deliver/telegram.ts";
import { configDir, log, nowIso, setRunSignal, warn } from "../util.ts";
import { backupIfNeeded } from "../../storage/backup.ts";
import { join } from "node:path";
import type { Score, SourceError } from "../types.ts";

/**
 * The seams the run path is built from. Production passes nothing and gets the
 * real implementations; tests pass stubs, which is why this file can now be
 * exercised without a network, a model key or a real market.
 */
/** Thrown when the caller aborts a run; not a failure of the engine. */
class RunCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "RunCancelled";
  }
}

/** A stop is not a failure, and must never be recorded as one. */
export function isRunAbort(signal: AbortSignal | undefined, error: unknown): boolean {
  if (signal?.aborted) return true;
  return (error as Error | undefined)?.name === "AbortError";
}

/** Stages are bounded: the check happens between them, never inside a call. */
export function stopIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new RunCancelled();
}

/** Company names compare without punctuation or case. */
export const normName = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface PipelineDeps {
  collect: typeof collect;
  scoreJobs: typeof scoreJobs;
  provider: typeof provider;
  loadMarket: typeof loadMarket;
  loadProfile: typeof loadProfile;
  loadTracks: typeof loadTracks;
  renderDigest: typeof renderDigest;
  writeDigest: typeof writeDigest;
  pushTelegram: typeof pushTelegram;
  discoverFromList: typeof discoverFromList;
  companyList: typeof israelHighTechCompanies;
  usCompanyList: typeof usTechCompanies;
  plan: typeof planRun;
  /** What this run is allowed to do; absent means the entry point's default. */
  options?: RunOptions;
  /** Stage, progress and batch events for the page. */
  events?: RunEvents;
  /** A batch of boards the sweep just stored, handed to the follow run. */
  onBoards?: (boards: { ats: string; ident: string; name: string; token?: string }[]) => void;
}

const realDeps: PipelineDeps = {
  collect,
  scoreJobs,
  provider,
  loadMarket,
  loadProfile,
  loadTracks,
  renderDigest,
  writeDigest,
  pushTelegram,
  discoverFromList,
  companyList: israelHighTechCompanies,
  usCompanyList: usTechCompanies,
  plan: planRun,
};

export const withDeps = (overrides?: Partial<PipelineDeps>): PipelineDeps => ({
  ...realDeps,
  ...overrides,
});

/** Behaviour comes from the caller; a missing one falls back to the mode. */
export const optionsOf = (d: PipelineDeps, mode: RunMode): RunOptions =>
  d.options ?? defaultOptions(mode);

