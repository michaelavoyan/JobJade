/** Shared signed-index sync used by the web worker API and remote adapters. */
import { MAX_INDEX_AGE_MS, type IndexBoard } from "../index/schema.ts";
import { verifyIndex } from "../index/verify.ts";
import {
  mergeIndexBoards,
  getMeta,
  listBoards,
  setMeta,
  type BoardInput,
  type Db,
} from "../storage/db.ts";
import { INDEX_FETCH_TIMEOUT_MS } from "../shared/index-sync.ts";
import type { SyncResponse } from "../shared/api.ts";

export interface PublishedIndex {
  payload: string;
  signature: string;
}

export interface PublishedIndexBody {
  payload?: unknown;
  signature?: unknown;
}

export interface FetchPublishedIndexOptions {
  /** Base origin; empty means the current origin (relative URL). */
  origin?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/** Fetch the published signed index for one market; null when unavailable. */
export async function fetchPublishedIndex(
  market: string,
  options: FetchPublishedIndexOptions = {},
): Promise<PublishedIndex | null> {
  const origin = (options.origin ?? "").replace(/\/+$/, "");
  const fetchFn = options.fetchFn ?? fetch;
  const configuredTimeout = options.timeoutMs ?? INDEX_FETCH_TIMEOUT_MS;
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? Math.floor(configuredTimeout)
      : INDEX_FETCH_TIMEOUT_MS;
  try {
    const response = await fetchFn(
      `${origin}/api/companies?market=${encodeURIComponent(market)}`,
      {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as PublishedIndexBody;
    if (
      typeof body.payload !== "string" ||
      typeof body.signature !== "string" ||
      !body.payload ||
      !body.signature
    ) {
      return null;
    }
    return { payload: body.payload, signature: body.signature };
  } catch {
    return null;
  }
}

export interface SyncSignedIndexOptions {
  market: string;
  publicKey: string;
  fetchIndex: () => Promise<PublishedIndexBody | null>;
  maxAgeMs?: number;
  now?: number;
}

/** The index and local boards name the role count differently; map once here. */
function indexBoardInput(board: IndexBoard): BoardInput {
  return {
    ats: board.ats,
    ident: board.ident,
    ...(board.token ? { token: board.token } : {}),
    name: board.name,
    ...(board.roles !== undefined ? { openRoles: board.roles } : {}),
    ...(board.segments ? { segments: board.segments } : {}),
  };
}

/**
 * Verify and merge a published signed index. Re-importing the same builtAt is
 * a no-op; a newer index adds missing boards while preserving local retirement.
 */
export async function syncSignedIndex(
  db: Db,
  options: SyncSignedIndexOptions,
): Promise<SyncResponse> {
  const publicKey = options.publicKey.trim();
  if (!publicKey) {
    return { boards: listBoards(db).length, reason: "no index public key in this build" };
  }
  const body = (await options.fetchIndex()) ?? {};
  if (typeof body.payload !== "string" || typeof body.signature !== "string") {
    return { boards: listBoards(db).length, reason: "no index" };
  }
  const index = await verifyIndex(body.payload, body.signature, publicKey, {
    market: options.market,
    maxAgeMs: options.maxAgeMs ?? MAX_INDEX_AGE_MS,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const market = options.market.toUpperCase();
  const atKey = `index.${market}.at`;
  const previous = getMeta(db, atKey);
  const previousTime = previous ? Date.parse(previous) : Number.NaN;
  const incomingTime = Date.parse(index.builtAt);
  if (
    Number.isFinite(previousTime) &&
    Number.isFinite(incomingTime) &&
    incomingTime <= previousTime
  ) {
    return {
      boards: listBoards(db).length,
      builtAt: index.builtAt,
      updated: false,
      added: 0,
    };
  }
  const merged = mergeIndexBoards(db, index.boards.map(indexBoardInput));
  setMeta(db, atKey, index.builtAt);
  return {
    boards: listBoards(db).length,
    builtAt: index.builtAt,
    updated: true,
    added: merged.added,
  };
}
