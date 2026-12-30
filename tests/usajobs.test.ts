import { test } from "node:test";
import assert from "node:assert/strict";
import { mapResults, usajobs } from "../src/engine/ingest/usajobs.ts";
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
};

const payload = {
  SearchResult: {
    SearchResultItems: [
      {
        MatchedObjectDescriptor: {
          PositionTitle: "IT Specialist (Security)",
          OrganizationName: "Example Agency",
          DepartmentName: "Example Department",
          PositionLocation: [{ LocationName: "Washington, DC" }, { LocationName: "Remote" }],
          ApplyURI: ["https://usajobs.example/apply/1"],
          PositionURI: "https://usajobs.example/position/1",
          PositionRemuneration: [
            {
              MinimumRange: "100000",
              MaximumRange: "140000",
              RateIntervalCode: "Per Year",
              Description: "Per Year",
            },
          ],
          PublicationStartDate: "2026-11-01T00:00:00Z",
          QualificationSummary: "Qualification summary",
          UserArea: {
            Details: {
              JobSummary: "Job summary",
              MajorDuties: "Major duties",
              Requirements: "Requirements",
              WhoMayApply: { Name: "United States Citizens", Code: "15514" },
            },
          },
        },
      },
      {
        MatchedObjectDescriptor: {
          PositionTitle: "Hourly Role",
          OrganizationName: "Example Office",
          ApplyURI: "https://usajobs.example/apply/hourly",
          PositionLocation: [{ LocationName: "New York, NY" }],
          PositionRemuneration: [
            { MinimumRange: "25", MaximumRange: "30", RateIntervalCode: "Per Hour" },
          ],
        },
      },
      { MatchedObjectDescriptor: { PositionTitle: "" } },
    ],
  },
};

test("USAJOBS maps federal announcements into jobs", () => {
  const jobs = mapResults(payload, market);
  assert.equal(jobs.length, 2, "untitled announcements are skipped");
  const [job, hourly] = jobs;
  assert.equal(job.title, "IT Specialist (Security)");
  assert.equal(job.company, "Example Agency");
  assert.deepEqual(job.locations, ["Washington, DC"]);
  assert.equal(job.url, "https://usajobs.example/apply/1");
  assert.equal(job.remote, true);
  assert.equal(job.postedAt, "2026-11-01T00:00:00Z");
  assert.match(job.description, /Qualification summary/);
  assert.match(job.description, /Job summary/);
  assert.match(job.description, /Major duties/);
  assert.match(job.description, /Requirements/);
  assert.match(job.description, /United States Citizens/);
  assert.equal(job.comp?.amount, 100000);
  assert.equal(job.comp?.currency, "USD");
  assert.equal(job.comp?.period, "year");
  assert.equal(hourly.comp?.period, "hour");
  assert.equal(hourly.remote, false);
});

test("USAJOBS tolerates malformed or empty responses", () => {
  assert.equal(mapResults(null, market).length, 0);
  assert.equal(mapResults({}, market).length, 0);
  assert.equal(mapResults({ SearchResult: { SearchResultItems: "no" } }, market).length, 0);
});

test("USAJOBS skips rows without a title or URL and detects remote flags", () => {
  const jobs = mapResults(
    {
      SearchResult: {
        SearchResultItems: [
          { MatchedObjectDescriptor: { PositionTitle: "", PositionURI: "https://usajobs.example/a" } },
          { MatchedObjectDescriptor: { PositionTitle: "No URL", OrganizationName: "Example" } },
          {
            MatchedObjectDescriptor: {
              PositionTitle: "Remote Role",
              OrganizationName: "Example Agency",
              PositionURI: "https://usajobs.example/position/remote",
              RemoteIndicator: "Yes",
              PositionLocation: [{ LocationName: "Denver, CO" }],
              PositionRemuneration: [
                { MinimumRange: "0", MaximumRange: "120000", RateIntervalCode: "Per Year" },
              ],
            },
          },
          {
            MatchedObjectDescriptor: {
              PositionTitle: "Details Remote Role",
              DepartmentName: "Example Department",
              ApplyURI: "https://usajobs.example/apply/details",
              PositionLocation: [{ CityName: "Austin", CountrySubdivisionCode: "TX" }],
              UserArea: { Details: { RemoteIndicator: true } },
            },
          },
          {
            MatchedObjectDescriptor: {
              PositionTitle: "Monthly Role",
              OrganizationName: "Example Office",
              PositionURI: "https://usajobs.example/position/monthly",
              PositionLocationDisplay: "Anywhere in the U.S. (remote job)",
              PositionRemuneration: [{ MinimumRange: "4000", RateIntervalCode: "PM" }],
            },
          },
          {
            MatchedObjectDescriptor: {
              PositionTitle: "Daily Rate Role",
              OrganizationName: "Example Office",
              PositionURI: "https://usajobs.example/position/daily",
              PositionRemuneration: [{ MinimumRange: "250", RateIntervalCode: "PD" }],
            },
          },
          {
            MatchedObjectDescriptor: {
              PositionTitle: "Unsupported Interval",
              OrganizationName: "Example Office",
              PositionURI: "https://usajobs.example/position/unsupported",
              PositionRemuneration: [{ MinimumRange: "2500", RateIntervalCode: "BW" }],
            },
          },
        ],
      },
    },
    market,
  );
  assert.equal(jobs.length, 5, "rows without a title or URL are skipped");
  assert.equal(jobs[0].url, "https://usajobs.example/position/remote");
  assert.equal(jobs[0].remote, true);
  assert.equal(jobs[0].comp?.amount, 120000, "the maximum is used when the minimum is zero");
  assert.equal(jobs[1].company, "Example Department");
  assert.equal(jobs[1].url, "https://usajobs.example/apply/details");
  assert.equal(jobs[1].remote, true);
  assert.deepEqual(jobs[1].locations, ["Austin, TX"]);
  assert.equal(jobs[2].remote, true);
  assert.equal(jobs[2].comp?.period, "month");
  assert.equal(jobs[3].comp?.period, "day");
  assert.equal(jobs[4].comp, undefined, "unknown pay intervals are skipped");
});

const ENV_KEYS = [
  "USAJOBS_PROXY",
  "USAJOBS_API_KEY",
  "USAJOBS_USER_AGENT",
  "USAJOBS_PAGES",
] as const;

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

function context(overrides: Partial<IngestCtx> = {}): IngestCtx {
  return {
    companies: [],
    market,
    keywords: ["security engineer"],
    warn: () => undefined,
    ...overrides,
  };
}

async function withFetch(
  handler: (input: string, init?: RequestInit) => Response,
  run: () => Promise<void>,
): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init)) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("USAJOBS reads local credentials directly when no proxy is configured", async () => {
  await withEnv(
    { USAJOBS_API_KEY: "test-key", USAJOBS_USER_AGENT: "ops@example.test", USAJOBS_PAGES: "1" },
    async () => {
      let called = "";
      let headers = new Headers();
      let redirect: RequestInit["redirect"] | undefined;
      await withFetch(
        (input, init) => {
          called = input;
          headers = new Headers(init?.headers);
          redirect = init?.redirect;
          return new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
        async () => {
          const result = await usajobs.fetch(context());
          assert.equal(result.jobs.length, 2);
          assert.equal(result.errors.length, 0);
          const url = new URL(called);
          assert.equal(url.origin + url.pathname, "https://data.usajobs.gov/api/search");
          assert.equal(url.searchParams.get("Keyword"), "security engineer");
          assert.equal(url.searchParams.get("Page"), "1");
          assert.equal(url.searchParams.get("ResultsPerPage"), "100");
          assert.equal(url.searchParams.get("WhoMayApply"), "public");
          assert.equal(url.searchParams.get("Fields"), "Full");
          assert.equal(headers.get("authorization-key"), "test-key");
          assert.equal(headers.get("user-agent"), "ops@example.test");
          assert.equal(redirect, "manual", "local credentials are not forwarded across redirects");
        },
      );
    },
  );
});

test("USAJOBS uses the Worker proxy when configured, without client keys", async () => {
  await withEnv({ USAJOBS_PROXY: "1", USAJOBS_PAGES: "1" }, async () => {
    const called: string[] = [];
    await withFetch(
      (input) => {
        called.push(input);
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      async () => {
        const result = await usajobs.fetch(context({ keywords: ["security", "cloud"] }));
        assert.equal(result.jobs.length, 2);
        assert.deepEqual(called, [
          "/api/usajobs?keyword=security&page=1",
          "/api/usajobs?keyword=cloud&page=1",
        ]);
      },
    );
  });
});

test("USAJOBS skips with a warning when credentials are missing or the proxy is unconfigured", async () => {
  await withEnv({}, async () => {
    const warnings: string[] = [];
    const result = await usajobs.fetch(context({ warn: (message) => warnings.push(message) }));
    assert.equal(result.jobs.length, 0);
    assert.match(warnings.join(" "), /credentials are not configured/);
  });
  await withEnv({ USAJOBS_PROXY: "1" }, async () => {
    const warnings: string[] = [];
    await withFetch(
      () =>
        new Response(
          JSON.stringify({ error: "USAJOBS is not configured", code: "feed_not_configured" }),
          {
            status: 503,
            headers: { "content-type": "application/json" },
          },
        ),
      async () => {
        const result = await usajobs.fetch(context({ warn: (message) => warnings.push(message) }));
        assert.equal(result.jobs.length, 0);
        assert.match(warnings.join(" "), /USAJOBS is not configured/);
      },
    );
  });
});

test("USAJOBS only runs for the US market and requires plan keywords", async () => {
  await withEnv({ USAJOBS_PROXY: "1" }, async () => {
    const warnings: string[] = [];
    let called = false;
    await withFetch(
      () => {
        called = true;
        return new Response("{}", { status: 200 });
      },
      async () => {
        const nonUs = await usajobs.fetch(
          context({
            market: { ...market, country: "IL" },
            warn: (message) => warnings.push(message),
          }),
        );
        assert.equal(nonUs.jobs.length, 0);
        assert.match(warnings.join(" "), /US-only/);
        const noKeywords = await usajobs.fetch(context({ keywords: [] }));
        assert.equal(noKeywords.jobs.length, 0);
        assert.deepEqual(noKeywords.errors, [{ source: "usajobs", message: "no plan keywords" }]);
      },
    );
    assert.equal(called, false);
  });
});

test("USAJOBS records page errors and stops paging on a short page", async () => {
  await withEnv({ USAJOBS_PROXY: "1", USAJOBS_PAGES: "3" }, async () => {
    let calls = 0;
    await withFetch(
      () => {
        calls++;
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      async () => {
        const result = await usajobs.fetch(context({ keywords: ["security"] }));
        assert.equal(result.jobs.length, 2);
        assert.equal(calls, 1, "a short page ends pagination");
      },
    );
    await withFetch(
      () => new Response("down", { status: 500 }),
      async () => {
        const result = await usajobs.fetch(context({ keywords: ["security"] }));
        assert.equal(result.jobs.length, 0);
        assert.match(result.errors[0].message, /usajobs proxy HTTP 500/);
      },
    );
  });
});

test("USAJOBS records an upstream 503 as a page error, not a missing proxy secret", async () => {
  await withEnv({ USAJOBS_PROXY: "1", USAJOBS_PAGES: "1" }, async () => {
    const warnings: string[] = [];
    await withFetch(
      () =>
        new Response(JSON.stringify({ error: "usajobs HTTP 503" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      async () => {
        const result = await usajobs.fetch(
          context({ warn: (message) => warnings.push(message) }),
        );
        assert.equal(result.jobs.length, 0);
        assert.equal(warnings.length, 0);
        assert.match(result.errors[0].message, /usajobs proxy HTTP 503/);
      },
    );
  });
});

test("USAJOBS fetches the next page when a full raw page contains a malformed row", async () => {
  const pageOne = {
    SearchResult: {
      SearchResultItems: Array.from({ length: 100 }, (_, index) =>
        index === 50
          ? { MatchedObjectDescriptor: { PositionTitle: "" } }
          : {
              MatchedObjectDescriptor: {
                PositionTitle: `Role ${index}`,
                OrganizationName: "Example Agency",
                PositionURI: `https://usajobs.example/position/${index}`,
              },
            },
      ),
    },
  };
  const pageTwo = {
    SearchResult: {
      SearchResultItems: [
        {
          MatchedObjectDescriptor: {
            PositionTitle: "Page 2 Role",
            OrganizationName: "Example Agency",
            PositionURI: "https://usajobs.example/position/page-2",
          },
        },
      ],
    },
  };
  await withEnv({ USAJOBS_PROXY: "1", USAJOBS_PAGES: "2" }, async () => {
    let calls = 0;
    await withFetch(
      () => {
        calls++;
        return new Response(JSON.stringify(calls === 1 ? pageOne : pageTwo), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      async () => {
        const result = await usajobs.fetch(context({ keywords: ["security"] }));
        assert.equal(calls, 2, "a malformed row on a full raw page does not stop page 2");
        assert.equal(result.jobs.length, 100);
        assert.ok(result.jobs.some((job) => job.title === "Page 2 Role"));
        assert.equal(result.errors.length, 0);
      },
    );
  });
});

test("USAJOBS pages through full pages, dedupes overlap and caps the page count", async () => {
  const fullPage = {
    SearchResult: {
      SearchResultItems: Array.from({ length: 100 }, (_, index) => ({
        MatchedObjectDescriptor: {
          PositionTitle: `Role ${index}`,
          OrganizationName: "Example Agency",
          PositionURI: `https://usajobs.example/position/${index}`,
          PositionLocation: [{ LocationName: "Washington, DC" }],
        },
      })),
    },
  };
  await withEnv({ USAJOBS_PROXY: "1", USAJOBS_PAGES: "99" }, async () => {
    let calls = 0;
    await withFetch(
      () => {
        calls++;
        return new Response(JSON.stringify(fullPage), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      async () => {
        const result = await usajobs.fetch(context({ keywords: ["security"] }));
        assert.equal(calls, 5, "USAJOBS_PAGES is capped at five");
        assert.equal(result.jobs.length, 100, "overlapping pages are deduped");
        assert.equal(result.errors.length, 0);
      },
    );
  });
});
