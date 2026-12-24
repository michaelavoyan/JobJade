import type { Job, Score } from "../types.ts";
import { fieldById, loadMarket } from "../config.ts";
import { renderLearning } from "../learn.ts";
import type { LearningProfile } from "../learn.ts";
import type { Profile, Track } from "../config.ts";
import { chat, estimateCost, maxOutputTokens } from "./llm.ts";
import { buildSystem, buildUser } from "./prompt.ts";
import type { Field } from "../fields.ts";
import { extractJson } from "./json.ts";
import { scheduler } from "../concurrency.ts";
import { log } from "../util.ts";


export { extractJson };

export interface ScoreRequest {
  job: Job;
  /** Track keys this job survived the filter for. */
  tracks: string[];
}

export interface ScoreOutcome {
  scores: Score[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /** Subscription allowance consumed, when the gateway reports it. */
  allowanceUsd: number;
  model: string;
  failed: { job: Job; reason: string }[];
  /**
   * Jobs whose prompt actually contained learned evidence. A batch of a track
   * with no examples and no preference or constraint gets an unchanged prompt,
   * so its score is baseline, not learned.
   */
  learnedJobIds: Set<string>;
}

interface RawScore {
  score?: unknown;
  reasons?: unknown;
  flags?: unknown;
}

function clampScore(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function toStringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v) => typeof v === "string")
    .map((v) => (v as string).replace(/\s+/g, " ").trim().slice(0, 160))
    .filter(Boolean)
    .slice(0, max);
}

export interface ParsedBatch {
  scores: Score[];
  missing: number[];
}

export function parseBatch(payload: unknown, batch: ScoreRequest[]): ParsedBatch {
  const scores: Score[] = [];
  const missing: number[] = [];
  if (!payload || typeof payload !== "object") return { scores, missing: batch.map((_, i) => i) };

  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return { scores, missing: batch.map((_, i) => i) };

  const byIndex = new Map<number, RawScore[]>();
  for (const entry of results) {
    if (!entry || typeof entry !== "object") continue;
    const i = Number((entry as { i?: unknown }).i);
    if (!Number.isInteger(i)) continue;
    const map = (entry as { scores?: unknown }).scores;
    if (map && typeof map === "object") {
      byIndex.set(i, [map as RawScore]);
    }
  }

  batch.forEach((req, i) => {
    const container = byIndex.get(i)?.[0] as Record<string, RawScore> | undefined;
    if (!container) {
      missing.push(i);
      return;
    }
    let produced = 0;
    for (const trackKey of req.tracks) {
      const raw = container[trackKey];
      const score = clampScore(raw?.score);
      if (score === null) continue;
      scores.push({
        jobId: req.job.id,
        track: trackKey,
        score,
        reasons: toStringArray(raw?.reasons, 3),
        flags: toStringArray(raw?.flags, 4),
      });
      produced++;
    }
    if (produced < req.tracks.length) missing.push(i);
  });

  return { scores, missing };
}

/** Estimated output tokens one track's verdict costs (score, reasons, flags). */
export const OUTPUT_TOKENS_PER_TRACK = 65;
/** Reserved for the JSON envelope and short safety margin. */
export const OUTPUT_TOKENS_OVERHEAD = 512;
/** Adaptive llm concurrency stops here unless the caller overrides it. */
export const DEFAULT_MAX_LLM_CONCURRENCY = 12;

/**
 * Sized to the reply budget, not just the user's batch preference: a 40-job
 * batch with four tracks cannot fit a 4096-token reply, so the provider stops
 * at `length` and the whole prompt is paid for again when it is split.
 * Capping up front avoids that wasted call.
 */
export function effectiveBatchSize(
  requests: readonly { tracks: readonly string[] }[],
  requestedBatchSize: number,
  outputTokens: number,
): number {
  const requested = Math.max(1, Math.floor(requestedBatchSize));
  if (!requests.length) return requested;
  const maxTracks = Math.max(1, ...requests.map((request) => request.tracks.length));
  const available = Math.max(64, Math.floor(outputTokens) - OUTPUT_TOKENS_OVERHEAD);
  const capacity = Math.max(1, Math.floor(available / (maxTracks * OUTPUT_TOKENS_PER_TRACK)));
  return Math.min(requested, capacity);
}

export interface ScoreOptions {
  batchSize: number;
  concurrency: number;
  /** Ceiling for the adaptive llm scheduler; defaults to 12 (or concurrency if higher). */
  maxConcurrency?: number;
  /** Characters of each posting description included in the scoring prompt. */
  descriptionChars?: number;
  /** Stops between batches; the batch in flight is allowed to finish. */
  signal?: AbortSignal;
  /** Postings completed so far, for a long scoring stage. */
  onProgress?: (done: number, total: number) => void;
  /** Scores from one batch, so the page can show matches before the run ends. */
  onBatch?: (scores: Score[], model: string, learned: boolean) => void;
  /** Injected by tests so the wiring can be exercised without a provider. */
  chatFn?: typeof chat;
  /** Calibration derived from the user's own decisions, when there is enough. */
  learning?: LearningProfile;
  /** The field the plan chose, when a plan is in use. */
  field?: Field;
}

export async function scoreJobs(
  requests: ScoreRequest[],
  tracks: Track[],
  profile: Profile,
  options: ScoreOptions,
): Promise<ScoreOutcome> {
  const outcome: ScoreOutcome = {
    scores: [],
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
    allowanceUsd: 0,
    model: "",
    failed: [],
    learnedJobIds: new Set<string>(),
  };
  // Checked before anything is read or called: a stopped run must not spend a
  // token or depend on a market file it will not use.
  if (!requests.length || options.signal?.aborted) return outcome;

  const callChat = options.chatFn ?? chat;
  const startedAt = Date.now();
  let attempts = 0;
  const retryCauses = new Map<string, number>();
  const briefs = tracks.filter((t) => requests.some((r) => r.tracks.includes(t.key)));
  const system = buildSystem(
    loadMarket().country,
    options.field?.label ?? fieldById(profile.field)?.label,
  );
  let anyReportedCost = false;

  const causeOf = (issue: string): string => {
    if (issue.startsWith("missing")) return "missing_indices";
    if (issue.startsWith("invalid")) return "invalid_json";
    if (issue.startsWith("truncated")) return "truncated";
    const status = /\bHTTP\s*(\d{3})\b/i.exec(issue);
    if (status) return `http_${status[1]}`;
    return issue.slice(0, 40);
  };

  /**
   * A batch that hits the output limit has not failed, it is simply too big.
   * Splitting it in half recovers the work instead of throwing it away.
   */
  const processBatch = async (batch: ScoreRequest[], depth = 0): Promise<void> => {
    if (!batch.length || options.signal?.aborted) return;

    // Learning is per track: a batch of a track with nothing learned about it
    // must not be marked as produced with learning.
    const batchTracks = [...new Set(batch.flatMap((r) => r.tracks))];
    const learningForBatch =
      options.learning && renderLearning(options.learning, batchTracks) !== ""
        ? options.learning
        : undefined;
    const user = buildUser(
      profile,
      briefs,
      batch,
      learningForBatch,
      options.field,
      options.descriptionChars,
    );
    let parsed: ParsedBatch | null = null;
    let issue = "unknown";
    let truncated = false;
    let feedback = "";

    for (let attempt = 0; attempt < 2; attempt++) {
      attempts++;
      if (attempt > 0) {
        const cause = causeOf(issue);
        retryCauses.set(cause, (retryCauses.get(cause) ?? 0) + 1);
      }
      try {
        const res = await callChat(system, attempt === 0 ? user : user + feedback);
        outcome.tokensIn += res.tokensIn;
        outcome.tokensOut += res.tokensOut;
        outcome.model = res.model;
        if (res.costUsd !== undefined) {
          outcome.costUsd += res.costUsd;
          anyReportedCost = true;
        }
        if (res.allowanceUsd !== undefined) outcome.allowanceUsd += res.allowanceUsd;

        if (res.finishReason === "length") {
          truncated = true;
          issue = "truncated";
          break;
        }

        const payload = extractJson(res.text);
        if (!payload) {
          issue = "invalid_json";
          feedback = "\n\nYour previous reply was not valid JSON. Return only the JSON object.";
          continue;
        }

        const candidate = parseBatch(payload, batch);
        if (candidate.missing.length === 0) {
          parsed = candidate;
          break;
        }
        issue = `missing_indices:${candidate.missing.join(",")}`;
        if (candidate.missing.length < batch.length) {
          // Keep the valid partial answer and retry only the omitted postings.
          parsed = candidate;
          break;
        }
        feedback = `\n\nYour previous reply omitted job indices: ${candidate.missing.join(", ")}. Include every index.`;
      } catch (err) {
        issue = (err as Error).message.slice(0, 80);
        feedback = `\n\nPrevious attempt failed with: ${(err as Error).message}`;
      }
    }

    if (truncated && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      await processBatch(batch.slice(0, mid), depth + 1);
      await processBatch(batch.slice(mid), depth + 1);
      return;
    }

    if (!parsed) {
      // Never write 0: a fake zero would poison ranking and the eval set.
      for (const req of batch) {
        outcome.failed.push({ job: req.job, reason: `scoring_failed:${issue}` });
      }
      return;
    }

    outcome.scores.push(...parsed.scores);
    options.onBatch?.(parsed.scores, outcome.model, Boolean(learningForBatch));
    if (learningForBatch) {
      for (const req of batch) outcome.learnedJobIds.add(req.job.id);
    }

    if (!parsed.missing.length) return;
    if (batch.length > 1 && depth < 2) {
      const missingBatch = parsed.missing.map((i) => batch[i]);
      const cause = "partial_missing";
      retryCauses.set(cause, (retryCauses.get(cause) ?? 0) + 1);
      await processBatch(missingBatch, depth + 1);
      return;
    }
    for (const i of parsed.missing) {
      outcome.failed.push({ job: batch[i].job, reason: `scoring_incomplete:${issue}` });
    }
  };

  const requestedBatchSize = Math.max(1, Math.floor(options.batchSize));
  const batchSize = effectiveBatchSize(requests, requestedBatchSize, maxOutputTokens());
  const chunks: ScoreRequest[][] = [];
  for (let i = 0; i < requests.length; i += batchSize) {
    chunks.push(requests.slice(i, i + batchSize));
  }
  if (batchSize < requestedBatchSize) {
    log(
      `scoring batch size: ${batchSize} (requested ${requestedBatchSize}) to fit ` +
        `${maxOutputTokens()}-token replies for ${Math.max(1, ...requests.map((r) => r.tracks.length))} track(s)`,
    );
  }

  if (!options.signal?.aborted) {
    // Every batch is submitted. The llm ceiling starts at the requested
    // concurrency and adapts only up to the configured cap; unbounded growth
    // caused provider throttling and full-batch retries on larger plans.
    const maxConcurrency =
      options.maxConcurrency ?? Math.max(Math.max(1, options.concurrency), DEFAULT_MAX_LLM_CONCURRENCY);
    scheduler.configure({
      limits: {
        llm: { start: Math.max(1, options.concurrency), min: 1, max: Math.max(1, maxConcurrency) },
      },
    });
    let done = 0;
    await Promise.all(
      chunks.map(async (chunk) => {
        await processBatch(chunk);
        done += chunk.length;
        options.onProgress?.(done, requests.length);
      }),
    );
  }

  const retries = Math.max(0, attempts - chunks.length);
  const causes = [...retryCauses.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([cause, n]) => `${cause}=${n}`)
    .join(", ");
  const elapsed = Date.now() - startedAt;
  const llmStats = scheduler.stats().find((entry) => entry.key === "llm");
  const peak = llmStats ? `, peak ${llmStats.peak}/${llmStats.limit}` : "";
  log(
    `scoring summary: ${requests.length} posting(s) · ${chunks.length} batch(es) of ${batchSize}` +
      ` · concurrency ${Math.max(1, options.concurrency)}${peak} · ${(elapsed / 1000).toFixed(1)}s` +
      ` · ${attempts} call(s) · ${retries} retry(ies)` +
      (causes ? ` (${causes})` : "") +
      ` · ${outcome.failed.length} failed`,
  );

  if (!anyReportedCost) {
    outcome.costUsd = estimateCost(outcome.tokensIn, outcome.tokensOut);
  }
  return outcome;
}
