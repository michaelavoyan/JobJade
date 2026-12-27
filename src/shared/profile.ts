/** Shared profile validation limits used by the page and the API. */
export const MAX_INTERESTS = 8;
export const MAX_INTEREST_LENGTH = 60;

function cleanInterest(value: string): string {
  return value.trim().slice(0, MAX_INTEREST_LENGTH);
}

/** Trim, drop blanks, cap length/count and de-duplicate case-insensitively. */
export function normalizeInterests(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const interests: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const cleaned = cleanInterest(value);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    interests.push(cleaned);
    if (interests.length >= MAX_INTERESTS) break;
  }
  return interests;
}

/** Append incoming interests to the existing chips under the same rules. */
export function mergeInterests(current: readonly string[], incoming: readonly string[]): string[] {
  return normalizeInterests([...current, ...incoming]);
}
