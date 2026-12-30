import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { type Env } from "../src/worker/index.ts";
import {
  ATS_PROVIDER_DESCRIPTORS,
  matchAtsRoute,
  providerConnectOrigins,
  type AtsProviderDescriptor,
} from "../src/shared/provider-directory.ts";
import {
  FEED_PROXY_DESCRIPTORS,
  FEED_PROXY_IDS,
  adzunaUpstreamUrl,
  feedProxyByRoute,
  feedProxyDescriptor,
  parseAdzunaFeedQuery,
  parseJoobleFeedBody,
  joobleUpstreamUrl,
  parseUsaJobsFeedQuery,
  proxyNotConfigured,
  usajobsUpstreamHeaders,
  usajobsUpstreamUrl,
} from "../src/shared/provider-proxies.ts";
import { CONTENT_SECURITY_POLICY } from "../src/shared/security-headers.ts";
import { PROVIDER_SCHEDULERS } from "../src/engine/provider-limits.ts";
import { KeyedScheduler } from "../src/engine/concurrency.ts";
import {
  BOARD_COMPANY_MAPPERS,
  PROVIDER_API_URLS,
  SEED_HEALTH_CHECKERS,
  SEED_VALIDATORS,
} from "../src/engine/ingest/provider-registry.ts";
import { configureScheduler, scheduler } from "../src/engine/concurrency.ts";
import { apiUrl } from "../src/engine/ingest/endpoints.ts";

const ALLOWED_ATS: {
  provider: string;
  url: string;
  method: string;
  kind: "html" | "json";
  headers?: Record<string, string>;
}[] = [
  {
    provider: "workable",
    url: "https://jobs.workable.com/api/v1/jobs?location=IL",
    method: "GET",
    kind: "json",
  },
  {
    provider: "workable",
    url: "https://apply.workable.com/api/v1/widget/accounts/example",
    method: "GET",
    kind: "json",
  },
  {
    provider: "smartrecruiters",
    url: "https://api.smartrecruiters.com/v1/companies/example/postings?limit=100",
    method: "GET",
    kind: "json",
  },
  {
    provider: "smartrecruiters",
    url: "https://api.smartrecruiters.com/v1/companies/example/postings/abc",
    method: "GET",
    kind: "json",
  },
  {
    provider: "comeet",
    url: "https://www.comeet.com/careers/72.006",
    method: "GET",
    kind: "html",
  },
  {
    provider: "hibob",
    url: "https://example-name.careers.hibob.com/api/job-ad",
    method: "GET",
    kind: "json",
    headers: { companyidentifier: "example-name" },
  },
  {
    provider: "hibob",
    url: "https://example-name.careers.hibob.com/",
    method: "GET",
    kind: "html",
    headers: { companyidentifier: "example-name" },
  },
  {
    provider: "workday",
    url: "https://example.wd5.myworkdayjobs.com/wday/cxs/example/ExampleCareers/jobs",
    method: "POST",
    kind: "json",
  },
  {
    provider: "workday",
    url: "https://example.wd5.myworkdayjobs.com/wday/cxs/example/ExampleCareers/job/123",
    method: "GET",
    kind: "json",
  },
];

test("ATS descriptors drive allowlist matching and headers for every provider", () => {
  for (const entry of ALLOWED_ATS) {
    const match = matchAtsRoute(new URL(entry.url), entry.method);
    assert.equal(match?.provider, entry.provider, entry.url);
    assert.equal(match?.kind, entry.kind, entry.url);
    assert.deepEqual(match?.headers ?? {}, entry.headers ?? {}, entry.url);
  }
  const rejected: [string, string][] = [
    ["https://example.com/api/v1/jobs", "GET"],
    ["https://jobs.workable.com/api/v1/jobs", "POST"],
    ["https://api.smartrecruiters.com/v1/companies/..%2fadmin/postings", "GET"],
    ["https://www.comeet.com/careers-api/2.0/company/x/positions", "GET"],
    ["https://evilcomeet.com/careers/72.006", "GET"],
    ["https://example-name.careers.hibob.com/admin", "GET"],
    ["https://-example.wd5.myworkdayjobs.com/wday/cxs/example/Site/jobs", "POST"],
    ["https://example.wd5.myworkdayjobs.com/other", "GET"],
    ["https://example.wd5.myworkdayjobs.com/wday/cxs/example/Site/jobs", "GET"],
    ["https://example.wd5.myworkdayjobs.com:444/wday/cxs/example/Site/jobs", "POST"],
    ["http://jobs.workable.com/api/v1/jobs", "GET"],
  ];
  for (const [url, method] of rejected) {
    assert.equal(matchAtsRoute(new URL(url), method), null, `${method} ${url}`);
  }
});

test("a fixture provider joins allowlist and CSP through descriptors without touching Worker code", () => {
  const fixture: AtsProviderDescriptor = {
    id: "fixture",
    connectOrigins: ["https://fixture.example"],
    match(url, method) {
      if (method === "GET" && url.hostname === "fixture.example" && url.pathname === "/feed") {
        return { provider: "fixture", kind: "json", headers: { "x-fixture": "yes" } };
      }
      return null;
    },
  };
  const descriptors = [...ATS_PROVIDER_DESCRIPTORS, fixture];
  assert.deepEqual(matchAtsRoute(new URL("https://fixture.example/feed"), "GET", descriptors), {
    provider: "fixture",
    kind: "json",
    headers: { "x-fixture": "yes" },
  });
  assert.ok(providerConnectOrigins(descriptors).includes("https://fixture.example"));
  assert.equal(matchAtsRoute(new URL("https://fixture.example/feed"), "GET"), null);
});

function workerEnv(): Env {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    RUN_LIMIT: {
      idFromName: () => "id",
      get: () => ({
        fetch: async () => new Response(JSON.stringify({ allowed: true }), { status: 200 }),
      }),
    },
  };
}

test("Worker /api/ats follows descriptor route kinds and provider headers", async () => {
  const originalFetch = globalThis.fetch;
  const seen: { url: string; headers: Headers }[] = [];
  try {
    for (const entry of ALLOWED_ATS) {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push({ url: String(input), headers: new Headers(init?.headers) });
        if (entry.kind === "html") {
          return new Response("<html>ok</html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;
      const request = new Request(
        `https://jobjade.com/api/ats?url=${encodeURIComponent(entry.url)}`,
        {
          method: entry.method,
          ...(entry.method === "POST"
            ? { headers: { "content-type": "application/json" }, body: "{}" }
            : {}),
        },
      );
      const response = await worker.fetch(request, workerEnv());
      assert.equal(response.status, 200, entry.url);
      const upstream = seen.at(-1);
      assert.equal(upstream?.url, entry.url);
      for (const [name, value] of Object.entries(entry.headers ?? {})) {
        assert.equal(upstream?.headers.get(name), value, entry.url);
      }
    }
    globalThis.fetch = (async () => {
      throw new Error("must not reach upstream");
    }) as typeof fetch;
    const rejected = await worker.fetch(
      new Request("https://jobjade.com/api/ats?url=https%3A%2F%2Ffixture.example%2Ffeed"),
      workerEnv(),
    );
    assert.equal(rejected.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("CSP connect-src origins come from provider metadata", () => {
  const origins = providerConnectOrigins();
  assert.deepEqual(origins, Array.from(new Set(origins)));
  for (const origin of origins) {
    assert.ok(CONTENT_SECURITY_POLICY.includes(origin), `CSP is missing ${origin}`);
  }
  for (const expected of [
    "https://api.anthropic.com",
    "https://api.deepseek.com",
    "https://opencode.ai",
    "https://jobs.workable.com",
    "https://api.smartrecruiters.com",
    "https://www.comeet.co",
    "https://api.adzuna.com",
    "https://jooble.org",
    "https://*.supabase.co",
    "https://data.gov.il",
  ]) {
    assert.ok(origins.includes(expected), `provider metadata is missing ${expected}`);
  }
});

test("feed proxy descriptors own URLs, parameters and validation", () => {
  assert.deepEqual(parseAdzunaFeedQuery(new URLSearchParams("country=US&page=2")), {
    ok: true,
    value: { country: "us", page: 2 },
  });
  for (const query of ["country=USA&page=1", "country=us&page=0", "country=us&page=11", "country=us&page=abc"]) {
    assert.equal(parseAdzunaFeedQuery(new URLSearchParams(query)).ok, false, query);
  }
  const upstream = new URL(
    adzunaUpstreamUrl({ country: "us", page: 2 }, { appId: "app-id", appKey: "secret" }),
  );
  assert.equal(upstream.origin + upstream.pathname, "https://api.adzuna.com/v1/api/jobs/us/search/2");
  assert.equal(upstream.searchParams.get("app_id"), "app-id");
  assert.equal(upstream.searchParams.get("results_per_page"), "50");
  const encoded = new URL(
    adzunaUpstreamUrl({ country: "us/x", page: 2 }, { appId: "app-id", appKey: "secret" }),
  );
  assert.equal(
    encoded.pathname,
    "/v1/api/jobs/us%2Fx/search/2",
    "Adzuna path segments stay encoded for untrusted config values",
  );

  assert.deepEqual(parseJoobleFeedBody({ keywords: " eng ", location: " US ", page: 2 }), {
    ok: true,
    value: { keywords: "eng", location: "US", page: 2 },
  });
  for (const bad of [
    null,
    [],
    { keywords: "", location: "US" },
    { keywords: "eng", location: "" },
    { keywords: "eng", location: "US", page: 11 },
    { keywords: "eng", location: "US", extra: true },
  ]) {
    assert.equal(parseJoobleFeedBody(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(joobleUpstreamUrl("secret"), "https://jooble.org/api/secret");

  assert.deepEqual(parseUsaJobsFeedQuery(new URLSearchParams("keyword= software engineer &page=2")), {
    ok: true,
    value: { keyword: "software engineer", page: 2 },
  });
  for (const query of [
    "page=1",
    "keyword=&page=1",
    `keyword=${"x".repeat(121)}&page=1`,
    "keyword=x%00&page=1",
    "keyword=x%7F&page=1",
    "keyword=x&page=0",
    "keyword=x&page=6",
    "keyword=x&page=abc",
  ]) {
    assert.equal(parseUsaJobsFeedQuery(new URLSearchParams(query)).ok, false, query);
  }
  assert.equal(
    proxyNotConfigured(
      503,
      JSON.stringify({ error: "USAJOBS is not configured", code: "feed_not_configured" }),
    ),
    "USAJOBS is not configured",
  );
  assert.equal(
    proxyNotConfigured(503, JSON.stringify({ error: "USAJOBS is not configured" })),
    null,
    "a 503 without the machine-readable code is not treated as a skipped feed",
  );
  assert.equal(proxyNotConfigured(503, JSON.stringify({ error: "usajobs HTTP 503" })), null);
  assert.equal(
    proxyNotConfigured(
      400,
      JSON.stringify({ error: "not configured", code: "feed_not_configured" }),
    ),
    null,
  );
  assert.equal(proxyNotConfigured(503, "not json"), null);
  const usajobs = new URL(usajobsUpstreamUrl({ keyword: "security engineer", page: 2 }));
  assert.equal(usajobs.origin + usajobs.pathname, "https://data.usajobs.gov/api/search");
  assert.equal(usajobs.searchParams.get("Keyword"), "security engineer");
  assert.equal(usajobs.searchParams.get("Page"), "2");
  assert.equal(usajobs.searchParams.get("ResultsPerPage"), "100");
  assert.equal(usajobs.searchParams.get("WhoMayApply"), "public");
  assert.equal(usajobs.searchParams.get("Fields"), "Full");
  assert.deepEqual(usajobsUpstreamHeaders("key", "ops@example.test"), {
    accept: "application/json",
    "authorization-key": "key",
    "user-agent": "ops@example.test",
  });
});

test("feed proxy descriptors own routes, credentials, limits, upstreams and paging", () => {
  assert.deepEqual(
    FEED_PROXY_DESCRIPTORS.map((descriptor) => descriptor.id),
    [...FEED_PROXY_IDS],
  );
  assert.equal(feedProxyByRoute("/api/adzuna")?.id, "adzuna");
  assert.equal(feedProxyByRoute("/api/jooble")?.id, "jooble");
  assert.equal(feedProxyByRoute("/api/usajobs")?.id, "usajobs");
  assert.equal(feedProxyByRoute("/api/other"), undefined);
  assert.equal(feedProxyDescriptor("nope"), undefined);
  assert.equal(feedProxyDescriptor("usajobs")?.dailyLimitDefault, 100);
  for (const descriptor of FEED_PROXY_DESCRIPTORS) {
    assert.ok(descriptor.credentials.length > 0, descriptor.id);
    assert.ok(descriptor.paging.max >= descriptor.paging.default, descriptor.id);
    const scheduler = PROVIDER_SCHEDULERS.find(
      (entry) => entry.key === descriptor.schedulerKey,
    );
    assert.deepEqual(scheduler?.defaults, descriptor.scheduler, descriptor.schedulerKey);
  }

  const usajobs = feedProxyDescriptor("usajobs");
  assert.ok(usajobs);
  const usajobsCreds = { USAJOBS_API_KEY: "key", USAJOBS_USER_AGENT: "ops@example.test" };
  const prepared = usajobs.resolveRequest(
    { params: new URLSearchParams("keyword=engineer&page=2") },
    usajobsCreds,
    { get: () => undefined },
  );
  assert.equal(prepared.ok, true);
  if (prepared.ok) {
    const url = new URL(prepared.upstream.url);
    assert.equal(url.origin + url.pathname, "https://data.usajobs.gov/api/search");
    assert.equal(url.searchParams.get("Keyword"), "engineer");
    assert.equal(url.searchParams.get("Page"), "2");
    assert.equal(prepared.upstream.headers["authorization-key"], "key");
  }
  const invalid = usajobs.resolveRequest(
    { params: new URLSearchParams("keyword=&page=1") },
    usajobsCreds,
    { get: () => undefined },
  );
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.status, 400);

  const adzuna = feedProxyDescriptor("adzuna");
  assert.ok(adzuna);
  const adzunaCreds = { ADZUNA_APP_ID: "id", ADZUNA_APP_KEY: "secret" };
  const denied = adzuna.resolveRequest(
    { params: new URLSearchParams("country=gb&page=1") },
    adzunaCreds,
    { get: (name) => (name === "OWNER_ADZUNA_COUNTRIES" ? "us" : undefined) },
  );
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.status, 400);
    assert.match(denied.error, /not enabled/);
  }
  const malformedConfig = adzuna.resolveRequest(
    { params: new URLSearchParams("country=us&page=1") },
    adzunaCreds,
    { get: (name) => (name === "OWNER_ADZUNA_COUNTRIES" ? "USA" : undefined) },
  );
  assert.equal(malformedConfig.ok, false);
  if (!malformedConfig.ok) {
    assert.equal(malformedConfig.status, 503);
    assert.equal(malformedConfig.reason, "OWNER_ADZUNA_COUNTRIES");
  }
  const combined = adzuna.resolveRequest(
    { params: new URLSearchParams("country=us&page=1") },
    adzunaCreds,
    { get: (name) => (name === "OWNER_ADZUNA_COUNTRIES" ? "us, gb" : undefined) },
  );
  assert.equal(combined.ok, true);
});

test("scheduler provider limits are read from provider descriptors", async () => {
  const workday = PROVIDER_SCHEDULERS.find((descriptor) => descriptor.key === "workday");
  assert.ok(workday?.matchesHost);
  assert.equal(workday?.matchesHost("tenant.wd5.myworkdayjobs.com"), true);
  assert.equal(workday?.matchesHost("example.com"), false);
  const scheduler = new KeyedScheduler();
  const key = "ats:tenant.wd5.myworkdayjobs.com";
  scheduler.report(key, "ok");
  assert.equal(
    scheduler.stats().find((entry) => entry.key === key)?.limit,
    workday?.defaults.start,
    "the Workday host starts at the provider descriptor limit",
  );
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 8 }, () =>
      scheduler.run(key, async () => {
        peak = Math.max(peak, ++active);
        await new Promise((resolve) => setTimeout(resolve, 4));
        active--;
      }),
    ),
  );
  assert.ok(peak <= (workday?.defaults.max ?? 0), `Workday peaked at ${peak}`);
});

test("seed validators, health checks and board mappers are registered by provider hooks", () => {
  assert.deepEqual(Object.keys(SEED_HEALTH_CHECKERS).sort(), ["comeet", "hibob", "workday"]);
  assert.equal(SEED_VALIDATORS.comeet?.({ ident: "1.00A" }), "comeet entry needs its public company token");
  assert.equal(SEED_VALIDATORS.workday?.({ ident: "bad" }), "workday ident must be host/site");
  assert.equal(SEED_VALIDATORS.hibob?.({ ident: "Bad/Tenant" }), "hibob ident must be a tenant slug");
  assert.deepEqual(
    BOARD_COMPANY_MAPPERS.comeet?.({ name: "Example", ident: "1.00A", token: "token" }),
    { name: "Example", source: "comeet", ident: "1.00A", uid: "1.00A", token: "token" },
  );
  assert.equal(
    apiUrl({ name: "Example", source: "workday", slug: "example.wd1.myworkdayjobs.com/Site" }),
    "https://example.wd1.myworkdayjobs.com/wday/cxs/example/Site/jobs",
  );
});

test("all provider API URL builders are registered and consume shared roots", () => {
  const company = (
    source: string,
    fields: Record<string, string> = {},
  ) => ({ name: "Example", source, ...fields });
  const cases: [Parameters<typeof apiUrl>[0], string][] = [
    [company("comeet", { uid: "38.00A", token: "tok" }), "https://www.comeet.co/careers-api/2.0/company/38.00A/positions?token=tok&details=true"],
    [company("greenhouse", { slug: "example" }), "https://boards-api.greenhouse.io/v1/boards/example/jobs?content=true"],
    [company("lever", { slug: "example" }), "https://api.lever.co/v0/postings/example?mode=json"],
    [company("ashby", { slug: "example" }), "https://api.ashbyhq.com/posting-api/job-board/example?includeCompensation=true"],
    [company("workable", { slug: "example" }), "https://apply.workable.com/api/v1/widget/accounts/example?details=true"],
    [company("hibob", { slug: "example" }), "https://example.careers.hibob.com/api/job-ad"],
    [company("remoteok"), "https://remoteok.com/api"],
    [company("smartrecruiters", { slug: "example" }), "https://api.smartrecruiters.com/v1/companies/example/postings?limit=100"],
    [company("workday", { slug: "example.wd1.myworkdayjobs.com/Site" }), "https://example.wd1.myworkdayjobs.com/wday/cxs/example/Site/jobs"],
  ];
  assert.deepEqual(
    Object.keys(PROVIDER_API_URLS).sort(),
    cases.map(([entry]) => entry.source).sort(),
  );
  for (const [entry, expected] of cases) {
    assert.equal(apiUrl(entry), expected, entry.source);
  }
});

test("configureScheduler applies provider env overrides from descriptors", () => {
  const saved = {
    workday: process.env.WORKDAY_CONCURRENCY,
    search: process.env.SEARCH_CONCURRENCY,
  };
  process.env.WORKDAY_CONCURRENCY = "1";
  process.env.SEARCH_CONCURRENCY = "2";
  try {
    configureScheduler();
    scheduler.report("ats:tenant.wd5.myworkdayjobs.com", "ok");
    scheduler.report("search", "ok");
    scheduler.report("llm", "ok");
    const stats = scheduler.stats();
    assert.equal(stats.find((entry) => entry.key === "ats:tenant.wd5.myworkdayjobs.com")?.limit, 1);
    assert.equal(stats.find((entry) => entry.key === "search")?.limit, 2);
    assert.equal(stats.find((entry) => entry.key === "llm")?.limit, 4);
  } finally {
    if (saved.workday === undefined) delete process.env.WORKDAY_CONCURRENCY;
    else process.env.WORKDAY_CONCURRENCY = saved.workday;
    if (saved.search === undefined) delete process.env.SEARCH_CONCURRENCY;
    else process.env.SEARCH_CONCURRENCY = saved.search;
    configureScheduler();
  }
});
