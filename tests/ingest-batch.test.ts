import { test } from "node:test";
import assert from "node:assert/strict";
import { collect } from "../src/engine/ingest/index.ts";
import { workable } from "../src/engine/ingest/workable.ts";
import type { IngestCtx } from "../src/engine/ingest/types.ts";
import type { Market } from "../src/engine/config.ts";
import { open, upsertJobs } from "../src/storage/db.ts";
import type { Job } from "../src/engine/types.ts";

function marketWith(sources: Record<string, boolean>): Market {
  return {
    country: "IL",
    currency: "ILS",
    comp_period: "month",
    country_names: ["Israel"],
    sources: Object.fromEntries(
      Object.entries(sources).map(([name, enabled]) => [name, { enabled }]),
    ),
    clearance_patterns: [],
    exclude_title_patterns: [],
    city_aliases: { "Tel Aviv": "Tel Aviv" },
    currency_markers: { ILS: ["₪"] },
    remote_deny_regions: [],
  };
}

function job(id: string, source: string, company: string): Job {
  return {
    id,
    source,
    company,
    title: "Engineering Manager",
    url: `https://example.com/${id}`,
    locations: ["Tel Aviv"],
    remote: false,
    hybrid: false,
    description: "Lead the team.",
    lang: "en",
    country: "IL",
  };
}

test("collect board scope deactivates only the fetched companies and skips feeds", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ jobs: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const db = open(":memory:");
  upsertJobs(db, [
    job("a", "greenhouse", "Acme"),
    job("b", "greenhouse", "Beta"),
    job("c", "lever", "Acme"),
  ]);
  const market = marketWith({ greenhouse: true, lever: true, remoteok: true });
  const result = await collect(
    [{ name: "Acme", source: "greenhouse", slug: "acme" }],
    market,
    db,
    [],
    undefined,
    "boards",
  );
  assert.deepEqual(result.errors, []);
  assert.ok(requests.some((url) => url.includes("boards-api.greenhouse.io")));
  assert.ok(!requests.some((url) => url.includes("remoteok.com")), "board batches do not fetch feeds");
  const rows = db.prepare("SELECT id, active FROM jobs ORDER BY id").all() as {
    id: string;
    active: number;
  }[];
  assert.deepEqual(
    rows.map((row) => [row.id, row.active]),
    [["a", 0], ["b", 1], ["c", 1]],
    "only Acme's missing Greenhouse posting is deactivated",
  );
});

test("collect feed scope fetches only market feeds, not company boards", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const db = open(":memory:");
  const market = marketWith({ greenhouse: true, remoteok: true });
  await collect(
    [{ name: "Acme", source: "greenhouse", slug: "acme" }],
    market,
    db,
    ["Engineering Manager"],
    undefined,
    "feeds",
  );
  assert.ok(requests.some((url) => url.includes("remoteok.com")));
  assert.ok(!requests.some((url) => url.includes("greenhouse")), "feed pass skips board sources");
});

test("Workable can be fetched for widgets without its country feed, and feeds without widgets", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ jobs: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const market = marketWith({ workable: true });
  const base: IngestCtx = {
    companies: [{ name: "Acme", source: "workable", slug: "acme" }],
    market,
    warn: () => {},
  };
  await workable.fetch({ ...base, includeMarketFeed: false });
  assert.ok(requests.length > 0);
  assert.ok(requests.every((url) => !url.includes("jobs.workable.com")), "no global feed in a board batch");
  assert.ok(requests.some((url) => url.includes("apply.workable.com")), "widget board fetched");

  requests.length = 0;
  await workable.fetch({ ...base, includeCompanyBoards: false });
  assert.ok(requests.some((url) => url.includes("jobs.workable.com")), "feed fetched in the feed pass");
  assert.ok(requests.every((url) => !url.includes("apply.workable.com")), "no widgets in the feed pass");
});

test("a source error skips deactivation for the fetched batch", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    new Response("upstream down", { status: 503, statusText: "Service Unavailable" }),
  );
  const db = open(":memory:");
  upsertJobs(db, [job("a", "greenhouse", "Acme")]);
  const market = marketWith({ greenhouse: true });
  const result = await collect(
    [{ name: "Acme", source: "greenhouse", slug: "acme" }],
    market,
    db,
    [],
    undefined,
    "boards",
  );
  assert.ok(result.errors.length > 0);
  const row = db.prepare("SELECT active FROM jobs WHERE id = 'a'").get() as { active: number };
  assert.equal(row.active, 1, "an errored source must not disable cached postings");
});

test("collect reports explicit per-board outcomes when one board fails", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/boards/good/")) {
      return new Response(
        JSON.stringify({
          jobs: [
            {
              title: "Engineering Manager",
              location: { name: "Tel Aviv" },
              absolute_url: "https://example.com/1",
              content: "Lead the team.",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("down", { status: 503, statusText: "Service Unavailable" });
  });
  const db = open(":memory:");
  const market = marketWith({ greenhouse: true });
  const result = await collect(
    [
      { name: "Good Co", source: "greenhouse", ident: "good", slug: "good" },
      { name: "Bad Co", source: "greenhouse", ident: "bad", slug: "bad" },
    ],
    market,
    db,
    [],
    undefined,
    "boards",
  );
  assert.ok(result.errors.some((error) => error.source === "greenhouse"));
  assert.deepEqual(
    result.boards.sort((a, b) => a.ident.localeCompare(b.ident)),
    [
      { ats: "greenhouse", ident: "bad", ok: false, fetched: 0 },
      { ats: "greenhouse", ident: "good", ok: true, fetched: 1 },
    ],
  );
});

test("feed scope with non-empty input companies reports no board outcomes", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify({ jobs: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  const db = open(":memory:");
  const market = marketWith({ workable: true });
  const result = await collect(
    [{ name: "Acme", source: "workable", ident: "acme", slug: "acme" }],
    market,
    db,
    [],
    undefined,
    "feeds",
  );
  assert.deepEqual(result.boards, [], "feed scope never reports board targets");
});

test("a failed board outcome without a SourceError skips deactivation", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("must not fetch a target without a slug");
  });
  const db = open(":memory:");
  upsertJobs(db, [job("sr-1", "smartrecruiters", "Acme")]);
  const market = marketWith({ smartrecruiters: true });
  const result = await collect(
    [{ name: "Acme", source: "smartrecruiters", ident: "acme" }],
    market,
    db,
    [],
    undefined,
    "boards",
  );
  assert.deepEqual(result.boards, [
    { ats: "smartrecruiters", ident: "acme", ok: false, fetched: 0 },
  ]);
  assert.ok(result.errors.some((error) => error.source === "smartrecruiters"));
  const row = db.prepare("SELECT active FROM jobs WHERE id = 'sr-1'").get() as { active: number };
  assert.equal(row.active, 1, "failed outcome without SourceError still skips deactivation");
});

test("collect onlySources filters feed requests", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const db = open(":memory:");
  const market = marketWith({ remoteok: true, workable: true });
  const result = await collect([], market, db, [], undefined, "feeds", ["remoteok"]);
  assert.deepEqual(Object.keys(result.perSource), ["remoteok"]);
  assert.ok(requests.some((url) => url.includes("remoteok.com")));
  assert.ok(!requests.some((url) => url.includes("workable.com")));
});
