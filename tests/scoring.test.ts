import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDir, setConfigDir, setLogSink } from "../src/engine/util.ts";
import { loadProfile, loadTracks } from "../src/engine/config.ts";
import { buildUser, DESCRIPTION_CHARS } from "../src/engine/score/prompt.ts";
import { effectiveBatchSize, scoreJobs } from "../src/engine/score/rerank.ts";
import type { ScoreRequest } from "../src/engine/score/rerank.ts";
import type { LearningProfile } from "../src/engine/learn.ts";
import type { ChatResult } from "../src/engine/score/llm.ts";
import type { Job } from "../src/engine/types.ts";

function configWithMarket(): string {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-score-"));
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
      "city_aliases: {}",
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
  return dir;
}

function job(id: string): Job {
  return {
    id,
    source: "test",
    company: "Acme",
    title: "Engineering Manager",
    url: "https://example.com",
    locations: ["Tel Aviv, Israel"],
    remote: false,
    hybrid: false,
    description: "A team of eight engineers building mobile apps.",
    lang: "en",
    country: "IL",
  };
}

function withConfig<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const before = configDir();
  setConfigDir(dir);
  return fn().finally(() => setConfigDir(before));
}

const reply = (payload: unknown): ChatResult => ({
  text: JSON.stringify(payload),
  model: "stub",
  tokensIn: 100,
  tokensOut: 50,
});

test("scoring runs end to end with an injected model", async () => {
  const dir = configWithMarket();
  const requests: ScoreRequest[] = [
    { job: job("a"), tracks: ["b"] },
    { job: job("b"), tracks: ["b"] },
  ];

  let seenSystem = "";
  const result = await withConfig(dir, () =>
    scoreJobs(requests, loadTracks(), loadProfile(), {
      batchSize: 5,
      concurrency: 1,
      chatFn: async (system: string) => {
        seenSystem = system;
        return reply({
          results: [
            { i: 0, scores: { b: { score: 81, reasons: ["fits"], flags: [] } } },
            { i: 1, scores: { b: { score: 63, reasons: ["partial"], flags: ["scope"] } } },
          ],
        });
      },
    }),
  );

  assert.equal(result.scores.length, 2);
  assert.deepEqual(
    result.scores.map((s) => s.score).sort(),
    [63, 81],
  );
  assert.equal(result.failed.length, 0);
  assert.equal(result.tokensIn, 100, "usage is aggregated");
  assert.ok(seenSystem.includes("strict"), "the real prompt is used");
  assert.ok(!seenSystem.includes("technical recruiter"), "the prompt is not tech-only");
  assert.ok(seenSystem.includes("Hi-Tech & Software"), "the field reaches the prompt");
});

test("a custom plan field label reaches the scoring system prompt", async () => {
  const dir = configWithMarket();
  let system = "";
  await withConfig(dir, () =>
    scoreJobs([{ job: job("a"), tracks: ["b"] }], loadTracks(), loadProfile(), {
      batchSize: 1,
      concurrency: 1,
      field: {
        id: "nursing_leadership",
        label: "Nursing Leadership",
        context: "Clinical nursing leadership",
        excludeTitles: [],
      },
      chatFn: async (s: string) => {
        system = s;
        return reply({ results: [{ i: 0, scores: { b: { score: 70, reasons: [], flags: [] } } }] });
      },
    }),
  );
  assert.ok(system.includes("Nursing Leadership"), "the plan field is used over the preset fallback");
  assert.ok(!system.includes("Hi-Tech & Software"), "the default preset does not leak in");
});

test("scoring reads the market country, which is what the prompt needs", async () => {
  // Regression: loadMarket was called but never imported, so every real run
  // threw ReferenceError before reaching the model.
  const dir = configWithMarket();
  let system = "";
  await withConfig(dir, () =>
    scoreJobs([{ job: job("a"), tracks: ["b"] }], loadTracks(), loadProfile(), {
      batchSize: 1,
      concurrency: 1,
      chatFn: async (s: string) => {
        system = s;
        return reply({ results: [{ i: 0, scores: { b: { score: 70, reasons: [], flags: [] } } }] });
      },
    }),
  );
  assert.ok(system.includes("IL") || system.includes("Israel"), "the market country reaches the prompt");
});

test("a failed reply is retried, then recorded rather than scored", async () => {
  const dir = configWithMarket();
  const result = await withConfig(dir, () =>
    scoreJobs([{ job: job("a"), tracks: ["b"] }], loadTracks(), loadProfile(), {
      batchSize: 1,
      concurrency: 1,
      chatFn: async () => ({ text: "not json", model: "stub", tokensIn: 1, tokensOut: 1 }),
    }),
  );

  assert.equal(result.scores.length, 0, "no fabricated score");
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].reason, /scoring_(failed|incomplete)/);
});

test("an empty reply is not treated as a zero", async () => {
  const dir = configWithMarket();
  const result = await withConfig(dir, () =>
    scoreJobs([{ job: job("a"), tracks: ["b"] }], loadTracks(), loadProfile(), {
      batchSize: 1,
      concurrency: 1,
      chatFn: async () => ({ text: "", model: "stub", tokensIn: 1, tokensOut: 1, finishReason: "length" }),
    }),
  );
  assert.equal(result.scores.length, 0);
  assert.equal(result.failed.length, 1);
});

test("a batch with nothing learned about its track is not marked as learned", async () => {
  const dir = configWithMarket();
  const learning: LearningProfile = {
    applied: 5,
    skipped: 10,
    enoughLabels: true,
    preferences: [],
    constraints: [],
    byTrack: {
      // Examples exist for track "a" only.
      a: {
        applied: [{ title: "Director", company: "Acme", score: 80, reasons: [] }],
        skipped: [{ title: "VP", company: "Beta", score: 30, reasons: [] }],
      },
    },
    trackCalibration: [],
    appliedExamples: [],
    skippedExamples: [],
  };

  const calls: string[] = [];
  const chatFn = async (_system: string, user: string) => {
    calls.push(user);
    return reply({
      results: [{ i: 0, scores: { b: { score: 70, reasons: ["x"], flags: [] } } }],
    });
  };

  const result = await withConfig(dir, () =>
    scoreJobs([{ job: job("j"), tracks: ["b"] }], loadTracks(), loadProfile(), {
      batchSize: 5,
      concurrency: 1,
      learning,
      chatFn,
    }),
  );

  assert.equal(result.scores.length, 1);
  assert.equal(result.learnedJobIds.size, 0, "track b has no learned evidence");
  assert.doesNotMatch(calls[0], /WHAT THIS CANDIDATE HAS DECIDED/);
});

test("scoring logs a summary with batch count, timing and retries", async () => {
  const dir = configWithMarket();
  const logs: string[] = [];
  setLogSink((line) => logs.push(line));
  try {
    await withConfig(dir, () =>
      scoreJobs(
        [
          { job: job("a"), tracks: ["b"] },
          { job: job("b"), tracks: ["b"] },
        ],
        loadTracks(),
        loadProfile(),
        {
          batchSize: 1,
          concurrency: 2,
          chatFn: async () =>
            reply({
              results: [{ i: 0, scores: { b: { score: 80, reasons: ["fits"], flags: [] } } }],
            }),
        },
      ),
    );
    const summary = logs.find((line) => line.startsWith("scoring summary:"));
    assert.ok(summary, "scoring emits a summary log line");
    assert.match(summary, /2 posting\(s\)/);
    assert.match(summary, /2 batch\(es\) of 1/);
    assert.match(summary, /concurrency 2/);
    assert.match(summary, /2 call\(s\)/);
    assert.match(summary, /0 retry\(ies\)/);
    assert.match(summary, /0 failed/);
  } finally {
    setLogSink(null);
  }
});

test("batch sizing caps a request to what the reply budget can hold", () => {
  const fourTracks = Array.from({ length: 40 }, () => ({ tracks: ["a", "b", "c", "d"] }));
  assert.equal(effectiveBatchSize(fourTracks, 40, 4096), 13);
  assert.equal(effectiveBatchSize([{ tracks: ["a"] }], 40, 4096), 40, "one track still fits the requested batch");
  assert.equal(effectiveBatchSize(fourTracks, 8, 4096), 8, "never raises the caller's batch size");
  assert.equal(effectiveBatchSize(fourTracks, 40, 16000), 40, "a larger budget allows the requested batch");
});

test("a partial reply keeps its scores and only retries the omitted postings", async () => {
  const dir = configWithMarket();
  const calls: number[][] = [];
  const result = await withConfig(dir, () =>
    scoreJobs(
      [
        { job: job("a"), tracks: ["b"] },
        { job: job("b"), tracks: ["b"] },
      ],
      loadTracks(),
      loadProfile(),
      {
        batchSize: 2,
        concurrency: 1,
        chatFn: async (_system: string, user: string) => {
          calls.push([user.includes("[0]") ? 0 : 1, user.includes("[1]") ? 1 : 0]);
          return reply({
            results: [{ i: 0, scores: { b: { score: 80, reasons: ["fits"], flags: [] } } }],
          });
        },
      },
    ),
  );
  assert.equal(result.failed.length, 0);
  assert.equal(result.scores.length, 2, "the omitted posting is retried, not failed");
  assert.equal(calls.length, 2, "one full batch plus one retry for the missing posting");
});

test("adaptive scoring concurrency respects the configured cap", async () => {
  const dir = configWithMarket();
  const { scheduler } = await import("../src/engine/concurrency.ts");
  scheduler.reset();
  try {
    const requests = Array.from({ length: 8 }, (_, i) => ({
      job: job(`j${i}`),
      tracks: ["b"],
    }));
    await withConfig(dir, () =>
      scoreJobs(requests, loadTracks(), loadProfile(), {
        batchSize: 1,
        concurrency: 1,
        maxConcurrency: 2,
        chatFn: async () =>
          scheduler.run("llm", async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return reply({
              results: [{ i: 0, scores: { b: { score: 70, reasons: ["fits"], flags: [] } } }],
            });
          }),
      }),
    );
    const llm = scheduler.stats().find((entry) => entry.key === "llm");
    assert.ok(llm && llm.limit <= 2, `llm concurrency exceeded cap: ${llm?.limit}`);
    assert.ok((llm?.peak ?? 0) <= 2);
  } finally {
    scheduler.reset();
  }
});

test("the scoring prompt states hybrid work mode and the candidate's hybrid preference", async () => {
  const dir = configWithMarket();
  await withConfig(dir, async () => {
    const prompt = buildUser(
      loadProfile(),
      loadTracks(),
      [{ job: { ...job("hybrid"), hybrid: true }, tracks: ["b"] }],
    );
    assert.ok(prompt.includes("Remote acceptable: yes"));
    assert.ok(prompt.includes("Hybrid acceptable: yes"));
    assert.ok(prompt.includes("Tel Aviv, Israel | hybrid | lang=en"));
    assert.ok(!prompt.includes("Tel Aviv, Israel | remote | lang=en"));
  });
});

test("the scoring prompt uses the fixed 800-character description excerpt", async () => {
  const dir = configWithMarket();
  const long = "experience ".repeat(300);
  await withConfig(dir, async () => {
    const profile = loadProfile();
    const tracks = loadTracks();
    const item = { job: { ...job("a"), description: long }, tracks: ["b"] };
    const prompt = buildUser(profile, tracks, [item]);
    assert.equal(DESCRIPTION_CHARS, 800);
    assert.ok(!prompt.includes(long), "the full posting is not sent");
    assert.ok(prompt.includes("…"), "the excerpt is marked as shortened");
  });
});
