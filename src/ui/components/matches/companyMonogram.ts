/**
 * Deterministic, offline company monogram for job cards.
 *
 * No external logo requests: initials and a muted tone derived only from the
 * company name. Legal suffixes are ignored so "Example Ltd" shows the company
 * initials rather than a suffix initial.
 */
const LEGAL_SUFFIXES = new Set([
  "ltd",
  "limited",
  "inc",
  "incorporated",
  "llc",
  "corp",
  "corporation",
  "co",
  "company",
  "gmbh",
  "plc",
  "sa",
  "bv",
  "ag",
  "srl",
  "pte",
]);

export interface CompanyMonogram {
  initials: string;
  tone: number;
}

export function monogramFor(company: string): CompanyMonogram {
  const normalized = company.normalize("NFKC");
  const tokens = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  const meaningful = tokens.filter((token) => !LEGAL_SUFFIXES.has(token.toLowerCase()));
  const words = meaningful.length ? meaningful : tokens;
  const first = Array.from(words[0] ?? "");
  const second = Array.from(words[1] ?? "");
  const letters =
    words.length >= 2 ? (first[0] ?? "") + (second[0] ?? "") : first.slice(0, 2).join("");
  const initials = Array.from(letters.toUpperCase()).slice(0, 2).join("") || "?";
  let hash = 0;
  for (const char of normalized) {
    hash = (hash * 33 + (char.codePointAt(0) ?? 0)) >>> 0;
  }
  return { initials, tone: hash % 6 };
}
