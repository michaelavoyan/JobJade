import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDigest } from "../src/engine/deliver/digest.ts";
import { detect } from "../src/engine/discover.ts";
import { envObject } from "../src/engine/util.ts";
import type { Track } from "../src/engine/config.ts";
import type { ScoredJob } from "../src/engine/types.ts";

const tracks: Track[] = [
  { key: "a_director", label: "Director", enabled: true, weight: 0.9, order: 3, brief: "", title_include: [], title_exclude: [] },
  { key: "b_senior_em", label: "Senior EM", enabled: true, weight: 1, order: 1, brief: "", title_include: [], title_exclude: [] },
  { key: "c_ai_lead", label: "AI Lead", enabled: true, weight: 1.1, order: 2, brief: "", title_include: [], title_exclude: [] },
];

function scored(over: Partial<ScoredJob> = {}): ScoredJob {
  return {
    id: "1",
    source: "test",
    company: "Acme",
    title: "Engineering Manager",
    url: "https://example.com",
    locations: ["Tel Aviv"],
    remote: false,
    hybrid: false,
    description: "Great role.",
    lang: "en",
    country: "IL",
    track: "b_senior_em",
    score: 80,
    reasons: ["fits"],
    flags: [],
    ...over,
  };
}

test("digest groups by track order, not config order", () => {
  const md = renderDigest(
    [
      scored({ id: "1", track: "a_director", score: 70 }),
      scored({ id: "2", track: "b_senior_em", score: 80 }),
      scored({ id: "3", track: "c_ai_lead", score: 75 }),
    ],
    tracks,
    { minScore: 65, maxRows: 15 },
  );
  const b = md.indexOf("## Senior EM");
  const c = md.indexOf("## AI Lead");
  const a = md.indexOf("## Director");
  assert.ok(b >= 0 && c > b && a > c, "expected B, then C, then A");
});

test("a job that fits two tracks appears once, under its best score", () => {
  const md = renderDigest(
    [
      scored({ id: "1", track: "b_senior_em", score: 72 }),
      scored({ id: "1", track: "a_director", score: 81 }),
    ],
    tracks,
    { minScore: 65, maxRows: 15 },
  );
  assert.equal(md.match(/Acme · Engineering Manager/g)?.length, 1);
  assert.ok(md.includes("### 81"));
});

test("digest respects the row cap", () => {
  const jobs = Array.from({ length: 10 }, (_, i) =>
    scored({ id: String(i), score: 90 - i, company: `Co${i}` }),
  );
  const md = renderDigest(jobs, tracks, { minScore: 65, maxRows: 3 });
  assert.equal(md.match(/^\### /gm)?.length, 3);
});

test("empty digest explains what to do next", () => {
  const md = renderDigest([], tracks, { minScore: 90, maxRows: 15 });
  assert.ok(md.includes("No matches"));
});

test("digest renders a markdown link", () => {
  const md = renderDigest([scored()], tracks, { minScore: 65, maxRows: 15 });
  assert.ok(md.includes("[Apply](https://example.com)"));
});

test("digest filters out scores below the 20% floor", () => {
  const md = renderDigest(
    [
      scored({ id: "low", company: "LowCo", score: 19 }),
      scored({ id: "floor", company: "FloorCo", score: 20 }),
    ],
    tracks,
    { minScore: 5, maxRows: 15 },
  );
  assert.ok(md.includes("FloorCo"));
  assert.ok(!md.includes("LowCo"));
  assert.ok(md.includes("1 scored above 20"));
});

test("digest shows Hybrid for hybrid roles and Remote wins when both flags are set", () => {
  const hybrid = renderDigest([scored({ hybrid: true })], tracks, {
    minScore: 65,
    maxRows: 15,
  });
  assert.ok(hybrid.includes("Hybrid"));
  const both = renderDigest([scored({ remote: true, hybrid: true })], tracks, {
    minScore: 65,
    maxRows: 15,
  });
  assert.ok(both.includes("Remote"));
  assert.ok(!both.includes("Hybrid"));
});

test("detect parses supported ATS hosts, including Workday", async () => {
  const gh = await detect("https://boards.greenhouse.io/acme", "Acme");
  assert.equal(gh.company.source, "greenhouse");
  assert.equal(gh.company.slug, "acme");

  const lever = await detect("https://jobs.lever.co/acme");
  assert.equal(lever.company.source, "lever");

  const ashby = await detect("https://jobs.ashbyhq.com/acme");
  assert.equal(ashby.company.source, "ashby");

  const workday = await detect(
    "https://example.wd5.myworkdayjobs.com/en-US/ExampleCareers/job/Israel/Engineer_JR1",
  );
  assert.equal(workday.company.source, "workday");
  assert.equal(workday.company.slug, "example.wd5.myworkdayjobs.com/ExampleCareers");

  const workable = await detect("https://apply.workable.com/acme/");
  assert.equal(workable.company.source, "workable");
  assert.equal(workable.company.slug, "acme");
  const subdomain = await detect("https://acme.workable.com/");
  assert.equal(subdomain.company.source, "workable");
  assert.equal(subdomain.company.slug, "acme");
  await assert.rejects(() => detect("https://apply.workable.com/"), /Workable board/);
  await assert.rejects(() => detect("https://jobs.workable.com/view/acme"), /unsupported host/);
});

test("detect refuses unsupported hosts with a clear message", async () => {
  await assert.rejects(
    () => detect("https://www.alljobs.co.il/"),
    /unsupported host/,
  );
});

test("Workday detection rejects unsafe career-site paths", async () => {
  await assert.rejects(
    () => detect("https://example.wd5.myworkdayjobs.com/bad@site"),
    /invalid Workday career-site path/,
  );
  await assert.rejects(
    () => detect("https://example.myworkdayjobs.com/ExampleCareers"),
    /not a Workday career-site host/,
  );
});

test("Comeet detection rejects lookalike hosts, HTTP and redirects", async () => {
  await assert.rejects(() => detect("https://evilcomeet.com/72.006"), /unsupported host/);
  await assert.rejects(() => detect("https://comeet.com.attacker.example/72.006"), /unsupported host/);
  await assert.rejects(() => detect("http://www.comeet.com/72.006"), /requires an https URL/);
  const realFetch = globalThis.fetch;
  let redirectMode: RequestRedirect | undefined;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    redirectMode = init?.redirect;
    return new Response("", { status: 302, headers: { location: "https://evil.example/" } });
  }) as typeof fetch;
  try {
    await assert.rejects(() => detect("https://www.comeet.com/72.006"), /no public token/);
    assert.equal(redirectMode, "manual", "Comeet detection must not follow redirects");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Comeet detection uses the ATS proxy in browser mode", async () => {
  const env = envObject();
  const saved = env.ATS_PROXY;
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  env.ATS_PROXY = "1";
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    if (!url.startsWith("/api/ats?url=")) throw new Error(`unexpected fetch ${url}`);
    return new Response(
      '<html><script>const positions = "/positions?token=public-token";</script></html>',
      { status: 200, headers: { "content-type": "text/html" } },
    );
  }) as typeof fetch;
  try {
    const found = await detect("https://www.comeet.com/careers/72.006", "Acme");
    assert.equal(found.company.source, "comeet");
    assert.equal(found.company.uid, "72.006");
    assert.equal(found.company.token, "public-token");
    assert.equal(found.company.name, "Acme");
    assert.ok(found.note);
    assert.ok(calls.length > 0);
  } finally {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete env.ATS_PROXY;
    else env.ATS_PROXY = saved;
  }
});

test("machine flags are shown as words", () => {
  const md = renderDigest([scored({ flags: ["org_size_unclear", "aws_infra_gap"] })], tracks, {
    minScore: 65,
    maxRows: 15,
  });
  assert.match(md, /org size unclear/);
  assert.match(md, /aws infra gap/);
  assert.doesNotMatch(md, /org_size_unclear/);
});

test("the location is shown once, not once per spelling", () => {
  const md = renderDigest(
    [
      scored({
        locations: [
          "Tel Aviv-Yafo, Gush Dan, Israel",
          "Tel Aviv, Israel - HQ",
          "Tel Aviv-Yafo",
        ],
      }),
    ],
    tracks,
    { minScore: 65, maxRows: 15 },
  );
  assert.equal((md.match(/Tel Aviv-Yafo, Gush Dan/g) ?? []).length, 1);
  assert.doesNotMatch(md, /Israel - HQ/, "the other spellings are dropped");
});
