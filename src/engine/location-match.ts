/** Whole-word matching shared by location enrichment and region filters. */
export const WORD_CHAR = /[\p{L}\p{N}]/u;

export function isWordChar(char: string | undefined): boolean {
  return char !== undefined && WORD_CHAR.test(char);
}

export interface WordSpan {
  start: number;
  end: number;
}

/** Every whole-word occurrence of a normalised term inside normalised text. */
export function wholeWordSpans(text: string, term: string): WordSpan[] {
  if (!term) return [];
  const spans: WordSpan[] = [];
  let from = 0;
  while (from <= text.length - term.length) {
    const index = text.indexOf(term, from);
    if (index === -1) break;
    if (!isWordChar(text[index - 1]) && !isWordChar(text[index + term.length])) {
      spans.push({ start: index, end: index + term.length });
    }
    from = index + 1;
  }
  return spans;
}

export function wholeWordIncludes(text: string, term: string): boolean {
  return wholeWordSpans(text, term).length > 0;
}

/**
 * Match configured aliases longest-first and ignore shorter aliases overlapping
 * an already matched longer alias ("Tirat Carmel" does not also yield "Tira").
 */
export function matchAliases(
  text: string,
  aliases: Record<string, string>,
): Array<[string, string]> {
  const normalised = text.toLowerCase().replace(/\s+/g, " ").trim();
  const entries = Object.entries(aliases)
    .map(([alias, canonical]) => [alias.toLowerCase().replace(/\s+/g, " ").trim(), canonical] as const)
    .filter(([alias]) => alias.length > 0)
    .sort((a, b) => b[0].length - a[0].length);
  const occupied: WordSpan[] = [];
  const matches: Array<[string, string]> = [];
  for (const [alias, canonical] of entries) {
    const free = wholeWordSpans(normalised, alias).filter(
      (span) => !occupied.some((used) => span.start < used.end && span.end > used.start),
    );
    if (!free.length) continue;
    occupied.push(...free);
    matches.push([alias, canonical]);
  }
  return matches;
}

/** Shared locale terms; extend deliberately when adding another market. */
export const REMOTE_LOCALE_TERMS = [
  "remote",
  "fully remote",
  "work from home",
  "wfh",
  "distributed",
  "מרחוק",
  "עבודה מהבית",
  "היברידי",
  "hybrid",
];
export const HYBRID_LOCALE_TERMS = ["היברידי", "hybrid"];

/** Generic work-mode words that name no geographic place. */
export const GENERIC_WORK_MODE_TERMS = [
  ...REMOTE_LOCALE_TERMS,
  ...HYBRID_LOCALE_TERMS,
  "work remotely",
  "work remote",
  "remote work",
  "home office",
  "telecommute",
  "telecommuting",
  "virtual",
  "from home",
  "home",
  "only",
  "nationwide",
  "anywhere",
  "worldwide",
  "global",
  "100%",
  "in",
  "within",
  "across",
  "based",
  "from",
  "at",
];

/** True when text still names a place/country after removing generic work-mode words. */
export function hasGeographicEvidence(text: string): boolean {
  let remaining = text.toLowerCase();
  const terms = [...new Set(GENERIC_WORK_MODE_TERMS)].sort((a, b) => b.length - a.length);
  for (const term of terms) {
    if (/^[a-z0-9% ]+$/.test(term)) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      remaining = remaining.replace(
        new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, "g"),
        "$1 ",
      );
    } else {
      remaining = remaining.split(term).join(" ");
    }
  }
  return /[\p{L}\p{N}]/u.test(remaining);
}

export function includesLocaleTerm(text: string, terms: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return terms.some((term) => {
    // ASCII terms use whole-word boundaries; non-Latin terms intentionally use
    // substring matching so attached Hebrew prefixes/inflections still match.
    if (/^[a-z ]+$/.test(term)) return wholeWordIncludes(lower, term);
    return lower.includes(term);
  });
}
