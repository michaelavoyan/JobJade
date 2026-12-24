import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { thejobsapi } from "../src/engine/ingest/thejobsapi.ts";
import { enabledSourceNames } from "../src/engine/ingest/index.ts";
import type { IngestCtx } from "../src/engine/ingest/types.ts";

const row = {
  country: "US", title: "Engineer", organization: "Example Name",
  locations: [{ country: "US", label: "Austin, TX" }, { country: "CA", label: "Toronto, ON" }],
  url: "https://example.org/job/1", remote: true, description_text: "Build tools",
  posted_at: "2026-10-15T00:00:00Z", salary: { min: 123000, currency: "USD", period: "YEAR" },
};

function configure(t: TestContext, mode: string, pages: string, key = "") {
  const before = process.env;
  process.env = { ...before, THEJOBSAPI_MODE: mode, THEJOBSAPI_PAGES: pages, THEJOBSAPI_KEY: key };
  t.after(() => { process.env = before; });
}

function context(warnings: string[] = []): IngestCtx {
  return {
    companies: [], keywords: ["private keywords"], warn: (message) => warnings.push(message),
    market: {
      country: "US", currency: "USD", comp_period: "year", sources: {},
      clearance_patterns: [], exclude_title_patterns: [], city_aliases: {},
      currency_markers: { USD: ["$"] }, remote_deny_regions: [],
    },
  };
}

test("thejobsapi is an opt-in feed", () => {
  const { market } = context();
  assert.equal(thejobsapi.feed, true);
  assert.ok(!enabledSourceNames(market).includes("thejobsapi"));
  market.sources.thejobsapi = { enabled: true };
  assert.ok(enabledSourceNames(market).includes("thejobsapi"));
});

test("skips unsupported markets, missing credentials and invalid page budgets", async (t) => {
  configure(t, "", "");
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const [mode, pages, country] of [
    ["preview", "1", "IL"], ["account", "1", "US"], ["", "1", "US"],
    ["preview", "0", "US"], ["preview", "6", "US"], ["preview", "1.2", "US"],
  ]) {
    process.env.THEJOBSAPI_MODE = mode;
    process.env.THEJOBSAPI_PAGES = pages;
    const warnings: string[] = [];
    const ctx = context(warnings);
    ctx.market.country = country;
    assert.deepEqual(await thejobsapi.fetch(ctx), { jobs: [], errors: [] });
    assert.equal(warnings.length, 1);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("preview leaves keys and keywords local, follows cursors and stops at sample size", async (t) => {
  configure(t, "preview", "5", "unused");
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.deepEqual(init.headers, {});
    assert.equal(init.redirect, "error");
    const jobs = calls.length === 1 ? [row] : [
      null, { ...row, url: "javascript:alert(1)" }, { ...row, country: "CA" }, { ...row, title: " " },
    ];
    return Response.json({ jobs, sample: { size: 5 }, next_cursor: "x+/" + calls.length });
  });
  const result = await thejobsapi.fetch(context());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(calls, [
    "https://api.thejobsapi.com/v1/demo/jobs?limit=100",
    "https://api.thejobsapi.com/v1/demo/jobs?limit=100&cursor=x%2B%2F1",
  ]);
  assert.equal(result.jobs.length, 1);
  const [job] = result.jobs;
  assert.equal(job.company, row.organization);
  assert.equal(job.url, row.url);
  assert.equal(job.remote, true);
  assert.deepEqual(job.locations, ["Austin, TX"]);
  assert.deepEqual(job.comp, { amount: 123000, currency: "USD", period: "year" });
});

test("account uses a bearer header and retains prior results on HTTP errors", async (t) => {
  configure(t, "account", "3", "test-only");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith("https://api.thejobsapi.com/v1/jobs?country=US&limit=100"));
    assert.ok(!url.includes("test-only"));
    assert.deepEqual(init.headers, { Authorization: "Bearer test-only" });
    calls++;
    if (calls === 1) return Response.json({ jobs: [], next_cursor: "second" });
    if (calls === 2) return Response.json({ jobs: [row], next_cursor: "third" });
    return new Response("test-only", { status: 401, statusText: "test-only" });
  });
  const result = await thejobsapi.fetch(context());
  assert.equal(result.jobs.length, 1);
  assert.deepEqual(result.errors, [{ source: "thejobsapi", message: "HTTP 401" }]);
});

test("malformed responses fail without exposing a response body", async (t) => {
  configure(t, "preview", "", "");
  t.mock.method(globalThis, "fetch", async () => Response.json({ jobs: "invalid" }));
  assert.deepEqual((await thejobsapi.fetch(context())).errors, [
    { source: "thejobsapi", message: "Unable to load jobs" },
  ]);
});
