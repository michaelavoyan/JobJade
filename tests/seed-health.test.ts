import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkSeedBoard,
  checkSeedBoards,
  defaultSeedSearchText,
  isDefinitelyUnhealthySeed,
} from "../src/engine/aggregation/seed-health.ts";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("seed health verifies Comeet positions and Workday market search", async () => {
  const calls: { url: string; body?: string }[] = [];
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
    if (url.includes("comeet.co")) return json([{}, {}, {}]);
    if (url.includes("myworkdayjobs.com")) return json({ total: 5, jobPostings: [{}] });
    return json({}, 404);
  }) as unknown as typeof fetch;

  const comeet = await checkSeedBoard(
    { ats: "comeet", ident: "38.00A", name: "Example Telecom", token: "public-token" },
    { fetchFn },
  );
  assert.deepEqual(comeet, {
    ats: "comeet",
    ident: "38.00A",
    name: "Example Telecom",
    ok: true,
    roles: 3,
  });

  const workday = await checkSeedBoard(
    {
      ats: "workday",
      ident: "example.wd5.myworkdayjobs.com/ExampleCareers",
      name: "Example Corp",
    },
    { fetchFn, searchText: "Israel" },
  );
  assert.deepEqual(workday, {
    ats: "workday",
    ident: "example.wd5.myworkdayjobs.com/ExampleCareers",
    name: "Example Corp",
    ok: true,
    roles: 5,
  });
  assert.deepEqual(JSON.parse(calls[1].body ?? "{}"), {
    appliedFacets: {},
    limit: 1,
    offset: 0,
    searchText: "Israel",
  });
  assert.equal(defaultSeedSearchText("IL"), "Israel");
  assert.equal(defaultSeedSearchText("US"), "United States");
});

test("seed health distinguishes dead seeds from transient limits and empty boards", async () => {
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.includes("gone")) return json({}, 404);
    if (url.includes("limited")) return json({}, 429);
    if (url.includes("empty")) return json({ total: 0, jobPostings: [] });
    return json({ total: 2, jobPostings: [{}] });
  }) as unknown as typeof fetch;

  const gone = await checkSeedBoard(
    { ats: "workday", ident: "gone.wd1.myworkdayjobs.com/Site", name: "Gone" },
    { fetchFn },
  );
  const limited = await checkSeedBoard(
    { ats: "workday", ident: "limited.wd1.myworkdayjobs.com/Site", name: "Limited" },
    { fetchFn },
  );
  const empty = await checkSeedBoard(
    { ats: "workday", ident: "empty.wd1.myworkdayjobs.com/Site", name: "Empty" },
    { fetchFn },
  );
  assert.equal(gone.status, 404);
  assert.equal(isDefinitelyUnhealthySeed(gone), true);
  assert.equal(limited.status, 429);
  assert.equal(isDefinitelyUnhealthySeed(limited), false, "429 must not drop a healthy seed");
  assert.equal(empty.ok, true);
  assert.equal(empty.roles, 0);
  assert.equal(isDefinitelyUnhealthySeed(empty), false, "a valid empty board is alive");
});

test("seed health treats valid empty Comeet and HiBob boards as alive", async () => {
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url.includes("comeet.co")) return json([]);
    if (url.includes("hibob.com")) return json({ jobAdDetails: [] });
    return json({}, 404);
  }) as unknown as typeof fetch;
  const comeet = await checkSeedBoard(
    { ats: "comeet", ident: "38.00A", name: "Example", token: "public-token" },
    { fetchFn },
  );
  const hibob = await checkSeedBoard({ ats: "hibob", ident: "example", name: "Example" }, { fetchFn });
  assert.deepEqual(comeet, {
    ats: "comeet",
    ident: "38.00A",
    name: "Example",
    ok: true,
    roles: 0,
  });
  assert.deepEqual(hibob, { ats: "hibob", ident: "example", name: "Example", ok: true, roles: 0 });
  assert.equal(isDefinitelyUnhealthySeed(comeet), false);
  assert.equal(isDefinitelyUnhealthySeed(hibob), false);
});

test("seed health keeps a live Workday board with zero market roles", async () => {
  const queries: string[] = [];
  const fetchFn = (async (_input: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { searchText?: string };
    queries.push(body.searchText ?? "");
    if (body.searchText === "Israel") return json({ total: 0, jobPostings: [] });
    return json({ total: 12, jobPostings: [{}] });
  }) as unknown as typeof fetch;

  const alive = await checkSeedBoard(
    {
      ats: "workday",
      ident: "example.wd1.myworkdayjobs.com/ExampleCareers",
      name: "Example Name",
    },
    { fetchFn, searchText: "Israel" },
  );
  assert.deepEqual(alive, {
    ats: "workday",
    ident: "example.wd1.myworkdayjobs.com/ExampleCareers",
    name: "Example Name",
    ok: true,
    roles: 0,
    totalRoles: 12,
  });
  assert.equal(isDefinitelyUnhealthySeed(alive), false);
  assert.deepEqual(queries, ["Israel", ""]);

  const emptyFetch = (async (_input: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { searchText?: string };
    if (body.searchText === "Israel") return json({ total: 0, jobPostings: [] });
    return json({ total: 0, jobPostings: [] });
  }) as unknown as typeof fetch;
  const empty = await checkSeedBoard(
    { ats: "workday", ident: "empty.wd1.myworkdayjobs.com/Site", name: "Empty" },
    { fetchFn: emptyFetch, searchText: "Israel" },
  );
  assert.deepEqual(empty, {
    ats: "workday",
    ident: "empty.wd1.myworkdayjobs.com/Site",
    name: "Empty",
    ok: true,
    roles: 0,
    totalRoles: 0,
  });
  assert.equal(isDefinitelyUnhealthySeed(empty), false);
});

test("seed health rejects malformed payloads instead of reporting empty boards", async () => {
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("comeet.co")) {
      return new Response("<html>maintenance</html>", { status: 200 });
    }
    if (url.includes("hibob.com")) return json({ error: "nope" });
    void init;
    return json({ total: 1.5, jobPostings: [{}] });
  }) as unknown as typeof fetch;

  const comeet = await checkSeedBoard(
    { ats: "comeet", ident: "38.00A", name: "Example", token: "public-token" },
    { fetchFn },
  );
  const hibob = await checkSeedBoard({ ats: "hibob", ident: "example", name: "Example" }, { fetchFn });
  const workday = await checkSeedBoard(
    { ats: "workday", ident: "example.wd1.myworkdayjobs.com/Site", name: "Example" },
    { fetchFn, searchText: "Israel" },
  );
  assert.equal(comeet.ok, false);
  assert.equal(comeet.error, "invalid comeet response");
  assert.equal(hibob.ok, false);
  assert.equal(hibob.error, "invalid hibob response");
  assert.equal(workday.ok, false);
  assert.equal(workday.error, "invalid workday response");
  for (const entry of [comeet, hibob, workday]) {
    assert.equal(isDefinitelyUnhealthySeed(entry), false);
  }
});

test("seed health keeps a valid zero-market board when the fallback fails", async () => {
  const fetchFn = (async (_input: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { searchText?: string };
    if (body.searchText === "Israel") return json({ total: 0, jobPostings: [] });
    return json({}, 429);
  }) as unknown as typeof fetch;
  const entry = await checkSeedBoard(
    { ats: "workday", ident: "example.wd1.myworkdayjobs.com/Site", name: "Example" },
    { fetchFn, searchText: "Israel" },
  );
  assert.deepEqual(entry, {
    ats: "workday",
    ident: "example.wd1.myworkdayjobs.com/Site",
    name: "Example",
    ok: true,
    roles: 0,
  });
  assert.equal(isDefinitelyUnhealthySeed(entry), false);
});

test("seed health treats only 401/403/404/410 as definitively dead", async () => {
  for (const status of [401, 403, 404, 410, 400, 408, 429, 500]) {
    const fetchFn = (async () => json({}, status)) as unknown as typeof fetch;
    const entry = await checkSeedBoard(
      { ats: "workday", ident: "example.wd1.myworkdayjobs.com/Site", name: "Example" },
      { fetchFn },
    );
    assert.equal(
      isDefinitelyUnhealthySeed(entry),
      [401, 403, 404, 410].includes(status),
      `HTTP ${status}`,
    );
  }
  const network = await checkSeedBoard(
    { ats: "workday", ident: "example.wd1.myworkdayjobs.com/Site", name: "Example" },
    { fetchFn: (async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch },
  );
  assert.equal(isDefinitelyUnhealthySeed(network), false);
  assert.equal(network.error, "ECONNRESET");
});

test("seed health checks a supplied board list and counts results", async () => {
  const bodies: { searchText?: string }[] = [];
  const fetchFn = (async (_input: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as { searchText?: string });
    return json({ total: 4, jobPostings: [{}] });
  }) as unknown as typeof fetch;
  const report = await checkSeedBoards("IL", {
    fetchFn,
    boards: [
      { ats: "workday", ident: "a.wd1.myworkdayjobs.com/Site", name: "A" },
      { ats: "workday", ident: "b.wd1.myworkdayjobs.com/Site", name: "B" },
    ],
  });
  assert.equal(report.total, 2);
  assert.equal(report.healthy, 2);
  assert.equal(report.unhealthy, 0);
  assert.deepEqual(bodies.map((body) => body.searchText), ["Israel", "Israel"]);
});

test("seed health rejects malformed HiBob tenants without fetching", async () => {
  let called = false;
  const fetchFn = (async () => {
    called = true;
    return json({ jobAdDetails: [] });
  }) as unknown as typeof fetch;
  for (const ident of ["-bad", "bad-", "a".repeat(64), "bad/slug"]) {
    const result = await checkSeedBoard({ ats: "hibob", ident, name: "Example" }, { fetchFn });
    assert.equal(result.ok, false, ident);
    assert.match(result.error ?? "", /bad hibob tenant/);
  }
  assert.equal(called, false);
});

test("seed health verifies HiBob tenants and filters by ATS", async () => {
  const urls: string[] = [];
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("example.careers.hibob.com")) {
      assert.equal(new Headers(init?.headers).get("companyidentifier"), "example");
      return json({ jobAdDetails: [{}, {}] });
    }
    return json([{}]);
  }) as unknown as typeof fetch;
  const bob = await checkSeedBoard({ ats: "hibob", ident: "example", name: "Example" }, { fetchFn });
  assert.deepEqual(bob, { ats: "hibob", ident: "example", name: "Example", ok: true, roles: 2 });

  const report = await checkSeedBoards("IL", {
    fetchFn,
    ats: ["hibob"],
    boards: [
      { ats: "hibob", ident: "example", name: "Example" },
      { ats: "comeet", ident: "38.00A", name: "Example Telecom", token: "public-token" },
    ],
  });
  assert.equal(report.total, 1);
  assert.equal(report.entries[0]?.ats, "hibob");
  assert.ok(urls.every((url) => url.includes("hibob.com")));
});
