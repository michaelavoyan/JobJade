import type { Db } from "../../storage/db.ts";
import {
  listBoards,
  listBoardsForSegments,
  finishRun,
  markEvaluated,
  recordLearningRun,
  recordRejects,
  attemptedNames,
  recordAttempts,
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
import { discoverFromList } from "../discover-list.ts";
import { BoundedQueue, withRetry } from "../run/queue.ts";
import {
  defaultOptions,
  type RunEvents,
  type RunMode,
  type RunOptions,
} from "../run/types.ts";
import {
  ISRAEL_HIGH_TECH_DIRECTORY,
  US_COMPANY_LIST,
  type ListedCompany,
} from "../company-list.ts";
import { configureScheduler, scheduler } from "../concurrency.ts";
import { buildLearning, hasLearning, LEARNING_VERSION, renderLearning } from "../learn.ts";
import { renderDigest, writeDigest } from "../deliver/digest.ts";
import { pushTelegram } from "../deliver/telegram.ts";
import { configDir, log, nowIso, setRunSignal, warn } from "../util.ts";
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
import { normCompanyName as normName } from "../company-name.ts";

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

/** Explicit company-list providers selectable by market config. */
const COMPANY_LIST_PROVIDERS: Record<
  string,
  {
    label: string;
    load: (
      d: PipelineDeps,
      categories: readonly string[],
    ) => Promise<ListedCompany[]>;
  }
> = {
  israel_high_tech: {
    label: ISRAEL_HIGH_TECH_DIRECTORY,
    load: (d) => d.companyList(),
  },
  us_wikipedia: {
    label: US_COMPANY_LIST,
    load: (d, categories) => d.usCompanyList(undefined, categories),
  },
};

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
  const sources = enabledSources(market).length;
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
  );
  const changedIds: string[] = [];
  const { inserted, updated, rescored } = upsertJobs(db, jobs, (id) => {
    changedIds.push(id);
  });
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
// A public employer list selected by market config, in addition to whatever
// discovery already found. Names already in the directory or attempted within
// the TTL are skipped; the rest are probed against every ATS addressable by a
// slug.
  const market = d.loadMarket();
  if (!options.companyList) return [];
  const provider = market.company_list
    ? COMPANY_LIST_PROVIDERS[market.company_list]
    : undefined;
  if (!provider) {
    if (market.company_list) {
      warn(`company list provider "${market.company_list}" is not registered; skipped`);
    }
    return [];
  }
  try {
    const sweepStarted = Date.now();
    const elapsed = () => `${((Date.now() - sweepStarted) / 1000).toFixed(1)}s`;
    log("company list: reading the public directory…");
    const listed = await provider.load(d, market.company_list_categories ?? []);
    const boards = listBoards(db, false);
    const days = Math.max(0, options.companyListTtlDays);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const skipped = new Set([
      ...boards.map((b) => normName(b.name)),
      ...[...attemptedNames(db, since)].map(normName),
    ]);
    const names = listed
      .map((company) => company.name)
      .filter((name) => name && !skipped.has(normName(name)));
    log(
      `company list: ${names.length} name(s) to check · ${skipped.size} known · ${listed.length} listed · ${elapsed()}`,
    );
    const domains = new Map(
      listed
        .filter((company) => company.domain)
        .map((company) => [normName(company.name), company.domain!] as const),
    );
    if (names.length) {
      log(`company list: ${names.length} name(s) from ${provider.label}`);
      // Boards are saved in small batches as they are found, so a visitor who
      // stops the sweep early still has a directory to search.
      let foundSoFar = 0;
      const pending: { ats: string; ident: string; name: string; token?: string }[] = [];
      const flush = () => {
        if (!pending.length) return;
        const batch = pending.splice(0);
        upsertBoards(db, batch);
        d.onBoards?.(batch);
        d.events?.companies?.({ names: batch.map((board) => board.name) });
      };
      // Attempts are stored as names are checked, so a stopped sweep resumes
      // where it stopped instead of probing the failures again.
      const checked: string[] = [];
      const recordChecked = (name: string) => {
        checked.push(name);
        if (checked.length >= 25) recordAttempts(db, checked.splice(0), "company-list");
      };
      let found: Awaited<ReturnType<PipelineDeps["discoverFromList"]>>;
      try {
        found = await d.discoverFromList({
          names,
          domains,
          limit: names.length,
          onHit: (hit) => {
            foundSoFar++;
            pending.push({ ats: hit.source, ident: hit.ident, name: hit.name });
            if (pending.length >= 10) flush();
          },
          onChecked: recordChecked,
          onProgress: (done: number, total: number) => {
            d.events?.progress?.({ stage: "directory", done, total, found: foundSoFar });
            if (done === 1 || done % 25 === 0 || done === total) {
              log(
                `company list: ${done}/${total} checked · ${foundSoFar} ` +
                  `compan${foundSoFar === 1 ? "y" : "ies"} found · ${elapsed()}`,
              );
            }
          },
        });
      } finally {
        // A stopped sweep keeps the companies it already found, including the
        // batch that was not yet full.
        flush();
      }
      if (checked.length) recordAttempts(db, checked.splice(0), "company-list");
      const ids = new Set(boards.map((b) => `${b.ats}:${b.ident}`));
      const fresh = found.hits.filter((h) => !ids.has(`${h.source}:${h.ident}`));
      if (fresh.length) {
        upsertBoards(
          db,
          fresh.map((h) => ({ ats: h.source, ident: h.ident, name: h.name })),
        );
      }
      log(
        `company list: ${found.probed} checked · ${fresh.length} new board(s) · ${elapsed()}`,
      );
      if (found.errors.length) {
        warn(`company list: ${found.errors.length} name(s) failed to probe`);
      }
    }
    return [];
  } catch (error) {
    if (isRunAbort(options.signal, error)) throw error;
    const message = (error as Error).message;
    warn(`company list skipped: ${message}`);
    return [message];
  }
}

