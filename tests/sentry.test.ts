import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSentryEnvelope,
  parseSentryDsn,
  redactSentryText,
  sendSentryError,
  shouldReportSentryError,
} from "../src/shared/sentry.ts";

const DSN = "https://public-key@o123.ingest.sentry.io/456";

test("Sentry DSN parsing validates shape", () => {
  assert.deepEqual(parseSentryDsn(DSN), {
    origin: "https://o123.ingest.sentry.io",
    projectId: "456",
    publicKey: "public-key",
  });
  assert.equal(parseSentryDsn(""), null);
  assert.equal(parseSentryDsn("not-a-dsn"), null);
  assert.equal(parseSentryDsn("https://key@host/not-a-project"), null);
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

test("redaction removes keys, JWTs and URL query strings", () => {
  const text = redactSentryText(
    "Bearer abc.def sk-1234567890abcdef eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig https://example.com/path?token=x",
  );
  assert.ok(!text.includes("abc.def"));
  assert.ok(!text.includes("sk-1234567890abcdef"));
  assert.ok(!text.includes("eyJhbGciOiJIUzI1NiJ9"));
  assert.ok(!text.includes("token=x"));
});
