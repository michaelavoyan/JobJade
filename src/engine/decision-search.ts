import { isStage, type Decision } from "../shared/api.ts";

/** A hidden decision with the job fields needed for free-text relatedness. */
export interface DecisionSearchSource {
  jobId: string;
  label: string;
  company: string;
  title: string;
  at: string;
  note?: string;
  locations: string[];
  description: string;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "for",
  "to",
  "in",
  "on",
  "at",
  "of",
  "with",
  "from",
  "by",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "i",
  "me",
  "my",
  "we",
  "you",
  "your",
  "job",
  "jobs",
  "role",
  "roles",
  "position",
  "positions",
  "work",
  "working",
  "looking",
  "find",
  "show",
  "all",
  "some",
  "any",
  "about",
]);

const SUFFIXES = [
  "ments",
  "ment",
  "ings",
  "ing",
  "ers",
  "er",
  "ors",
  "or",
  "ed",
  "es",
  "s",
] as const;

const CONCEPTS: Record<string, string> = {
  js: "javascript",
  ecmascript: "javascript",
  ts: "typescript",
  develop: "dev-role",
  engine: "dev-role",
  programm: "dev-role",
  cod: "dev-role",
  code: "dev-role",
  dev: "dev-role",
  reactjs: "react",
  vuejs: "vue",
  angularjs: "angular",
  nodejs: "node",
  nextjs: "next",
  sr: "senior",
  jr: "junior",
};

/** Related technologies a search for the key should surface too. */
const QUERY_RELATIONS: Record<string, readonly string[]> = {
  javascript: [
    "javascript",
    "typescript",
    "react",
    "vue",
    "angular",
    "node",
    "next",
    "jquery",
    "svelte",
    "ember",
    "backbone",
  ],
};

function normalize(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function stem(token: string): string {
  let value = token;
  let changed = true;
  while (changed && value.length > 3) {
    changed = false;
    for (const suffix of SUFFIXES) {
      if (value.length - suffix.length >= 3 && value.endsWith(suffix)) {
        value = value.slice(0, -suffix.length);
        changed = true;
        break;
      }
    }
  }
  return value;
}

function concept(token: string): string {
  const direct = CONCEPTS[token];
  if (direct) return direct;
  const base = stem(token);
  return CONCEPTS[base] ?? base;
}

/** Query tokens normalize hyphenated terms into one compound token. */
function queryTokens(query: string): string[] {
  const compact = normalize(query).replace(/[-_]+/g, "");
  const tokens = compact.match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/** Field tokens include the hyphenated compound and its separate parts. */
function fieldTokens(text: string): string[] {
  const normalized = normalize(text);
  const tokens: string[] = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  const compounds: string[] = normalized.match(/\p{L}+(?:[-_]\p{L}+)+/gu) ?? [];
  for (const compound of compounds) {
    tokens.push(compound.replace(/[-_]+/g, ""));
  }
  return tokens;
}

function conceptCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of fieldTokens(text)) {
    const key = concept(token);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

interface SearchField {
  weight: number;
  counts: Map<string, number>;
}

function toDecision(row: DecisionSearchSource): Decision | null {
  if (!isStage(row.label)) return null;
  return {
    jobId: row.jobId,
    label: row.label,
    company: row.company,
    title: row.title,
    at: row.at,
  };
}

/**
 * Rank hidden jobs related to a free-text query. Every meaningful query token
 * must match at least one field (title, company, note, location, description,
 * or stage), using light stemming and role/technology synonyms. Matching jobs
 * are ordered by field relevance, then newest decision first.
 */
export function searchDecisions(
  rows: readonly DecisionSearchSource[],
  rawQuery: string,
): Decision[] {
  const query = rawQuery.trim().slice(0, 120);
  if (!query) return rows.map(toDecision).filter((entry): entry is Decision => entry !== null);

  const terms = [...new Set(queryTokens(query).map(concept))];
  if (!terms.length) return [];

  const matches: { row: DecisionSearchSource; decision: Decision; score: number }[] = [];
  for (const row of rows) {
    const decision = toDecision(row);
    if (!decision) continue;
    const fields: SearchField[] = [
      { weight: 6, counts: conceptCounts(row.title) },
      { weight: 4, counts: conceptCounts(row.note ?? "") },
      { weight: 3, counts: conceptCounts(row.company) },
      { weight: 2, counts: conceptCounts(row.locations.join(" ")) },
      { weight: 1, counts: conceptCounts(row.description) },
      { weight: 1, counts: conceptCounts(row.label) },
    ];
    let total = 0;
    let allMatched = true;
    for (const term of terms) {
      const accepted = new Set([term, ...(QUERY_RELATIONS[term] ?? [])]);
      let termMatched = false;
      let termScore = 0;
      for (const field of fields) {
        let hits = 0;
        for (const [key, count] of field.counts) {
          if (accepted.has(key)) hits += count;
        }
        if (!hits) continue;
        termMatched = true;
        termScore += field.weight + Math.min(4, Math.floor(Math.log2(hits + 1)));
      }
      if (!termMatched) {
        allMatched = false;
        break;
      }
      total += termScore;
    }
    if (allMatched) matches.push({ row, decision, score: total });
  }

  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.row.at < b.row.at ? 1 : a.row.at > b.row.at ? -1 : 0) ||
        a.row.company.localeCompare(b.row.company) ||
        a.row.title.localeCompare(b.row.title),
    )
    .map((entry) => entry.decision);
}
