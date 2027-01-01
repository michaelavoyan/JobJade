import { test } from "node:test";
import { enabledSourceNames } from "../src/engine/ingest/index.ts";
import assert from "node:assert/strict";
import { ashby } from "../src/engine/ingest/ashby.ts";
import { greenhouse } from "../src/engine/ingest/greenhouse.ts";
import { lever } from "../src/engine/ingest/lever.ts";
import { remoteok } from "../src/engine/ingest/remoteok.ts";
import { workable } from "../src/engine/ingest/workable.ts";
import { hibob } from "../src/engine/ingest/hibob.ts";
import { parseWorkdaySlug, workday } from "../src/engine/ingest/workday.ts";
import { normalizeHibobTenant } from "../src/engine/ingest/hibob.ts";
import { apiUrl } from "../src/engine/ingest/endpoints.ts";
import { smartrecruiters } from "../src/engine/ingest/smartrecruiters.ts";
import { jooble } from "../src/engine/ingest/jooble.ts";
import { comeet } from "../src/engine/ingest/comeet.ts";
import { envObject } from "../src/engine/util.ts";
import type { IngestCtx } from "../src/engine/ingest/types.ts";
import type { Market } from "../src/engine/config.ts";

/**
 * Recorded shapes, not live calls: these tests must run offline and must fail
 * when a provider changes a field the adapter depends on.
 */

const market: Market = {
  country: "IL",
  currency: "ILS",
  comp_period: "month",
  sources: {},
  clearance_patterns: [],
  exclude_title_patterns: [],
  city_aliases: { "תל אביב": "Tel Aviv" },
  currency_markers: { ILS: ["₪"] },
  remote_deny_regions: [],
};

const ctx = (source: string, slug = "acme"): IngestCtx => ({
  companies: [{ name: "Acme", source, slug }],
  market,
  warn: () => {},
});

function respond(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/* ---------- Greenhouse ---------- */

const greenhouseFixture = {
  jobs: [
    {
      title: "Engineering Manager",
      location: { name: "Tel Aviv" },
      offices: [{ name: "R&D" }],
      absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
      content: "<p>Lead the platform team.</p><ul><li>Node</li></ul>",
      updated_at: "2026-02-03T09:00:00Z",
    },
    { title: "", location: { name: "Nowhere" } },
  ],
};

test("greenhouse maps a live-shaped posting", async (t) => {
  t.mock.method(globalThis, "fetch", async () => respond(greenhouseFixture));
  const result = await greenhouse.fetch(ctx("greenhouse"));

  assert.equal(result.errors.length, 0);
  assert.equal(result.jobs.length, 1, "the untitled posting is skipped");
  const [job] = result.jobs;
  assert.equal(job.title, "Engineering Manager");
  assert.equal(job.company, "Acme");
  assert.equal(job.url, "https://boards.greenhouse.io/acme/jobs/1");
  assert.equal(job.country, "IL");
  assert.ok(job.locations.includes("Tel Aviv"), "the location object is unwrapped");
  assert.ok(job.description.includes("Lead the platform team"));
  assert.ok(!job.description.includes("<p>"), "html is stripped");
});

test("greenhouse treats a valid empty board as zero jobs, not an error", async (t) => {
  t.mock.method(globalThis, "fetch", async () => respond({ jobs: [] }));
  const result = await greenhouse.fetch(ctx("greenhouse"));
  assert.equal(result.jobs.length, 0);
  assert.equal(result.errors.length, 0);
});

test("company adapters treat valid empty boards as zero jobs without errors", async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = (async () => respond({ jobs: [] })) as typeof fetch;
    assert.deepEqual(await greenhouse.fetch(ctx("greenhouse")), { jobs: [], errors: [] });
    assert.deepEqual(await ashby.fetch(ctx("ashby")), { jobs: [], errors: [] });

    globalThis.fetch = (async () => respond([])) as typeof fetch;
    assert.deepEqual(await lever.fetch(ctx("lever")), { jobs: [], errors: [] });
    const comeetCtx = {
      ...ctx("comeet"),
      companies: [{ name: "Acme", source: "comeet", uid: "72.006", token: "public-token" }],
    };
    assert.deepEqual(await comeet.fetch(comeetCtx), { jobs: [], errors: [] });

    globalThis.fetch = (async () => respond({ content: [] })) as typeof fetch;
    assert.deepEqual(await smartrecruiters.fetch(ctx("smartrecruiters", "example-name")), {
      jobs: [],
      errors: [],
    });

    globalThis.fetch = (async () => respond({ jobAdDetails: [] })) as typeof fetch;
    assert.deepEqual(await hibob.fetch(ctx("hibob", "example-name")), { jobs: [], errors: [] });
  } finally {
    globalThis.fetch = real;
  }
});

test("company adapters report malformed responses as errors, not empty boards", async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = (async () => respond({ unexpected: [] })) as typeof fetch;
    const gh = await greenhouse.fetch(ctx("greenhouse"));
    const ash = await ashby.fetch(ctx("ashby"));
    const sr = await smartrecruiters.fetch(ctx("smartrecruiters", "example-name"));
    const bob = await hibob.fetch(ctx("hibob", "example-name"));
    const comeetCtx = {
      ...ctx("comeet"),
      companies: [{ name: "Acme", source: "comeet", uid: "72.006", token: "public-token" }],
    };
    const com = await comeet.fetch(comeetCtx);
    assert.match(gh.errors[0]?.message ?? "", /invalid greenhouse response/);
    assert.match(ash.errors[0]?.message ?? "", /invalid ashby response/);
    assert.match(sr.errors[0]?.message ?? "", /invalid smartrecruiters response/);
    assert.match(bob.errors[0]?.message ?? "", /invalid hibob response/);
    assert.match(com.errors[0]?.message ?? "", /invalid comeet response/);

    globalThis.fetch = (async () => respond({ unexpected: [] })) as typeof fetch;
    const lev = await lever.fetch(ctx("lever"));
    assert.match(lev.errors[0]?.message ?? "", /invalid lever response/);
  } finally {
    globalThis.fetch = real;
  }
});

test("greenhouse turns a failed request into an error entry", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("ECONNRESET");
  });
  const result = await greenhouse.fetch(ctx("greenhouse"));
  assert.equal(result.jobs.length, 0);
  assert.match(result.errors[0].message, /Acme: ECONNRESET/);
});

/* ---------- Lever ---------- */

const leverFixture = [
  {
    text: "Backend Team Lead",
    categories: { location: "Herzliya" },
    hostedUrl: "https://jobs.lever.co/acme/1",
    descriptionPlain: "Own the API.",
    additionalPlain: "Hybrid, three days.",
    createdAt: 1767225600000,
  },
];

test("lever maps postings and converts its epoch timestamp", async (t) => {
  t.mock.method(globalThis, "fetch", async () => respond(leverFixture));
  const [job] = (await lever.fetch(ctx("lever"))).jobs;

  assert.equal(job.title, "Backend Team Lead");
  assert.equal(job.url, "https://jobs.lever.co/acme/1");
  assert.equal(job.postedAt, "2026-01-01T00:00:00.000Z");
  assert.ok(job.description.includes("Own the API"));
  assert.ok(job.description.includes("Hybrid"), "the additional block is kept");
  assert.equal(job.remote, false);
});

test("lever asks for json and the encoded slug", async (t) => {
  let seen = "";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    seen = url;
    return respond(leverFixture);
  });
  await lever.fetch(ctx("lever", "acme co"));
  assert.match(seen, /api\.lever\.co\/v0\/postings\/acme%20co\?mode=json/);
});

/* ---------- Ashby ---------- */

const ashbyFixture = {
  jobs: [
    {
      title: "Director of Engineering",
      location: "Tel Aviv",
      secondaryLocations: [{ location: "Herzliya" }],
      isRemote: false,
      jobUrl: "https://jobs.ashbyhq.com/acme/1",
      descriptionPlain: "Lead two groups.",
      publishedAt: "2026-03-04T08:00:00Z",
      compensationTierSummary: "₪40K - ₪55K",
    },
  ],
};

test("ashby maps a posting with compensation", async (t) => {
  t.mock.method(globalThis, "fetch", async () => respond(ashbyFixture));
  const [job] = (await ashby.fetch(ctx("ashby"))).jobs;

  assert.equal(job.title, "Director of Engineering");
  assert.ok(job.locations.includes("Herzliya"), "secondary locations are kept");
  assert.equal(job.comp?.amount, 40000);
  assert.equal(job.comp?.currency, "ILS");
  assert.equal(job.comp?.period, "month");
});

test("ashby reads tiered compensation when the summary is not a string", async (t) => {
  const tiered = {
    jobs: [
      {
        title: "EM",
        location: "Tel Aviv",
        isRemote: true,
        compensation: {
          compensationTiers: [
            {
              components: [{ minValue: 30000, currencyCode: "ILS", interval: "MONTH" }],
            },
          ],
        },
      },
    ],
  };
  t.mock.method(globalThis, "fetch", async () => respond(tiered));
  const [job] = (await ashby.fetch(ctx("ashby"))).jobs;
  assert.equal(job.comp?.amount, 30000);
  assert.equal(job.remote, true);
});

/* ---------- RemoteOK ---------- */

const remoteokFixture = [
  { legal: "See https://remoteok.com/api for terms" },
  {
    position: "Staff Engineer",
    company: "Globex",
    url: "https://remoteok.com/jobs/1",
    location: "Worldwide",
    description: "Distributed systems.",
    date: "2026-04-05T00:00:00Z",
  },
  { position: "", company: "Broken" },
];

test("remoteok skips the legal notice and keeps real postings", async (t) => {
  t.mock.method(globalThis, "fetch", async () => respond(remoteokFixture));
  const result = await remoteok.fetch(ctx("remoteok"));

  assert.equal(result.jobs.length, 1);
  const [job] = result.jobs;
  assert.equal(job.company, "Globex");
  assert.equal(job.title, "Staff Engineer");
  assert.equal(job.remote, true);
});

test("remoteok reports a network failure without throwing", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("ETIMEDOUT");
  });
  const result = await remoteok.fetch(ctx("remoteok"));
  assert.equal(result.jobs.length, 0);
  assert.match(result.errors[0].message, /ETIMEDOUT/);
});

test("a non-200 answer becomes an error, not a crash", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("nope", { status: 503, statusText: "Unavailable" }));
  const result = await ashby.fetch(ctx("ashby"));
  assert.equal(result.jobs.length, 0);
  assert.match(result.errors[0].message, /HTTP 503/);
});

/* ---------- Workable global feed ---------- */

test("Workable honors WORKABLE_MAX_PAGES", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  const before = env.WORKABLE_MAX_PAGES;
  env.WORKABLE_MAX_PAGES = "1";
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return respond({
      jobs: [
        {
          id: "job-1",
          title: "Engineering Manager",
          url: "https://jobs.workable.com/view/1",
          locations: ["Tel Aviv, Israel"],
          company: { title: "Example Name" },
        },
      ],
      nextPageToken: "next",
    });
  }) as typeof fetch;
  try {
    const result = await workable.fetch({
      ...ctx("workable"),
      companies: [],
      market: { ...market, country_names: ["Israel"] },
    });
    assert.equal(result.jobs.length, 1);
    assert.equal(calls, 1, "the page cap stops pagination");
  } finally {
    globalThis.fetch = real;
    if (before === undefined) delete env.WORKABLE_MAX_PAGES;
    else env.WORKABLE_MAX_PAGES = before;
  }
});

test("Workable fetches per-company widgets and dedupes feed overlap", async () => {
  const real = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    requests.push(url);
    if (url.includes("apply.workable.com/api/v1/widget/accounts/acme")) {
      return respond({
        jobs: [
          {
            title: "Engineering Manager",
            shortcode: "job-1",
            location: { city: "Tel Aviv", country: "Israel" },
            description: "<p>Lead.</p>",
            published_on: "2026-12-01T00:00:00Z",
          },
          {
            title: "Product Manager",
            shortcode: "job-2",
            location: { city: "Tel Aviv", country: "Israel" },
            workplace: "hybrid",
            requirements: "<ul><li>Product</li></ul>",
          },
        ],
      });
    }
    if (url.includes("jobs.workable.com/api/v1/jobs")) {
      return respond({
        jobs: [
          {
            id: "job-1",
            title: "Engineering Manager",
            url: "https://jobs.workable.com/view/1",
            description: "<p>Lead.</p>",
            locations: ["Tel Aviv, Israel"],
            location: { city: "Tel Aviv", countryName: "Israel" },
            company: { title: "Acme Ltd" },
          },
        ],
      });
    }
    return respond({ status: 404 });
  }) as typeof fetch;
  try {
    const result = await workable.fetch({
      ...ctx("workable", "acme"),
      market: { ...market, country_names: ["Israel"] },
    });
    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.jobs.map((job) => job.title).sort(), [
      "Engineering Manager",
      "Product Manager",
    ]);
    const product = result.jobs.find((job) => job.title === "Product Manager");
    assert.equal(product?.remote, false);
    assert.equal(product?.hybrid, true);
    assert.ok(requests.some((url) => url.includes("widget/accounts/acme")), "widget is fetched");
    assert.ok(requests.some((url) => url.includes("jobs.workable.com")), "feed is fetched");
  } finally {
    globalThis.fetch = real;
  }
});

test("Workable reports invalid widget responses and accepts empty widget boards", async () => {
  const real = globalThis.fetch;
  let widgetBody: unknown = { unexpected: true };
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes("apply.workable.com")) return respond(widgetBody);
    return respond({ jobs: [] });
  }) as typeof fetch;
  try {
    const invalid = await workable.fetch({
      ...ctx("workable", "acme"),
      market: { ...market, country_names: ["Israel"] },
    });
    assert.equal(invalid.jobs.length, 0);
    assert.equal(invalid.errors.length, 1);
    assert.match(invalid.errors[0].message, /invalid workable widget response/);

    widgetBody = { jobs: [] };
    const empty = await workable.fetch({
      ...ctx("workable", "acme"),
      market: { ...market, country_names: ["Israel"] },
    });
    assert.equal(empty.jobs.length, 0);
    assert.equal(empty.errors.length, 0);
  } finally {
    globalThis.fetch = real;
  }
});

test("Workable pages through the country feed", async () => {
  const real = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    seen.push(url);
    return respond(
      seen.length === 1
        ? {
            jobs: [
              {
                id: "job-1",
                title: "Engineering Manager",
                url: "https://jobs.workable.com/view/1",
                description: "<p>Lead.</p>",
                locations: ["Tel Aviv, Israel"],
                location: { city: "Tel Aviv", countryName: "Israel" },
                workplace: "hybrid",
                company: { title: "Example Name" },
                created: "2026-12-01T00:00:00Z",
              },
            ],
            nextPageToken: "next",
          }
        : { jobs: [] },
    );
  }) as typeof fetch;

  try {
    const full = { ...ctx("workable"), market: { ...market, country_names: ["Israel"] } };
    const result = await workable.fetch(full);
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0].company, "Example Name");
    assert.deepEqual(result.jobs[0].locations, ["Tel Aviv, Israel"]);
    assert.equal(result.jobs[0].remote, false);
    assert.equal(result.jobs[0].hybrid, true);
    assert.match(seen[0], /location=Israel/);
    assert.match(seen[1], /pageToken=next/);
    assert.equal(result.errors.length, 0);
  } finally {
    globalThis.fetch = real;
  }
});

/* ---------- HiBob ---------- */

test("HiBob reads a tenant with the company header", async () => {
  const real = globalThis.fetch;
  let header = "";
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    header = new Headers(init?.headers).get("companyidentifier") ?? "";
    return respond({
      jobAdDetails: [
        {
          id: "job-1",
          title: "Engineering Manager",
          description: "<p>Lead.</p>",
          country: "Israel",
          site: "Tel Aviv",
          workspaceType: "hybrid",
          publishedAt: "2026-12-01",
          postingLocations: [{ city: "Tel Aviv", country: "Israel" }],
        },
      ],
    });
  }) as typeof fetch;

  try {
    const result = await hibob.fetch(ctx("hibob", "example-name"));
    assert.equal(header, "example-name");
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0].url, "https://example-name.careers.hibob.com/jobs/job-1");
    assert.deepEqual(result.jobs[0].locations, ["Tel Aviv, Israel"]);
    assert.equal(result.jobs[0].remote, false);
    assert.equal(result.jobs[0].hybrid, true);
  } finally {
    globalThis.fetch = real;
  }
});

/* ---------- Workday ---------- */

test("Workday reads a board through its POST list and GET detail", async () => {
  const real = globalThis.fetch;
  const calls: { url: string; method: string; body: string }[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: String(init?.body ?? "") });
    if (method === "POST") {
      return respond({
        total: 2,
        jobPostings: [
          { title: "Engineering Manager", externalPath: "/job/Tel-Aviv/Manager_1", locationsText: "Tel Aviv, Israel" },
          { title: "Sales Lead", externalPath: "/job/Tel-Aviv/Sales_2", locationsText: "Tel Aviv, Israel" },
        ],
      });
    }
    return respond({
      jobPostingInfo: {
        title: "Engineering Manager",
        jobDescription: "<p>Lead the platform team.</p>",
        location: "Tel Aviv, Israel",
        startDate: "2026-12-01",
        externalUrl: "https://example.wd5.myworkdayjobs.com/ExampleCareers/job/Manager_1",
      },
    });
  }) as typeof fetch;

  try {
    const result = await workday.fetch(ctx("workday", "example.wd5.myworkdayjobs.com/ExampleCareers"));
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 2);
    assert.equal(result.jobs[0].title, "Engineering Manager");
    assert.equal(
      result.jobs[0].url,
      "https://example.wd5.myworkdayjobs.com/ExampleCareers/job/Manager_1",
    );
    assert.deepEqual(result.jobs[0].locations, ["Tel Aviv, Israel"]);
    assert.equal(result.jobs[0].postedAt, "2026-12-01");
    assert.ok(calls[0].method === "POST");
    assert.match(calls[0].url, /\/wday\/cxs\/example\/ExampleCareers\/jobs$/);
    assert.deepEqual(JSON.parse(calls[0].body), {
      appliedFacets: {},
      limit: 20,
      offset: 0,
      searchText: "",
    });
  } finally {
    globalThis.fetch = real;
  }
});

test("Workday rejects a board that is not a host and site pair", async () => {
  const result = await workday.fetch(ctx("workday", "example-careers"));
  assert.equal(result.jobs.length, 0);
  assert.match(result.errors[0].message, /bad board/);
  for (const bad of [
    "evil.example/ExampleCareers",
    "example.wd5.myworkdayjobs.com.evil.example/Site",
    "example.wd5.myworkdayjobs.com/..",
    "example.wd5.myworkdayjobs.com/a/b",
    "example.myworkdayjobs.com/ExampleCareers",
    "-example.wd5.myworkdayjobs.com/ExampleCareers",
    `${"a".repeat(64)}.wd5.myworkdayjobs.com/ExampleCareers`,
  ]) {
    assert.equal(parseWorkdaySlug(bad), null, bad);
  }
  assert.deepEqual(parseWorkdaySlug("example.wd5.myworkdayjobs.com/ExampleCareers"), {
    host: "example.wd5.myworkdayjobs.com",
    tenant: "example",
    site: "ExampleCareers",
  });
});

test("HiBob rejects malformed tenant slugs before constructing a hostname", async () => {
  const result = await hibob.fetch(ctx("hibob", "bad.example/slug"));
  assert.equal(result.jobs.length, 0);
  assert.match(result.errors[0].message, /invalid hibob tenant/);
});

/* ---------- SmartRecruiters ---------- */

test("SmartRecruiters maps a posting and reads its detail", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes("/postings/")) {
      return respond({
        jobAd: {
          sections: {
            companyDescription: { text: "Example Name builds things." },
            jobDescription: { text: "<p>Lead the platform team.</p>" },
            qualifications: { text: "<ul><li>Ten years</li></ul>" },
          },
        },
      });
    }
    return respond({
      totalFound: 1,
      content: [
        {
          id: "7440001",
          name: "Engineering Manager",
          releasedDate: "2026-12-01T00:00:00Z",
          location: {
            city: "Tel Aviv",
            country: "il",
            remote: false,
            hybrid: true,
            fullLocation: "Tel Aviv, Israel",
          },
        },
      ],
    });
  }) as typeof fetch;

  try {
    const result = await smartrecruiters.fetch(ctx("smartrecruiters", "example-name"));
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0].company, "Acme");
    assert.equal(result.jobs[0].url, "https://jobs.smartrecruiters.com/example-name/7440001");
    assert.match(result.jobs[0].description, /Lead the platform team/);
    assert.match(result.jobs[0].description, /Example Name builds things/);
    assert.deepEqual(result.jobs[0].locations, ["Tel Aviv, Israel"]);
    assert.equal(result.jobs[0].remote, false);
    assert.equal(result.jobs[0].hybrid, true);
  } finally {
    globalThis.fetch = real;
  }
});

test("SmartRecruiters does not deadlock when boards exceed the company scheduler limit", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = String(input);
    if (url.includes("/postings/")) {
      return respond({ jobAd: { sections: { jobDescription: { text: "Role details" } } } });
    }
    return respond({
      totalFound: 1,
      content: [
        {
          id: "1",
          name: "Engineering Manager",
          location: { fullLocation: "Tel Aviv, Israel" },
        },
      ],
    });
  });
  const companies = Array.from({ length: 45 }, (_, i) => ({
    name: `Example ${i}`,
    source: "smartrecruiters",
    slug: `example-${i}`,
  }));
  const result = await Promise.race([
    smartrecruiters.fetch({ companies, market, warn: () => {} }),
    new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 2_000)),
  ]);
  assert.notEqual(result, "timeout", "detail fetches must not starve the outer company slots");
  if (result !== "timeout") {
    assert.equal(result.jobs.length, 45);
    assert.equal(result.errors.length, 0);
  }
});

/* ---------- Jooble ---------- */

test("Jooble reads the plan's keywords for the market's country", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  env.JOOBLE_KEY = "test-key";
  let body: Record<string, unknown> = {};
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return respond({
      totalCount: 1,
      jobs: [
        {
          title: "Engineering Manager",
          company: "Example Name",
          location: "Tel Aviv",
          snippet: "<b>Lead</b> the platform team.",
          salary: "",
          link: "https://jooble.example/job/1",
          updated: "2026-12-01T00:00:00Z",
        },
      ],
    });
  }) as typeof fetch;

  try {
    const result = await jooble.fetch({
      ...ctx("jooble"),
      market: { ...market, country_names: ["Israel"] },
      keywords: ["engineering management"],
    });
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 1);
    assert.equal(body.keywords, "engineering management");
    assert.equal(body.location, "Israel");
    assert.equal(result.jobs[0].company, "Example Name");
    assert.equal(result.jobs[0].source, "jooble");
  } finally {
    delete env.JOOBLE_KEY;
    globalThis.fetch = real;
  }
});

test("Jooble skips with a warning without its key, and still requires plan keywords", async () => {
  const env = envObject();
  delete env.JOOBLE_KEY;
  delete env.JOOBLE_PROXY;
  const warnings: string[] = [];
  const withoutKey = await jooble.fetch({ ...ctx("jooble"), warn: (message) => warnings.push(message) });
  assert.equal(withoutKey.jobs.length, 0);
  assert.equal(withoutKey.errors.length, 0);
  assert.match(warnings.join(" "), /not configured; skipped/);

  env.JOOBLE_KEY = "test-key";
  try {
    const withoutKeywords = await jooble.fetch(ctx("jooble"));
    assert.equal(withoutKeywords.jobs.length, 0);
    assert.match(withoutKeywords.errors[0].message, /no plan keywords/);
  } finally {
    delete env.JOOBLE_KEY;
  }
});

test("Jooble uses the Worker proxy in hosted mode and never sends a client key", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  const before = { key: env.JOOBLE_KEY, proxy: env.JOOBLE_PROXY };
  delete env.JOOBLE_KEY;
  env.JOOBLE_PROXY = "1";
  let called = "";
  let body: Record<string, unknown> = {};
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    called = String(input);
    body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return respond({
      jobs: [
        {
          title: "Engineering Manager",
          company: "Example Name",
          location: "United States",
          snippet: "Lead the team.",
          link: "https://jooble.example/job/2",
          updated: "2026-12-01T00:00:00Z",
        },
      ],
    });
  }) as typeof fetch;
  try {
    const result = await jooble.fetch({
      ...ctx("jooble"),
      market: { ...market, country_names: ["United States"] },
      keywords: ["engineering management"],
    });
    assert.equal(called, "/api/jooble");
    assert.equal(body.keywords, "engineering management");
    assert.equal(body.location, "United States");
    assert.equal(body.page, 1);
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0].source, "jooble");
  } finally {
    if (before.key === undefined) delete env.JOOBLE_KEY;
    else env.JOOBLE_KEY = before.key;
    if (before.proxy === undefined) delete env.JOOBLE_PROXY;
    else env.JOOBLE_PROXY = before.proxy;
    globalThis.fetch = real;
  }
});

test("Jooble skips with a warning when the Worker proxy is not configured", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  const before = { key: env.JOOBLE_KEY, proxy: env.JOOBLE_PROXY };
  delete env.JOOBLE_KEY;
  env.JOOBLE_PROXY = "1";
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ error: "Jooble is not configured", code: "feed_not_configured" }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      },
    )) as typeof fetch;
  const warnings: string[] = [];
  try {
    const result = await jooble.fetch({
      ...ctx("jooble"),
      market: { ...market, country_names: ["United States"] },
      keywords: ["engineering management"],
      warn: (message) => warnings.push(message),
    });
    assert.equal(result.jobs.length, 0);
    assert.equal(result.errors.length, 0);
    assert.match(warnings.join(" "), /not configured; skipped/);
  } finally {
    if (before.key === undefined) delete env.JOOBLE_KEY;
    else env.JOOBLE_KEY = before.key;
    if (before.proxy === undefined) delete env.JOOBLE_PROXY;
    else env.JOOBLE_PROXY = before.proxy;
    globalThis.fetch = real;
  }
});

test("Jooble records a proxy 503 upstream failure instead of skipping", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  const before = { key: env.JOOBLE_KEY, proxy: env.JOOBLE_PROXY };
  delete env.JOOBLE_KEY;
  env.JOOBLE_PROXY = "1";
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "jooble HTTP 503" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  const warnings: string[] = [];
  try {
    const result = await jooble.fetch({
      ...ctx("jooble"),
      keywords: ["engineering management"],
      warn: (message) => warnings.push(message),
    });
    assert.equal(result.jobs.length, 0);
    assert.equal(warnings.length, 0);
    assert.match(result.errors[0].message, /jooble proxy HTTP 503/);
  } finally {
    if (before.key === undefined) delete env.JOOBLE_KEY;
    else env.JOOBLE_KEY = before.key;
    if (before.proxy === undefined) delete env.JOOBLE_PROXY;
    else env.JOOBLE_PROXY = before.proxy;
    globalThis.fetch = real;
  }
});

test("a market can turn a keyless adapter off explicitly", () => {
  const market = {
    country: "IL",
    sources: { smartrecruiters: { enabled: false }, workday: { enabled: false } },
  } as never;
  assert.deepEqual(enabledSourceNames(market), []);
});

test("every platform the market enables is read", () => {
  const market = {
    country: "IL",
    sources: {
      greenhouse: { enabled: true },
      lever: { enabled: true },
      remoteok: { enabled: true },
      ashby: { enabled: false },
    },
  } as never;

  // No allow-list argument exists: a run cannot be narrowed to one platform.
  // The adapters that need no key run unless the market turns them off.
  assert.deepEqual(enabledSourceNames(market), [
    "greenhouse",
    "lever",
    "remoteok",
    "smartrecruiters",
    "workday",
  ]);
});

test("SmartRecruiters keeps collected postings when a later page fails", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  const before = {
    details: env.SMART_RECRUITERS_DETAILS,
    pages: env.SMART_RECRUITERS_MAX_PAGES,
  };
  env.SMART_RECRUITERS_DETAILS = "0";
  env.SMART_RECRUITERS_MAX_PAGES = "2";
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    const offset = Number(new URL(url).searchParams.get("offset") ?? 0);
    if (offset > 0) {
      return new Response(JSON.stringify({ error: "down" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return respond({
      totalFound: 150,
      content: Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        name: `Engineering Manager ${i}`,
        location: { fullLocation: "Tel Aviv, Israel" },
      })),
    });
  }) as typeof fetch;
  try {
    const result = await smartrecruiters.fetch(ctx("smartrecruiters", "example-name"));
    assert.equal(result.jobs.length, 100, "first page is preserved");
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0].message, /HTTP 500/);
  } finally {
    globalThis.fetch = real;
    if (before.details === undefined) delete env.SMART_RECRUITERS_DETAILS;
    else env.SMART_RECRUITERS_DETAILS = before.details;
    if (before.pages === undefined) delete env.SMART_RECRUITERS_MAX_PAGES;
    else env.SMART_RECRUITERS_MAX_PAGES = before.pages;
  }
});

test("SmartRecruiters skips detail requests for postings outside the market", async (t) => {
  const detailUrls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = String(input);
    if (url.includes("/postings/")) {
      detailUrls.push(url);
      return respond({ jobAd: { sections: { jobDescription: { text: "Role details" } } } });
    }
    return respond({
      totalFound: 3,
      content: [
        {
          id: "1",
          name: "Engineering Manager",
          location: { fullLocation: "Tel Aviv, Israel" },
        },
        {
          id: "2",
          name: "Sales Manager",
          location: { fullLocation: "London, England, UK" },
        },
        {
          id: "3",
          name: "Remote Manager",
          location: { fullLocation: "London, England, UK", remote: true },
        },
      ],
    });
  });
  const result = await smartrecruiters.fetch(ctx("smartrecruiters", "example-name"));
  assert.equal(result.errors.length, 0);
  assert.equal(detailUrls.length, 1);
  assert.ok(detailUrls.some((url) => url.endsWith("/1")), "in-market posting detail is fetched");
  assert.ok(
    !detailUrls.some((url) => url.endsWith("/3")),
    "foreign remote posting detail is skipped too",
  );
  assert.ok(!detailUrls.some((url) => url.endsWith("/2")), "foreign posting detail is skipped");
  const foreign = result.jobs.find((job) => job.title === "Sales Manager");
  assert.equal(foreign?.description, "");
});

test("SmartRecruiters pages through postings and honors configurable detail limits", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  const before = {
    details: env.SMART_RECRUITERS_DETAILS,
    pages: env.SMART_RECRUITERS_MAX_PAGES,
  };
  env.SMART_RECRUITERS_DETAILS = "1";
  env.SMART_RECRUITERS_MAX_PAGES = "2";
  const offsets: number[] = [];
  const details: string[] = [];
  const posting = (id: number) => ({
    id: String(id),
    name: `Engineering Manager ${id}`,
    location: { fullLocation: "Tel Aviv, Israel" },
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes("/postings/")) {
      details.push(url);
      return respond({ jobAd: { sections: { jobDescription: { text: "Role details" } } } });
    }
    const offset = Number(new URL(url).searchParams.get("offset") ?? 0);
    offsets.push(offset);
    if (offset === 0) {
      return respond({ totalFound: 101, content: Array.from({ length: 100 }, (_, i) => posting(i)) });
    }
    return respond({ totalFound: 101, content: [posting(100)] });
  }) as typeof fetch;
  try {
    const result = await smartrecruiters.fetch(ctx("smartrecruiters", "example-name"));
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 101);
    assert.deepEqual(offsets, [0, 100]);
    assert.equal(details.length, 1, "detail requests honor SMART_RECRUITERS_DETAILS");
  } finally {
    globalThis.fetch = real;
    if (before.details === undefined) delete env.SMART_RECRUITERS_DETAILS;
    else env.SMART_RECRUITERS_DETAILS = before.details;
    if (before.pages === undefined) delete env.SMART_RECRUITERS_MAX_PAGES;
    else env.SMART_RECRUITERS_MAX_PAGES = before.pages;
  }
});

test("Workday asks for the market country and skips foreign details", async () => {
  const real = globalThis.fetch;
  const posts: string[] = [];
  const details: string[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { searchText?: string };
      assert.equal(body.searchText, "Israel");
      return respond({
        total: 5,
        jobPostings: [
          { title: "Engineering Manager", externalPath: "/job/Tel-Aviv/Manager_1", locationsText: "Tel Aviv, Israel" },
          { title: "Foreign Role", externalPath: "/job/London/Foreign_1", locationsText: "London, United Kingdom" },
          { title: "Remote Role", externalPath: "/job/Remote/Remote_1", locationsText: "Remote, United States" },
          { title: "Generic Remote", externalPath: "/job/Remote/Generic_1", locationsText: "Remote" },
          { title: "Unknown Location", externalPath: "/job/Unknown/Unknown_1", locationsText: "" },
        ],
      });
    }
    details.push(url);
    return respond({
      jobPostingInfo: {
        title: "Engineering Manager",
        jobDescription: "<p>Lead the platform team.</p>",
        location: "Tel Aviv, Israel",
        startDate: "2026-12-01",
        externalUrl: "https://example.wd5.myworkdayjobs.com/ExampleCareers/job/Manager_1",
      },
    });
  }) as typeof fetch;
  try {
    const marketWithNames = { ...market, country_names: ["Israel"] };
    const result = await workday.fetch({
      ...ctx("workday", "example.wd5.myworkdayjobs.com/ExampleCareers"),
      market: marketWithNames,
    });
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 3, "foreign and foreign-remote postings are not emitted");
    assert.deepEqual(result.jobs.map((job) => job.title), [
      "Engineering Manager",
      "Generic Remote",
      "Unknown Location",
    ]);
    assert.equal(details.length, 3, "details are fetched only for in-country/unknown summaries");
    assert.ok(!details.some((url) => url.includes("Foreign_1")));
    assert.ok(details.some((url) => url.includes("Manager_1")));
    assert.ok(!details.some((url) => url.includes("Remote_1")), "foreign remote detail is skipped");
    assert.ok(details.some((url) => url.includes("Generic_1")), "generic remote detail stays unknown");
    assert.ok(details.some((url) => url.includes("Unknown_1")), "empty location detail stays unknown");
  } finally {
    globalThis.fetch = real;
  }
});

test("Workday caps defaults at 20 pages and 400 details", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  const before = { pages: env.WORKDAY_PAGES, details: env.WORKDAY_DETAILS };
  delete env.WORKDAY_PAGES;
  delete env.WORKDAY_DETAILS;
  const offsets: number[] = [];
  const details: string[] = [];
  const postings = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      title: `Role ${start + i}`,
      externalPath: `/job/Tel-Aviv/Role_${start + i}`,
      locationsText: "Tel Aviv, Israel",
    }));
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET") === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { offset?: number };
      const offset = body.offset ?? 0;
      offsets.push(offset);
      return respond({ total: 405, jobPostings: postings(offset, 20) });
    }
    details.push(url);
    return respond({ jobPostingInfo: { title: "Role", location: "Tel Aviv, Israel" } });
  }) as typeof fetch;
  try {
    const result = await workday.fetch({
      ...ctx("workday", "example.wd5.myworkdayjobs.com/ExampleCareers"),
      market: { ...market, country_names: ["Israel"] },
    });
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 400);
    assert.equal(offsets.length, 20);
    assert.equal(offsets[0], 0);
    assert.equal(offsets[19], 380);
    assert.equal(details.length, 400);
  } finally {
    globalThis.fetch = real;
    if (before.pages === undefined) delete env.WORKDAY_PAGES;
    else env.WORKDAY_PAGES = before.pages;
    if (before.details === undefined) delete env.WORKDAY_DETAILS;
    else env.WORKDAY_DETAILS = before.details;
  }
});

test("Workday honors WORKDAY_PAGES and WORKDAY_DETAILS caps", async () => {
  const real = globalThis.fetch;
  const env = envObject();
  const before = { pages: env.WORKDAY_PAGES, details: env.WORKDAY_DETAILS };
  env.WORKDAY_PAGES = "2";
  env.WORKDAY_DETAILS = "2";
  const offsets: number[] = [];
  const details: string[] = [];
  const postings = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      title: `Role ${start + i}`,
      externalPath: `/job/Tel-Aviv/Role_${start + i}`,
      locationsText: "Tel Aviv, Israel",
    }));
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET") === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { offset?: number };
      const offset = body.offset ?? 0;
      offsets.push(offset);
      return respond({
        total: 45,
        jobPostings: offset < 40 ? postings(offset, 20) : postings(40, 5),
      });
    }
    details.push(url);
    return respond({ jobPostingInfo: { title: "Role", location: "Tel Aviv, Israel" } });
  }) as typeof fetch;
  try {
    const result = await workday.fetch({
      ...ctx("workday", "example.wd5.myworkdayjobs.com/ExampleCareers"),
      market: { ...market, country_names: ["Israel"] },
    });
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 40);
    assert.deepEqual(offsets, [0, 20]);
    assert.equal(details.length, 2);
  } finally {
    globalThis.fetch = real;
    if (before.pages === undefined) delete env.WORKDAY_PAGES;
    else env.WORKDAY_PAGES = before.pages;
    if (before.details === undefined) delete env.WORKDAY_DETAILS;
    else env.WORKDAY_DETAILS = before.details;
  }
});

test("Workday treats a valid empty market result as no postings, not an error", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { searchText?: string };
    assert.equal(body.searchText, "Israel");
    return respond({ total: 0, jobPostings: [] });
  }) as typeof fetch;
  try {
    const result = await workday.fetch({
      ...ctx("workday", "example.wd5.myworkdayjobs.com/ExampleCareers"),
      market: { ...market, country_names: ["Israel"] },
    });
    assert.deepEqual(result.jobs, []);
    assert.deepEqual(result.errors, []);
  } finally {
    globalThis.fetch = real;
  }
});


test("HiBob tenant normalization enforces DNS-label bounds", () => {
  assert.equal(normalizeHibobTenant("Example-Co"), "example-co");
  for (const bad of ["-bad", "bad-", "a".repeat(64), "bad.slug", "bad/slug", ""]) {
    assert.equal(normalizeHibobTenant(bad), null, bad);
  }
});


test("apiUrl uses canonical Workday and HiBob locator validation", () => {
  assert.equal(
    apiUrl({ name: "Example", source: "workday", slug: "example.wd5.myworkdayjobs.com/ExampleCareers" }),
    "https://example.wd5.myworkdayjobs.com/wday/cxs/example/ExampleCareers/jobs",
  );
  assert.equal(apiUrl({ name: "Example", source: "workday", slug: "example.wd5.myworkdayjobs.com/.." }), "");
  assert.equal(apiUrl({ name: "Example", source: "workday", slug: "example.myworkdayjobs.com/Site" }), "");
  assert.equal(apiUrl({ name: "Example", source: "hibob", slug: "Example-Co" }), "https://example-co.careers.hibob.com/api/job-ad");
  assert.equal(apiUrl({ name: "Example", source: "hibob", slug: "-bad" }), "");
});
