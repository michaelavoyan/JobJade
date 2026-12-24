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
  /** Probe the public company directory. */
  companyList: boolean;
  /** Keep the scores already stored; score only what arrived. */
  scoreNew: boolean;
  /** Boards per collection batch during a follow run. */
  batchCompanies: number;
  budget: RunBudget;

  /* Tuning. Defaults live here; an entry point may override them. */
  batchSize: number;
  concurrency: number;
  /** Ceiling for adaptive llm concurrency during scoring. */
  maxConcurrency: number;
  /** Characters of each posting description sent to the scoring prompt. */
  descriptionChars: number;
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
    budget: {},
    batchSize: 40,
    concurrency: 4,
    maxConcurrency: 12,
    descriptionChars: 1200,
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

/** A live count for the page, named by the stage that produced it. */
export interface RunProgress {
  stage: "directory" | "collect" | "score";
  done: number;
  total: number;
  /** Companies with open roles, during the directory sweep. */
  found?: number;
  /** Postings read so far, during collection. */
  postings?: number;
}

/** What the engine reports while it works; the page renders these. */
export interface RunEvents {
  stage?(name: string): void;
  progress?(value: RunProgress): void;
  batch?(value: { companies: number; postings: number; scored: number }): void;
  /** New company names stored during the directory sweep, for the live panel. */
  companies?(value: { names: string[] }): void;
}
