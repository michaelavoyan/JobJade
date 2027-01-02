import { isStage, type Decision } from "../shared/api.ts";
import { normalizeDecisionQuery } from "../shared/search.ts";
import type { DecisionSearchSource } from "./types.ts";

export type { DecisionSearchSource };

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

const CONCEPTS = new Map<string, string>([
  ["js", "javascript"],
  ["ecmascript", "javascript"],
  ["ts", "typescript"],
  ["develop", "dev-role"],
  ["engine", "dev-role"],
  ["programm", "dev-role"],
  ["cod", "dev-role"],
  ["code", "dev-role"],
  ["dev", "dev-role"],
  ["reactjs", "react"],
  ["vuejs", "vue"],
  ["angularjs", "angular"],
  ["nodejs", "node"],
  ["nextjs", "next"],
  ["sr", "senior"],
  ["jr", "junior"],
]);

/** Related technologies a search for the key should surface too. */
const QUERY_RELATIONS = new Map<string, readonly string[]>([
  [
    "javascript",
    [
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
  ],
]);

/** Bound work on untrusted posting text. */
const MAX_FIELD_CHARS = 20_000;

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
  const direct = CONCEPTS.get(token);
  if (direct) return direct;
  const base = stem(token);
  return CONCEPTS.get(base) ?? base;
}

/** Query tokens normalize hyphenated terms into one compound token. */
function queryTokens(query: string): string[] {
  const compact = normalize(query).replace(/[-_]+/g, "");
  const tokens = compact.match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/** Field tokens include the hyphenated compound and its separate parts. */
function fieldTokens(text: string): string[] {
  const normalized = normalize(text.slice(0, MAX_FIELD_CHARS));
  const tokens: string[] = [];
  for (const chunk of normalized.match(/[\p{L}\p{N}_-]+/gu) ?? []) {
    const parts = chunk.split(/[-_]+/).filter(Boolean);
    tokens.push(...parts);
    const joined = parts.join("");
    if (parts.length > 1 && joined) tokens.push(joined);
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
  const query = normalizeDecisionQuery(rawQuery);
  if (!query) return rows.map(toDecision).filter((entry): entry is Decision => entry !== null);

  const terms = [...new Set(queryTokens(query).map(concept))];
  if (!terms.length) return [];
  const queryTerms = terms.map((term) => ({
    accepted: new Set([term, ...(QUERY_RELATIONS.get(term) ?? [])]),
  }));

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
    for (const { accepted } of queryTerms) {
      let termMatched = false;
      let termScore = 0;
      for (const field of fields) {
        let hits = 0;
        for (const key of accepted) hits += field.counts.get(key) ?? 0;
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
