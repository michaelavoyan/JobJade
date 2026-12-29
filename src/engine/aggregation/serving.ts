import type { IndexBoard } from "../../index/schema.ts";
import { MAX_BOARDS } from "../../index/schema.ts";

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pick the bounded serving set from the durable catalog. Boards with more open
 * roles come first; ties are broken by platform and ident in locale-independent
 * code-unit order so every environment selects the same snapshot.
 */
export function selectServingBoards(
  boards: readonly IndexBoard[],
  limit = MAX_BOARDS,
): IndexBoard[] {
  if (boards.length <= limit) return [...boards];
  return [...boards]
    .sort(
      (a, b) =>
        (b.roles ?? 0) - (a.roles ?? 0) ||
        compareCodeUnits(a.ats, b.ats) ||
        compareCodeUnits(a.ident, b.ident),
    )
    .slice(0, Math.max(0, limit));
}
