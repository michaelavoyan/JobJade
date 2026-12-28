import type { RunBatch, RunCompanies, RunProgress } from "../../shared/api.ts";
import {
  DEFAULT_COLLECTION_RETRY_MS,
  DEFAULT_COLLECTION_STALE_MS,
} from "../../storage/db.ts";

/**
 * What a run is allowed to do, passed in by the caller.
 *
 * Behaviour is a parameter, not an environment variable: a hidden flag that
 * changes a run is how an old discovery switch sat dead in the code for months.
 */
export type RunMode = "search" | "scan" | "follow";

export interface RunBudget {
  /** Stop before spending more than this. Absent means no cap. */
  maxTokens?: number;
  maxCostUsd?: number;
}

export interface RunOptions {
  mode: RunMode;
  /** Cancels the run at its next checkpoint and aborts requests in flight. */
  signal?: AbortSignal;
  /** Automatic Node filesystem snapshots; the browser uses Export instead. */
  backup?: boolean;
  /** Probe the public company directory. */
  companyList: boolean;
  /** Keep the scores already stored; score only what arrived. */
  scoreNew: boolean;
  /** Boards per collection batch during a follow run. */
  batchCompanies: number;
  /** Boards fetched in one resumable collection batch. */
  collectionBatchSize: number;
  /** Maximum boards attempted in one run before pausing catch-up. */
  collectionMaxBoards: number;
  /** Wall-clock budget for one run's board catch-up. */
  collectionTimeBudgetMs: number;
  /** A board checked within this window is skipped; default 30 min. */
  collectionStaleMs: number;
  /** A failed board waits this long before another attempt; default 1 h. */
  collectionRetryMs: number;
  budget: RunBudget;

  /* Tuning. Defaults live here; an entry point may override them. */
  batchSize: number;
  concurrency: number;
  /** Ceiling for adaptive llm concurrency during scoring. */
  maxConcurrency: number;
  samples: number;
  learningShadow: number;
  minScore: number;
  maxDigestRows: number;
  companyListTtlDays: number;
  discoverOnRun: number;
  discoverLimit: number;
  replan: boolean;
}

/** The behaviour each entry point wants; callers override what they need. */
export function defaultOptions(mode: RunMode): RunOptions {
  return {
    mode,
    // The directory probe was always opt-in for a CLI run; the web scan and
    // follow set it themselves.
    companyList: mode === "scan" || mode === "follow",
    scoreNew: mode === "follow",
    batchCompanies: 10,
    collectionBatchSize: 25,
    collectionMaxBoards: 200,
    collectionTimeBudgetMs: 180_000,
    collectionStaleMs: DEFAULT_COLLECTION_STALE_MS,
    collectionRetryMs: DEFAULT_COLLECTION_RETRY_MS,
    budget: {},
    batchSize: 40,
    concurrency: 4,
    maxConcurrency: 12,
    samples: 1,
    learningShadow: 0,
    minScore: 65,
    maxDigestRows: 15,
    companyListTtlDays: 7,
    discoverOnRun: 0,
    discoverLimit: 40,
    replan: false,
  };
}

/** What the engine reports while it works; the page renders these. */
export interface RunEvents {
  stage?(name: string): void;
  progress?(value: RunProgress): void;
  batch?(value: RunBatch): void;
  /** New company names stored during the directory sweep, for the live panel. */
  companies?(value: RunCompanies): void;
}
