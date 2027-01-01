import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  availableValidationMarkets,
  boundJobsBySource,
  parseValidationArgs,
  selectIndexBoards,
  validateMarket,
  type ValidationCli,
} from "../scripts/validate-market.ts";
import { configDir, envObject } from "../src/engine/util.ts";
import { FEED_PROXY_DESCRIPTORS } from "../src/shared/provider-proxies.ts";
import type { RunPlan } from "../src/engine/plan.ts";
import type { Job } from "../src/engine/types.ts";
import type { IndexBoard } from "../src/index/schema.ts";

test("market templates are discovered generically", () => {
  assert.deepEqual(availableValidationMarkets(), ["IL", "US"]);
  const custom = parseValidationArgs(["--all"], {}, ["IL", "US", "CA"]);
  assert.deepEqual(custom.markets, ["IL", "US", "CA"]);
});

test("validation CLI selects one market, all markets, or lists them", () => {
  const available = ["IL", "US", "CA"];
  assert.equal(parseValidationArgs(["--list"], {}, available).list, true);
  assert.deepEqual(parseValidationArgs(["--market", "us"], {}, available).markets, ["US"]);
  assert.deepEqual(parseValidationArgs(["--market=ca"], {}, available).markets, ["CA"]);
  assert.deepEqual(parseValidationArgs(["--market", "US", "--market", "il"], {}, available).markets, [
    "US",
    "IL",
  ]);
  assert.deepEqual(parseValidationArgs(["--all"], {}, available).markets, available);
  assert.deepEqual(parseValidationArgs([], { MARKET: "CA" }, available).markets, ["CA"]);
  assert.throws(
    () => parseValidationArgs(["--market", "ZZ"], {}, available),
    /unknown market "ZZ"/,
  );
  assert.throws(() => parseValidationArgs([], {}, available), /specify --market/);
  const parsed = parseValidationArgs(
    [
      "--market",
      "US",
      "--report-dir",
      "reports",
      "--max-boards",
      "2",
      "--max-jobs=15",
      "--score-limit",
      "1",
      "--base-url",
      "https://example.test",
    ],
    { INDEX_PUBLIC_KEY: "pk" },
    available,
  );
  assert.equal(parsed.reportDir, "reports");
  assert.equal(parsed.maxBoards, 2);
  assert.equal(parsed.maxJobs, 15);
  assert.equal(parsed.scoreLimit, 1);
  assert.equal(parsed.baseUrl, "https://example.test");
  assert.equal(parsed.indexPublicKey, "pk");
  assert.throws(() => parseValidationArgs(["--max-boards", "0"], {}, available), /positive integer/);
});

test("validation board and job bounds preserve source diversity", () => {
  const board = (ats: string, ident: string, roles?: number): IndexBoard => ({
    ats,
    ident,
    name: ident,
    ...(roles ? { roles } : {}),
  });
  const boards = [
    board("greenhouse", "gh-a", 1),
    board("greenhouse", "gh-b", 50),
    board("lever", "lv-a", 10),
    board("ashby", "ab-a", 20),
  ];
  const selected = selectIndexBoards(boards, 3);
  assert.deepEqual(selected.map((entry) => entry.ats).sort(), ["ashby", "greenhouse", "lever"]);
  assert.equal(selected.find((entry) => entry.ats === "greenhouse")?.ident, "gh-b");
  assert.equal(selectIndexBoards(boards, 10).length, 4);
  assert.deepEqual(selectIndexBoards(boards, 0), []);

  const job = (id: string, source: string): Job => ({
    id,
    source,
    company: "Acme",
    title: `Role ${id}`,
    url: `https://example.com/${id}`,
    locations: ["New York"],
    remote: false,
    hybrid: false,
    description: "Lead the team.",
    lang: "en",
    country: "US",
  });
  const jobs = [job("a1", "alpha"), job("a2", "alpha"), job("a3", "alpha"), job("b1", "beta"), job("b2", "beta")];
  assert.deepEqual(boundJobsBySource(jobs, 4).map((entry) => entry.id), ["a1", "b1", "a2", "b2"]);
  assert.equal(boundJobsBySource(jobs, 99).length, 5);
});

const samplePlan: RunPlan = {
  version: 1,
  createdAt: "2026-12-20T00:00:00.000Z",
  field: { id: "it", label: "Hi-Tech", context: "", excludeTitles: [] },
  tracks: [
    {
      key: "em",
      label: "Engineering Manager",
      enabled: true,
      weight: 1,
      order: 1,
      brief: "Leads a team",
      title_include: ["engineering manager"],
      title_exclude: [],
      field: "it",
    },
  ],
  segments: [],
  filters: { locationPolicy: "", seniorityPolicy: "", payPolicy: "" },
  sources: ["greenhouse"],
  discovery: { queries: [] },
};

const usJob: Job = {
  id: "job-1",
  source: "greenhouse",
  company: "Acme",
  title: "Engineering Manager",
  url: "https://example.com/job-1",
  locations: ["New York"],
  remote: false,
  hybrid: false,
  description: "Lead the platform team.",
  lang: "en",
  country: "US",
};

async function withModelEnv(run: () => Promise<void>): Promise<void> {
  const env = envObject();
  const keys = ["OPENCODE_API_KEY", "LLM_MODEL", "LLM_PROXY"] as const;
  const before = new Map(keys.map((key) => [key, env[key]]));
  delete env.LLM_PROXY;
  env.OPENCODE_API_KEY = "test-key";
  env.LLM_MODEL = "test-model";
  try {
    await run();
  } finally {
    for (const key of keys) {
      const value = before.get(key);
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  }
}

function cli(reportDir: string): ValidationCli {
  return {
    list: false,
    markets: ["US"],
    reportDir,
    maxBoards: 1,
    maxJobs: 1,
    scoreLimit: 1,
    baseUrl: "https://example.test",
    indexPublicKey: "",
  };
}

function indexPayload(): { payload: string; signature: string } {
  return {
    payload: JSON.stringify({
      version: 2,
      builtAt: new Date().toISOString(),
      market: "US",
      boards: [{ ats: "greenhouse", ident: "acme", name: "Acme", roles: 2 }],
    }),
    signature: "stub-signature",
  };
}

test("validateMarket runs the full bounded pipeline and writes a passing report", async () => {
  const reportDir = mkdtempSync(join(tmpdir(), "jobjade-validation-test-"));
  const beforeConfig = configDir();
  try {
    await withModelEnv(async () => {
      const report = await validateMarket(cli(reportDir), "US", {
        fetchIndex: async () => indexPayload(),
        plan: async () => samplePlan,
        collect: async () => ({
          jobs: [usJob],
          errors: [],
          perSource: { greenhouse: 1 },
        }),
        score: async () => ({
          evaluated: 1,
          eligible: 1,
          scored: 1,
          failed: 0,
          tokensIn: 10,
          tokensOut: 5,
          costUsd: 0,
          rejectReasons: {},
        }),
        digest: async (_db, deps) => {
          deps?.writeDigest?.("# Matches\n\n- Acme — Engineering Manager\n");
          return { matches: 1, path: "out/digest.md", pushed: false };
        },
      });
      assert.equal(report.ok, true, JSON.stringify(report.failures));
      assert.deepEqual(
        report.checks.filter((entry) => entry.ok).map((entry) => entry.name),
        ["model", "market", "plan", "index", "boards", "collect", "prefilter", "score", "digest"],
      );
      assert.equal(report.counts.collected, 1);
      assert.equal(report.counts.scored, 1);
      assert.equal(report.counts.matches, 1);
      assert.equal(report.tokens.in, 10);
      assert.deepEqual(report.errors, []);
      const saved = JSON.parse(
        readFileSync(join(reportDir, "us.json"), "utf8"),
      ) as { ok: boolean; market: string };
      assert.equal(saved.ok, true);
      assert.equal(saved.market, "US");
      assert.match(readFileSync(join(reportDir, "us.digest.md"), "utf8"), /Acme/);
    });
  } finally {
    assert.equal(configDir(), beforeConfig, "the active config and log directory are restored");
    rmSync(reportDir, { recursive: true, force: true });
  }
});

test("validateMarket bounds feed paging env during the run and restores it", async () => {
  const reportDir = mkdtempSync(join(tmpdir(), "jobjade-validation-test-"));
  const env = envObject();
  const keys = [
    ...new Set(FEED_PROXY_DESCRIPTORS.map((descriptor) => descriptor.paging.env)),
  ];
  const before = new Map(keys.map((key) => [key, env[key]]));
  for (const key of keys) delete env[key];
  try {
    await withModelEnv(async () => {
      let seen: string[] = [];
      await validateMarket(cli(reportDir), "US", {
        fetchIndex: async () => indexPayload(),
        plan: async () => samplePlan,
        collect: async () => {
          seen = keys.map((key) => env[key] ?? "");
          return { jobs: [usJob], errors: [], perSource: { greenhouse: 1 } };
        },
        score: async () => ({
          evaluated: 1,
          eligible: 1,
          scored: 1,
          failed: 0,
          tokensIn: 10,
          tokensOut: 5,
          costUsd: 0,
          rejectReasons: {},
        }),
        digest: async () => ({ matches: 1, path: "out/digest.md", pushed: false }),
      });
      assert.ok(keys.length > 0, "every feed descriptor paging env is covered");
      assert.deepEqual(seen, keys.map(() => "1"));
    });
    for (const key of keys) assert.equal(env[key], undefined, `${key} is restored`);
  } finally {
    for (const key of keys) {
      const value = before.get(key);
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    rmSync(reportDir, { recursive: true, force: true });
  }
});

test("validateMarket fails clearly when collection yields nothing", async () => {
  const reportDir = mkdtempSync(join(tmpdir(), "jobjade-validation-test-"));
  try {
    await withModelEnv(async () => {
      const report = await validateMarket(cli(reportDir), "US", {
        fetchIndex: async () => indexPayload(),
        plan: async () => samplePlan,
        collect: async () => ({ jobs: [], errors: [], perSource: { greenhouse: 0 } }),
        score: async () => {
          throw new Error("score must not run without jobs");
        },
        digest: async () => {
          throw new Error("digest must not run without jobs");
        },
      });
      assert.equal(report.ok, false);
      assert.ok(report.failures.some((message) => message.includes("collection returned no postings")));
      assert.ok(report.checks.some((entry) => entry.name === "collect" && !entry.ok));
      assert.ok(report.checks.some((entry) => entry.name === "digest" && !entry.ok));
    });
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
});

test("validateMarket reports missing model configuration without calling providers", async () => {
  const reportDir = mkdtempSync(join(tmpdir(), "jobjade-validation-test-"));
  const env = envObject();
  const keys = ["OPENCODE_API_KEY", "ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "LLM_MODEL", "LLM_PROXY"] as const;
  const before = new Map(keys.map((key) => [key, env[key]]));
  for (const key of keys) delete env[key];
  try {
    const report = await validateMarket(cli(reportDir), "US", {
      fetchIndex: async () => {
        throw new Error("must not fetch");
      },
    });
    assert.equal(report.ok, false);
    assert.ok(report.failures.some((message) => message.includes("LLM provider or LLM_MODEL")));
    assert.ok(report.checks.some((entry) => entry.name === "model" && !entry.ok));
  } finally {
    for (const key of keys) {
      const value = before.get(key);
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    rmSync(reportDir, { recursive: true, force: true });
  }
});
