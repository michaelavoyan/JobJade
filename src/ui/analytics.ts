import {
  isAnalyticsEvent,
  parseAnalyticsPayload,
  type AnalyticsEvent,
  type AnalyticsMode,
  type AnalyticsResult,
} from "../shared/analytics.ts";
import { useLocaleStore } from "./i18n/index.ts";

declare const __ANALYTICS_ON__: boolean;
declare const __ANALYTICS_TOKEN__: string;

/** Build-time switch; false in dev, tests and local builds. */
const ENABLED = typeof __ANALYTICS_ON__ === "boolean" ? __ANALYTICS_ON__ : false;
/** Optional public Cloudflare Web Analytics site token. */
const TOKEN = typeof __ANALYTICS_TOKEN__ === "string" ? __ANALYTICS_TOKEN__ : "";

const BEACON_SRC = "https://static.cloudflareinsights.com/beacon.min.js";

let started = false;
let mode: AnalyticsMode = "byok";

/** Honor explicit browser privacy signals; no cookie or banner is needed. */
export function privacyOptOut(): boolean {
  if (typeof navigator === "undefined") return true;
  const nav = navigator as Navigator & {
    globalPrivacyControl?: boolean;
    msDoNotTrack?: string;
  };
  const win = window as Window & { doNotTrack?: string };
  return (
    nav.doNotTrack === "1" ||
    win.doNotTrack === "1" ||
    nav.msDoNotTrack === "1" ||
    nav.globalPrivacyControl === true
  );
}

function loadCloudflareBeacon(token: string): void {
  if (!token || document.querySelector(`script[src="${BEACON_SRC}"]`)) return;
  const script = document.createElement("script");
  script.defer = true;
  script.src = BEACON_SRC;
  script.setAttribute("data-cf-beacon", JSON.stringify({ token }));
  document.head.appendChild(script);
}

/**
 * Called once when the app boots. Loads the cookieless Cloudflare Web Analytics
 * beacon when a token was configured and records app_open through the
 * first-party aggregate endpoint. A DNT/GPC choice disables both.
 */
export function initAnalytics(appMode: AnalyticsMode = "byok"): void {
  mode = appMode;
  if (!ENABLED || privacyOptOut()) return;
  if (!started) {
    started = true;
    loadCloudflareBeacon(TOKEN);
  }
  trackEvent("app_open");
}

/** Send one allowlisted aggregate event; never throws and never blocks the UI. */
export function trackEvent(
  event: AnalyticsEvent,
  options: { result?: AnalyticsResult } = {},
): void {
  if (!ENABLED || privacyOptOut() || !isAnalyticsEvent(event)) return;
  const payload = parseAnalyticsPayload({
    event,
    locale: useLocaleStore.getState().locale,
    mode,
    ...(options.result ? { result: options.result } : {}),
  });
  if (!payload) return;
  try {
    void fetch("/api/analytics", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      /* analytics never affects the product */
    });
  } catch {
    /* fetch unavailable or blocked */
  }
}
