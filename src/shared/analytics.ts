/**
 * Privacy-safe analytics contract shared by the page and the Worker.
 *
 * Events are a fixed allowlist with optional coarse dimensions only. There is
 * no free-form payload, no user/session id and no CV, job, profile or query
 * content. Anything outside this schema is rejected, not sanitized into a sink.
 */
export const ANALYTICS_EVENTS = [
  "app_open",
  "cv_upload_started",
  "cv_upload_succeeded",
  "cv_upload_failed",
  "first_scan_started",
  "first_scan_completed",
  "search_started",
  "search_completed",
  "first_match_ready",
  "early_search_clicked",
  "worker_boot_failed",
  "area_filter_used",
] as const;

export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];

export const ANALYTICS_LOCALES = ["en", "he", "ru", "ka"] as const;
export type AnalyticsLocale = (typeof ANALYTICS_LOCALES)[number];

export const ANALYTICS_MODES = ["owner", "byok"] as const;
export type AnalyticsMode = (typeof ANALYTICS_MODES)[number];

export const ANALYTICS_RESULTS = ["ok", "error", "cancelled", "selected", "cleared"] as const;
export type AnalyticsResult = (typeof ANALYTICS_RESULTS)[number];

export interface AnalyticsPayload {
  event: AnalyticsEvent;
  locale?: AnalyticsLocale;
  mode?: AnalyticsMode;
  result?: AnalyticsResult;
}

const FIELDS = new Set(["event", "locale", "mode", "result"]);

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

export function isAnalyticsEvent(value: unknown): value is AnalyticsEvent {
  return oneOf(ANALYTICS_EVENTS, value);
}

/** Return the payload only when every field is in the allowlist; otherwise null. */
export function parseAnalyticsPayload(value: unknown): AnalyticsPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!FIELDS.has(key)) return null;
  }
  if (!isAnalyticsEvent(record.event)) return null;
  if (record.locale !== undefined && !oneOf(ANALYTICS_LOCALES, record.locale)) return null;
  if (record.mode !== undefined && !oneOf(ANALYTICS_MODES, record.mode)) return null;
  if (record.result !== undefined && !oneOf(ANALYTICS_RESULTS, record.result)) return null;
  return {
    event: record.event,
    ...(record.locale !== undefined ? { locale: record.locale } : {}),
    ...(record.mode !== undefined ? { mode: record.mode } : {}),
    ...(record.result !== undefined ? { result: record.result } : {}),
  };
}
