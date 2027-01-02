import {
  DECISION_MATCH_CONTEXT_FIELDS,
  DECISION_MATCH_MAX_SNIPPET_CHARS,
  isStage,
  type Decision,
  type DecisionMatch,
  type DecisionMatchField,
  type DecisionMatchSegment,
  type DecisionSearchHit,
} from "../shared/api.ts";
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
/** Longest rendered note/location/description context snippet. */
const MAX_CONTEXT_CHARS = DECISION_MATCH_MAX_SNIPPET_CHARS;
/** How far a snippet edge may move to finish a word. */
const SNIPPET_EDGE_TRIM = 12;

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
  const tokens = compact.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  return tokens.filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

interface FieldToken {
  start: number;
  end: number;
  key: string;
}

interface TokenizedValue {
  text: string;
  tokens: FieldToken[];
}

interface SearchField {
  field: DecisionMatchField;
  weight: number;
  values: TokenizedValue[];
  counts: Map<string, number>;
}

interface QueryTerm {
  accepted: Set<string>;
}

/**
 * Tokenize field text while keeping offsets in the original string, so
 * highlights preserve the posting's own casing and Unicode characters.
 */
function tokenizeValue(raw: string): TokenizedValue {
  let source = raw.slice(0, MAX_FIELD_CHARS);
  if (source.length < raw.length) {
    const last = source.charCodeAt(source.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) source = source.slice(0, -1);
  }
  const tokens: FieldToken[] = [];
  for (const chunk of source.matchAll(/[\p{L}\p{N}\p{M}_-]+/gu)) {
    const chunkStart = chunk.index ?? 0;
    const chunkText = chunk[0];
    const parts: { start: number; end: number; text: string }[] = [];
    for (const part of chunkText.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
      const start = chunkStart + (part.index ?? 0);
      const text = part[0];
      const end = start + text.length;
      parts.push({ start, end, text });
      tokens.push({ start, end, key: concept(normalize(text)) });
    }
    if (parts.length > 1) {
      tokens.push({
        start: chunkStart,
        end: chunkStart + chunkText.length,
        key: concept(normalize(parts.map((part) => part.text).join(""))),
      });
    }
  }
  return { text: raw, tokens };
}

function makeField(
  field: DecisionMatchField,
  weight: number,
  values: TokenizedValue[],
): SearchField {
  const counts = new Map<string, number>();
  for (const value of values) {
    for (const token of value.tokens) counts.set(token.key, (counts.get(token.key) ?? 0) + 1);
  }
  return { field, weight, values, counts };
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

function tokenTerms(token: FieldToken, queryTerms: readonly QueryTerm[]): number[] {
  const result: number[] = [];
  for (let index = 0; index < queryTerms.length; index++) {
    if (queryTerms[index].accepted.has(token.key)) result.push(index);
  }
  return result;
}

function fieldTerms(field: SearchField, queryTerms: readonly QueryTerm[]): Set<number> {
  const result = new Set<number>();
  for (const value of field.values) {
    for (const token of value.tokens) {
      for (const index of tokenTerms(token, queryTerms)) result.add(index);
    }
  }
  return result;
}

interface Range {
  start: number;
  end: number;
}

function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function pushSegment(
  segments: DecisionMatchSegment[],
  text: string,
  matched: boolean,
): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last && last.matched === matched) last.text += text;
  else segments.push({ text, matched });
}

function matchedRanges(
  tokens: readonly FieldToken[],
  queryTerms: readonly QueryTerm[],
  start: number,
  end: number,
): Range[] {
  const ranges: Range[] = [];
  for (const token of tokens) {
    if (token.end <= start || token.start >= end) continue;
    if (!tokenTerms(token, queryTerms).length) continue;
    ranges.push({
      start: Math.max(token.start, start) - start,
      end: Math.min(token.end, end) - start,
    });
  }
  return mergeRanges(ranges);
}

/** Full title/company text split into highlighted and plain runs. */
function highlightFull(value: TokenizedValue, queryTerms: readonly QueryTerm[]): DecisionMatchSegment[] {
  const segments: DecisionMatchSegment[] = [];
  const ranges = matchedRanges(value.tokens, queryTerms, 0, value.text.length);
  let cursor = 0;
  for (const range of ranges) {
    pushSegment(segments, value.text.slice(cursor, range.start), false);
    pushSegment(segments, value.text.slice(range.start, range.end), true);
    cursor = range.end;
  }
  pushSegment(segments, value.text.slice(cursor), false);
  return segments;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Pick the token that best explains the newly covered query terms. */
function targetToken(
  value: TokenizedValue,
  queryTerms: readonly QueryTerm[],
  targetTerms: ReadonlySet<number>,
): FieldToken | null {
  let best: FieldToken | null = null;
  let bestScore = 0;
  for (const token of value.tokens) {
    const terms = tokenTerms(token, queryTerms);
    const score = terms.filter((index) => targetTerms.has(index)).length;
    if (!score) continue;
    if (score > bestScore || (best && score === bestScore && token.start < best.start)) {
      best = token;
      bestScore = score;
    }
  }
  if (best) return best;
  const any = value.tokens.find((token) => tokenTerms(token, queryTerms).length > 0);
  return any ?? null;
}

function wordEdgeStart(text: string, start: number, matchStart: number): number {
  if (start <= 0) return 0;
  let cursor = start;
  while (cursor < matchStart && /\s/.test(text[cursor])) cursor++;
  const ceiling = Math.min(matchStart, cursor + SNIPPET_EDGE_TRIM);
  let probe = cursor;
  while (probe < ceiling && !/\s/.test(text[probe])) probe++;
  return probe < ceiling ? probe + 1 : cursor;
}

function wordEdgeEnd(text: string, end: number, matchEnd: number): number {
  if (end >= text.length) return text.length;
  let cursor = end;
  while (cursor > matchEnd && /\s/.test(text[cursor - 1])) cursor--;
  const floor = Math.max(matchEnd, cursor - SNIPPET_EDGE_TRIM);
  let probe = cursor;
  while (probe > floor && !/\s/.test(text[probe - 1])) probe--;
  return probe > floor ? probe : cursor;
}

function buildSnippet(
  value: TokenizedValue,
  queryTerms: readonly QueryTerm[],
  targetTerms: ReadonlySet<number>,
): DecisionMatchSegment[] {
  const text = value.text;
  const token = targetToken(value, queryTerms, targetTerms);
  if (!token) {
    return [{ text: text.slice(0, MAX_CONTEXT_CHARS), matched: false }];
  }

  let start = 0;
  let end = text.length;
  if (text.length > MAX_CONTEXT_CHARS) {
    const maxContent = MAX_CONTEXT_CHARS - 2;
    const matchLength = token.end - token.start;
    if (matchLength >= maxContent) {
      start = token.start;
      end = Math.min(text.length, start + maxContent);
    } else {
      const room = maxContent - matchLength;
      start = Math.max(0, token.start - Math.floor(room / 2));
      end = Math.min(text.length, start + maxContent);
      if (end === text.length) start = Math.max(0, end - maxContent);
    }
    start = wordEdgeStart(text, start, token.start);
    end = wordEdgeEnd(text, end, token.end);
    while (end > token.end && /\s/.test(text[end - 1])) end--;
    if (start > 0 && isLowSurrogate(text.charCodeAt(start))) start--;
    if (end < text.length && isLowSurrogate(text.charCodeAt(end))) end++;
    while (
      end - start + (start > 0 ? 1 : 0) + (end < text.length ? 1 : 0) >
      MAX_CONTEXT_CHARS
    ) {
      end--;
    }
    while (start > 0 && isLowSurrogate(text.charCodeAt(start))) start--;
    while (end > token.end && isLowSurrogate(text.charCodeAt(end))) end--;
  }

  const leftCut = start > 0;
  const rightCut = end < text.length;
  const segments: DecisionMatchSegment[] = [];
  if (leftCut) pushSegment(segments, "…", false);
  const windowText = text.slice(start, end);
  const ranges = matchedRanges(value.tokens, queryTerms, start, end);
  let cursor = 0;
  for (const range of ranges) {
    pushSegment(segments, windowText.slice(cursor, range.start), false);
    pushSegment(segments, windowText.slice(range.start, range.end), true);
    cursor = range.end;
  }
  pushSegment(segments, windowText.slice(cursor), false);
  if (rightCut) pushSegment(segments, "…", false);
  return segments;
}

function buildMatches(
  fields: readonly SearchField[],
  queryTerms: readonly QueryTerm[],
): DecisionMatch[] {
  const byField = new Map(fields.map((field) => [field.field, field]));
  const termsByField = new Map<DecisionMatchField, Set<number>>();
  for (const field of fields) termsByField.set(field.field, fieldTerms(field, queryTerms));

  const matches: DecisionMatch[] = [];
  const covered = new Set<number>();
  for (const name of ["title", "company"] as const) {
    const field = byField.get(name)!;
    const terms = termsByField.get(name)!;
    for (const index of terms) covered.add(index);
    if (!terms.size) continue;
    matches.push({ field: name, segments: highlightFull(field.values[0], queryTerms) });
  }

  const uncovered = new Set<number>();
  for (let index = 0; index < queryTerms.length; index++) {
    if (!covered.has(index)) uncovered.add(index);
  }

  const selected = new Set<DecisionMatchField>();
  while (uncovered.size) {
    let best: { field: SearchField; hits: Set<number> } | null = null;
    for (const name of DECISION_MATCH_CONTEXT_FIELDS) {
      if (selected.has(name)) continue;
      const field = byField.get(name);
      if (!field) continue;
      const terms = termsByField.get(name) ?? new Set<number>();
      const hits = new Set([...terms].filter((index) => uncovered.has(index)));
      if (!hits.size) continue;
      if (!best || hits.size > best.hits.size) best = { field, hits };
    }
    if (!best) break;
    selected.add(best.field.field);
    for (const index of best.hits) uncovered.delete(index);

    if (best.field.field === "stage") {
      matches.push({
        field: "stage",
        segments: [{ text: best.field.values[0]?.text ?? "", matched: true }],
      });
      continue;
    }

    if (best.field.field === "location") {
      const relevant = best.field.values.filter((value) =>
        value.tokens.some((token) =>
          tokenTerms(token, queryTerms).some((index) => best!.hits.has(index)),
        ),
      );
      const combined = tokenizeValue(relevant.map((value) => value.text).join(" · "));
      matches.push({
        field: "location",
        segments: buildSnippet(combined, queryTerms, best.hits),
      });
      continue;
    }

    const value = best.field.values[0];
    matches.push({
      field: best.field.field,
      segments: buildSnippet(value, queryTerms, best.hits),
    });
  }

  return matches;
}

/**
 * Rank hidden jobs related to a free-text query. Every meaningful query token
 * must match at least one field (title, company, note, location, description,
 * or stage), using light stemming and role/technology aliases. Matching jobs
 * are ordered by field relevance, then newest decision first. Each hit carries
 * bounded match evidence for the page to highlight.
 */
export function searchDecisions(
  rows: readonly DecisionSearchSource[],
  rawQuery: string,
): DecisionSearchHit[] {
  const query = normalizeDecisionQuery(rawQuery);
  if (!query) {
    return rows
      .map(toDecision)
      .filter((entry): entry is Decision => entry !== null)
      .map((decision) => ({ ...decision, matches: [] }));
  }

  const terms = [...new Set(queryTokens(query).map(concept))];
  if (!terms.length) return [];
  const queryTerms: QueryTerm[] = terms.map((term) => ({
    accepted: new Set([term, ...(QUERY_RELATIONS.get(term) ?? [])]),
  }));

  const matches: { row: DecisionSearchSource; hit: DecisionSearchHit; score: number }[] = [];
  for (const row of rows) {
    const decision = toDecision(row);
    if (!decision) continue;
    const fields: SearchField[] = [
      makeField("title", 6, [tokenizeValue(row.title)]),
      makeField("note", 4, [tokenizeValue(row.note ?? "")]),
      makeField("company", 3, [tokenizeValue(row.company)]),
      makeField("location", 2, row.locations.map((location) => tokenizeValue(location))),
      makeField("description", 1, [tokenizeValue(row.description)]),
      makeField("stage", 1, [tokenizeValue(row.label)]),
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
    if (allMatched) {
      matches.push({
        row,
        hit: { ...decision, matches: buildMatches(fields, queryTerms) },
        score: total,
      });
    }
  }

  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.row.at < b.row.at ? 1 : a.row.at > b.row.at ? -1 : 0) ||
        a.row.company.localeCompare(b.row.company) ||
        a.row.title.localeCompare(b.row.title),
    )
    .map((entry) => entry.hit);
}
