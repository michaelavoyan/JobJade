import {
  boardFetchHistory,
  collectBoardYieldCandidates,
  disabledBoardsWithPostings,
  incrementBoardMiss,
  listBoards,
  setBoardsEnabled,
  writeBoardYield,
  type BoardKey,
  type Db,
  type YieldRow,
} from "../storage/db.ts";

/** Canonical board-locator validation shared by ingestion, seeds and health checks. */
export interface WorkdayBoard {
  host: string;
  tenant: string;
  site: string;
}

export function normalizeHibobTenant(value: string): string | null {
  const tenant = value.trim().toLowerCase();
  if (tenant.length > 63) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(tenant)) return null;
  return tenant;
}

/**
 * A Workday board is a host/site pair. The host carries tenant and pod; the
 * site path is a single safe segment. Every consumer uses this parser.
 */
export function parseWorkdaySlug(slug: string): WorkdayBoard | null {
  const cut = slug.indexOf("/");
  if (cut < 1) return null;
  const host = slug.slice(0, cut).toLowerCase();
  const site = slug.slice(cut + 1).replace(/^\/+|\/+$/g, "");
  const match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.(wd\d+)\.myworkdayjobs\.com$/.exec(host);
  if (!match) return null;
  if (!site || !/^[A-Za-z0-9._-]+$/.test(site) || site === "." || site === "..") return null;
  return { host, tenant: match[1], site };
}

/** Consecutive zero-fetch runs before a feed is considered dead. */
export const BOARD_RETIRE_RUNS = 14;

/** A feed is dead only after the full window of consecutive zero-fetch runs. */
export function isDeadFeed(history: readonly number[], keep = BOARD_RETIRE_RUNS): boolean {
  return history.length >= keep && history.slice(0, keep).every((value) => value === 0);
}

/** Manually disable boards whose recorded feed history is a dead feed. */
export function pruneSilentBoards(db: Db): { disabled: string[]; kept: number } {
  const disable: BoardKey[] = [];
  const disabled: string[] = [];
  let kept = 0;
  for (const board of listBoards(db, false)) {
    if (!board.enabled) continue;
    const history = boardFetchHistory(db, board.ats, board.ident, BOARD_RETIRE_RUNS);
    if (isDeadFeed(history)) {
      disable.push({ ats: board.ats, ident: board.ident });
      disabled.push(board.name);
    } else {
      kept++;
    }
  }
  setBoardsEnabled(db, disable, false);
  return { disabled, kept };
}

/** Re-enable disabled boards, all or by a case-insensitive substring match. */
export function reviveBoards(db: Db, name?: string): number {
  const needle = name?.toLowerCase();
  const targets = listBoards(db, false)
    .filter((board) => !board.enabled && (needle === undefined || board.name.toLowerCase().includes(needle)))
    .map((board) => ({ ats: board.ats, ident: board.ident }));
  return setBoardsEnabled(db, targets, true);
}

/**
 * Re-enable legacy quiet-rule boards with stored postings, but never undo a
 * dead-feed retirement (14 consecutive zero-fetch runs).
 */
export function reviveProductiveBoards(db: Db): void {
  const revive = disabledBoardsWithPostings(db).filter(
    ({ ats, ident }) =>
      !isDeadFeed(boardFetchHistory(db, ats, ident, BOARD_RETIRE_RUNS)),
  );
  setBoardsEnabled(db, revive, true);
}

export interface RecordBoardYieldOptions {
  at: string;
  runStart: string;
  threshold: number;
  scored: boolean;
  keep?: number;
  /** Counts from this run's collected postings, keyed by source + company. */
  fetched?: Readonly<Record<string, number>>;
}

/** Record one run's board yields and retire dead feeds according to policy. */
export function recordBoardYield(
  db: Db,
  options: RecordBoardYieldOptions,
): { rows: YieldRow[]; retired: string[] } {
  const keep = options.keep ?? BOARD_RETIRE_RUNS;
  const candidates = collectBoardYieldCandidates(db, {
    runStart: options.runStart,
    threshold: options.threshold,
    keep,
    fetched: options.fetched,
  });
  const rows: YieldRow[] = [];
  const retire: BoardKey[] = [];
  const retired: string[] = [];
  for (const candidate of candidates) {
    rows.push({
      ats: candidate.ats,
      ident: candidate.ident,
      name: candidate.name,
      fetched: candidate.fetched,
      eligible: candidate.eligible,
      matched: candidate.matched,
    });
    if (options.scored && candidate.enabled && candidate.fetched === 0) {
      const history = [candidate.fetched, ...candidate.previousFetches].slice(0, keep);
      if (isDeadFeed(history, keep)) {
        retire.push({ ats: candidate.ats, ident: candidate.ident });
        retired.push(candidate.name);
      }
    }
  }
  writeBoardYield(db, options.at, rows, retire);
  return { rows, retired };
}

/** Increment a board's failure count and retire it once the threshold is reached. */
export function recordBoardMiss(
  db: Db,
  ats: string,
  ident: string,
  limit = BOARD_RETIRE_RUNS,
): boolean {
  const misses = incrementBoardMiss(db, ats, ident);
  if (misses >= limit) {
    setBoardsEnabled(db, [{ ats, ident }], false);
    return true;
  }
  return false;
}

export interface BoardPruneResult {
  disabled: string[];
  kept: number;
  retireRuns: number;
}

/** Disable boards whose recorded feed history is a dead feed. */
export function pruneBoards(db: Db): BoardPruneResult {
  return { ...pruneSilentBoards(db), retireRuns: BOARD_RETIRE_RUNS };
}

export interface BoardReviveResult {
  revived: number;
}

/** Revive one named board or every retired board. */
export function reviveRetiredBoards(db: Db, target: { all: true } | { name: string }): BoardReviveResult {
  return { revived: reviveBoards(db, "all" in target ? undefined : target.name) };
}
