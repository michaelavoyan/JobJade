import { normalizeSentryMarket, type SentryMarket } from "./sentry.ts";

/**
 * The selected market in this JS realm (browser page or web worker). Sentry
 * reads it only to choose the regional DSN; it is never persisted here.
 */
let active: SentryMarket | undefined;

export function setActiveMarket(value: unknown): void {
  active = normalizeSentryMarket(value);
}

export function getActiveMarket(): SentryMarket | undefined {
  return active;
}
