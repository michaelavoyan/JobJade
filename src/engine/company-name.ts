/** Company-name normalization and safe identity checks used by discovery and providers. */
export const normCompanyName = (value: string): string =>
  value.toLowerCase().replace(/[^a-z0-9]/g, "");

const LEGAL =
  /\b(ltd|inc|corp|corporation|limited|llc|plc|group|technologies|technology|software|systems|solutions|international)\b/gi;

/** The company will have registered its board under one of these. */
export function slugCandidates(name: string, domain?: string): string[] {
  const stripped = name.replace(LEGAL, " ");
  const words = stripped.split(/\s+/).filter(Boolean);
  const site = domain ? domain.replace(/^www\./, "").split(".")[0] : "";
  const candidates = [
    normCompanyName(name),
    normCompanyName(stripped),
    normCompanyName(words.slice(0, 2).join(" ")),
    normCompanyName(words[0] ?? ""),
    normCompanyName(site),
  ];
  return [...new Set(candidates)].filter((slug) => slug.length >= 3 && slug.length <= 32);
}

/**
 * A board is only accepted when the name it reports contains the company we
 * asked for. Slugs collide, and adding the wrong employer is worse than adding
 * none.
 */
export function sameCompany(expected: string, actual: string): boolean {
  const a = normCompanyName(expected);
  const b = normCompanyName(actual);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const tokens = expected.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  return tokens.some((token) => b.includes(token));
}
