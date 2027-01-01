/** Scores below 20% are never displayed; Matches starts at this floor. */
export const MIN_DISPLAY_SCORE = 20;

/** Normalize a requested minimum score to a finite integer in [20, 100]. */
export function normalizeMinDisplayScore(value: unknown): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return MIN_DISPLAY_SCORE;
  return Math.min(100, Math.max(MIN_DISPLAY_SCORE, Math.round(parsed)));
}

/** Apply only the display floor to an already configured threshold. */
export function applyDisplayScoreFloor(value: number): number {
  return Number.isFinite(value) ? Math.max(MIN_DISPLAY_SCORE, value) : MIN_DISPLAY_SCORE;
}
