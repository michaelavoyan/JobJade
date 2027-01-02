/** Query limits shared by the API and the page so both truncate identically. */
export const JOB_QUERY_MAX_LENGTH = 80;
export const DECISION_QUERY_MAX_LENGTH = 120;

function trimToCodeUnits(value: string, max: number): string {
  if (value.length <= max) return value;
  const sliced = value.slice(0, max);
  const last = sliced.charCodeAt(sliced.length - 1);
  // Never leave half of a surrogate pair at the end of a capped query.
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

export function normalizeJobQuery(value: string): string {
  return trimToCodeUnits(value.trim(), JOB_QUERY_MAX_LENGTH);
}

export function normalizeDecisionQuery(value: string): string {
  return trimToCodeUnits(value.trim(), DECISION_QUERY_MAX_LENGTH);
}
