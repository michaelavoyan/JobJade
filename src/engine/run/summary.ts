import type { RunSummary, SearchFailure } from "../../shared/api.ts";

export interface RunReport {
  detail?: Record<string, unknown>;
  results?: { matches?: unknown[] };
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function optionalCount(value: unknown): number | null | undefined {
  return value === undefined ? undefined : count(value);
}

function optionalBool(value: unknown): boolean | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? value : null;
}

const FAILURES = new Set<SearchFailure>(["key", "rate-limit", "network", "other"]);

function failure(value: unknown): SearchFailure | null {
  return typeof value === "string" && FAILURES.has(value as SearchFailure)
    ? (value as SearchFailure)
    : null;
}

/**
 * Turns the report a run wrote into the summary the page receives.
 *
 * One place, so a new action cannot add detail that the page silently drops.
 * A field the report does not have is null, never a guessed zero.
 */
export type RunSummaryFields = Partial<Omit<RunSummary, "failure">> & {
  failure?: string | null;
};

/** One complete wire summary; omitted fields are null, never guessed zeros. */
export function runSummary(fields: RunSummaryFields = {}): RunSummary {
  return {
    collected: fields.collected ?? null,
    inserted: fields.inserted ?? null,
    evaluated: fields.evaluated ?? null,
    eligible: fields.eligible ?? null,
    scored: fields.scored ?? null,
    matches: fields.matches ?? null,
    found: fields.found ?? null,
    stored: fields.stored ?? null,
    added: fields.added ?? null,
    matchedRoles: fields.matchedRoles ?? null,
    errors: fields.errors ?? null,
    ...(fields.failed !== undefined ? { failed: fields.failed } : {}),
    ...(fields.seconds !== undefined ? { seconds: fields.seconds } : {}),
    ...(fields.sources !== undefined ? { sources: fields.sources } : {}),
    ...(fields.boardsAttempted !== undefined ? { boardsAttempted: fields.boardsAttempted } : {}),
    ...(fields.boardsSucceeded !== undefined ? { boardsSucceeded: fields.boardsSucceeded } : {}),
    ...(fields.boardsFailed !== undefined ? { boardsFailed: fields.boardsFailed } : {}),
    ...(fields.remainingBoards !== undefined ? { remainingBoards: fields.remainingBoards } : {}),
    ...(fields.partial !== undefined ? { partial: fields.partial } : {}),
    failure: failure(fields.failure),
  };
}

export function summarizeReport(report: RunReport | null): RunSummary | null {
  if (!report) return null;
  const detail = report.detail ?? {};
  return runSummary({
    collected: count(detail.collected),
    inserted: count(detail.inserted),
    evaluated: count(detail.evaluated),
    eligible: count(detail.eligible),
    scored: count(detail.scored),
    matches: Array.isArray(report.results?.matches) ? report.results.matches.length : null,
    found: count(detail.found),
    stored: count(detail.stored),
    added: count(detail.added),
    matchedRoles: count(detail.matchedRoles),
    errors: count(detail.errors),
    boardsAttempted: optionalCount(detail.boardsAttempted),
    boardsSucceeded: optionalCount(detail.boardsSucceeded),
    boardsFailed: optionalCount(detail.boardsFailed),
    remainingBoards: optionalCount(detail.remainingBoards),
    partial: optionalBool(detail.partial),
    failure: typeof detail.failure === "string" ? detail.failure : null,
  });
}
