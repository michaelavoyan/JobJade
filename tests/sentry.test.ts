import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSentryEnvelope,
  parseSentryDsn,
  redactSentryText,
  resolveSentryDsn,
  sendSentryError,
  sentryConfigured,
  shouldReportSentryError,
} from "../src/shared/sentry.ts";
import { api } from "../src/ui/api/client.ts";
import { getActiveMarket, setActiveMarket } from "../src/shared/market.ts";

const DSN = "https://public-key@o123.ingest.sentry.io/456";
const US_DSN = "https://us-key@o456.ingest.us.sentry.io/789";

test("Sentry DSN parsing validates shape", () => {
  assert.deepEqual(parseSentryDsn(DSN), {
    origin: "https://o123.ingest.sentry.io",
    projectId: "456",
    publicKey: "public-key",
  });
  assert.equal(parseSentryDsn(""), null);
  assert.equal(parseSentryDsn("not-a-dsn"), null);
  assert.equal(parseSentryDsn("https://key@host/not-a-project"), null);
  assert.equal(parseSentryDsn("http://public-key@o123.ingest.sentry.io/456"), null, "HTTPS is required");
});

test("Sentry envelope has auth query, versioned event and redacted text", () => {
  const error = new Error("failed Bearer secret-token for user@example.com at https://api.test/x?q=private");
  error.stack = "Error: failed\n    at run (https://jobjade.com/assets/app.js?token=abc:10:20)";
  const envelope = buildSentryEnvelope(
    error,
    { source: "browser", operation: "run", route: "/?q=cv-secret" },
    { dsn: DSN, release: "0.9.13", environment: "production" },
  );
  assert.ok(envelope);
  assert.match(envelope.url, /^https:\/\/o123\.ingest\.sentry\.io\/api\/456\/envelope\//);
  assert.match(envelope.url, /sentry_key=public-key/);
  assert.match(envelope.url, /sentry_version=7/);
  const lines = envelope.body.split("\n");
  assert.equal(lines.length, 3);
  const event = JSON.parse(lines[2]) as {
    release: string;
    environment: string;
    exception: { values: { value: string; stacktrace?: { frames: { filename: string }[] } }[] };
    extra: { route?: string };
  };
  assert.equal(event.release, "0.9.13");
  assert.equal(event.environment, "production");
  const value = event.exception.values[0].value;
  assert.ok(!value.includes("secret-token"));
  assert.ok(!value.includes("user@example.com"));
  assert.ok(!value.includes("q=private"));
  assert.equal(event.exception.values[0].stacktrace?.frames[0].filename, "https://jobjade.com/assets/app.js");
  assert.equal(event.extra.route, "/");
});

test("Sentry resolves the US regional DSN only for the US market", () => {
  const config = { dsn: DSN, usDsn: US_DSN };
  assert.equal(resolveSentryDsn(config, "us"), US_DSN);
  assert.equal(resolveSentryDsn(config, "US"), US_DSN);
  assert.equal(resolveSentryDsn(config, "il"), DSN);
  assert.equal(resolveSentryDsn(config, "de"), DSN);
  assert.equal(resolveSentryDsn(config, undefined), DSN);
  assert.equal(resolveSentryDsn({ dsn: DSN }, "us"), DSN);
  assert.equal(resolveSentryDsn({ usDsn: US_DSN }, "us"), US_DSN);
  assert.equal(resolveSentryDsn({ usDsn: US_DSN }, "il"), undefined);
  assert.equal(resolveSentryDsn(undefined, "us"), undefined);
  assert.equal(sentryConfigured({ dsn: DSN }), true);
  assert.equal(sentryConfigured({ usDsn: US_DSN }), true);
  assert.equal(sentryConfigured({ dsn: "bad" }), false);
  assert.equal(sentryConfigured(undefined), false);
});

test("Sentry envelope routes and tags by market", () => {
  const config = { dsn: DSN, usDsn: US_DSN, release: "0.9.16", environment: "production" };
  const us = buildSentryEnvelope(
    new Error("us boom"),
    { source: "browser", operation: "run", market: "US" },
    config,
  );
  assert.ok(us);
  assert.match(us.url, /^https:\/\/o456\.ingest\.us\.sentry\.io\/api\/789\/envelope\//);
  assert.match(us.url, /sentry_key=us-key/);
  const usLines = us.body.split("\n");
  const usEvent = JSON.parse(usLines[2]) as {
    tags: { market?: string };
    extra: { market?: string };
  };
  assert.equal((JSON.parse(usLines[0]) as { dsn: string }).dsn, US_DSN);
  assert.equal(usEvent.tags.market, "us");
  assert.equal(usEvent.extra.market, "us");

  const il = buildSentryEnvelope(
    new Error("il boom"),
    { source: "browser", operation: "run", market: "il" },
    config,
  );
  assert.ok(il);
  assert.match(il.url, /^https:\/\/o123\.ingest\.sentry\.io\/api\/456\/envelope\//);
  assert.equal((JSON.parse(il.body.split("\n")[2]) as { tags: { market?: string } }).tags.market, "il");
});

test("the browser API client keeps the Sentry market in sync with state and switches", async () => {
  const originalFetch = globalThis.fetch;
  setActiveMarket(undefined);
  const market = (country: string, currency: string, period: string) => ({
    country,
    currency,
    period,
    regions: [],
    groups: {},
    labels: {},
  });
  const state = (country: string, currency: string, period: string) => ({
    configDir: "/config",
    llm: { configured: false, model: null },
    profile: null,
    profileError: null,
    configError: null,
    market: market(country, currency, period),
    regions: [],
    remoteAbroad: false,
    interests: [],
    stats: { jobs: 0, active: 0, scored: 0, decisions: 0, rejects: 0 },
    rejects: [],
    rejectSamples: [],
    planError: null,
    plan: null,
    activeTracks: [],
    trackTerms: [],
    tracksDebug: null,
    fields: [],
    boards: 0,
    staleBoards: 0,
    neverCollected: 0,
    failedBoards: 0,
    dueBoards: 0,
    lastCollectionAt: null,
    lastScan: null,
    platforms: 0,
    sources: [],
    markets: [],
    running: false,
  });
  let response: unknown = state("US", "USD", "year");
  globalThis.fetch = (async () => new Response(JSON.stringify(response), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await api.getState();
    assert.equal(getActiveMarket(), "us");
    response = { market: market("IL", "ILS", "month") };
    await api.setMarket("il");
    assert.equal(getActiveMarket(), "il");
  } finally {
    globalThis.fetch = originalFetch;
    setActiveMarket(undefined);
  }
});

test("Sentry sending never throws and ignores aborts", async () => {
  let calls = 0;
  const fetchFn = (async () => {
    calls++;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  assert.equal(await sendSentryError({ dsn: DSN, fetchFn }, new Error("boom"), { source: "browser" }), true);
  assert.equal(calls, 1);

  const abort = new Error("aborted");
  abort.name = "AbortError";
  assert.equal(shouldReportSentryError(abort), false);
  assert.equal(await sendSentryError({ dsn: DSN, fetchFn }, abort, { source: "browser" }), false);
  assert.equal(calls, 1);

  const failing = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  assert.equal(await sendSentryError({ dsn: DSN, fetchFn: failing }, new Error("boom"), { source: "browser" }), false);
  assert.equal(await sendSentryError(undefined, new Error("boom"), { source: "browser" }), false);
});

test("Sentry ignores errors from injected in-app browser and extension scripts", async () => {
  const injected = new Error("Error invoking postMessage: Java object is gone");
  injected.stack = [
    "Error: Error invoking postMessage: Java object is gone",
    "    at sendDataToNative (iabjs://navigation_performance_logger_android:1:11722)",
    "    at sendJsBlockingTimeMessage (iabjs://navigation_performance_logger_android:1:16303)",
  ].join("\n");
  assert.equal(shouldReportSentryError(injected), false);

  const extension = new Error("extension failed");
  extension.stack = "Error: extension failed\n    at chrome-extension://abc/content.js:10:2";
  assert.equal(shouldReportSentryError(extension), false);

  const mixed = new Error("app failed");
  mixed.stack = [
    "Error: app failed",
    "    at run (https://jobjade.com/assets/app.js:10:2)",
    "    at sendDataToNative (iabjs://navigation_performance_logger_android:1:2)",
  ].join("\n");
  assert.equal(shouldReportSentryError(mixed), true);

  let calls = 0;
  const fetchFn = (async () => {
    calls++;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  assert.equal(await sendSentryError({ dsn: DSN, fetchFn }, injected, { source: "browser" }), false);
  assert.equal(calls, 0);
});

test("Sentry ignores CefSharp/Outlook SafeLinks injected bridge rejections", async () => {
  let calls = 0;
  const fetchFn = (async () => {
    calls++;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  for (const message of [
    "Object Not Found Matching Id:10, MethodName:update, ParamCount:4",
    "Object Not Found Matching Id:5, MethodName:simulateEvent, ParamCount:1",
    "Non-Error promise rejection captured with value: Object Not Found Matching Id:2, MethodName:update, ParamCount:4",
    "UnhandledRejection: Object Not Found Matching Id:3, MethodName:update, ParamCount:4",
    "Object Not Found Matching Id:5",
  ]) {
    const wrapped = new Error(message);
    assert.equal(shouldReportSentryError(wrapped), false, message);
    assert.equal(
      await sendSentryError({ dsn: DSN, fetchFn }, wrapped, { source: "browser" }),
      false,
      message,
    );
  }
  assert.equal(calls, 0);
  assert.equal(
    shouldReportSentryError("Object Not Found Matching Id:5, MethodName:update, ParamCount:4"),
    false,
    "raw string rejection reasons are filtered before wrapping",
  );
  for (const nearMiss of [
    "Object not found in local cache",
    "Object Not Found Matching Id:10, MethodName:update, ParamCount:4 extra",
    "prefix Object Not Found Matching Id:10, MethodName:update, ParamCount:4",
    "failed to load: Object Not Found Matching Id:10, MethodName:update, ParamCount:4",
    "Object Not Found Matching Id:10, MethodName:up-date, ParamCount:4",
    "object not found matching id:10, MethodName:update, ParamCount:4",
    "Object Not Found Matching Id:10, MethodName:update",
    "Object Not Found Matching Id:10,",
  ]) {
    assert.equal(shouldReportSentryError(new Error(nearMiss)), true, nearMiss);
  }
});

test("Sentry skips expected local-storage unavailability errors", () => {
  assert.equal(
    shouldReportSentryError(new Error("OPFS storage is not available in this browser.")),
    false,
  );
  assert.equal(
    shouldReportSentryError(
      new Error("The operation failed for an unknown transient reason (e.g. out of memory)."),
    ),
    false,
  );
  assert.equal(shouldReportSentryError(new Error("real app error")), true);
});

test("redaction removes keys, JWTs and URL query strings", () => {
  const text = redactSentryText(
    "Bearer abc.def sk-1234567890abcdef eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig https://example.com/path?token=x",
  );
  assert.ok(!text.includes("abc.def"));
  assert.ok(!text.includes("sk-1234567890abcdef"));
  assert.ok(!text.includes("eyJhbGciOiJIUzI1NiJ9"));
  assert.ok(!text.includes("token=x"));
});
