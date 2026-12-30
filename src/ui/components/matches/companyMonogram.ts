/**
 * Deterministic, offline company monogram for job cards.
 *
 * No external logo requests: initials and a muted tone derived only from the
 * company name. Legal suffixes (including dotted and Hebrew abbreviations) are
 * ignored so "Example Ltd" shows the company initials rather than a suffix.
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
  "בעמ",
]);

const TONE_COUNT = 6;
export type MonogramTone = 0 | 1 | 2 | 3 | 4 | 5;

export interface CompanyMonogram {
  initials: string;
  tone: MonogramTone;
}

export function monogramFor(company: string): CompanyMonogram {
  const normalized = company.normalize("NFKC");
  // Dots and quote marks split conventional abbreviations ("S.A.", "בע״מ");
  // removing them before tokenization makes suffix matching reliable.
  const cleaned = normalized.replace(/[.'"׳״]/g, "");
  let tokens: string[] = cleaned.match(/[\p{L}\p{N}]+/gu) ?? [];
  while (tokens.length > 1 && LEGAL_SUFFIXES.has(tokens[tokens.length - 1].toLowerCase())) {
    tokens = tokens.slice(0, -1);
  }
  const first = Array.from(tokens[0] ?? "");
  const second = Array.from(tokens[1] ?? "");
  const letters =
    tokens.length >= 2 ? (first[0] ?? "") + (second[0] ?? "") : first.slice(0, 2).join("");
  const initials = Array.from(letters.toUpperCase()).slice(0, 2).join("") || "?";
  let hash = 0;
  for (const char of normalized) {
    hash = (hash * 33 + (char.codePointAt(0) ?? 0)) >>> 0;
  }
  return { initials, tone: (hash % TONE_COUNT) as MonogramTone };
}
