import { boardsForSegments } from "../shared/segments.ts";
import {
  getFeedSync,
  listCollectionBoards,
  type CollectionBoard,
  type Db,
} from "../storage/db.ts";
import type { Market } from "./config.ts";
import { enabledSourceNames } from "./ingest/index.ts";
import { loadPlan } from "./plan.ts";
import { DEFAULT_COLLECTION_RETRY_MS, DEFAULT_COLLECTION_STALE_MS } from "./types.ts";

export interface CollectionPolicy {
  segments: readonly string[];
  sources: readonly string[];
  staleAfterMs: number;
  retryAfterMs: number;
}

export interface CollectionSyncOptions {
  now?: number;
  staleAfterMs?: number;
  retryAfterMs?: number;
}

export interface CollectionBoardOptions extends CollectionSyncOptions {
  segments?: readonly string[];
  /** Limit to boards whose ATS source is enabled in the market. */
  sources?: readonly string[];
  limit?: number;
}

export type CollectionPolicyInputs = Omit<CollectionBoardOptions, "now" | "limit">;

/** One construction of the collection policy for runs and state freshness. */
export function collectionPolicyFor(
  market: Market,
  inputs: CollectionPolicyInputs = {},
): CollectionPolicy {
  return {
    segments: inputs.segments ?? loadPlan()?.segments ?? [],
    sources: inputs.sources ?? enabledSourceNames(market, "boards"),
    staleAfterMs: Math.max(0, inputs.staleAfterMs ?? DEFAULT_COLLECTION_STALE_MS),
    retryAfterMs: Math.max(0, inputs.retryAfterMs ?? DEFAULT_COLLECTION_RETRY_MS),
  };
}

function parseStamp(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function syncIsDue(
  state: { status?: "ok" | "error"; lastAttemptAt?: string; lastSuccessAt?: string },
  now: number,
  staleAfterMs: number,
  retryAfterMs: number,
): boolean {
  const lastAttempt = parseStamp(state.lastAttemptAt);
  const sinceAttempt = now - lastAttempt;
  if (
    state.status === "error" &&
    lastAttempt &&
    sinceAttempt >= 0 &&
    sinceAttempt < retryAfterMs
  ) {
    return false;
  }
  return successIsStale(state.lastSuccessAt, now, staleAfterMs);
}

function successIsStale(
  lastSuccessAt: string | undefined,
  now: number,
  staleAfterMs: number,
): boolean {
  if (!lastSuccessAt) return true;
  const sinceSuccess = now - parseStamp(lastSuccessAt);
  return sinceSuccess < 0 || sinceSuccess >= staleAfterMs;
}

function isBoardDue(
  board: CollectionBoard,
  now: number,
  staleAfterMs: number,
  retryAfterMs: number,
): boolean {
  return syncIsDue(
    {
      status: board.syncStatus,
      lastAttemptAt: board.lastAttemptAt,
      lastSuccessAt: board.lastSuccessAt,
    },
    now,
    staleAfterMs,
    retryAfterMs,
  );
}

/** Enabled feed sources whose checkpoint is due under the shared sync policy. */
export function dueFeedSources(
  db: Db,
  sources: readonly string[],
  options: CollectionSyncOptions = {},
): string[] {
  const now = options.now ?? Date.now();
  const staleAfterMs = Math.max(0, options.staleAfterMs ?? DEFAULT_COLLECTION_STALE_MS);
  const retryAfterMs = Math.max(0, options.retryAfterMs ?? DEFAULT_COLLECTION_RETRY_MS);
  return sources.filter((source) => {
    const sync = getFeedSync(db, source);
    return syncIsDue(
      {
        status: sync?.status,
        lastAttemptAt: sync?.lastAttemptAt,
        lastSuccessAt: sync?.lastSuccessAt,
      },
      now,
      staleAfterMs,
      retryAfterMs,
    );
  });
}

function eligibleBoards(
  db: Db,
  segments: readonly string[],
  sources?: readonly string[],
): CollectionBoard[] {
  const allowed = sources ? new Set(sources) : null;
  const candidates = listCollectionBoards(db).filter(
    (board) => !allowed || allowed.has(board.ats),
  );
  return boardsForSegments(candidates, segments);
}

/**
 * Enabled boards due for collection, highest-signal first. Never-collected
 * boards come before stale ones, and recently failed boards wait out the retry
 * cooldown instead of blocking the queue.
 */
export function listBoardsForCollection(
  db: Db,
  options: CollectionBoardOptions = {},
): CollectionBoard[] {
  const now = options.now ?? Date.now();
  const staleAfterMs = Math.max(0, options.staleAfterMs ?? DEFAULT_COLLECTION_STALE_MS);
  const retryAfterMs = Math.max(0, options.retryAfterMs ?? DEFAULT_COLLECTION_RETRY_MS);
  const due = eligibleBoards(db, options.segments ?? [], options.sources).filter((board) =>
    isBoardDue(board, now, staleAfterMs, retryAfterMs),
  );
  due.sort((a, b) => {
    const aNever = !a.lastSuccessAt;
    const bNever = !b.lastSuccessAt;
    if (aNever !== bNever) return aNever ? -1 : 1;
    const aError = a.syncStatus === "error";
    const bError = b.syncStatus === "error";
    if (aError !== bError) return aError ? 1 : -1;
    const roles = (b.openRoles ?? -1) - (a.openRoles ?? -1);
    if (roles !== 0) return roles;
    const matched = b.lastMatched - a.lastMatched;
    if (matched !== 0) return matched;
    const success = parseStamp(a.lastSuccessAt) - parseStamp(b.lastSuccessAt);
    if (success !== 0) return success;
    const attempt = parseStamp(a.lastAttemptAt) - parseStamp(b.lastAttemptAt);
    if (attempt !== 0) return attempt;
    const name = a.name.localeCompare(b.name);
    if (name !== 0) return name;
    const ats = a.ats.localeCompare(b.ats);
    return ats !== 0 ? ats : a.ident.localeCompare(b.ident);
  });
  return options.limit === undefined ? due : due.slice(0, Math.max(0, options.limit));
}

export interface CollectionFreshness {
  total: number;
  fresh: number;
  stale: number;
  neverCollected: number;
  failed: number;
  due: number;
  lastSuccessAt: string | null;
}

export function collectionFreshness(
  db: Db,
  options: CollectionBoardOptions = {},
): CollectionFreshness {
  const now = options.now ?? Date.now();
  const staleAfterMs = Math.max(0, options.staleAfterMs ?? DEFAULT_COLLECTION_STALE_MS);
  const retryAfterMs = Math.max(0, options.retryAfterMs ?? DEFAULT_COLLECTION_RETRY_MS);
  const boards = eligibleBoards(db, options.segments ?? [], options.sources);
  let fresh = 0;
  let stale = 0;
  let neverCollected = 0;
  let failed = 0;
  let due = 0;
  let lastSuccessAt: string | null = null;
  for (const board of boards) {
    if (board.syncStatus === "error") failed++;
    if (board.lastSuccessAt) {
      if (successIsStale(board.lastSuccessAt, now, staleAfterMs)) stale++;
      else fresh++;
      const stamp = parseStamp(board.lastSuccessAt);
      if (stamp <= now && (!lastSuccessAt || stamp > parseStamp(lastSuccessAt))) {
        lastSuccessAt = board.lastSuccessAt;
      }
    } else {
      neverCollected++;
    }
    if (isBoardDue(board, now, staleAfterMs, retryAfterMs)) due++;
  }
  return {
    total: boards.length,
    fresh,
    stale,
    neverCollected,
    failed,
    due,
    lastSuccessAt,
  };
}
