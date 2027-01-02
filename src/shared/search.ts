/** Query limits shared by the API and the page so both truncate identically. */
export const JOB_QUERY_MAX_LENGTH = 80;
export const DECISION_QUERY_MAX_LENGTH = 120;

export function normalizeJobQuery(value: string): string {
  return value.trim().slice(0, JOB_QUERY_MAX_LENGTH);
}

export function normalizeDecisionQuery(value: string): string {
  return value.trim().slice(0, DECISION_QUERY_MAX_LENGTH);
}
