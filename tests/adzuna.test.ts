import { test } from "node:test";
import assert from "node:assert/strict";
import { adzuna, mapResults } from "../src/engine/ingest/adzuna.ts";
import { envObject } from "../src/engine/util.ts";
import type { IngestCtx } from "../src/engine/ingest/types.ts";
import type { Market } from "../src/engine/config.ts";

const market: Market = {
  country: "US",
  currency: "USD",
  comp_period: "year",
  sources: {},
  clearance_patterns: [],
  exclude_title_patterns: [],
  city_aliases: {},
  currency_markers: { USD: ["$"] },
  remote_deny_regions: [],
  adzuna_country: "us",
};

const payload = {
  count: 2,
  results: [
    {
      title: "Engineering Manager, Mobile",
      company: { display_name: "Acme" },
      location: { display_name: "New York, NY" },
      redirect_url: "https://adzuna.example/1",
      description: "Lead a mobile team.",
      created: "2026-11-01T10:00:00Z",
      salary_min: 180000,
      salary_max: 220000,
    },
    {
      title: "Team Lead",
      company: { display_name: "Remote Co" },
      location: { display_name: "Remote" },
      redirect_url: "https://adzuna.example/2",
      description: "Fully distributed team.",
    },
    { title: "" },
  ],
};

test("mapResults maps the country feed into jobs", () => {
  const jobs = mapResults(payload, market);
  assert.equal(jobs.length, 2, "an untitled posting is skipped");
  assert.equal(jobs[0].title, "Engineering Manager, Mobile");
  assert.equal(jobs[0].company, "Acme");
  assert.deepEqual(jobs[0].locations, ["New York, NY"]);
  assert.equal(jobs[0].url, "https://adzuna.example/1");
});

test("mapResults turns an annual salary range into compensation", () => {
  const [job] = mapResults(payload, market);
  assert.equal(job.comp?.amount, 180000, "the lower bound is used");
  assert.equal(job.comp?.currency, "USD");
  assert.equal(job.comp?.period, "year");
});

test("mapResults detects a remote posting from its location", () => {
  const jobs = mapResults(payload, market);
  assert.equal(jobs[1].remote, true);
  assert.equal(jobs[0].remote, false);
});

test("mapResults ignores a salary that is not a real figure", () => {
  const tiny = mapResults(
    { results: [{ title: "Lead", company: { display_name: "X" }, salary_min: 5 }] },
    market,
  );
  assert.equal(tiny[0].comp, undefined);
});

test("mapResults tolerates a payload with no results", () => {
  assert.equal(mapResults({}, market).length, 0);
  assert.equal(mapResults(null, market).length, 0);
});

test("jobs carry the market country", () => {
  const [job] = mapResults(payload, market);
  assert.equal(job.country, "US");
});

const ENV_KEYS = ["ADZUNA_PROXY", "ADZUNA_APP_ID", "ADZUNA_APP_KEY", "ADZUNA_PAGES"] as const;

async function withEnv<T>(
  values: Partial<Record<(typeof ENV_KEYS)[number], string>>,
  run: () => Promise<T>,
): Promise<T> {
  const env = envObject();
  const before = new Map(ENV_KEYS.map((key) => [key, env[key]]));
  for (const key of ENV_KEYS) {
    if (values[key] === undefined) delete env[key];
    else env[key] = values[key];
  }
  try {
    return await run();
  } finally {
    for (const key of ENV_KEYS) {
      const value = before.get(key);
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  }
}

function context(warnings: string[] = []): IngestCtx {
  return { companies: [], market, keywords: [], warn: (msg) => warnings.push(msg) };
}

async function withFetch(
  handler: (input: string) => Response,
  run: () => Promise<void>,
): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    handler(String(input))) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("adzuna reads local credentials directly when no proxy is configured", async () => {
  await withEnv(
    { ADZUNA_APP_ID: "test-app", ADZUNA_APP_KEY: "test-key" },
    async () => {
      let called = "";
      await withFetch(
        (input) => {
          called = input;
          return new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
        async () => {
          const result = await adzuna.fetch(context());
          assert.equal(result.jobs.length, 2);
          assert.equal(result.errors.length, 0);
          const url = new URL(called);
          assert.equal(url.pathname, "/v1/api/jobs/us/search/1");
          assert.equal(url.searchParams.get("app_id"), "test-app");
          assert.equal(url.searchParams.get("app_key"), "test-key");
          assert.equal(url.searchParams.get("results_per_page"), "50");
          assert.equal(url.searchParams.get("content-type"), "application/json");
        },
      );
    },
  );
});

test("adzuna uses the Worker proxy when configured, without client keys", async () => {
  await withEnv({ ADZUNA_PROXY: "1" }, async () => {
    let called = "";
    await withFetch(
      (input) => {
        called = input;
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      async () => {
        const result = await adzuna.fetch(context());
        assert.equal(result.jobs.length, 2);
        assert.equal(result.errors.length, 0);
        assert.equal(called, "/api/adzuna?country=us&page=1");
      },
    );
  });
});

test("adzuna skips with a warning when credentials are missing", async () => {
  await withEnv({}, async () => {
    let called = false;
    const warnings: string[] = [];
    await withFetch(
      () => {
        called = true;
        return new Response("{}", { status: 200 });
      },
      async () => {
        const result = await adzuna.fetch(context(warnings));
        assert.deepEqual(result.jobs, []);
        assert.deepEqual(result.errors, []);
        assert.equal(called, false, "no request without credentials");
        assert.match(warnings.join(" "), /not configured; skipped/);
      },
    );
  });
});

test("adzuna skips with a warning when the Worker proxy is not configured", async () => {
  await withEnv({ ADZUNA_PROXY: "1" }, async () => {
    const warnings: string[] = [];
    await withFetch(
      () =>
        new Response(
          JSON.stringify({ error: "Adzuna is not configured", code: "feed_not_configured" }),
          {
            status: 503,
            headers: { "content-type": "application/json" },
          },
        ),
      async () => {
        const result = await adzuna.fetch(context(warnings));
        assert.deepEqual(result.jobs, []);
        assert.deepEqual(result.errors, []);
        assert.match(warnings.join(" "), /not configured; skipped/);
      },
    );
  });
});

test("adzuna records a proxy 503 upstream failure instead of skipping", async () => {
  await withEnv({ ADZUNA_PROXY: "1" }, async () => {
    const warnings: string[] = [];
    await withFetch(
      () =>
        new Response(JSON.stringify({ error: "adzuna HTTP 503" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      async () => {
        const result = await adzuna.fetch(context(warnings));
        assert.deepEqual(result.jobs, []);
        assert.equal(warnings.length, 0);
        assert.match(result.errors[0].message, /adzuna proxy HTTP 503/);
      },
    );
  });
});
