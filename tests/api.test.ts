import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { setConfigDir } from "../src/engine/util.ts";
import {
  decisionHistory,
  listDecisions,
  open,
  recordBoardSync,
  saveScores,
  upsertBoards,
  upsertJobs,
} from "../src/storage/db.ts";
import type { Job } from "../src/engine/types.ts";
import { startServer } from "../src/server/server.ts";
import { CONTENT_SECURITY_POLICY } from "../src/shared/security-headers.ts";
import { MAX_INTEREST_LENGTH, MAX_INTERESTS } from "../src/shared/profile.ts";
import { MIN_DISPLAY_SCORE } from "../src/shared/score.ts";
import { parseDecisionSearchResponse } from "../src/shared/api-validate.ts";

/**
 * A disposable config. The suite must never read or write the installation the
 * user is actually using, which is what it did while these routes were only
 * exercised with GETs.
 */
const dir = mkdtempSync(join(tmpdir(), "jobjade-api-"));
writeFileSync(
  join(dir, "market.yaml"),
  [
    "country: IL",
    "currency: ILS",
    "comp_period: month",
    "country_names: [Israel]",
    "currency_markers: { ILS: ['₪'] }",
    "sources: {}",
    "clearance_patterns: []",
    "exclude_title_patterns: []",
    "city_aliases: { \"Tel Aviv\": \"Tel Aviv\", \"Haifa\": \"Haifa\" }",
    "location_regions: { center: [\"Tel Aviv\"], north: [\"Haifa\"] }",
    "remote_deny_regions: []",
  ].join("\n"),
  "utf8",
);
writeFileSync(
  join(dir, "profile.yaml"),
  [
    "name: Test Candidate",
    "field: it",
    "experience: { total_years: 12, management_years: 4 }",
    "domains: [mobile]",
    "stack: [Kotlin]",
  ].join("\n"),
  "utf8",
);
writeFileSync(
  join(dir, "tracks.yaml"),
  "tracks:\n  b:\n    label: Senior EM\n    brief: leads a team\n    title_include: [manager]\n",
  "utf8",
);
setConfigDir(dir);

function job(id: string, title: string): Job {
  return {
    id,
    source: "test",
    company: "Acme",
    title,
    url: "https://example.com/job",
    locations: ["Tel Aviv"],
    remote: false,
    hybrid: false,
    description: "Lead the team.",
    lang: "en",
    country: "IL",
  };
}

const db = open();
upsertJobs(db, [job("job-1", "Engineering Manager"), job("job-2", "Support Lead")]);
saveScores(
  db,
  [
    { jobId: "job-1", track: "b", score: 88, reasons: ["fits"], flags: ["org_size_unclear"] },
    { jobId: "job-2", track: "b", score: 40, reasons: ["not a fit"], flags: [] },
  ],
  "stub",
  "hash",
);

const server = startServer({ port: 0, cfgDir: dir });
const port = await new Promise<number>((resolve) => {
  if (server.listening) {
    resolve((server.address() as AddressInfo).port);
    return;
  }
  server.once("listening", () => resolve((server.address() as AddressInfo).port));
});
const base = `http://127.0.0.1:${port}`;

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

test("the local server rejects unsupported CV names and oversized CV uploads", async () => {
  const bad = await fetch(`${base}/api/cv?name=cv.exe`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: new Uint8Array([1, 2, 3]),
  });
  assert.equal(bad.status, 400);
  assert.match((await bad.json() as { error: string }).error, /unsupported CV filename/);

  const huge = await fetch(`${base}/api/cv?name=cv.pdf`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: Buffer.alloc(12 * 1024 * 1024 + 1),
  });
  assert.equal(huge.status, 413);
});

test("the local server sends shared security headers on page and API responses", async () => {
  const page = await fetch(`${base}/`);
  assert.equal(page.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.match(page.headers.get("strict-transport-security") ?? "", /max-age=63072000/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.equal(page.headers.get("cross-origin-opener-policy"), "same-origin");

  const api = await fetch(`${base}/api/health`);
  assert.equal(api.headers.get("x-content-type-options"), "nosniff");
  assert.match(api.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.match(api.headers.get("strict-transport-security") ?? "", /max-age=63072000/);
});

test("the built page is served with its assets", async () => {
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-store");

  const html = await page.text();
  assert.match(html, /<div id="root">/);
  const asset = html.match(/\/assets\/[^"]+\.js/)?.[0];
  assert.ok(asset, "the page names a hashed script");

  const script = await fetch(`${base}${asset}`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type") ?? "", /javascript/);
  assert.match(script.headers.get("cache-control") ?? "", /immutable/);
});

test("health answers", async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { ok: boolean };
  assert.equal(body.ok, true);
});

test("state exposes exactly one field", async () => {
  const body = (await (await fetch(`${base}/api/state`)).json()) as {
    fields: { id: string; label: string }[];
  };
  assert.equal(body.fields.length, 1);
  assert.equal(body.fields[0].label, "Hi-Tech & Software");
});

test("state no longer advertises a company count", async () => {
  const body = (await (await fetch(`${base}/api/state`)).json()) as Record<string, unknown>;
  assert.equal("companies" in body, false, "companies live in the directory now");
});

test("jobs returns matches, a total and a posting count", async () => {
  const body = (await (await fetch(`${base}/api/jobs?min=0&limit=3`)).json()) as {
    jobs: unknown[];
    total: number;
    postings: number;
  };
  assert.equal(body.jobs.length, 2);
  assert.equal(body.total, 2);
  assert.equal(body.postings, 2);
});

test("regions are validated, saved, filter jobs, and can be cleared", async () => {
  const saved = await fetch(
    `${base}/api/regions`,
    json({ regions: ["north", "bogus", "north"] }),
  );
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { regions: ["north"] });
  assert.match(readFileSync(join(dir, "profile.yaml"), "utf8"), /north/);

  const state = (await (await fetch(`${base}/api/state`)).json()) as {
    regions: string[];
    market: { regions: string[] };
  };
  assert.deepEqual(state.regions, ["north"]);
  assert.deepEqual(state.market.regions, ["center", "north"]);

  const north = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as {
    jobs: { id: string }[];
    total: number;
  };
  assert.deepEqual(north.jobs, [], "Tel Aviv postings are outside North");
  assert.equal(north.total, 0);

  const center = await fetch(`${base}/api/regions`, json({ regions: ["center"] }));
  assert.deepEqual(await center.json(), { regions: ["center"] });
  const centralJobs = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as { total: number };
  assert.equal(centralJobs.total, 2);

  const cleared = await fetch(`${base}/api/regions`, json({ regions: [] }));
  assert.deepEqual(await cleared.json(), { regions: [] });
  const all = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as { total: number };
  assert.equal(all.total, 2);
});

test("api responses are never cached", async () => {
  for (const path of ["/api/state", "/api/jobs", "/api/decisions"]) {
    const res = await fetch(base + path);
    assert.equal(res.headers.get("cache-control"), "no-store", `${path} must not be cached`);
  }
});

test("decisions are listed with their stage", async () => {
  const body = (await (await fetch(`${base}/api/decisions`)).json()) as {
    decisions: { jobId: string; label: string }[];
  };
  assert.ok(Array.isArray(body.decisions));
  for (const decision of body.decisions) {
    assert.equal(typeof decision.jobId, "string");
    assert.equal(typeof decision.label, "string");
  }
});

test("unknown routes are 404", async () => {
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test("path traversal is refused", async () => {
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
});

test("a decision is recorded, hides the posting, and can be undone", async () => {
  const res = await fetch(`${base}/api/feedback`, json({ jobId: "job-1", label: "applied" }));
  assert.equal(res.status, 200);

  let ids = listDecisions(db).map((d) => d.jobId);
  assert.ok(ids.includes("job-1"), "the decision is stored");

  const listed = (await (await fetch(`${base}/api/jobs?min=0`)).json()) as { jobs: { id: string }[] };
  assert.equal(
    listed.jobs.some((j) => j.id === "job-1"),
    false,
    "a decided posting is hidden from the list",
  );

  assert.equal((await fetch(`${base}/api/undo`, json({ jobId: "job-1" }))).status, 200);
  ids = listDecisions(db).map((d) => d.jobId);
  assert.equal(ids.includes("job-1"), false, "undo clears it");
});

test("a note on a decision proposes a constraint but changes nothing", async () => {
  await fetch(`${base}/api/feedback`, json({ jobId: "job-2", label: "skipped", note: "no more adtech" }));

  const learning = (await (await fetch(`${base}/api/learning`)).json()) as {
    constraints: { id: string; status: string }[];
  };
  const proposed = learning.constraints.find((c) => c.id === "domain_penalty:adtech");
  assert.ok(proposed, "the note is read");
  assert.equal(proposed.status, "proposed", "nothing is applied before confirmation");
});

test("a proposed constraint can be confirmed and then removed", async () => {
  const confirm = await fetch(
    `${base}/api/learning/constraint`,
    json({ id: "domain_penalty:adtech", status: "confirmed" }),
  );
  assert.equal(confirm.status, 200);

  const rejected = await fetch(
    `${base}/api/learning/constraint`,
    json({ id: "domain_penalty:adtech", status: "rejected" }),
  );
  assert.equal(rejected.status, 200);

  const learning = (await (await fetch(`${base}/api/learning`)).json()) as {
    constraints: { id: string; status: string }[];
  };
  assert.equal(
    learning.constraints.find((c) => c.id === "domain_penalty:adtech")?.status,
    "rejected",
  );
});

test("feedback rejects an unknown posting and a bad stage", async () => {
  assert.equal(
    (await fetch(`${base}/api/feedback`, json({ jobId: "nope", label: "applied" }))).status,
    404,
  );
  assert.equal(
    (await fetch(`${base}/api/feedback`, json({ jobId: "job-1", label: "maybe" }))).status,
    400,
  );
});

test("state exposes market labels and launch gates from the shared contract", async () => {
  const res = await fetch(`${base}/api/state`);
  assert.equal(res.status, 200);
  const state = (await res.json()) as {
    markets: { code: string; label: string; launch: "public" | "debug" }[];
  };
  assert.deepEqual(state.markets, [
    { code: "il", label: "Israel", launch: "public" },
    { code: "us", label: "United States", launch: "debug" },
  ]);
});

test("interests are saved and come back in state", async () => {
  const res = await fetch(`${base}/api/interests`, json({ interests: ["platform", "node"] }));
  assert.equal(res.status, 200);

  const state = (await (await fetch(`${base}/api/state`)).json()) as { interests: string[] };
  assert.deepEqual(state.interests, ["platform", "node"]);
  assert.match(readFileSync(join(dir, "profile.yaml"), "utf8"), /platform/);
});

test("interests share the UI limits and normalization", async () => {
  const long = "x".repeat(MAX_INTEREST_LENGTH + 10);
  const values = [
    "  Platform  ",
    "platform",
    "",
    long,
    ...Array.from({ length: MAX_INTERESTS + 2 }, (_, i) => `Topic ${i}`),
  ];
  const res = await fetch(`${base}/api/interests`, json({ interests: values }));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { interests: string[] };
  assert.equal(body.interests.length, MAX_INTERESTS);
  assert.equal(body.interests[0], "Platform");
  assert.equal(body.interests[1], long.slice(0, MAX_INTEREST_LENGTH));
  assert.equal(body.interests[2], "Topic 0");
  assert.ok(!body.interests.includes("platform"));
});

test("interests payloads must be a list of strings", async () => {
  for (const interests of ["platform, node", [1, "platform"], ["platform", null], { a: "b" }]) {
    const res = await fetch(`${base}/api/interests`, json({ interests }));
    assert.equal(res.status, 400);
  }
});

test("an unsupported field is refused before it is written", async () => {
  const res = await fetch(`${base}/api/field`, json({ field: "medicine" }));
  assert.equal(res.status, 400);
  assert.doesNotMatch(readFileSync(join(dir, "profile.yaml"), "utf8"), /medicine/);
});

test("an adjacent field is written with the primary one", async () => {
  const res = await fetch(`${base}/api/field`, json({ field: "product", also: ["sales"] }));
  assert.equal(res.status, 200);
  const text = readFileSync(join(dir, "profile.yaml"), "utf8");
  assert.match(text, /field: product/);
  assert.match(text, /also_fields:/);
  assert.match(text, /- sales/);

  const cleared = await fetch(`${base}/api/field`, json({ field: "product", also: [] }));
  assert.equal(cleared.status, 200);
  assert.doesNotMatch(readFileSync(join(dir, "profile.yaml"), "utf8"), /also_fields:/);
});

test("a bad adjacent field is refused before it is written", async () => {
  const before = readFileSync(join(dir, "profile.yaml"), "utf8");
  for (const also of [["medicine"], ["sales", "finance", "it"], ["product"]]) {
    const res = await fetch(`${base}/api/field`, json({ field: "product", also }));
    assert.equal(res.status, 400, `also=${also.join(",")} should be refused`);
  }
  assert.equal(readFileSync(join(dir, "profile.yaml"), "utf8"), before);
});

test("a request from another site is refused", async () => {
  const res = await fetch(`${base}/api/health`, {
    headers: { "sec-fetch-site": "cross-site" },
  });
  assert.equal(res.status, 403);
});

test("a cross-site GET cannot start a run", async () => {
  // `/api/run` is a GET because the page reads it as an event stream. Without
  // this guard an <img> tag on any website could spend the user's credits.
  const res = await fetch(`${base}/api/run?action=stats`, {
    headers: { "sec-fetch-site": "cross-site" },
  });
  assert.equal(res.status, 403);
});

test("the local server SSE stream carries API security headers", async () => {
  const res = await fetch(`${base}/api/run?action=stats`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.match(res.headers.get("strict-transport-security") ?? "", /max-age=63072000/);
  await res.body?.cancel();
});

test("the preview server sends app, asset and API security headers", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { spawn } = await import("node:child_process");
  const { createServer } = await import("node:http");
  const dist = mkdtempSync(join(tmpdir(), "jobjade-preview-"));
  mkdirSync(join(dist, "assets"), { recursive: true });
  mkdirSync(join(dist, "guides"), { recursive: true });
  writeFileSync(join(dist, "index.html"), "<div id=\"root\"></div>");
  writeFileSync(join(dist, "404.html"), "not found");
  writeFileSync(join(dist, "assets", "app.js"), "console.log(1)");
  writeFileSync(join(dist, "guides", "index.html"), "<h1>Guides</h1>");
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const child = spawn(process.execPath, ["scripts/serve-web.ts", "--port", String(port), "--dist", dist], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("preview server did not start")), 5000);
      child.stdout?.on("data", (chunk) => {
        if (String(chunk).includes("web: serving")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once("exit", (code) => reject(new Error(`preview exited ${code}`)));
    });
    const origin = `http://127.0.0.1:${port}`;
    const app = await fetch(`${origin}/`);
    assert.equal(app.status, 200);
    assert.equal(app.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
    assert.equal(app.headers.get("x-frame-options"), "DENY");
    assert.match(app.headers.get("strict-transport-security") ?? "", /max-age=63072000/);
    assert.equal(app.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(app.headers.get("cross-origin-embedder-policy"), "require-corp");

    const asset = await fetch(`${origin}/assets/app.js`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get("cross-origin-embedder-policy"), "require-corp");

    const debug = await fetch(`${origin}/debug`);
    assert.equal(debug.status, 200);
    assert.equal(debug.headers.get("x-robots-tag"), "noindex");
    assert.match(debug.headers.get("content-security-policy") ?? "", /default-src 'none'/);

    const api = await fetch(`${origin}/api/missing`);
    assert.equal(api.status, 404);
    assert.equal(api.headers.get("x-robots-tag"), "noindex");
    assert.match(api.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    rmSync(dist, { recursive: true, force: true });
  }
});

test("a foreign Origin is refused even when Sec-Fetch-Site is absent", async () => {
  const res = await fetch(`${base}/api/learning/constraint`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ id: "x", status: "confirmed" }),
  });
  assert.equal(res.status, 403);
});

test("a same-origin request reaches its route", async () => {
  const res = await fetch(`${base}/api/learning/constraint`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ id: "no-such-constraint", status: "confirmed" }),
  });
  assert.equal(res.status, 404, "refused only for the missing id, not the origin");
});

test("a body that is not JSON is refused before it is parsed", async () => {
  const res = await fetch(`${base}/api/undo`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ jobId: "x" }),
  });
  assert.equal(res.status, 415);
});

test("an oversized body is refused with 413", async () => {
  const res = await fetch(`${base}/api/undo`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId: "x", padding: "x".repeat(1_100_000) }),
  });
  assert.equal(res.status, 413);
});

test("restoring a decision withdraws the constraint it proposed", async () => {
  await fetch(
    `${base}/api/feedback`,
    json({ jobId: "job-1", label: "applied", note: "too far" }),
  );
  const before = (await (await fetch(`${base}/api/learning`)).json()) as {
    constraints: { id: string; status: string }[];
  };
  assert.ok(
    before.constraints.some((c) => c.id === "location_penalty" && c.status === "proposed"),
    "the note proposed a rule",
  );

  assert.equal((await fetch(`${base}/api/undo`, json({ jobId: "job-1" }))).status, 200);

  const after = (await (await fetch(`${base}/api/learning`)).json()) as {
    constraints: { id: string }[];
  };
  assert.equal(
    after.constraints.some((c) => c.id === "location_penalty"),
    false,
    "the proposal is gone with the decision that produced it",
  );
});

test("restore all clears every decision and keeps the log", async () => {
  await fetch(`${base}/api/feedback`, json({ jobId: "job-1", label: "applied" }));
  await fetch(`${base}/api/feedback`, json({ jobId: "job-2", label: "skipped" }));

  const res = await fetch(`${base}/api/undo`, json({ all: true }));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { cleared: number };
  assert.ok(body.cleared >= 2, "both decisions were cleared");
  assert.equal(listDecisions(db).length, 0);

  const cleared = decisionHistory(db).filter((h) => h.action === "cleared");
  assert.ok(cleared.length >= 2, "the history survives the bulk clear");
});

test("state reports board collection freshness", async () => {
  const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  upsertBoards(db, [
    { ats: "workday", ident: "fresh", name: "Fresh Co" },
    { ats: "workday", ident: "old", name: "Old Co" },
    { ats: "workday", ident: "never", name: "Never Co" },
    { ats: "workday", ident: "bad", name: "Bad Co" },
  ]);
  recordBoardSync(db, [
    { ats: "workday", ident: "fresh", ok: true, fetched: 2 },
    { ats: "workday", ident: "old", ok: true, fetched: 1, at: old },
    { ats: "workday", ident: "bad", ok: false, fetched: 0 },
  ]);
  const state = (await (await fetch(`${base}/api/state`)).json()) as {
    staleBoards: number;
    neverCollected: number;
    failedBoards: number;
    dueBoards: number;
    lastCollectionAt: string | null;
  };
  assert.equal(state.staleBoards, 1);
  assert.equal(state.neverCollected, 2, "never and failed-without-success both lack a success");
  assert.equal(state.failedBoards, 1);
  assert.equal(state.dueBoards, 2, "the recent failure waits out its retry cooldown");
  assert.ok(state.lastCollectionAt && state.lastCollectionAt > old);
});

test("state freshness applies plan segments, enabled sources and collection tuning", async () => {
  const marketPath = join(dir, "market.yaml");
  writeFileSync(
    marketPath,
    readFileSync(marketPath, "utf8").replace(
      "sources: {}",
      [
        "sources:",
        "  greenhouse: { enabled: true }",
        "  workday: { enabled: false }",
        "  smartrecruiters: { enabled: false }",
      ].join("\n"),
    ),
    "utf8",
  );
  writeFileSync(
    join(dir, "run-plan.json"),
    JSON.stringify({
      version: 1,
      createdAt: "2026-12-28T00:00:00.000Z",
      field: { id: "it", label: "Hi-Tech", context: "", excludeTitles: [] },
      tracks: [],
      segments: ["tech"],
      filters: { locationPolicy: "", seniorityPolicy: "", payPolicy: "" },
      sources: ["greenhouse"],
      discovery: { queries: [] },
    }),
    "utf8",
  );
  upsertBoards(db, [
    { ats: "greenhouse", ident: "plan-tech", name: "Plan Tech", segments: ["tech"] },
    { ats: "greenhouse", ident: "plan-food", name: "Plan Food", segments: ["food"] },
    { ats: "lever", ident: "plan-lever", name: "Plan Lever", segments: ["tech"] },
    { ats: "greenhouse", ident: "plan-none", name: "Plan Unclassified" },
  ]);
  recordBoardSync(db, [
    {
      ats: "greenhouse",
      ident: "plan-tech",
      ok: true,
      fetched: 1,
      at: new Date(Date.now() - 5 * 60_000).toISOString(),
    },
  ]);
  const state = async () =>
    (await (await fetch(`${base}/api/state`)).json()) as {
      staleBoards: number;
      neverCollected: number;
      dueBoards: number;
      boards: number;
    };
  const fresh = await state();
  assert.equal(fresh.staleBoards, 0);
  assert.equal(fresh.neverCollected, 1, "only the plan-scoped greenhouse unclassified board is counted");
  assert.equal(fresh.dueBoards, 1, "the freshly collected tech board is skipped and food/lever excluded");

  const previous = process.env.COLLECTION_STALE_MS;
  process.env.COLLECTION_STALE_MS = "60000";
  try {
    const tuned = await state();
    assert.equal(tuned.staleBoards, 1, "env tuning makes the five-minute-old board stale");
    assert.equal(tuned.dueBoards, 2);
  } finally {
    if (previous === undefined) delete process.env.COLLECTION_STALE_MS;
    else process.env.COLLECTION_STALE_MS = previous;
  }
});


test("jobs never lists scores below 20 and clamps lower minimums to the floor", async () => {
  upsertJobs(db, [job("job-low", "Low Lead"), job("job-floor", "Floor Lead")]);
  saveScores(
    db,
    [
      { jobId: "job-low", track: "b", score: 19, reasons: ["low"], flags: [] },
      { jobId: "job-floor", track: "b", score: MIN_DISPLAY_SCORE, reasons: ["floor"], flags: [] },
    ],
    "stub",
    "hash",
  );
  const get = async (min: string) =>
    (await (await fetch(`${base}/api/jobs?min=${min}&limit=50`)).json()) as {
      jobs: { id: string; score: number }[];
      total: number;
    };
  const low = await get("0");
  assert.ok(low.jobs.every((entry) => entry.score >= MIN_DISPLAY_SCORE));
  assert.ok(low.jobs.some((entry) => entry.id === "job-floor"));
  assert.ok(!low.jobs.some((entry) => entry.id === "job-low"));
  const below = await get("19");
  assert.deepEqual(below, low, "a lower requested minimum is clamped to 20");
  const floor = await get(String(MIN_DISPLAY_SCORE));
  assert.deepEqual(floor, low);
  const above = await get(String(MIN_DISPLAY_SCORE + 1));
  assert.ok(!above.jobs.some((entry) => entry.id === "job-floor"));
  assert.ok(above.total < floor.total);
  assert.deepEqual(await get("abc"), low, "a non-numeric minimum falls back to the floor");
  assert.deepEqual(await get(""), low, "an empty minimum falls back to the floor");
  assert.deepEqual(await get("Infinity"), low);
  assert.deepEqual(await get("20.4"), low, "fractional minimums round like the UI");
  assert.ok(!(await get("20.6")).jobs.some((entry) => entry.id === "job-floor"));
  assert.ok((await get("150")).jobs.every((entry) => entry.score >= 100));
});


test("hidden decisions can be searched by related free text", async () => {
  const jsDev = { ...job("job-js", "Engineering Manager"), title: "JavaScript Developer", description: "Build browser apps with JavaScript and React." };
  const pythonDev = { ...job("job-py", "Engineering Manager"), title: "Python Developer", description: "Django APIs and pandas." };
  const designer = { ...job("job-design", "Engineering Manager"), title: "Product Designer", description: "Prototype flows in JavaScript." };
  upsertJobs(db, [jsDev, pythonDev, designer]);
  for (const [jobId, note] of [
    ["job-js", "wrong stack"],
    ["job-py", ""],
    ["job-design", "no design roles"],
  ] as const) {
    const res = await fetch(`${base}/api/feedback`, json({ jobId, label: "skipped", ...(note ? { note } : {}) }));
    assert.equal(res.status, 200);
  }
  const search = async (q: string) =>
    parseDecisionSearchResponse(
      await (await fetch(`${base}/api/decisions?q=${encodeURIComponent(q)}`)).json(),
    );
  const result = await search("javascript developer");
  assert.ok(result.decisions.some((entry) => entry.jobId === "job-js"));
  assert.ok(!result.decisions.some((entry) => entry.jobId === "job-py"));
  assert.ok(!result.decisions.some((entry) => entry.jobId === "job-design"), "role and skill both matter");
  assert.ok(result.decisions.every((entry) => !("note" in entry) && !("description" in entry)));
  const jsHit = result.decisions.find((entry) => entry.jobId === "job-js");
  assert.ok(jsHit);
  assert.ok(jsHit.matches.some((match) => match.field === "title"));
  assert.ok(jsHit.matches.some((match) =>
    match.field === "title" && match.segments.some((segment) => segment.matched && segment.text === "JavaScript"),
  ));

  const noteHit = (await search("wrong stack")).decisions.find((entry) => entry.jobId === "job-js");
  assert.ok(noteHit);
  const noteMatch = noteHit.matches.find((match) => match.field === "note");
  assert.ok(noteMatch);
  assert.equal(noteMatch.segments.map((segment) => segment.text).join(""), "wrong stack");
  assert.equal(
    noteMatch.segments.filter((segment) => segment.matched).map((segment) => segment.text).join(""),
    "wrongstack",
  );

  const descHit = (await search("browser react")).decisions.find((entry) => entry.jobId === "job-js");
  assert.ok(descHit);
  const descMatch = descHit.matches.find((match) => match.field === "description");
  assert.ok(descMatch);
  assert.match(descMatch.segments.map((segment) => segment.text).join(""), /browser/i);
  assert.ok(descMatch.segments.some((segment) => segment.matched && segment.text === "React"));
  assert.ok(descMatch.segments.map((segment) => segment.text).join("").length <= 200);

  const longNote = `javascript ${"note ".repeat(80)}`;
  const longDescription = `kubernetes ${"cluster ".repeat(80)}`;
  upsertJobs(db, [
    {
      ...job("job-long", "Platform Engineer"),
      description: longDescription,
    },
  ]);
  const longFeedback = await fetch(
    `${base}/api/feedback`,
    json({ jobId: "job-long", label: "skipped", note: longNote }),
  );
  assert.equal(longFeedback.status, 200);
  const longHit = (await search("javascript kubernetes")).decisions.find(
    (entry) => entry.jobId === "job-long",
  );
  assert.ok(longHit);
  const longContexts = longHit.matches.filter((match) =>
    ["note", "description"].includes(match.field),
  );
  assert.equal(longContexts.length, 2);
  for (const context of longContexts) {
    const text = context.segments.map((segment) => segment.text).join("");
    assert.ok(text.length <= 140, `${context.field} snippet too long: ${text.length}`);
    assert.notEqual(text, context.field === "note" ? longNote : longDescription);
  }
  const contextTotal = longContexts
    .map((context) => context.segments.map((segment) => segment.text).join("").length)
    .reduce((total, length) => total + length, 0);
  assert.ok(contextTotal > 200);

  assert.deepEqual((await search("the and")).decisions, []);
  const unfiltered = (await (await fetch(`${base}/api/decisions`)).json()) as {
    decisions: Record<string, unknown>[];
  };
  assert.ok(unfiltered.decisions.every((entry) => !("matches" in entry)));
});
