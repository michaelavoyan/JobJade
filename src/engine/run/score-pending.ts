import type { Db } from "../../storage/db.ts";
import { getMeta, setMeta } from "../../storage/db.ts";

const KEY = "score.pending";

/** Current pending generation; 0 means nothing is waiting to be scored. */
export function scorePendingToken(db: Db): number {
  const raw = getMeta(db, KEY);
  if (raw === undefined || raw === "0") return 0;
  const value = Number(raw);
  // A corrupted non-numeric marker is treated as pending so the next pass
  // retries the backlog instead of silently dropping it.
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1;
}

export function isScorePending(db: Db): boolean {
  return scorePendingToken(db) > 0;
}

/**
 * Mark unscored work from a collection batch or scoring pass. Each call bumps
 * the generation so a concurrent scoring pass cannot clear a newer batch.
 */
export function markScorePending(db: Db): number {
  const next = scorePendingToken(db) + 1;
  setMeta(db, KEY, String(next));
  return next;
}

/** Clear only when no new work was marked since the given token. */
export function clearScorePending(db: Db, expectedToken: number): boolean {
  if (scorePendingToken(db) !== expectedToken) return false;
  if (expectedToken !== 0) setMeta(db, KEY, "0");
  return true;
}
