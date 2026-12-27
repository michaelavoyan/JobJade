/** Shared profile validation limits used by the page and the API. */
export const MAX_INTERESTS = 8;
export const MAX_INTEREST_LENGTH = 60;

function cleanInterest(value: unknown): string {
  return String(value).trim().slice(0, MAX_INTEREST_LENGTH);
}

/** Trim, drop blanks, cap length/count and de-duplicate case-insensitively. */
export function normalizeInterests(values: unknown): string[] {
  const raw = Array.isArray(values)
    ? values
    : typeof values === "string"
      ? values.split(",")
      : [];
  const interests: string[] = [];
  for (const value of raw) {
    const cleaned = cleanInterest(value);
    if (!cleaned) continue;
    if (interests.some((item) => item.toLowerCase() === cleaned.toLowerCase())) continue;
    interests.push(cleaned);
    if (interests.length >= MAX_INTERESTS) break;
  }
  return interests;
}

/** Append incoming interests to the existing chips under the same rules. */
export function mergeInterests(current: readonly string[], incoming: readonly string[]): string[] {
  return normalizeInterests([...current, ...incoming]);
}
