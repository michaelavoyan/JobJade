import { env, numEnv } from "../util.ts";
import type { RunOptions } from "./types.ts";

/**
 * Reads the tuning values from the environment once, at the edge.
 *
 * The pipeline never calls `env()`: a run's behaviour is the options it was
 * given. A CLI or server may still express its settings as environment
 * variables, and this is where they become options.
 */
export function withEnvTuning(options: RunOptions): RunOptions {
  return {
    ...options,
    batchSize: numEnv("BATCH_SIZE", options.batchSize),
    collectionBatchSize: Math.max(
      1,
      numEnv("COLLECTION_BATCH_BOARDS", options.collectionBatchSize),
    ),
    collectionMaxBoards: Math.max(
      1,
      numEnv("COLLECTION_MAX_BOARDS", options.collectionMaxBoards),
    ),
    collectionTimeBudgetMs: Math.max(
      1,
      numEnv("COLLECTION_TIME_BUDGET_MS", options.collectionTimeBudgetMs),
    ),
    collectionStaleMs: Math.max(0, numEnv("COLLECTION_STALE_MS", options.collectionStaleMs)),
    collectionRetryMs: Math.max(0, numEnv("COLLECTION_RETRY_MS", options.collectionRetryMs)),
    concurrency: numEnv("LLM_CONCURRENCY", options.concurrency),
    maxConcurrency: Math.max(1, numEnv("LLM_MAX_CONCURRENCY", options.maxConcurrency)),
    samples: Math.min(3, Math.max(1, numEnv("SCORE_SAMPLES", options.samples))),
    learningShadow: numEnv("LEARNING_SHADOW", options.learningShadow),
    minScore: numEnv("MIN_SCORE", options.minScore),
    maxDigestRows: numEnv("MAX_DIGEST_ROWS", options.maxDigestRows),
    companyListTtlDays: Math.max(
      0,
      numEnv("COMPANY_LIST_TTL_DAYS", options.companyListTtlDays),
    ),
    discoverOnRun: numEnv("DISCOVER_ON_RUN", options.discoverOnRun),
    discoverLimit: numEnv("DISCOVER_LIMIT", options.discoverLimit),
    replan: env("REPLAN") === "1",
  };
}
