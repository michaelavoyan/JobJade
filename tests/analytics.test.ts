import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { type Env } from "../src/worker/index.ts";
import {
  ANALYTICS_EVENTS,
  isAnalyticsEvent,
  parseAnalyticsPayload,
} from "../src/shared/analytics.ts";

function envWithAnalytics(): {
  env: Env;
  points: Parameters<NonNullable<Env["ANALYTICS"]>["writeDataPoint"]>[0][];
} {
  const points: Parameters<NonNullable<Env["ANALYTICS"]>["writeDataPoint"]>[0][] = [];
  return {
    env: {
      ASSETS: { fetch: async () => new Response("asset") },
      ANALYTICS: {
        writeDataPoint: (point) => {
          points.push(point);
        },
      },
    },
    points,
  };
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://jobjade.com/api/analytics", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://jobjade.com",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("the analytics allowlist accepts only known events and coarse dimensions", () => {
  assert.ok(ANALYTICS_EVENTS.includes("app_open"));
  for (const event of ["first_match_ready", "early_search_clicked", "worker_boot_failed"]) {
    assert.ok(ANALYTICS_EVENTS.includes(event as (typeof ANALYTICS_EVENTS)[number]), event);
    assert.equal(isAnalyticsEvent(event), true, event);
  }
  assert.equal(isAnalyticsEvent("app_open"), true);
  assert.equal(isAnalyticsEvent("cv_text"), false);
  assert.deepEqual(parseAnalyticsPayload({ event: "search_started", locale: "he", mode: "owner", result: "ok" }), {
    event: "search_started",
    locale: "he",
    mode: "owner",
    result: "ok",
  });
  for (const bad of [
    null,
    [],
    "app_open",
    { event: "unknown" },
    { event: "app_open", text: "my CV" },
    { event: "app_open", locale: "fr" },
    { event: "app_open", mode: "paid" },
    { event: "app_open", result: "maybe" },
  ]) {
    assert.equal(parseAnalyticsPayload(bad), null, JSON.stringify(bad));
  }
});

test("the Worker endpoint stores one anonymous aggregate event", async () => {
  const { env, points } = envWithAnalytics();
  const response = await worker.fetch(
    post({ event: "cv_upload_succeeded", locale: "ru", mode: "byok", result: "ok" }),
    env,
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex");
  assert.deepEqual(points, [
    {
      blobs: ["cv_upload_succeeded", "ru", "byok", "ok"],
      doubles: [1],
      indexes: ["cv_upload_succeeded"],
    },
  ]);
});

test("the endpoint accepts valid events when no Analytics Engine binding is configured", async () => {
  const response = await worker.fetch(
    post({ event: "app_open", locale: "en", mode: "owner" }),
    { ASSETS: { fetch: async () => new Response("asset") } },
  );
  assert.equal(response.status, 204);
});

test("the endpoint rejects PII fields, unknown events, wrong methods and origins", async () => {
  const { env, points } = envWithAnalytics();
  const pii = await worker.fetch(post({ event: "app_open", text: "Jane Doe CV" }), env);
  assert.equal(pii.status, 400);
  const unknown = await worker.fetch(post({ event: "search_query", result: "ok" }), env);
  assert.equal(unknown.status, 400);
  const badOrigin = await worker.fetch(post({ event: "app_open" }, { origin: "https://evil.example" }), env);
  assert.equal(badOrigin.status, 403);
  const badType = await worker.fetch(post({ event: "app_open" }, { "content-type": "text/plain" }), env);
  assert.equal(badType.status, 415);
  const tooLarge = await worker.fetch(post({ event: "app_open", pad: "x".repeat(600) }), env);
  assert.equal(tooLarge.status, 413);
  const get = await worker.fetch(
    new Request("https://jobjade.com/api/analytics", { headers: { origin: "https://jobjade.com" } }),
    env,
  );
  assert.equal(get.status, 405);
  const invalidJson = await worker.fetch(post("{not json"), env);
  assert.equal(invalidJson.status, 400);
  assert.deepEqual(points, []);
});

test("an invalid field never reaches the analytics binding", async () => {
  const { env, points } = envWithAnalytics();
  const response = await worker.fetch(post({ event: "app_open", locale: "de" }), env);
  assert.equal(response.status, 400);
  assert.deepEqual(points, []);
});

test("bursts from one address are throttled without touching storage", async () => {
  const { env, points } = envWithAnalytics();
  const ip = "203.0.113.250";
  for (let i = 0; i < 60; i++) {
    const response = await worker.fetch(
      post({ event: "app_open", locale: "en", mode: "owner" }, { "cf-connecting-ip": ip }),
      env,
    );
    assert.equal(response.status, 204);
  }
  const throttled = await worker.fetch(
    post({ event: "app_open", locale: "en", mode: "owner" }, { "cf-connecting-ip": ip }),
    env,
  );
  assert.equal(throttled.status, 429);
  assert.equal(points.length, 60);
});
