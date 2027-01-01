import { createHash } from "node:crypto";
import type { Db } from "../../storage/db.ts";
import {
  listBoards,
  finishRun,
  activeJobCandidates,
  activeJobs,
  activeJobsForSources,
  jobsByIds,
  recordLearningRun,
  recordRejects,
  replaceRejects,
  attemptedNames,
  recordAttempts,
  clearScores,
  saveScores,
  scoredJobIds,
  getMeta,
  setMeta,
  saveShadowScores,
  shadowedJobIds,
  startRun,
  stats,
  topScored,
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
import { boardToCompany } from "../discovery.ts";
import { combineScoreOutcomes } from "../score/merge.ts";
import { scoreJobs } from "../score/rerank.ts";
import type { ScoreRequest } from "../score/rerank.ts";
import { buildSystem, buildUser, DESCRIPTION_CHARS } from "../score/prompt.ts";
import { provider } from "../score/llm.ts";
import { discoverFromList } from "../discover-list.ts";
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
import { configDir, env, log, nowIso, setRunSignal, warn } from "../util.ts";
import { join } from "node:path";
import type { Job, Score, SourceError } from "../types.ts";
import { LLM_PROVIDER_IDS, LLM_PROVIDERS } from "../../shared/providers.ts";

/**
 * The seams the run path is built from. Production passes nothing and gets the
 * real implementations; tests pass stubs, which is why this file can now be
 * exercised without a network, a model key or a real market.
 */
/** Thrown when the caller aborts a run; not a failure of the engine. */
import { optionsOf, withDeps, type PipelineDeps } from "./deps.ts";
import {
  clearScorePending,
  isScorePending,
  markScorePending,
  scorePendingToken,
} from "./score-pending.ts";

export interface ScoreSummary {
  evaluated: number;
  eligible: number;
  scored: number;
  failed: number;
  failure?: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  rejectReasons: Record<string, number>;
  /** True when this pass left postings unscored for the next pass/run. */
  pending: boolean;
}

/**
 * Build or refresh the company directory only: no collection, no scoring.
 * The page's first step uses this so the expensive scan is not part of every
 * search.
 */
export async function runScore(
  db: Db,
  deps: Partial<PipelineDeps> = {},
  call: {
    newOnly?: boolean;
    onlyIds?: ReadonlySet<string>;
    /** Latest collected postings, avoiding a full active-row read. */
    candidates?: readonly Job[];
    /** New or description-changed posting ids for an incremental pass. */
    changedIds?: readonly string[];
    /**
     * Whether unfinished posting backlog existed before this run collected.
     * Collection sets the pending marker for its own committed batches too, so
     * a same-run scoring pass needs the pre-collection value to stay scoped.
     */
    pendingBacklog?: boolean;
  } = {},
): Promise<ScoreSummary> {
  const d = withDeps(deps);
  const options = optionsOf(d, "search");
  d.events?.stage?.("score");
  const profile = d.loadProfile();
  const plan = loadPlan();
  const tracks = plan
    ? plan.tracks.filter((track) => track.enabled)
    : enabledTracksForFields(d.loadTracks(), fieldsForProfile(profile));
  const scheduled = plan ? { ...profile, field: plan.field.id } : profile;
  const field = plan?.field;
  const pHash = profileHash(scheduled, tracks);
  const samples = Math.min(3, Math.max(1, options.samples));
  const learning = buildLearning(db, scheduled, tracks);
  // Constraints or preferences alone are learning too: a confirmed note must
  // reach the scorer even before there are enough labels for examples.
  const usingLearning = hasLearning(learning, tracks.map((t) => t.key));
  const providerNow = d.provider();

  // The full scoring prompt identity: profile, tracks, plan field, learning,
  // provider/model and sample count. A matching fingerprint means the stored
  // scores answer the same question, so only new or changed postings need the
  // model. Any change above invalidates and rescores everything once.
  const promptKey = createHash("sha1")
    .update(
      JSON.stringify({
        system: buildSystem(d.loadMarket().country, field?.label),
        prompt: buildUser(scheduled, tracks, [], usingLearning ? learning : undefined, field),
        provider: providerNow,
        model: env("LLM_MODEL") ?? "",
        samples,
        descriptionChars: DESCRIPTION_CHARS,
      }),
    )
    .digest("hex");
  const incremental = call.newOnly ?? options.scoreNew;
  const storedPromptKey = getMeta(db, "score.prompt_key");
  // A stopped or failed pass, or a committed collection batch, leaves
  // unscored postings behind. The shared pending marker makes the next run
  // retry them even when collection had no changes.
  const startToken = scorePendingToken(db);
  const hasPending = call.pendingBacklog ?? isScorePending(db);
  const reuseScores = incremental || storedPromptKey === promptKey;
  const invalidated = !reuseScores;
  if (!reuseScores && providerNow) {
    // A profile, track, prompt, model or learning change makes old scores
    // stale: clear them and rescore the active postings once. Jobs keep their
    // rows; only the few scored rows and bounded reject samples are removed.
    clearScores(db);
  } else if (reuseScores && !incremental && storedPromptKey === promptKey) {
    log("scores reused · profile, prompt, model and learning unchanged");
  }

  // Prefilter every active posting. It is deterministic and cheap, while
  // writing an evaluated flag for ~30k rejected rows dominated browser SQLite
  // time. Stored scores decide what still needs the model.
  const market = d.loadMarket();
  // An unfinished previous pass overrides both changedIds and onlyIds: a
  // scoped batch must not clear the marker while older postings stay unscored.
  const scopedIds = hasPending
    ? undefined
    : (call.onlyIds ?? (!invalidated && call.changedIds ? new Set(call.changedIds) : undefined));
  const scoped = scopedIds !== undefined;
  const useCandidates = invalidated && call.candidates !== undefined;
  const needsDescription =
    Boolean(profile.authorization_must_pass) && (market.clearance_patterns ?? []).length > 0;
  let jobs: Job[];
  let jobsFull = scoped || useCandidates;
  if (scoped) {
    jobs = jobsByIds(db, [...(scopedIds ?? [])]);
  } else if (useCandidates) {
    const collected = call.candidates ?? [];
    const seen = new Set(collected.map((job) => job.id));
    const feedNames = SOURCES.filter(
      (source) => source.feed && enabledSourceNames(market).includes(source.name),
    ).map((source) => source.name);
    const carried = activeJobsForSources(db, feedNames).filter((job) => !seen.has(job.id));
    jobs = [...collected, ...carried];
  } else if (needsDescription) {
    jobs = activeJobs(db, 1_000_000);
  } else {
    jobs = activeJobCandidates(db, 1_000_000);
    jobsFull = false;
  }
  const { keep, rejected } = prefilterJobs(jobs, {
    plan,
    profile,
    market,
    tracks,
  });
  const rejectStarted = Date.now();
  const rejectRows = rejected.map((entry) => ({
    jobId: entry.job.id,
    track: tracks[0]?.key ?? "field",
    reason: entry.reason,
    title: entry.job.title,
  }));
  if (scoped) recordRejects(db, rejectRows);
  else replaceRejects(db, rejectRows);
  if (rejected.length) {
    log(
      `prefilter: ${rejected.length} posting(s) dropped without the model · ` +
        `${((Date.now() - rejectStarted) / 1000).toFixed(1)}s`,
    );
  }

  const scored = reuseScores ? scoredJobIds(db) : new Set<string>();
  const pendingLite = keep.filter((job) => !scored.has(job.id));
  const fullById = new Map(
    !jobsFull && pendingLite.length
      ? jobsByIds(
          db,
          pendingLite.map((job) => job.id),
        ).map((job) => [job.id, job])
      : [],
  );
  const pending = jobsFull
    ? pendingLite
    : pendingLite.map((job) => fullById.get(job.id) ?? job);
  const summary: ScoreSummary = {
    evaluated: invalidated ? jobs.length : pending.length,
    eligible: pending.length,
    scored: 0,
    failed: 0,
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
    pending: false,
    rejectReasons: rejected.reduce<Record<string, number>>((counts, entry) => {
      counts[entry.reason] = (counts[entry.reason] ?? 0) + 1;
      return counts;
    }, {}),
  };

  if (!jobs.length) {
    if (!options.signal?.aborted) {
      if (providerNow) setMeta(db, "score.prompt_key", promptKey);
      clearScorePending(db, startToken);
    }
    log("nothing new to score");
    return summary;
  }

  // Every pending posting is judged by the model. Scores below the 20% display
  // floor are stored but never listed; a score of 0 means "not for this
  // candidate".
  const requests: ScoreRequest[] = pending.map((job) => ({
    job,
    tracks: tracks.map((track) => track.key),
  }));

  if (!providerNow && requests.length) {
    summary.pending = true;
    warn("no LLM key configured — filtering only, nothing scored.");
    warn(
      `set ${LLM_PROVIDER_IDS.map((id) => LLM_PROVIDERS[id].envKey).join(", ")} in .env`,
    );
    return summary;
  }

  if (!requests.length) {
    if (!options.signal?.aborted) {
      if (providerNow) setMeta(db, "score.prompt_key", promptKey);
      clearScorePending(db, startToken);
    }
    log("nothing new to score");
    return summary;
  }

  log(`evaluated ${summary.evaluated} posting(s) · every one is scored`);
  const passToken = markScorePending(db);

  if (usingLearning) {
    const parts: string[] = [];
    if (learning.applied || learning.skipped) {
      parts.push(`${learning.applied} applied and ${learning.skipped} skipped postings`);
    }
    if (learning.constraints.length) {
      parts.push(`${learning.constraints.length} confirmed constraint(s)`);
    }
    log(`learning from ${parts.join(" and ")}`);
  }

  // One sample is the default. Two halves the model's run-to-run noise at
  // twice the cost, which is the user's trade to make, not a silent default.
  const savedScoreKeys = new Set<string>();
  const scoreKey = (score: Score): string => `${score.jobId}\u0000${score.track}`;
  const scoreOptions = {
    // Every posting is scored, so the batching is what keeps a run finite.
    batchSize: options.batchSize,
    concurrency: options.concurrency,
    maxConcurrency: options.maxConcurrency,
    learning: usingLearning ? learning : undefined,
    field,
    signal: options.signal,
    onProgress: (done: number, total: number) => {
      d.events?.progress?.({ stage: "score", done, total });
      if (done === total || done % 500 === 0) log(`scoring: ${done}/${total}`);
    },
    // Partial results only make sense for a single sample: with more, the saved
    // batch is one sample rather than the combined score, so the page would show
    // a value the run then replaces.
    onBatch: samples === 1 ? (scores: Score[], model: string, learned: boolean) => {
      // Save each batch so the page can list matches while the run continues.
      if (learned) {
        saveScores(db, scores, model, pHash, {
          variant: "learned",
          learningAt: nowIso(),
          version: LEARNING_VERSION,
        });
      } else {
        saveScores(db, scores, model, pHash);
      }
      for (const score of scores) savedScoreKeys.add(scoreKey(score));
      if (scores.length) d.events?.batch?.({ companies: 0, postings: 0, scored: scores.length });
    } : undefined,
  };

  const scoreWithSamples = async (
    reqs: typeof requests,
    opts: Parameters<typeof scoreJobs>[3],
  ) => {
    if (samples === 1) return d.scoreJobs(reqs, tracks, scheduled, opts);
    const runs = [];
    for (let i = 0; i < samples; i++) {
      runs.push(await d.scoreJobs(reqs, tracks, scheduled, opts));
    }
    return combineScoreOutcomes(runs);
  };

  const outcome = await scoreWithSamples(requests, scoreOptions);

  // A bounded shadow pass: the same postings scored without learning, so the
  // comparison in `eval` has something to compare against. Off unless enabled,
  // because it doubles the cost of the postings it touches. Only postings that
  // really were scored with learning are worth a baseline twin.
  const shadowCount = outcome.learnedJobIds.size ? options.learningShadow : 0;
  if (shadowCount > 0 && outcome.scores.length) {
    // Prefer postings that have no baseline twin yet. Taking the first N every
    // run would shadow the same ten forever, and the comparison needs twenty
    // pairs before it may report an interval.
    const alreadyShadowed = new Set(shadowedJobIds(db, LEARNING_VERSION));
    const learnedRequests = requests.filter((r) => outcome.learnedJobIds.has(r.job.id));
    const shadowRequests = [
      ...learnedRequests.filter((r) => !alreadyShadowed.has(r.job.id)),
      ...learnedRequests.filter((r) => alreadyShadowed.has(r.job.id)),
    ].slice(0, shadowCount);
    if (shadowRequests.length) {
      const shadowOptions = {
        // A shadow twin is a comparison sample, not a full pass.
        batchSize: 6,
        concurrency: 1,
      };
      const baseline = await scoreWithSamples(shadowRequests, shadowOptions);

      if (baseline.scores.length) {
        saveShadowScores(db, baseline.scores, baseline.model, LEARNING_VERSION);
        log(`shadow-scored ${baseline.scores.length} posting(s) without learning`);
      }
    }
  }

  if (usingLearning && outcome.scores.length && !outcome.learnedJobIds.size) {
    warn(
      "nothing learned applies to the tracks in this batch; every score was written as baseline",
    );
  }

  if (outcome.scores.length) {
    // Split the run: a batch whose prompt carried no learned evidence is a
    // baseline score and must not be counted in the comparison. Scores already
    // saved by onBatch are not rewritten (each save updates job_best triggers).
    const allLearned = outcome.scores.filter((s) => outcome.learnedJobIds.has(s.jobId));
    const unsaved = outcome.scores.filter((s) => !savedScoreKeys.has(scoreKey(s)));
    const learnedScores = unsaved.filter((s) => outcome.learnedJobIds.has(s.jobId));
    const baselineScores = unsaved.filter((s) => !outcome.learnedJobIds.has(s.jobId));
    if (baselineScores.length) {
      saveScores(db, baselineScores, outcome.model, pHash);
    }
    if (learnedScores.length) {
      saveScores(db, learnedScores, outcome.model, pHash, {
        variant: "learned",
        learningAt: nowIso(),
        version: LEARNING_VERSION,
      });
    }

    if (allLearned.length) {
      // The exact block that reached the model, so a past score can be
      // explained rather than guessed at.
      recordLearningRun(db, {
        labels: learning.applied + learning.skipped,
        version: LEARNING_VERSION,
        payload: renderLearning(
          learning,
          tracks.map((t) => t.key),
        ),
      });
    }
  }

  // Only after the scores are safely stored is the pass complete. A stopped
  // run's finished batches are already saved by onBatch above; their scores
  // make the next search skip them, while unfinished postings stay pending.
  if (!options.signal?.aborted) setMeta(db, "score.prompt_key", promptKey);
  const scoredIds = new Set(outcome.scores.map((s) => s.jobId));
  const failedIds = new Set(outcome.failed.map((f) => f.job.id));
  const unfinished = requests.some((r) => !scoredIds.has(r.job.id) && !failedIds.has(r.job.id));
  const complete =
    !options.signal?.aborted && outcome.failed.length === 0 && !unfinished;
  summary.pending = !complete;
  if (complete) clearScorePending(db, passToken);

  if (samples > 1 && "spread" in outcome) {
    log(
      `averaged ${samples} samples · mean distance from the reported score ` +
        `${(outcome as { spread: number }).spread} points`,
    );
  }
  summary.scored = new Set(outcome.scores.map((s) => s.jobId)).size;
  summary.failed = outcome.failed.length;
  if (outcome.failed[0]) summary.failure = outcome.failed[0].reason;
  summary.tokensIn = outcome.tokensIn;
  summary.tokensOut = outcome.tokensOut;
  summary.costUsd = outcome.costUsd;

  const costNote =
    outcome.allowanceUsd > 0
      ? `$${outcome.allowanceUsd.toFixed(4)} of plan allowance`
      : `~$${outcome.costUsd.toFixed(3)}`;

  log(
    `scored ${summary.scored} posting(s)${summary.failed ? `, ${summary.failed} failed` : ""} ` +
      `· ${outcome.tokensIn + outcome.tokensOut} tokens · ${costNote}`,
  );
  for (const f of outcome.failed.slice(0, 5)) warn(`  ${f.job.company} — ${f.job.title}: ${f.reason}`);

  return summary;
}

