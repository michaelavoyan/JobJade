import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runScan, runCollect } from "../src/engine/pipeline.ts";
import { defaultOptions } from "../src/engine/run/types.ts";
import { open, listBoards } from "../src/storage/db.ts";
import { configDir, setConfigDir } from "../src/engine/util.ts";

function quietConfigDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-no-auto-search-"));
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
      "  remoteok: { enabled: false }",
      "  workable: { enabled: false }",
      "  hibob: { enabled: false }",
      "  smartrecruiters: { enabled: false }",
      "  workday: { enabled: false }",
      "  jooble: { enabled: false }",
      "  adzuna: { enabled: false }",
      "clearance_patterns: []",
      "exclude_title_patterns: []",
      "city_aliases: {\"Tel Aviv\": \"Tel Aviv\"}",
      "remote_deny_regions: []",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "profile.yaml"),
    [
      "name: Test Candidate",
      "field: it",
      "experience: { total_years: 19, management_years: 9 }",
      "domains: [mobile]",
      "stack: [Kotlin]",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "tracks.yaml"),
    "tracks:\n  b:\n    field: it\n    label: Senior EM\n    title_include: [engineering manager]\n",
  );
  return dir;
}

test("no run performs automatic search discovery even when Google keys exist", async () => {
  const dir = quietConfigDir();
  const before = configDir();
  const saved = {
    google: process.env.GOOGLE_API_KEY,
    cx: process.env.GOOGLE_CSE_ID,
    brave: process.env.BRAVE_API_KEY,
    serper: process.env.SERPER_API_KEY,
  };
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  process.env.GOOGLE_API_KEY = "test-google";
  process.env.GOOGLE_CSE_ID = "test-cx";
  delete process.env.BRAVE_API_KEY;
  process.env.SERPER_API_KEY = "legacy-serper";
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  setConfigDir(dir);
  try {
    const db = open(":memory:");
    const scan = await runScan(db, {
      options: { ...defaultOptions("scan"), companyList: false },
    });
    assert.equal(scan.added, 0);
    const collect = await runCollect(db, {
      options: { ...defaultOptions("search"), companyList: false },
      collect: async () => ({ jobs: [], errors: [], perSource: {} }),
    });
    assert.equal(collect.fetched, 0);
    assert.deepEqual(listBoards(db), []);
    assert.deepEqual(calls, [], "no search provider is called by scan or collect");
  } finally {
    globalThis.fetch = realFetch;
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of [
      ["GOOGLE_API_KEY", saved.google],
      ["GOOGLE_CSE_ID", saved.cx],
      ["BRAVE_API_KEY", saved.brave],
      ["SERPER_API_KEY", saved.serper],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
