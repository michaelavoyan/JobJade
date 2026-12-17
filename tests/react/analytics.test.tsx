import { expect, test, vi } from "vitest";
import { initAnalytics, privacyOptOut, trackEvent } from "../../src/ui/analytics.ts";

test("analytics is off in test builds: no event request and no beacon script", () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  initAnalytics("byok");
  trackEvent("app_open");
  trackEvent("search_completed", { result: "ok" });
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(
    document.querySelector('script[src="https://static.cloudflareinsights.com/beacon.min.js"]'),
  ).toBeNull();
});

test("Do Not Track and Global Privacy Control opt out", () => {
  const originalDnt = Object.getOwnPropertyDescriptor(navigator, "doNotTrack");
  const originalWinDnt = Object.getOwnPropertyDescriptor(window, "doNotTrack");
  const originalGpc = Object.getOwnPropertyDescriptor(navigator, "globalPrivacyControl");
  try {
    Object.defineProperty(navigator, "doNotTrack", { value: null, configurable: true });
    Object.defineProperty(window, "doNotTrack", { value: undefined, configurable: true });
    Object.defineProperty(navigator, "globalPrivacyControl", { value: false, configurable: true });
    expect(privacyOptOut()).toBe(false);

    Object.defineProperty(navigator, "doNotTrack", { value: "1", configurable: true });
    expect(privacyOptOut()).toBe(true);

    Object.defineProperty(navigator, "doNotTrack", { value: null, configurable: true });
    Object.defineProperty(window, "doNotTrack", { value: "1", configurable: true });
    expect(privacyOptOut()).toBe(true);

    Object.defineProperty(window, "doNotTrack", { value: undefined, configurable: true });
    Object.defineProperty(navigator, "globalPrivacyControl", { value: true, configurable: true });
    expect(privacyOptOut()).toBe(true);
  } finally {
    if (originalDnt) Object.defineProperty(navigator, "doNotTrack", originalDnt);
    else Reflect.deleteProperty(navigator, "doNotTrack");
    if (originalWinDnt) Object.defineProperty(window, "doNotTrack", originalWinDnt);
    else Reflect.deleteProperty(window, "doNotTrack");
    if (originalGpc) Object.defineProperty(navigator, "globalPrivacyControl", originalGpc);
    else Reflect.deleteProperty(navigator, "globalPrivacyControl");
  }
});
