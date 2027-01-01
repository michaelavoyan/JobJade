import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDir, setConfigDir } from "../src/engine/util.ts";
import {
  attemptedNames,
  listBoards,
  recordAttempts,
  open,
  recordFeedSync,
  getFeedSync,
  recordBoardSync,
  saveScores,
  saveShadowScores,
  setMeta,
  stats,
  getMeta,
  upsertBoards,
  upsertJobs,
} from "../src/storage/db.ts";
import { isRunAbort, runAll, runCollect, runDigest, runFollow, runScan, runScore } from "../src/engine/pipeline.ts";
import { defaultOptions } from "../src/engine/run/types.ts";
import { withEnvTuning } from "../src/engine/run/tuning.ts";
import { isScorePending, markScorePending } from "../src/engine/run/score-pending.ts";
import { loadMarket, loadProfile } from "../src/engine/config.ts";
import { planInputKey, savePlan } from "../src/engine/plan.ts";
import { enabledSourceNames } from "../src/engine/ingest/index.ts";
import type { RunPlan } from "../src/engine/plan.ts";
import { LEARNING_VERSION } from "../src/engine/learn.ts";
import type { Job } from "../src/engine/types.ts";

/** A config directory whose sources are all disabled, so nothing hits the network. */
function quietConfigDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-config-"));
  writeFileSync(
    join(dir, "market.yaml"),
    [
      "country: IL",
      "currency: ILS",
      "comp_period: month",
      "country_names: [Israel]",
      "currency_markers: { ILS: ['₪'] }",
      "sources:",
      "  comeet: { enabled: false }",
      "  greenhouse: { enabled: false }",
      "  lever: { enabled: false }",
      "  ashby: { enabled: false }",
      "  adzuna: { enabled: false }",
      "  remoteok: { enabled: false }",
      "clearance_patterns: []",
      "exclude_title_patterns: []",
      "city_aliases: { \"Tel Aviv\": \"Tel Aviv\" }",
      "remote_deny_regions: []",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(dir, "profile.yaml"),
    "name: Test\ncountry: IL\nexperience:\n  total_years: 10\n  management_years: 3\n",
    "utf8",
  );
  writeFileSync(join(dir, "tracks.yaml"), "tracks:\n  b:\n    label: B\n    title_include: [manager]\n", "utf8");
  return dir;
}

function usConfigDir(): string {
  const dir = quietConfigDir();
  const marketPath = join(dir, "market.yaml");
  const market = readFileSync(marketPath, "utf8")
    .replace("country: IL", "country: US")
    .replace("country_names: [Israel]", "country_names: [United States]");
  writeFileSync(marketPath, market, "utf8");
  return dir;
}

async function withConfig<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const before = configDir();
  setConfigDir(dir);
  try {
    // Await inside the guard: resetting the directory before an async body
    // finishes was letting it read the wrong config.
    return await fn();
  } finally {
    setConfigDir(before);
  }
}

const samplePlan: RunPlan = {
  version: 1,
  createdAt: "2026-12-06T00:00:00.000Z",
  field: { id: "it", label: "Hi-Tech", context: "", excludeTitles: [] },
  tracks: [
    {
      key: "b",
      label: "B",
      enabled: true,
      weight: 1,
      order: 1,
      brief: "Engineering management",
      title_include: ["manager"],
      title_exclude: [],
    },
  ],
  segments: [],
  filters: { locationPolicy: "", seniorityPolicy: "", payPolicy: "" },
  sources: ["greenhouse"],
  discovery: { queries: [] },
};


async function withPlan<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  return withConfig(dir, async () => {
    savePlan({
      ...samplePlan,
      field: { ...samplePlan.field, excludeTitles: ["sales"] },
    });
    return fn();
  });
}

test("collect reads companies from the directory, not a file", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "acme", name: "Acme", openRoles: 5 }]);

  const summary = await withConfig(dir, async () => runCollect(db));
  // No company for any adapter, so nothing is fetched — but the run must
  // complete and must not complain that no companies exist.
  assert.equal(summary.fetched, 0);
  for (const count of Object.values(summary.perSource)) assert.equal(count, 0);
});

test("collect uses the CV plan's segments to choose companies", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "tech", name: "Tech Co", segments: ["tech"] },
    { ats: "greenhouse", ident: "food", name: "Food Co", segments: ["food"] },
    { ats: "greenhouse", ident: "unknown", name: "Unknown Co" },
  ]);
  const collected: string[][] = [];

  await withConfig(dir, async () => {
    savePlan({ ...samplePlan, segments: ["food"] });
    await runCollect(db, {
      collect: async (companies) => {
        collected.push(companies.map((company) => company.name));
        return { jobs: [], errors: [], perSource: {} };
      },
    });
  });

  assert.deepEqual(collected, [["Food Co", "Unknown Co"]],
    "matching and unclassified boards are collected; unrelated segments are skipped");
});

test("follow waits for the CV plan before choosing existing companies by segment", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "tech", name: "Tech Co", segments: ["tech"] },
    { ats: "greenhouse", ident: "food", name: "Food Co", segments: ["food"] },
  ]);
  const collected: string[][] = [];

  await withConfig(dir, async () =>
    runFollow(db, {
      options: { ...defaultOptions("follow"), companyList: false },
      plan: async () => ({ ...samplePlan, segments: ["food"] }),
      collect: async (companies) => {
        collected.push(companies.map((company) => company.name));
        return { jobs: [], errors: [], perSource: {} };
      },
      scoreJobs: async () => outcome([]),
      provider: () => null,
    }),
  );

  assert.deepEqual(collected, [["Food Co"]]);
});

test("an empty directory collects nothing and does not throw", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");

  const summary = await withConfig(dir, async () => runCollect(db));
  assert.equal(summary.fetched, 0);
  assert.equal(summary.inserted, 0);
});

test("the directory survives a collect run", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "lever", ident: "acme", name: "Acme" }]);

  await withConfig(dir, async () => runCollect(db));
  assert.equal(listBoards(db).length, 1, "collecting must not consume the directory");
});

function job(id: string, title: string): Job {
  return {
    id,
    source: "test",
    company: "Acme",
    title,
    url: "https://example.com/job",
    locations: ["Tel Aviv"],
    remote: true,
    hybrid: false,
    description: "Lead the team.",
    lang: "en",
    country: "IL",
  };
}

/** The minimum a stubbed scoring pass must return. */
function outcome(scores: { jobId: string; score: number }[], failed: Job[] = []) {
  return {
    scores: scores.map((s) => ({ ...s, track: "b", reasons: ["stub"], flags: [] })),
    tokensIn: 10,
    tokensOut: 5,
    costUsd: 0,
    allowanceUsd: 0,
    model: "stub",
    failed: failed.map((j) => ({ job: j, reason: "stub failure" })),
    learnedJobIds: new Set<string>(),
  };
}

test("a scoring run sends every posting to the model", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager"), job("b", "Sales Manager")]);

  const asked: string[] = [];
  const descriptions: string[] = [];
  const summary = await withConfig(dir, async () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => {
        asked.push(...requests.map((r) => r.job.title));
        descriptions.push(...requests.map((r) => r.job.description));
        return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
      },
    }),
  );

  assert.equal(summary.evaluated, 2);
  assert.equal(summary.eligible, 2, "no title gate sits in front of the model");
  assert.equal(summary.scored, 2);
  assert.deepEqual(asked.sort(), ["Engineering Manager", "Sales Manager"]);
  assert.ok(descriptions.every((text) => text === "Lead the team."), "kept postings are loaded with descriptions");
  assert.ok(descriptions.length === 2);

  const scores = db.prepare("SELECT job_id FROM scores ORDER BY job_id").all() as {
    job_id: string;
  }[];
  assert.deepEqual(scores.map((s) => s.job_id), ["a", "b"]);
});

test("the early search collects what exists, then each batch the sweep finds", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  lever: { enabled: false }",
      "  lever: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "lever", ident: "known", name: "Known Co" }]);

  const collectedFrom: string[][] = [];
  const progress: { stage: string; unit?: string; done: number; total: number }[] = [];
  const summary = await withEnv({ COMPANY_LIST: "1" }, () =>
    withConfig(dir, async () =>
      runFollow(db, {
        plan: async () => samplePlan,
        provider: () => "opencode",
        companyList: async () => [{ name: "New Co" }],
        events: { progress: (value) => progress.push(value) },
        discoverFromList: async (options) => {
          const hit = { name: "New Co", source: "greenhouse", ident: "newco", openRoles: 2 };
          options?.onHit?.(hit);
          options?.onProgress?.(1, 1);
          return { names: 1, probed: 1, hits: [hit], checked: ["New Co"], errors: [] };
        },
        collect: async (companies, _market, _db, _keywords, onSource) => {
          collectedFrom.push(companies.map((company) => company.name));
          const jobs = companies.map((company, index) => job(`${company.name}-${index}`, "Engineering Manager"));
          onSource?.("lever", jobs.length);
          return { jobs, errors: [], perSource: { lever: jobs.length } };
        },
        scoreJobs: async (requests) =>
          outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
    ),
  );

  // The known company first, then the batch the sweep found.
  assert.deepEqual(collectedFrom[0], ["Known Co"]);
  assert.ok(collectedFrom.some((names) => names.includes("New Co")));
  assert.equal(summary.added, 1, "the sweep added one company");
  assert.equal(summary.collected, 2, "one posting from each company");
  assert.equal(summary.scored, 2);
  assert.ok(
    progress.some(
      (value) => value.stage === "collect" && value.unit === "sources" && value.done === 1,
    ),
    "the follow sweep reports source-unit collection progress",
  );
});

test("scoring batches are reported while a normal search is still running", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  lever: { enabled: false }",
      "  lever: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "lever", ident: "known", name: "Known Co" }]);
  const batches: { companies: number; postings: number; scored: number }[] = [];

  await withConfig(dir, async () =>
    runAll(db, {
      options: { ...defaultOptions("search"), discover: false, companyList: false },
      plan: async () => samplePlan,
      provider: () => "opencode",
      collect: async () => ({
        jobs: [job("a", "Engineering Manager"), job("b", "Engineering Manager")],
        errors: [],
        perSource: { lever: 2 },
      }),
      scoreJobs: async (requests, _tracks, _profile, options) => {
        const result = outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
        options?.onBatch?.(result.scores, result.model, false);
        return result;
      },
      events: { batch: (value) => batches.push(value) },
      writeDigest: () => "out/digest.md",
      pushTelegram: async () => false,
    }),
  );

  assert.ok(
    batches.some((batch) => batch.postings > 0 && batch.scored === 0),
    "the collection batch reports postings read",
  );
  assert.ok(batches.some((batch) => batch.scored > 0), "per-batch scoring events reach the page");
});

test("the follow search waits for the plan before choosing existing companies by segment", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  lever: { enabled: false }",
      "  lever: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "lever", ident: "known", name: "Known Co", segments: ["tech"] },
    { ats: "lever", ident: "food", name: "Food Co", segments: ["food"] },
  ]);

  const stages: string[] = [];
  let releasePlan!: () => void;
  const planGate = new Promise<void>((resolve) => {
    releasePlan = resolve;
  });
  let collectStarted = false;

  const running = withConfig(dir, () =>
    runFollow(db, {
      options: { ...defaultOptions("follow"), companyList: false },
      events: { stage: (name) => stages.push(name) },
      plan: async () => {
        await planGate;
        return { ...samplePlan, segments: ["food"] };
      },
      provider: () => "opencode",
      collect: async (companies) => {
        collectStarted = companies.some((company) => company.name === "Food Co");
        const jobs = companies.map((company, index) =>
          job(`${company.name}-${index}`, "Engineering Manager"),
        );
        return { jobs, errors: [], perSource: { lever: jobs.length } };
      },
      scoreJobs: async (requests) =>
        outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
    }),
  );

  for (let tick = 0; tick < 20; tick++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(collectStarted, false, "no companies are collected before segment selection");
  assert.deepEqual(stages, ["prepare"]);

  releasePlan();
  const summary = await running;
  assert.equal(collectStarted, true);
  assert.ok(stages.includes("existing"));
  assert.ok(stages.includes("score"));
  assert.equal(summary.collected, 1, "only the matching segment board was collected");
  assert.equal(summary.scored, 1);
});

test("a second pass scores only what arrived and keeps the scores on screen", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  const first = await withConfig(dir, async () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
    }),
  );
  assert.equal(first.scored, 1);

  // The sweep found another company while the visitor read the first results.
  upsertJobs(db, [job("b", "Platform Lead")]);
  const asked: string[] = [];
  const second = await withConfig(dir, async () =>
    runScore(db, {
      provider: () => "opencode",
      options: { ...defaultOptions("search"), scoreNew: true },
      scoreJobs: async (requests) => {
        asked.push(...requests.map((r) => r.job.title));
        return outcome(requests.map((r) => ({ jobId: r.job.id, score: 70 })));
      },
    }),
  );

  assert.deepEqual(asked, ["Platform Lead"], "the first pass is not paid for twice");
  assert.equal(second.scored, 1);
  const rows = db.prepare("SELECT job_id, score FROM scores ORDER BY job_id").all() as {
    job_id: string;
    score: number;
  }[];
  assert.deepEqual(
    rows.map((r) => [r.job_id, r.score]),
    [["a", 80], ["b", 70]],
    "the earlier score survives",
  );
});

test("a posting the plan excludes never reaches the model", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager"), job("b", "Sales Manager")]);

  const asked: string[] = [];
  const summary = await withConfig(dir, async () => {
    savePlan({
      ...samplePlan,
      field: { ...samplePlan.field, excludeTitles: ["sales"] },
    });
    return runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => {
        asked.push(...requests.map((r) => r.job.title));
        return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
      },
    });
  });

  assert.deepEqual(asked, ["Engineering Manager"], "the model sees only the survivors");
  assert.equal(summary.eligible, 1);
  assert.equal(summary.rejectReasons["excluded-title"], 1);
  const rejects = db.prepare("SELECT COUNT(*) AS n FROM rejects").get() as { n: number };
  assert.equal(rejects.n, 1, "the dropped posting is recorded with its reason");
});

test("an area filter drops known postings before the model and keeps remote and unknown", async () => {
  const dir = quietConfigDir();
  const marketPath = join(dir, "market.yaml");
  writeFileSync(
    marketPath,
    readFileSync(marketPath, "utf8")
      .replace(
        'city_aliases: { "Tel Aviv": "Tel Aviv" }',
        'city_aliases: { "Tel Aviv": "Tel Aviv", "Haifa": "Haifa" }',
      ) + "\nlocation_regions:\n  center: [\"Tel Aviv\"]\n  north: [\"Haifa\"]\n",
    "utf8",
  );
  const profilePath = join(dir, "profile.yaml");
  writeFileSync(
    profilePath,
    readFileSync(profilePath, "utf8") +
      "locations:\n  allowed: []\n  regions: [center]\n  remote_ok: true\n  remote_abroad_ok: true\n",
    "utf8",
  );
  const db = open(":memory:");
  upsertJobs(db, [
    { ...job("a", "Center Manager"), remote: false, locations: ["Tel Aviv"] },
    { ...job("b", "North Manager"), remote: false, locations: ["Haifa"] },
    { ...job("c", "Remote Manager"), remote: true, locations: ["Haifa"] },
    { ...job("d", "Unknown Manager"), remote: false, locations: ["Israel"] },
  ]);

  const asked: string[] = [];
  const summary = await withConfig(dir, async () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => {
        asked.push(...requests.map((r) => r.job.title));
        return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
      },
    }),
  );

  assert.deepEqual(asked.sort(), ["Center Manager", "Remote Manager", "Unknown Manager"]);
  assert.equal(summary.rejectReasons["outside-region"], 1);
  const rejects = db.prepare("SELECT reason FROM rejects").all() as { reason: string }[];
  assert.deepEqual(rejects.map((r) => r.reason), ["outside-region"]);
});

test("a failed model call writes no score rather than a zero", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  const summary = await withConfig(dir, async () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => outcome([], requests.map((r) => r.job)),
    }),
  );

  assert.equal(summary.scored, 0);
  assert.equal(summary.failed, 1);
  assert.equal(summary.failure, "stub failure");
  const scores = db.prepare("SELECT COUNT(*) AS n FROM scores").get() as { n: number };
  assert.equal(scores.n, 0, "a fake zero would poison ranking and the eval set");
});

test("the digest renders the matches and does not push when Telegram is off", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);
  saveScores(
    db,
    [{ jobId: "a", track: "b", score: 82, reasons: ["fits"], flags: [] }],
    "stub",
    "hash",
  );

  let written = "";
  const summary = await withConfig(dir, async () =>
    runDigest(db, {
      writeDigest: (markdown) => {
        written = markdown;
        return "out/digest.md";
      },
      pushTelegram: async () => false,
    }),
  );

  assert.equal(summary.matches, 1);
  assert.equal(summary.pushed, false);
  assert.match(written, /Acme/);
  assert.match(written, /Engineering Manager/);
  assert.match(written, /82/);
});

test("the digest never lists postings below the 20% display floor", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [
    job("low", "Low Fit Manager"),
    job("floor", "Floor Fit Manager"),
  ]);
  saveScores(
    db,
    [
      { jobId: "low", track: "b", score: 19, reasons: ["weak"], flags: [] },
      { jobId: "floor", track: "b", score: 20, reasons: ["edge"], flags: [] },
    ],
    "stub",
    "hash",
  );
  let written = "";
  const summary = await withConfig(dir, async () =>
    runDigest(db, {
      options: { ...defaultOptions("search"), minScore: 5 },
      writeDigest: (markdown) => {
        written = markdown;
        return "out/digest.md";
      },
      pushTelegram: async () => false,
    }),
  );
  assert.equal(summary.matches, 1);
  assert.match(written, /Floor Fit Manager/);
  assert.doesNotMatch(written, /Low Fit Manager/);
});

test("the digest excludes foreign and global remote even when the old area preference is true", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [
    job("local", "Engineering Manager"),
    { ...job("foreign", "Foreign Engineering Manager"), locations: ["New York, NY"], remote: true },
    { ...job("global", "Global Engineering Manager"), locations: ["Worldwide remote"], remote: true },
  ]);
  saveScores(
    db,
    [
      { jobId: "local", track: "b", score: 82, reasons: ["fits"], flags: [] },
      { jobId: "foreign", track: "b", score: 82, reasons: ["fits"], flags: [] },
      { jobId: "global", track: "b", score: 82, reasons: ["fits"], flags: [] },
    ],
    "stub",
    "hash",
  );

  const closed = await withConfig(dir, async () =>
    runDigest(db, {
      writeDigest: () => "out/digest.md",
      pushTelegram: async () => false,
    }),
  );
  assert.equal(closed.matches, 1, "foreign/global remote is excluded by default");

  const profile = join(dir, "profile.yaml");
  writeFileSync(
    profile,
    readFileSync(profile, "utf8") +
      "\nlocations:\n  allowed: []\n  regions: []\n  remote_abroad_ok: true\n",
    "utf8",
  );
  const opened = await withConfig(dir, async () =>
    runDigest(db, {
      writeDigest: () => "out/digest.md",
      pushTelegram: async () => false,
    }),
  );
  assert.equal(opened.matches, 1, "opting into remote areas never includes foreign country roles");
});

test("a full run collects, scores and digests in order", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");

  const summary = await withConfig(dir, async () =>
    runAll(db, {
      plan: async () => samplePlan,
      collect: async () => ({
        jobs: [job("a", "Engineering Manager")],
        errors: [],
        perSource: { stub: 1 },
      }),
      provider: () => "opencode",
      scoreJobs: async (requests) =>
        outcome(requests.map((r) => ({ jobId: r.job.id, score: 79 }))),
      writeDigest: () => "out/digest.md",
      pushTelegram: async () => false,
    }),
  );

  assert.equal(summary.collected, 1);
  assert.equal(summary.evaluated, 1);
  assert.equal(summary.eligible, 1);
  assert.equal(summary.scored, 1);
  assert.equal(summary.matches, 1);
  assert.equal(summary.digest, "out/digest.md");

  const st = stats(db);
  assert.equal(st.jobs, 1, "the collected posting is stored");
  assert.equal(st.scored, 1);
});

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("learned scores carry their rule version and a record of what was shown", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  await withConfig(dir, async () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => ({
        ...outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
        learnedJobIds: new Set(requests.map((r) => r.job.id)),
      }),
    }),
  );

  const row = db.prepare("SELECT variant, learning_version FROM scores").get() as {
    variant: string;
    learning_version: string;
  };
  assert.equal(row.variant, "learned");
  assert.equal(row.learning_version, LEARNING_VERSION);

  const runs = db.prepare("SELECT COUNT(*) AS n FROM learning_runs").get() as { n: number };
  assert.equal(runs.n, 1, "the block that reached the model is recorded");
});

test("without learned evidence the score is baseline and no run is recorded", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  await withConfig(dir, async () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
    }),
  );

  const row = db.prepare("SELECT variant, learning_version FROM scores").get() as {
    variant: string;
    learning_version: string | null;
  };
  assert.equal(row.variant, "baseline");
  assert.equal(row.learning_version, null);
  const runs = db.prepare("SELECT COUNT(*) AS n FROM learning_runs").get() as { n: number };
  assert.equal(runs.n, 0);
});

test("shadow scoring saves a baseline twin for the learned postings only", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  const calls: { learning: unknown }[] = [];
  await withEnv({ LEARNING_SHADOW: "10" }, () =>
    withConfig(dir, async () =>
      runScore(db, {
        provider: () => "opencode",
        options: { ...defaultOptions("search"), learningShadow: 10 },
        scoreJobs: async (requests, _tracks, _profile, options) => {
          calls.push({ learning: options.learning });
          return {
            ...outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
            learnedJobIds: new Set(requests.map((r) => r.job.id)),
          };
        },
      }),
    ),
  );

  assert.equal(calls.length, 2, "one learned pass and one baseline pass");
  assert.equal(calls[1].learning, undefined, "the twin is scored without learning");

  const twins = db.prepare("SELECT COUNT(*) AS n FROM shadow_scores").get() as { n: number };
  assert.equal(twins.n, 1);
});

test("nothing learned means no shadow twin is paid for", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  let calls = 0;
  await withEnv({ LEARNING_SHADOW: "10" }, () =>
    withConfig(dir, async () =>
      runScore(db, {
        provider: () => "opencode",
        options: { ...defaultOptions("search"), learningShadow: 10 },
        scoreJobs: async (requests) => {
          calls++;
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
        },
      }),
    ),
  );

  assert.equal(calls, 1);
  const twins = db.prepare("SELECT COUNT(*) AS n FROM shadow_scores").get() as { n: number };
  assert.equal(twins.n, 0);
});

test("two samples are averaged before a score is stored", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  let call = 0;
  const seen: number[] = [];
  await withEnv({ SCORE_SAMPLES: "2" }, () =>
    withConfig(dir, async () =>
      runScore(db, {
        provider: () => "opencode",
        options: { ...defaultOptions("search"), samples: 2 },
        scoreJobs: async (requests) => {
          call++;
          const value = call === 1 ? 80 : 60;
          seen.push(value);
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: value })));
        },
      }),
    ),
  );

  assert.deepEqual(seen, [80, 60], "the run really asked twice");
  const row = db.prepare("SELECT score FROM scores").get() as { score: number };
  assert.equal(row.score, 70, "the stored score is the average");
});

test("without a key the run filters and reports, but never calls the model", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  let called = false;
  const summary = await withConfig(dir, async () =>
    runScore(db, {
      provider: () => null,
      scoreJobs: async (requests) => {
        called = true;
        return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
      },
    }),
  );

  assert.equal(called, false);
  assert.equal(summary.eligible, 1, "the filters still did their work");
  assert.equal(summary.scored, 0);
});

test("editing the profile invalidates stored scores instead of keeping them", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);

  const run = () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
    });

  await withConfig(dir, run);
  const first = db.prepare("SELECT profile_hash FROM scores").get() as { profile_hash: string };

  // A different profile means a different hash: the scores were made against
  // criteria that no longer exist.
  writeFileSync(
    join(dir, "profile.yaml"),
    "name: Test\ncountry: IL\nstack: [Kotlin]\n" +
      "experience: { total_years: 10, management_years: 3 }\n",
    "utf8",
  );
  await withConfig(dir, run);

  const second = db.prepare("SELECT profile_hash FROM scores").get() as { profile_hash: string };
  assert.notEqual(second.profile_hash, first.profile_hash);
  const rows = db.prepare("SELECT COUNT(*) AS n FROM scores").get() as { n: number };
  assert.equal(rows.n, 1, "the old score is gone and the posting was scored again");
});

test("the run scorer accepts collected candidates and only changed ids for incremental passes", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);
  await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () => {
      const firstAsked: string[] = [];
      await runScore(db, {
        provider: () => "opencode",
        scoreJobs: async (requests) => {
          firstAsked.push(...requests.map((r) => r.job.title));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
        },
      });
      assert.deepEqual(firstAsked, ["Engineering Manager"]);

      const added = job("b", "Platform Lead");
      upsertJobs(db, [added]);
      const secondAsked: string[] = [];
      const summary = await runScore(db, {
        provider: () => "opencode",
        changedIds: [added.id],
        scoreJobs: async (requests) => {
          secondAsked.push(...requests.map((r) => r.job.title));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 90 })));
        },
      });
      assert.deepEqual(secondAsked, ["Platform Lead"], "unchanged postings are not loaded or re-prefiltered");
      assert.equal(summary.scored, 1);
    }),
  );
});

test("rejected postings stay out of the model without per-job evaluated writes", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("sales", "Sales Manager")]);
  await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () => {
      await withPlan(dir, () =>
        runScore(db, {
          provider: () => "opencode",
          scoreJobs: async (requests) => outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
        }),
      );
      const row = db.prepare("SELECT evaluated FROM jobs WHERE id = 'sales'").get() as { evaluated: number };
      assert.equal(Number(row.evaluated), 0, "rejected rows are not batch-updated");

      upsertJobs(db, [job("eng", "Engineering Manager")]);
      const asked: string[] = [];
      const summary = await withPlan(dir, () =>
        runScore(db, {
          provider: () => "opencode",
          scoreJobs: async (requests) => {
            asked.push(...requests.map((r) => r.job.title));
            return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
          },
        }),
      );
      assert.deepEqual(asked, ["Engineering Manager"], "the prior rejection is recomputed cheaply");
      assert.equal(summary.scored, 1);
    }),
  );
});

test("a stopped scoring pass leaves unfinished postings queued and the next search scores them", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);
  let calls = 0;
  await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () => {
      await runScore(db, {
        provider: () => "opencode",
        scoreJobs: async (requests) => {
          calls++;
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
        },
      });
      assert.equal(calls, 1);

      upsertJobs(db, [job("b", "Platform Lead")]);
      const controller = new AbortController();
      const stopped = await runScore(db, {
        provider: () => "opencode",
        changedIds: ["b"],
        options: { ...defaultOptions("search"), signal: controller.signal },
        scoreJobs: async (requests) => {
          calls++;
          controller.abort();
          return outcome([], requests.map((r) => r.job));
        },
      });
      assert.equal(stopped.scored, 0);

      const asked: string[] = [];
      const recovered = await runScore(db, {
        provider: () => "opencode",
        // Collection can be fresh and report no changes after an aborted pass.
        changedIds: [],
        scoreJobs: async (requests) => {
          asked.push(...requests.map((r) => r.job.title));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 70 })));
        },
      });
      assert.deepEqual(asked, ["Platform Lead"], "the stopped posting is retried without rescoring the finished one");
      assert.equal(recovered.scored, 1);
      const count = db.prepare("SELECT COUNT(*) AS n FROM scores").get() as { n: number };
      assert.equal(count.n, 2);

      let extraCalls = 0;
      const idle = await runScore(db, {
        provider: () => "opencode",
        changedIds: [],
        scoreJobs: async () => {
          extraCalls++;
          return outcome([]);
        },
      });
      assert.equal(idle.scored, 0);
      assert.equal(extraCalls, 0, "once settled, an unchanged pass stays incremental");
    }),
  );
});

test("a follow batch retries an unfinished scoring backlog and only then clears pending", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);
  await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () => {
      const base = () =>
        runScore(db, {
          provider: () => "opencode",
          scoreJobs: async (requests) =>
            outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
        });
      await base();

      upsertJobs(db, [job("b", "Platform Lead")]);
      const controller = new AbortController();
      await runScore(db, {
        provider: () => "opencode",
        changedIds: ["b"],
        options: { ...defaultOptions("search"), signal: controller.signal },
        scoreJobs: async (requests) => {
          controller.abort();
          return outcome([], requests.map((r) => r.job));
        },
      });

      // The follow sweep finds a new posting while the earlier pass is still
      // unfinished; its scoped onlyIds pass must include the backlog.
      upsertJobs(db, [job("c", "Team Lead")]);
      const asked: string[] = [];
      const follow = await runScore(db, {
        provider: () => "opencode",
        newOnly: true,
        onlyIds: new Set(["c"]),
        scoreJobs: async (requests) => {
          asked.push(...requests.map((r) => r.job.title));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 75 })));
        },
      });
      assert.deepEqual(asked.sort(), ["Platform Lead", "Team Lead"]);
      assert.equal(follow.scored, 2);
      assert.equal(getMeta(db, "score.pending"), "0");

      // An empty scoped pass also retries a pending backlog instead of
      // clearing the marker.
      upsertJobs(db, [job("d", "Backend Team Lead")]);
      const second = new AbortController();
      await runScore(db, {
        provider: () => "opencode",
        changedIds: ["d"],
        options: { ...defaultOptions("search"), signal: second.signal },
        scoreJobs: async (requests) => {
          second.abort();
          return outcome([], requests.map((r) => r.job));
        },
      });
      const retried: string[] = [];
      const emptyScope = await runScore(db, {
        provider: () => "opencode",
        newOnly: true,
        onlyIds: new Set<string>(),
        scoreJobs: async (requests) => {
          retried.push(...requests.map((r) => r.job.title));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 76 })));
        },
      });
      assert.deepEqual(retried, ["Backend Team Lead"]);
      assert.equal(emptyScope.scored, 1);

      let calls = 0;
      const settled = await runScore(db, {
        provider: () => "opencode",
        changedIds: [],
        scoreJobs: async () => {
          calls++;
          return outcome([]);
        },
      });
      assert.equal(settled.scored, 0);
      assert.equal(calls, 0);
    }),
  );
});

test("resuming after an interrupted collection scores postings from the committed batch", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "one", name: "One Co", openRoles: 2 },
    { ats: "greenhouse", ident: "two", name: "Two Co", openRoles: 1 },
  ]);
  const options = {
    ...defaultOptions("search"),
    collectionBatchSize: 1,
    companyList: false,
    backup: false,
  };
  const asked: string[] = [];
  const scoreStub = async (requests: { job: Job }[]) => {
    asked.push(...requests.map((r) => r.job.company));
    return outcome(requests.map((r) => ({ jobId: r.job.id, score: 79 })));
  };
  const collectFor = (title: string, failSecond: boolean) => {
    let calls = 0;
    return async (companies: { name: string; source: string; ident?: string }[]) => {
      calls++;
      if (failSecond && calls > 1) throw new Error("tab closed");
      const jobs = companies.map((company, index) => ({
        ...job(`${company.ident}-${index}`, title),
        source: company.source,
        company: company.name,
      }));
      return {
        jobs,
        errors: [],
        perSource: { greenhouse: jobs.length },
        boards: companies.map((company) => ({
          ats: company.source,
          ident: company.ident ?? company.name,
          ok: true,
          fetched: jobs.length,
        })),
      };
    };
  };
  await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () => {
      await assert.rejects(
        () =>
          runAll(db, {
            options,
            plan: async () => samplePlan,
            provider: () => "opencode",
            collect: collectFor("Engineering Manager", true) as never,
            scoreJobs: scoreStub,
            writeDigest: () => "out/digest.md",
            pushTelegram: async () => false,
          }),
        /tab closed/,
      );
      assert.equal(getMeta(db, "score.pending"), "1");
      assert.equal(
        (db.prepare("SELECT COUNT(*) AS n FROM scores").get() as { n: number }).n,
        0,
        "the interrupted collection scored nothing",
      );

      const resumed = await runAll(db, {
        options,
        plan: async () => samplePlan,
        provider: () => "opencode",
        collect: collectFor("Engineering Manager", false) as never,
        scoreJobs: scoreStub,
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      });
      assert.deepEqual(asked.sort(), ["One Co", "Two Co"]);
      assert.equal(resumed.scored, 2);
      assert.equal(getMeta(db, "score.pending"), "0");
    }),
  );
});

test("a sweep batch committed during scoring stays pending when the budget stops follow", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  let startedScoring!: () => void;
  const scoringStarted = new Promise<void>((resolve) => {
    startedScoring = resolve;
  });
  let releaseScoring!: () => void;
  const scoringGate = new Promise<void>((resolve) => {
    releaseScoring = resolve;
  });
  let batchBCollected!: () => void;
  const batchBGate = new Promise<void>((resolve) => {
    batchBCollected = resolve;
  });
  let scoreCalls = 0;
  const summary = await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () =>
      runFollow(db, {
        options: {
          ...defaultOptions("follow"),
          companyList: false,
          discoverOnRun: 1,
          discoverLimit: 20,
          budget: { maxCostUsd: 0.01 },
        },
        plan: async () => samplePlan,
        provider: () => "opencode",
        discoverFromList: async (options) => {
          for (let i = 0; i < 10; i++) {
            options?.onHit?.({
              name: `A${i}`,
              source: "greenhouse",
              ident: `a${i}`,
              openRoles: 1,
            });
          }
          await scoringStarted;
          for (let i = 0; i < 10; i++) {
            options?.onHit?.({
              name: `B${i}`,
              source: "greenhouse",
              ident: `b${i}`,
              openRoles: 1,
            });
          }
          await batchBGate;
          releaseScoring();
          return { names: 20, probed: 20, hits: [], checked: [], errors: [] };
        },
        collect: async (companies, _market, _db, _keywords, _onSource, scope) => {
          if (scope !== "boards") return { jobs: [], errors: [], perSource: {} };
          const jobs = companies.map((company, index) => ({
            ...job(`${company.ident}-${index}`, "Engineering Manager"),
            source: company.source,
            company: company.name,
          }));
          if (companies.some((company) => company.name === "B0")) batchBCollected();
          return {
            jobs,
            errors: [],
            perSource: { greenhouse: jobs.length },
            boards: companies.map((company) => ({
              ats: company.source,
              ident: company.ident ?? company.name,
              ok: true,
              fetched: 1,
            })),
          };
        },
        scoreJobs: async (requests) => {
          scoreCalls++;
          if (scoreCalls === 1) {
            startedScoring();
            await scoringGate;
          }
          return { ...outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))), costUsd: 1 };
        },
      }),
    ),
  );
  assert.equal(scoreCalls, 1);
  assert.equal(summary.partial, true, "the budget stopped the run before the second batch scored");
  assert.equal(isScorePending(db), true, "the concurrent batch's marker survived the finished pass");

  const asked: string[] = [];
  const resumed = await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () =>
      runScore(db, {
        provider: () => "opencode",
        changedIds: [],
        scoreJobs: async (requests) => {
          asked.push(...requests.map((r) => r.job.id));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 78 })));
        },
      }),
    ),
  );
  assert.equal(asked.length, 10);
  assert.ok(asked.every((id) => id.startsWith("b")), "only the unscored second batch is retried");
  assert.equal(resumed.scored, 10);
  assert.equal(isScorePending(db), false);
});

test("same-run collection marking does not broaden a normal search's scoring scope", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "board", name: "New Co" }]);
  upsertJobs(db, [job("legacy", "Legacy Lead")]);
  const asked: string[] = [];
  const summary = await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () =>
      runAll(db, {
        options: { ...defaultOptions("search"), companyList: false, backup: false },
        plan: async () => samplePlan,
        provider: () => "opencode",
        collect: async (companies) => {
          const fresh = {
            ...job("fresh", "Engineering Manager"),
            source: "greenhouse",
            company: "New Co",
          };
          return {
            jobs: [fresh],
            errors: [],
            perSource: { greenhouse: 1 },
            boards: companies.map((company) => ({
              ats: company.source,
              ident: company.ident ?? company.name,
              ok: true,
              fetched: 1,
            })),
          };
        },
        scoreJobs: async (requests) => {
          asked.push(...requests.map((r) => r.job.id));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
        },
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
    ),
  );
  assert.deepEqual(asked, ["fresh"], "the unrelated unscored posting stays out of this run");
  assert.equal(summary.scored, 1);
  assert.equal(isScorePending(db), false);
});

test("same-run follow collection marking does not broaden a batch's scoring scope", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "board", name: "New Co" }]);
  upsertJobs(db, [job("legacy", "Legacy Lead")]);
  const asked: string[] = [];
  const summary = await withConfig(dir, async () =>
    runFollow(db, {
      options: {
        ...defaultOptions("follow"),
        collectionBatchSize: 1,
        companyList: false,
      },
      plan: async () => samplePlan,
      provider: () => "opencode",
      collect: async (companies) => {
        const fresh = {
          ...job("fresh", "Engineering Manager"),
          source: "greenhouse",
          company: "New Co",
        };
        return {
          jobs: [fresh],
          errors: [],
          perSource: { greenhouse: 1 },
          boards: companies.map((company) => ({
            ats: company.source,
            ident: company.ident ?? company.name,
            ok: true,
            fetched: 1,
          })),
        };
      },
      scoreJobs: async (requests) => {
        asked.push(...requests.map((r) => r.job.id));
        return outcome(requests.map((r) => ({ jobId: r.job.id, score: 81 })));
      },
    }),
  );
  assert.deepEqual(asked, ["fresh"]);
  assert.equal(summary.scored, 1);
  assert.equal(isScorePending(db), false);
});

test("follow scores a pre-existing pending backlog even when collection has no changes", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("backlog", "Engineering Manager")]);
  markScorePending(db);
  const asked: string[] = [];
  let collected = false;
  const summary = await withConfig(dir, async () =>
    runFollow(db, {
      options: { ...defaultOptions("follow"), companyList: false },
      plan: async () => samplePlan,
      provider: () => "opencode",
      collect: async () => {
        collected = true;
        return { jobs: [], errors: [], perSource: {} };
      },
      scoreJobs: async (requests) => {
        asked.push(...requests.map((r) => r.job.id));
        return outcome(requests.map((r) => ({ jobId: r.job.id, score: 77 })));
      },
    }),
  );
  assert.equal(collected, false, "no due boards were fetched");
  assert.deepEqual(asked, ["backlog"]);
  assert.equal(summary.scored, 1);
  assert.equal(isScorePending(db), false);
});

test("a scoring pass cannot clear a pending marker committed while it runs", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);
  await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () => {
      // Establish the prompt key and score the first posting.
      await runScore(db, {
        provider: () => "opencode",
        scoreJobs: async (requests) =>
          outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
      });
      upsertJobs(db, [job("b", "Platform Lead")]);
      let marked = false;
      const first = await runScore(db, {
        provider: () => "opencode",
        changedIds: ["b"],
        scoreJobs: async (requests) => {
          if (!marked) {
            marked = true;
            upsertJobs(db, [job("c", "Backend Team Lead")]);
            markScorePending(db);
          }
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
        },
      });
      assert.equal(first.scored, 1);
      assert.equal(first.pending, false, "this pass itself finished");
      assert.equal(isScorePending(db), true, "the concurrent collection batch stays pending");

      const asked: string[] = [];
      const next = await runScore(db, {
        provider: () => "opencode",
        changedIds: [],
        scoreJobs: async (requests) => {
          asked.push(...requests.map((r) => r.job.id));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 79 })));
        },
      });
      assert.deepEqual(asked, ["c"]);
      assert.equal(next.scored, 1);
      assert.equal(isScorePending(db), false);
    }),
  );
});

test("a multi-sample scoring pass keeps pending until its scores are saved", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);
  let calls = 0;
  const learned = (requests: { job: Job }[]) => ({
    ...outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
    learnedJobIds: new Set(requests.map((r) => r.job.id)),
  });
  await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () => {
      await assert.rejects(
        () =>
          runScore(db, {
            provider: () => "opencode",
            options: {
              ...defaultOptions("search"),
              samples: 2,
              learningShadow: 1,
            },
            scoreJobs: async (requests) => {
              calls++;
              if (calls === 3) throw new Error("shadow interrupted");
              return learned(requests);
            },
          }),
        /shadow interrupted/,
      );
      assert.equal(getMeta(db, "score.pending"), "1");
      assert.equal(getMeta(db, "score.prompt_key"), undefined);
      const none = db.prepare("SELECT COUNT(*) AS n FROM scores").get() as { n: number };
      assert.equal(none.n, 0, "interrupted multi-sample pass saved no scores");

      const asked: string[] = [];
      const recovered = await runScore(db, {
        provider: () => "opencode",
        changedIds: [],
        scoreJobs: async (requests) => {
          asked.push(...requests.map((r) => r.job.title));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 77 })));
        },
      });
      assert.deepEqual(asked, ["Engineering Manager"]);
      assert.equal(recovered.scored, 1);
      assert.equal(getMeta(db, "score.pending"), "0");
      const count = db.prepare("SELECT COUNT(*) AS n FROM scores").get() as { n: number };
      assert.equal(count.n, 1);
    }),
  );
});

test("an unchanged profile reuses stored scores and a model change invalidates them", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager")]);
  let calls = 0;
  const run = () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) => {
        calls++;
        return outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 })));
      },
    });

  await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () => {
      const first = await run();
      assert.equal(first.scored, 1);
      assert.equal(calls, 1);

      const second = await run();
      assert.equal(calls, 1, "the unchanged prompt must not call the model again");
      assert.equal(second.evaluated, 0);
      assert.equal(second.scored, 0);
      const count = db.prepare("SELECT COUNT(*) AS n FROM scores").get() as { n: number };
      assert.equal(count.n, 1, "the stored score stays");
    }),
  );

  await withEnv({ LLM_MODEL: "other-model" }, () =>
    withConfig(dir, async () => {
      const third = await run();
      assert.equal(calls, 2, "a different model invalidates stored scores");
      assert.equal(third.scored, 1);
      const row = db.prepare("SELECT profile_hash FROM scores").get() as { profile_hash: string };
      assert.match(row.profile_hash, /^[0-9a-f]{16}$/);
    }),
  );
});

test("a posting the model scores zero is kept out of the list", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Sales Manager")]);

  const summary = await withConfig(dir, async () =>
    runScore(db, {
      provider: () => "opencode",
      scoreJobs: async (requests) =>
        outcome(requests.map((r) => ({ jobId: r.job.id, score: 0 }))),
    }),
  );

  assert.equal(summary.eligible, 1, "it was judged, not filtered out");
  const listed = db
    .prepare("SELECT COUNT(*) AS n FROM scores WHERE score > 0")
    .get() as { n: number };
  assert.equal(Number(listed.n), 0, "a zero is stored but never shown");
});

test("a failed run is recorded before the error is rethrown", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");

  await assert.rejects(
    () =>
      withConfig(dir, async () =>
        runAll(db, {
      plan: async () => samplePlan,
          collect: async () => {
            throw new Error("network down");
          },
        }),
      ),
    /network down/,
  );

  const row = db.prepare("SELECT errors FROM runs").get() as { errors: string };
  assert.match(String(row.errors), /network down/, "the failure is visible in the run log");
});

test("shadow scoring moves on to postings that have no twin yet", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertJobs(db, [job("a", "Engineering Manager"), job("b", "Platform Manager")]);

  // "a" already has a baseline twin from an earlier run.
  saveShadowScores(
    db,
    [{ jobId: "a", track: "b", score: 70, reasons: [], flags: [] }],
    "stub",
    LEARNING_VERSION,
  );

  const shadowed: string[] = [];
  let call = 0;
  await withEnv({ LEARNING_SHADOW: "1" }, () =>
    withConfig(dir, async () =>
      runScore(db, {
        provider: () => "opencode",
        options: { ...defaultOptions("search"), learningShadow: 1 },
        scoreJobs: async (requests, _tracks, _profile, options) => {
          call++;
          if (call === 2) shadowed.push(...requests.map((r) => r.job.id));
          return {
            ...outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
            learnedJobIds: new Set(requests.map((r) => r.job.id)),
          };
        },
      }),
    ),
  );

  assert.deepEqual(shadowed, ["b"], "the posting without a twin is chosen, not the first one");
});

test("the public company list adds boards in addition to discovery", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "old", name: "Old Co" }]);
  recordAttempts(db, ["Recent Co"]);
  let probed: string[] = [];

  await withConfig(dir, async () =>
      runAll(db, {
        plan: async () => samplePlan,
        options: { ...defaultOptions("search"), companyList: true },
        companyList: async () => [{ name: "Old Co" }, { name: "Recent Co" }, { name: "New Co" }],
        discoverFromList: async (options) => {
          probed = options?.names ?? [];
          return {
            names: probed.length,
            probed: probed.length,
            hits: [{ name: "New Co", source: "workable", ident: "newco", openRoles: 2 }],
            checked: probed,
            errors: [],
          };
        },
        collect: async () => ({ jobs: [], errors: [], perSource: {} }),
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
  );

  assert.deepEqual(probed, ["New Co"], "known and recently probed names are skipped");
  assert.ok(
    listBoards(db).some((b) => b.ats === "workable" && b.ident === "newco"),
    "the hit is stored alongside the existing directory",
  );
});

test("the US company list seeds the directory without a search key", async () => {
  const dir = usConfigDir();
  const db = open(":memory:");
  let ilListCalled = false;
  let usListCalled = false;
  let probed: string[] = [];

  const result = await withConfig(dir, async () =>
    runScan(db, {
      options: { ...defaultOptions("scan"), discover: false },
      companyList: async () => {
        ilListCalled = true;
        return [{ name: "Wrong Market" }];
      },
      usCompanyList: async () => {
        usListCalled = true;
        return [{ name: "US Startup" }];
      },
      discoverFromList: async (options) => {
        probed = options?.names ?? [];
        return {
          names: probed.length,
          probed: probed.length,
          hits: [{ name: "US Startup", source: "greenhouse", ident: "usstartup", openRoles: 2 }],
          checked: probed,
          errors: [],
        };
      },
    }),
  );

  assert.equal(usListCalled, true);
  assert.equal(ilListCalled, false, "the IL directory is not read for a US market");
  assert.deepEqual(probed, ["US Startup"]);
  assert.equal(result.added, 1);
  assert.ok(listBoards(db).some((b) => b.ats === "greenhouse" && b.ident === "usstartup"));
});

test("a company-list scan failure is reported instead of looking empty", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");

  await assert.rejects(
    () =>
      withConfig(dir, () =>
        runScan(db, {
          options: { ...defaultOptions("scan"), discover: false },
          companyList: async () => {
            throw new Error("directory down");
          },
        }),
      ),
    /Could not build the company list: directory down/,
  );
});

test("a run summary carries collection errors and scoring failures", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");

  const collected = await withConfig(dir, async () =>
    runAll(db, {
      plan: async () => samplePlan,
      collect: async () => ({
        jobs: [],
        errors: [{ source: "greenhouse", message: "boom" }],
        perSource: { greenhouse: 0 },
      }),
      provider: () => null,
      writeDigest: () => "out/digest.md",
      pushTelegram: async () => false,
    }),
  );
  assert.equal(collected.collected, 0);
  assert.equal(collected.errors.length, 1);
  assert.equal(collected.errors[0].source, "greenhouse");
  assert.equal(collected.failed, 0);
});

test("a run can skip the company list on request", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  let listed = 0;

  await withEnv({ COMPANY_LIST: "1", SKIP_COMPANY_LIST: "1" }, () =>
    withConfig(dir, async () =>
      runAll(db, {
        plan: async () => samplePlan,
        companyList: async () => {
          listed++;
          return [{ name: "New Co" }];
        },
        collect: async () => ({ jobs: [], errors: [], perSource: {} }),
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
    ),
  );

  assert.equal(listed, 0, "the company list is not even fetched");
});

test("a scan stops when the run is cancelled", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  let listed = false;

  await withEnv({ COMPANY_LIST: "1" }, () =>
    withConfig(dir, async () => {
      await assert.rejects(
        runScan(db, {
          options: { ...defaultOptions("scan"), signal: AbortSignal.abort() },
          companyList: async () => {
            listed = true;
            return [];
          },
        }),
        /cancelled/,
      );
    }),
  );

  assert.equal(listed, false);
});

test("a scan with DISCOVER_ON_RUN probes the market's public categories", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8") +
      '\ncompany_list_categories:\n  - "Category:Example companies"\n',
    "utf8",
  );
  const db = open(":memory:");
  let categoriesSeen: readonly string[] | undefined;

  await withConfig(dir, async () => {
    const result = await runScan(db, {
      options: {
        ...defaultOptions("scan"),
        companyList: false,
        discoverOnRun: 1,
        discoverLimit: 5,
      },
      discoverFromList: async (options) => {
        categoriesSeen = options?.categories;
        return {
          names: 1,
          probed: 1,
          hits: [{ name: "Category Co", source: "greenhouse", ident: "categoryco", openRoles: 2 }],
          checked: ["Category Co"],
          errors: [],
        };
      },
    });
    assert.equal(result.added, 1);
  });

  assert.deepEqual(categoriesSeen, ["Category:Example companies"]);
  assert.ok(listBoards(db).some((board) => board.ident === "categoryco"));
});

test("a scan builds the directory without collecting or scoring", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");

  await withEnv({ COMPANY_LIST: "1" }, () =>
    withConfig(dir, async () => {
      const result = await runScan(db, {
        companyList: async () => [{ name: "New Co" }],
        discoverFromList: async () => ({
          names: 1,
          probed: 1,
          hits: [{ name: "New Co", source: "workday", ident: "example", openRoles: 2 }],
          checked: ["New Co"],
          errors: [],
        }),
      });
      assert.equal(result.added, 1);
    }),
  );

  assert.ok(listBoards(db).some((b) => b.ident === "example"));
  assert.ok(getMeta(db, "scan.at"));
  assert.equal(stats(db).jobs, 0, "a scan fetches no postings");
});

test("a scan saves each company as it is found and reports the count", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  const seen: number[][] = [];
  const companyBatches: string[][] = [];

  await withConfig(dir, async () => {
      await runScan(db, {
        companyList: async () => [{ name: "Early Co" }],
        events: {
          progress: (value) => seen.push([value.done, value.total, value.found]),
          companies: (value) => companyBatches.push(value.names),
        },
        discoverFromList: async (options) => {
          const hits = Array.from({ length: 10 }, (_, i) => ({
            name: `Early Co ${i}`,
            source: "lever" as const,
            ident: `earlyco${i}`,
            openRoles: 1,
          }));
          // As the real sweep does: boards are handed over in batches of ten
          // before the sweep ends.
          for (const hit of hits) options?.onHit?.(hit);
          options?.onProgress?.(10, 10);
          assert.equal(
            hits.filter((hit) => listBoards(db).some((b) => b.ident === hit.ident)).length,
            10,
            "the batch is stored before the sweep finishes",
          );
          return { names: 10, probed: 10, hits, checked: hits.map((h) => h.name), errors: [] };
        },
      });
  });

  assert.deepEqual(seen, [[10, 10, 10]]);
  assert.equal(listBoards(db).length, 10);
  assert.deepEqual(companyBatches.flat().sort(), Array.from({ length: 10 }, (_, i) => `Early Co ${i}`).sort());
});

test("a scan with DISCOVER_ON_RUN and companyList probes each source name once", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8") +
      '\ncompany_list: israel_high_tech\n' +
      'company_list_categories:\n  - "Category:Example companies"\n',
    "utf8",
  );
  const db = open(":memory:");
  let calls = 0;
  let seenNames: string[] = [];
  let seenCategories: readonly string[] | undefined;
  let seenCategoryLimit: number | undefined;
  await withConfig(dir, async () => {
    const result = await runScan(db, {
      options: {
        ...defaultOptions("scan"),
        companyList: true,
        discoverOnRun: 1,
        discoverLimit: 2,
      },
      companyList: async () => [{ name: "Shared Co" }, { name: "Shared Co" }, { name: "Provider Co" }],
      discoverFromList: async (options) => {
        calls++;
        seenNames = options?.names ?? [];
        seenCategories = options?.categories;
        seenCategoryLimit = options?.categoryLimit;
        return {
          names: seenNames.length,
          probed: seenNames.length,
          hits: seenNames.map((name) => ({
            name,
            source: "greenhouse",
            ident: name.toLowerCase().replace(/[^a-z0-9]/g, ""),
            openRoles: 1,
          })),
          checked: seenNames,
          errors: [],
        };
      },
    });
    assert.equal(result.added, 2);
  });
  assert.equal(calls, 1, "provider and category sources share one sweep");
  assert.deepEqual(seenNames, ["Shared Co", "Provider Co"]);
  assert.deepEqual(seenCategories, ["Category:Example companies"]);
  assert.equal(seenCategoryLimit, 2);
  assert.equal(listBoards(db).filter((board) => board.ident === "sharedco").length, 1);
});

test("a US scan with DISCOVER_ON_RUN reads the category source once", async () => {
  const dir = usConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8") +
      '\ncompany_list: us_wikipedia\n' +
      'company_list_categories:\n  - "Category:Example US companies"\n',
    "utf8",
  );
  const db = open(":memory:");
  let usCalls = 0;
  let seenUsCategories: readonly string[] | undefined;
  let discoverCalls = 0;
  let seenNames: string[] | undefined;
  let seenCategories: readonly string[] | undefined;
  await withConfig(dir, async () => {
    await runScan(db, {
      options: {
        ...defaultOptions("scan"),
        companyList: true,
        discoverOnRun: 1,
        discoverLimit: 2,
      },
      usCompanyList: async (_fetchFn, categories = []) => {
        usCalls++;
        seenUsCategories = categories;
        return [{ name: "US Co" }];
      },
      discoverFromList: async (options) => {
        discoverCalls++;
        seenNames = options?.names;
        seenCategories = options?.categories;
        return {
          names: 1,
          probed: 1,
          hits: [{ name: "US Co", source: "greenhouse", ident: "usco", openRoles: 2 }],
          checked: ["US Co"],
          errors: [],
        };
      },
    });
  });
  assert.equal(usCalls, 1, "the Wikipedia provider is read once");
  assert.equal(discoverCalls, 1, "provider names go through one sweep");
  assert.deepEqual(seenUsCategories, ["Category:Example US companies"]);
  assert.deepEqual(seenNames, ["US Co"]);
  assert.equal(seenCategories, undefined, "provider categories are not fetched a second time");
});

test("a run can grow the directory before collecting", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8") +
      '\ncompany_list_categories:\n  - "Category:Example companies"\n',
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "old", name: "Old Co" }]);

  let skipSeen: Set<string> | undefined;
  let categoriesSeen: readonly string[] | undefined;
  const summary = await withEnv({ DISCOVER_ON_RUN: "1", DISCOVER_LIMIT: "5" }, () =>
    withConfig(dir, async () =>
      runAll(db, {
        plan: async () => samplePlan,
        options: { ...defaultOptions("search"), discoverOnRun: 1, discoverLimit: 5 },
        discoverFromList: async (options) => {
          skipSeen = options?.skip;
          categoriesSeen = options?.categories;
          return {
            names: 2,
            probed: 2,
            hits: [
              { name: "New Co", source: "greenhouse", ident: "newco", openRoles: 3 },
              { name: "Ghost Co", source: "ashby", ident: "ghostco", openRoles: 1 },
            ],
            checked: ["New Co", "Ghost Co"],
            errors: [],
          };
        },
        collect: async () => ({ jobs: [], errors: [], perSource: {} }),
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
    ),
  );

  const names = listBoards(db).map((b) => b.name).sort();
  assert.deepEqual(names, ["Ghost Co", "New Co", "Old Co"]);
  assert.equal(summary.collected, 0);
  assert.ok(skipSeen?.has("oldco"), "known companies are not probed again");
  assert.deepEqual(categoriesSeen, ["Category:Example companies"]);
  assert.deepEqual([...attemptedNames(db)].sort(), ["Ghost Co", "New Co"]);
});

test("a second run does not probe the same companies again", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");

  const run = () =>
    withEnv({ DISCOVER_ON_RUN: "1" }, () =>
      withConfig(dir, async () =>
        runAll(db, {
          plan: async () => samplePlan,
          options: { ...defaultOptions("search"), discoverOnRun: 1 },
          discoverFromList: async () => ({
            names: 1,
            probed: 1,
            hits: [{ name: "Probed Co", source: "greenhouse", ident: "probedco", openRoles: 1 }],
            checked: ["Probed Co"],
            errors: [],
          }),
          collect: async () => ({ jobs: [], errors: [], perSource: {} }),
          writeDigest: () => "out/digest.md",
          pushTelegram: async () => false,
        }),
      ),
    );

  await run();

  let skipSeen: Set<string> | undefined;
  await withEnv({ DISCOVER_ON_RUN: "1" }, () =>
    withConfig(dir, async () =>
      runAll(db, {
        plan: async () => samplePlan,
        options: { ...defaultOptions("search"), discoverOnRun: 1 },
        discoverFromList: async (options) => {
          skipSeen = options?.skip;
          return { names: 0, probed: 0, hits: [], checked: [], errors: [] };
        },
        collect: async () => ({ jobs: [], errors: [], perSource: {} }),
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
    ),
  );

  assert.ok(skipSeen?.has("probedco"), "a name probed once is not probed daily");
});

test("a run stopped before it starts leaves the directory untouched", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "acme", name: "Acme", openRoles: 5 }]);

  await withConfig(dir, async () => {
    await assert.rejects(
      () =>
        runAll(db, {
          options: { ...defaultOptions("search"), signal: AbortSignal.abort() },
        }),
      /cancelled/,
    );
  });
  assert.equal(stats(db).jobs, 0, "nothing was collected");
});

test("a stopped run is told apart from a planner failure", () => {
  assert.equal(isRunAbort(AbortSignal.abort(), new Error("network down")), true, "signal wins");
  assert.equal(
    isRunAbort(undefined, new DOMException("stopped by the user", "AbortError")),
    true,
    "an abort error with no signal",
  );
  assert.equal(isRunAbort(undefined, new Error("no model key")), false, "a real failure");
});


test("a plan is reused while the CV and the market are unchanged", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  let calls = 0;

  await withConfig(dir, async () => {
    savePlan(samplePlan);
    const market = loadMarket();
    setMeta(db, "plan.key", planInputKey(loadProfile(), market, enabledSourceNames(market)));
    await runAll(db, {
      plan: (async () => {
        calls++;
        return samplePlan;
      }) as never,
    });
  });

  assert.equal(calls, 0, "an unchanged CV must not buy the same plan again");
});

test("a CV change asks the planner again", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  let calls = 0;

  await withConfig(dir, async () => {
    savePlan(samplePlan);
    setMeta(db, "plan.key", "v1:stale");
    await runAll(db, {
      plan: (async () => {
        calls++;
        return samplePlan;
      }) as never,
    });
  });

  assert.equal(calls, 1);
});

test("a run does not let the plan narrow the adapters", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  let args: unknown[] = [];

  await withConfig(dir, async () => {
    await runAll(db, {
      plan: (async () => samplePlan) as never,
      collect: (async (...call: unknown[]) => {
        args = call;
        return { jobs: [], errors: [], perSource: {} };
      }) as never,
    });
  });

  assert.ok(args.length >= 4, "collection receives companies, market, database and the keywords");
  assert.ok(Array.isArray(args[3]), "the fourth argument is the plan's keyword list");
  assert.ok(!Array.isArray(args[2]), "no adapter allow-list is passed");
  assert.equal(typeof args[4], "function", "the fifth is the live source progress callback");
});

test("a run with no plan stops before collecting", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  let collected = false;

  await withConfig(dir, async () => {
    await assert.rejects(
      () =>
        runAll(db, {
          plan: (async () => {
            throw new Error("the planner returned no JSON");
          }) as never,
          collect: (async () => {
            collected = true;
            return { jobs: [], errors: [], perSource: {} };
          }) as never,
        }),
      /no plan/,
    );
  });

  assert.equal(collected, false, "no target means no collection");
});


test("runAll with backup:false skips Node snapshots for browser runs", async () => {
  const dir = quietConfigDir();
  const db = open(":memory:");
  await withConfig(dir, async () =>
    runAll(db, {
      options: { ...defaultOptions("search"), backup: false, discover: false, companyList: false },
      plan: async () => samplePlan,
      provider: () => "opencode",
      collect: async () => ({ jobs: [], errors: [], perSource: {} }),
      scoreJobs: async () => outcome([]),
      writeDigest: () => "out/digest.md",
      pushTelegram: async () => false,
    }),
  );
  assert.equal(existsSync(join(dir, "backups")), false);
});

test("follow fetches market feeds once, not once per board batch", async () => {
  const dir = quietConfigDir();
  const marketPath = join(dir, "market.yaml");
  writeFileSync(
    marketPath,
    readFileSync(marketPath, "utf8")
      .replace("  remoteok: { enabled: false }", "  remoteok: { enabled: true }")
      .replace("  lever: { enabled: false }", "  lever: { enabled: true }"),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "lever", ident: "known", name: "Known Co" }]);
  const calls: { scope: string | undefined; companies: string[] }[] = [];
  await withConfig(dir, async () =>
    runFollow(db, {
      options: { ...defaultOptions("follow"), companyList: false },
      plan: async () => samplePlan,
      provider: () => null,
      collect: async (companies, _market, _db, _keywords, _onSource, scope) => {
        calls.push({ scope, companies: companies.map((company) => company.name) });
        return { jobs: [], errors: [], perSource: scope === "feeds" ? { remoteok: 0 } : {} };
      },
      scoreJobs: async () => outcome([]),
      writeDigest: () => "out/digest.md",
      pushTelegram: async () => false,
    }),
  );
  assert.deepEqual(calls.map((call) => call.scope), ["feeds", "boards"]);
  assert.deepEqual(calls[0].companies, [], "feed pass sends no company list");
  assert.ok(calls[1].companies.includes("Known Co"));
});

function feedConfigDir(feeds: string[]): string {
  const dir = quietConfigDir();
  const marketPath = join(dir, "market.yaml");
  let text = readFileSync(marketPath, "utf8");
  for (const name of ["adzuna", "remoteok"]) {
    text = text.replace(`  ${name}: { enabled: false }\n`, "");
  }
  text = text.replace(
    "sources:\n",
    `sources:\n${feeds.map((name) => `  ${name}: { enabled: true }\n`).join("")}`,
  );
  writeFileSync(marketPath, text, "utf8");
  return dir;
}

test("runCollect records per-board checkpoints and never records unattempted disabled boards", async (t) => {
  const dir = quietConfigDir();
  const marketPath = join(dir, "market.yaml");
  writeFileSync(
    marketPath,
    readFileSync(marketPath, "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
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
  upsertBoards(db, [
    { ats: "greenhouse", ident: "good", name: "Good Co" },
    { ats: "greenhouse", ident: "bad", name: "Bad Co" },
  ]);
  await withConfig(dir, async () => {
    await runCollect(db);
  });
  const rows = db
    .prepare("SELECT ident, status, fetched FROM board_sync ORDER BY ident")
    .all() as { ident: string; status: string; fetched: number }[];
  assert.deepEqual(
    rows.map((row) => [row.ident, row.status, row.fetched]),
    [["bad", "error", 0], ["good", "ok", 1]],
  );

  const disabledDir = quietConfigDir();
  const disabledDb = open(":memory:");
  upsertBoards(disabledDb, [{ ats: "greenhouse", ident: "off", name: "Off Co" }]);
  await withConfig(disabledDir, async () => {
    await runCollect(disabledDb);
  });
  const count = disabledDb.prepare("SELECT COUNT(*) AS n FROM board_sync").get() as { n: number };
  assert.equal(Number(count.n), 0, "a board whose source is disabled was not attempted");
});

test("follow merges feed errors and errors when a feed fails without postings", async () => {
  const dir = feedConfigDir(["remoteok"]);
  const db = open(":memory:");
  const summary = await withConfig(dir, async () =>
    runFollow(db, {
      options: { ...defaultOptions("follow"), companyList: false },
      plan: async () => samplePlan,
      provider: () => null,
      collect: async (_companies, _market, _db, _keywords, _onSource, scope) =>
        scope === "feeds"
          ? { jobs: [], errors: [{ source: "remoteok", message: "feed down" }], perSource: { remoteok: 0 } }
          : { jobs: [], errors: [], perSource: {} },
      scoreJobs: async () => outcome([]),
    }),
  );
  assert.deepEqual(summary.errors, [{ source: "remoteok", message: "feed down" }]);
  assert.equal(getFeedSync(db, "remoteok")?.status, "error");
});

test("follow only runs the due feed sources and does not score an unchanged feed", async () => {
  const dir = feedConfigDir(["remoteok", "workable", "adzuna", "jooble"]);
  const db = open(":memory:");
  const now = new Date().toISOString();
  recordFeedSync(db, "remoteok", true, 0, now);
  recordFeedSync(db, "workable", true, 0, now);
  recordFeedSync(db, "adzuna", false, 0, now);
  const calls: { scope?: string; onlySources?: readonly string[] }[] = [];
  const progress: { stage: string; unit?: string; done: number; total: number; postings?: number }[] = [];
  let scoreCalls = 0;
  await withConfig(dir, async () =>
    runFollow(db, {
      options: { ...defaultOptions("follow"), companyList: false },
      plan: async () => samplePlan,
      provider: () => "opencode",
      events: { progress: (value) => progress.push(value) },
      collect: async (_companies, _market, _db, _keywords, onSource, scope, onlySources) => {
        calls.push({ scope, onlySources });
        if (scope === "feeds") onSource?.(onlySources?.[0] ?? "feed", 0);
        return {
          jobs: [],
          errors: [],
          perSource: Object.fromEntries((onlySources ?? []).map((name) => [name, 0])),
        };
      },
      scoreJobs: async () => {
        scoreCalls++;
        return outcome([]);
      },
    }),
  );
  assert.deepEqual(calls, [{ scope: "feeds", onlySources: ["jooble"] }]);
  assert.deepEqual(
    progress.find((value) => value.stage === "collect"),
    { stage: "collect", unit: "sources", done: 1, total: 1, postings: 0 },
    "feed collection reports source-unit progress",
  );
  assert.equal(getFeedSync(db, "jooble")?.status, "ok");
  assert.equal(scoreCalls, 0, "unchanged feed postings do not trigger a scoring pass");

  const unchangedDir = feedConfigDir(["remoteok"]);
  const unchangedDb = open(":memory:");
  const existing = { ...job("feed-1", "Engineering Manager"), source: "remoteok", company: "Feed Co" };
  upsertJobs(unchangedDb, [existing]);
  let unchangedScores = 0;
  await withConfig(unchangedDir, async () =>
    runFollow(unchangedDb, {
      options: { ...defaultOptions("follow"), companyList: false },
      plan: async () => samplePlan,
      provider: () => "opencode",
      collect: async (_companies, _market, _db, _keywords, _onSource, scope) =>
        scope === "feeds"
          ? { jobs: [existing], errors: [], perSource: { remoteok: 1 } }
          : { jobs: [], errors: [], perSource: {} },
      scoreJobs: async () => {
        unchangedScores++;
        return outcome([]);
      },
    }),
  );
  assert.equal(unchangedScores, 0);
});

test("runCollect checkpoints bounded batches and resumes the remaining boards", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "one", name: "One Co", openRoles: 3 },
    { ats: "greenhouse", ident: "two", name: "Two Co", openRoles: 2 },
    { ats: "greenhouse", ident: "three", name: "Three Co", openRoles: 1 },
  ]);
  const calls: string[][] = [];
  const collect = async (
    companies: { name: string; source: string; ident?: string }[],
  ) => {
    calls.push(companies.map((company) => company.name));
    const jobs = companies.map((company, index) => ({
      ...job(`${company.ident}-${index}`, "Engineering Manager"),
      source: company.source,
      company: company.name,
    }));
    return {
      jobs,
      errors: [],
      perSource: { greenhouse: jobs.length },
      boards: companies.map((company) => ({
        ats: company.source,
        ident: company.ident ?? company.name,
        ok: true,
        fetched: 1,
      })),
    };
  };
  const options = {
    ...defaultOptions("search"),
    collectionBatchSize: 1,
    collectionMaxBoards: 2,
    companyList: false,
  };
  const progress: { done: number; unit?: string }[] = [];
  const first = await withConfig(dir, async () =>
    runCollect(db, {
      options,
      collect: collect as never,
      events: { progress: (value) => progress.push({ done: value.done, unit: value.unit }) },
    }),
  );
  assert.deepEqual(calls.flat(), ["One Co", "Two Co"]);
  assert.equal(first.boardsAttempted, 2);
  assert.equal(first.boardsSucceeded, 2);
  assert.equal(first.remainingBoards, 1);
  assert.equal(first.partial, true);
  assert.deepEqual(
    progress,
    [
      { done: 1, unit: "companies" },
      { done: 2, unit: "companies" },
    ],
  );
  const afterFirst = db
    .prepare("SELECT ident, status, fetched FROM board_sync ORDER BY ident")
    .all() as { ident: string; status: string; fetched: number }[];
  assert.deepEqual(
    afterFirst.map((row) => [row.ident, row.status, row.fetched]),
    [["one", "ok", 1], ["two", "ok", 1]],
  );
  const firstJobs = db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number };
  assert.equal(Number(firstJobs.n), 2, "batch jobs persist before the next run");

  const second = await withConfig(dir, async () =>
    runCollect(db, { options, collect: collect as never }),
  );
  assert.deepEqual(calls.flat(), ["One Co", "Two Co", "Three Co"]);
  assert.equal(second.boardsAttempted, 1);
  assert.equal(second.remainingBoards, 0);
  assert.equal(second.partial, false);
  const count = db.prepare("SELECT COUNT(*) AS n FROM board_sync").get() as { n: number };
  assert.equal(Number(count.n), 3);
});

test("runCollect stops at its time budget after a committed batch", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "one", name: "One Co" },
    { ats: "greenhouse", ident: "two", name: "Two Co" },
  ]);
  const calls: string[] = [];
  const summary = await withConfig(dir, async () =>
    runCollect(db, {
      options: {
        ...defaultOptions("search"),
        collectionBatchSize: 1,
        collectionTimeBudgetMs: 0,
        companyList: false,
      },
      collect: (async (companies: { ident?: string }[]) => {
        calls.push(...companies.map((company) => company.ident ?? ""));
        return {
          jobs: [],
          errors: [],
          perSource: { greenhouse: 0 },
          boards: companies.map((company) => ({
            ats: "greenhouse",
            ident: company.ident ?? "",
            ok: true,
            fetched: 0,
          })),
        };
      }) as never,
    }),
  );
  assert.deepEqual(calls, ["one"]);
  assert.equal(summary.boardsAttempted, 1);
  assert.equal(summary.remainingBoards, 1);
  assert.equal(summary.partial, true);
});

test("runAll reports partial catch-up and scores collected postings", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "one", name: "One Co", openRoles: 2 },
    { ats: "greenhouse", ident: "two", name: "Two Co", openRoles: 1 },
  ]);
  const summary = await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () =>
      runAll(db, {
        options: {
          ...defaultOptions("search"),
          collectionBatchSize: 1,
          collectionMaxBoards: 1,
          companyList: false,
          backup: false,
        },
        plan: async () => samplePlan,
        provider: () => "opencode",
        collect: (async (companies: { name: string; source: string; ident?: string }[]) => {
          const jobs = companies.map((company) => ({
            ...job(`${company.ident}-job`, "Engineering Manager"),
            source: company.source,
            company: company.name,
          }));
          return {
            jobs,
            errors: [],
            perSource: { greenhouse: jobs.length },
            boards: companies.map((company) => ({
              ats: company.source,
              ident: company.ident ?? company.name,
              ok: true,
              fetched: jobs.length,
            })),
          };
        }) as never,
        scoreJobs: async (requests) =>
          outcome(requests.map((r) => ({ jobId: r.job.id, score: 80 }))),
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
    ),
  );
  assert.equal(summary.partial, true);
  assert.equal(summary.boardsAttempted, 1);
  assert.equal(summary.boardsSucceeded, 1);
  assert.equal(summary.remainingBoards, 1);
  assert.equal(summary.scored, 1);
});

test("an invalidated scoring run still scores cached postings from fresh skipped boards", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "fresh", name: "Fresh Co" }]);
  upsertJobs(db, [
    { ...job("cached-job", "Engineering Manager"), source: "greenhouse", company: "Fresh Co" },
  ]);
  recordBoardSync(db, [{ ats: "greenhouse", ident: "fresh", ok: true, fetched: 1 }]);
  const asked: string[] = [];
  const summary = await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () =>
      runAll(db, {
        options: { ...defaultOptions("search"), companyList: false, backup: false },
        plan: async () => samplePlan,
        provider: () => "opencode",
        collect: async () => {
          throw new Error("fresh boards should not be fetched");
        },
        scoreJobs: async (requests) => {
          asked.push(...requests.map((r) => r.job.id));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 81 })));
        },
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
    ),
  );
  assert.deepEqual(asked, ["cached-job"]);
  assert.equal(summary.scored, 1);
  const score = db.prepare("SELECT score FROM scores WHERE job_id = 'cached-job'").get() as {
    score: number;
  };
  assert.equal(score.score, 81);
});

test("collection tuning reads environment overrides", async () => {
  await withEnv(
    {
      COLLECTION_BATCH_BOARDS: "7",
      COLLECTION_MAX_BOARDS: "33",
      COLLECTION_TIME_BUDGET_MS: "1234",
      COLLECTION_STALE_MS: "5000",
      COLLECTION_RETRY_MS: "6000",
    },
    async () => {
      const tuned = withEnvTuning(defaultOptions("search"));
      assert.equal(tuned.collectionBatchSize, 7);
      assert.equal(tuned.collectionMaxBoards, 33);
      assert.equal(tuned.collectionTimeBudgetMs, 1234);
      assert.equal(tuned.collectionStaleMs, 5000);
      assert.equal(tuned.collectionRetryMs, 6000);
    },
  );
});

test("follow collects existing boards in bounded batches, commits each, and reports remaining", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "one", name: "One Co", openRoles: 3 },
    { ats: "greenhouse", ident: "two", name: "Two Co", openRoles: 2 },
    { ats: "greenhouse", ident: "three", name: "Three Co", openRoles: 1 },
  ]);
  const calls: string[][] = [];
  const collect = async (
    companies: { name: string; source: string; ident?: string }[],
  ) => {
    calls.push(companies.map((company) => company.name));
    const jobs = companies.map((company, index) => ({
      ...job(`${company.ident}-${index}`, "Engineering Manager"),
      source: company.source,
      company: company.name,
    }));
    return {
      jobs,
      errors: [],
      perSource: { greenhouse: jobs.length },
      boards: companies.map((company) => ({
        ats: company.source,
        ident: company.ident ?? company.name,
        ok: true,
        fetched: 1,
      })),
    };
  };
  const options = {
    ...defaultOptions("follow"),
    collectionBatchSize: 1,
    collectionMaxBoards: 2,
    companyList: false,
  };
  const deps = {
    options,
    plan: async () => samplePlan,
    provider: () => null,
    collect: collect as never,
    scoreJobs: async () => outcome([]),
  };
  const first = await withConfig(dir, () => runFollow(db, deps));
  assert.deepEqual(calls.flat(), ["One Co", "Two Co"]);
  assert.equal(first.boardsAttempted, 2);
  assert.equal(first.boardsSucceeded, 2);
  assert.equal(first.remainingBoards, 1);
  assert.equal(first.partial, true);
  const rows = db
    .prepare("SELECT ident FROM board_sync ORDER BY ident")
    .all() as { ident: string }[];
  assert.deepEqual(rows.map((row) => row.ident), ["one", "two"]);

  const second = await withConfig(dir, () => runFollow(db, deps));
  assert.deepEqual(calls.flat(), ["One Co", "Two Co", "Three Co"]);
  assert.equal(second.boardsAttempted, 1);
  assert.equal(second.remainingBoards, 0);
  assert.equal(second.partial, false);
});

test("follow stops existing board collection at its time budget", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [
    { ats: "greenhouse", ident: "one", name: "One Co", openRoles: 2 },
    { ats: "greenhouse", ident: "two", name: "Two Co", openRoles: 1 },
  ]);
  const calls: string[][] = [];
  const summary = await withConfig(dir, () =>
    runFollow(db, {
      options: {
        ...defaultOptions("follow"),
        collectionBatchSize: 1,
        collectionTimeBudgetMs: 0,
        companyList: false,
      },
      plan: async () => samplePlan,
      provider: () => null,
      collect: async (companies) => {
        calls.push(companies.map((company) => company.name));
        return {
          jobs: [],
          errors: [],
          perSource: { greenhouse: 0 },
          boards: companies.map((company) => ({
            ats: company.source,
            ident: company.ident ?? company.name,
            ok: true,
            fetched: 0,
          })),
        };
      },
      scoreJobs: async () => outcome([]),
    }),
  );
  assert.deepEqual(calls.flat(), ["One Co"]);
  assert.equal(summary.boardsAttempted, 1);
  assert.equal(summary.remainingBoards, 1);
  assert.equal(summary.partial, true);
});

test("an invalidated scoring run keeps cached postings when a due board fails", async () => {
  const dir = quietConfigDir();
  writeFileSync(
    join(dir, "market.yaml"),
    readFileSync(join(dir, "market.yaml"), "utf8").replace(
      "  greenhouse: { enabled: false }",
      "  greenhouse: { enabled: true }",
    ),
    "utf8",
  );
  const db = open(":memory:");
  upsertBoards(db, [{ ats: "greenhouse", ident: "flaky", name: "Flaky Co" }]);
  upsertJobs(db, [
    { ...job("cached-job", "Engineering Manager"), source: "greenhouse", company: "Flaky Co" },
  ]);
  const asked: string[] = [];
  const summary = await withEnv({ LLM_MODEL: "stub-model" }, () =>
    withConfig(dir, async () =>
      runAll(db, {
        options: { ...defaultOptions("search"), companyList: false, backup: false },
        plan: async () => samplePlan,
        provider: () => "opencode",
        collect: async (companies) => ({
          jobs: [],
          errors: [{ source: "greenhouse", message: "down" }],
          perSource: { greenhouse: 0 },
          boards: companies.map((company) => ({
            ats: company.source,
            ident: company.ident ?? company.name,
            ok: false,
            fetched: 0,
          })),
        }),
        scoreJobs: async (requests) => {
          asked.push(...requests.map((r) => r.job.id));
          return outcome(requests.map((r) => ({ jobId: r.job.id, score: 82 })));
        },
        writeDigest: () => "out/digest.md",
        pushTelegram: async () => false,
      }),
    ),
  );
  assert.deepEqual(asked, ["cached-job"]);
  assert.equal(summary.scored, 1);
  assert.equal(summary.boardsFailed, 1);
});
