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

let nextAnalyticsIp = 1;

function post(body: unknown, headers: Record<string, string> = {}): Request {
  const ip = `203.0.113.${10 + (nextAnalyticsIp++ % 200)}`;
  return new Request("https://jobjade.com/api/analytics", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://jobjade.com",
      "cf-connecting-ip": ip,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("the analytics allowlist accepts only known events and coarse dimensions", () => {
  assert.ok(ANALYTICS_EVENTS.includes("app_open"));
  for (const event of ["first_match_ready", "early_search_clicked", "worker_boot_failed", "area_filter_used"]) {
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
  for (const result of ["selected", "cleared"] as const) {
    assert.deepEqual(
      parseAnalyticsPayload({ event: "area_filter_used", locale: "en", mode: "byok", result }),
      { event: "area_filter_used", locale: "en", mode: "byok", result },
    );
  }
  for (const bad of [
    null,
    [],
    "app_open",
    { event: "unknown" },
    { event: "app_open", text: "my CV" },
    { event: "app_open", locale: "fr" },
    { event: "app_open", mode: "paid" },
    { event: "app_open", result: "maybe" },
    { event: "area_filter_used", result: "selected", region: "north" },
    { event: "area_filter_used", result: "selected", regions: ["north"] },
    { event: "area_filter_used", result: "maybe" },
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

test("area filter events store only selected/cleared, never an area value", async () => {
  const { env, points } = envWithAnalytics();
  for (const result of ["selected", "cleared"] as const) {
    const response = await worker.fetch(
      post({ event: "area_filter_used", locale: "he", mode: "byok", result }),
      env,
    );
    assert.equal(response.status, 204);
  }
  assert.deepEqual(points, [
    {
      blobs: ["area_filter_used", "he", "byok", "selected"],
      doubles: [1],
      indexes: ["area_filter_used"],
    },
    {
      blobs: ["area_filter_used", "he", "byok", "cleared"],
      doubles: [1],
      indexes: ["area_filter_used"],
    },
  ]);
  const leaked = await worker.fetch(
    post({ event: "area_filter_used", locale: "he", mode: "byok", result: "selected", region: "north" }),
    env,
  );
  assert.equal(leaked.status, 400);
  assert.equal(points.length, 2);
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

test("analytics requires same-origin and a caller address", async () => {
  const { env, points } = envWithAnalytics();
  const noOrigin = await worker.fetch(
    new Request("https://jobjade.com/api/analytics", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.99" },
      body: JSON.stringify({ event: "app_open" }),
    }),
    env,
  );
  assert.equal(noOrigin.status, 403);
  const noIp = await worker.fetch(
    new Request("https://jobjade.com/api/analytics", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://jobjade.com" },
      body: JSON.stringify({ event: "app_open" }),
    }),
    env,
  );
  assert.equal(noIp.status, 429);
  assert.deepEqual(points, []);
});

test("analytics burst limit normalizes IPv6 callers by /64", async () => {
  const { env, points } = envWithAnalytics();
  const prefix = "2001:db8:1234:5678";
  for (let i = 0; i < 60; i++) {
    const response = await worker.fetch(
      post(
        { event: "app_open" },
        { "cf-connecting-ip": `${prefix}::${i.toString(16)}` },
      ),
      env,
    );
    assert.equal(response.status, 204, `request ${i}`);
  }
  const throttled = await worker.fetch(
    post({ event: "app_open" }, { "cf-connecting-ip": `${prefix}::ffff` }),
    env,
  );
  assert.equal(throttled.status, 429);
  assert.equal(points.length, 60);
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
