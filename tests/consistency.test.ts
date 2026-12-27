import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { STAGES, isStage, type Stage } from "../src/shared/api.ts";
import { BOARD_SEGMENT_IDS, STAGES as DB_STAGES, isStage as dbIsStage } from "../src/storage/db.ts";
import { SEGMENT_IDS } from "../src/shared/segments.ts";
import {
  LLM_PROVIDER_DISPLAY_ORDER,
  LLM_PROVIDER_IDS,
  LLM_PROVIDERS,
} from "../src/shared/providers.ts";
import { parseEnv } from "../src/ui/env.ts";
import type { Comp as EngineComp, Job as EngineJob, ScoredJob as EngineScoredJob } from "../src/engine/types.ts";
import type { Comp as SharedComp, Job as SharedJob, ScoredJob as SharedScoredJob } from "../src/shared/api.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SRC = join(ROOT, "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test("stages are defined once and storage uses the shared definition", () => {
  assert.equal(DB_STAGES, STAGES);
  assert.equal(dbIsStage, isStage);
  assert.deepEqual([...STAGES], [
    "shortlisted",
    "applied",
    "screening",
    "interview",
    "offer",
    "rejected",
    "skipped",
  ]);
  for (const stage of STAGES) assert.equal(isStage(stage), true);
  assert.equal(isStage("hired"), false);
  const stage: Stage = "offer";
  assert.equal(stage, "offer");
  const stageCount = files(SRC)
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/export const STAGES\b/g)])
    .length;
  assert.equal(stageCount, 1, "only shared/api.ts exports STAGES");
});

test("board segment mask order is derived from the shared taxonomy and pinned", () => {
  assert.equal(BOARD_SEGMENT_IDS, SEGMENT_IDS);
  assert.deepEqual([...SEGMENT_IDS], [
    "tech",
    "food",
    "hospitality",
    "healthcare",
    "finance",
    "retail",
    "manufacturing",
    "construction",
    "education",
    "public",
    "logistics",
    "media",
    "energy",
    "services",
    "agriculture",
    "nonprofit",
  ]);
});

test("the index public key has one defining source", () => {
  assert.equal(existsSync(join(SRC, "index", "public-key.ts")), false);
  const definitions = files(SRC)
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .filter((file) => /export const INDEX_PUBLIC_KEY\b/.test(readFileSync(file, "utf8")))
    .map((file) => relative(SRC, file));
  assert.deepEqual(definitions, ["web/build.ts"]);
  const build = readFileSync(join(SRC, "web", "build.ts"), "utf8");
  assert.match(build, /declare const __INDEX_PUBLIC_KEY__: string;/);
  const api = readFileSync(join(SRC, "web", "api.ts"), "utf8");
  assert.match(api, /import \{ INDEX_PUBLIC_KEY \} from "\.\/build\.ts";/);
});

test("provider metadata is the single source for env keys and UI choices", () => {
  assert.deepEqual([...LLM_PROVIDER_IDS], ["anthropic", "opencode", "deepseek", "openai"]);
  assert.deepEqual(new Set(LLM_PROVIDER_DISPLAY_ORDER), new Set(LLM_PROVIDER_IDS));
  const expected: Record<string, string> = {
    anthropic: "ANTHROPIC_API_KEY",
    opencode: "OPENCODE_API_KEY",
    deepseek: "DEEPSEEK_API_KEY",
    openai: "OPENAI_API_KEY",
  };
  for (const id of LLM_PROVIDER_IDS) {
    const info = LLM_PROVIDERS[id];
    assert.equal(info.id, id);
    assert.equal(info.envKey, expected[id]);
    assert.ok(info.label);
    assert.match(info.baseUrl, /^https:\/\//);
    const parsed = parseEnv(`${info.envKey}=test-key\nLLM_MODEL=test-model\n`);
    assert.equal(parsed.settings.provider, id);
    assert.equal(parsed.settings.llmKey, "test-key");
  }
});

test("engine and shared DTO shapes are the same canonical definitions", () => {
  // Compile-time mutual assignability proves the page/engine Job, ScoredJob
  // and Comp shapes are identical rather than parallel copies.
  const sharedJob = null as unknown as SharedJob;
  const engineJob: EngineJob = sharedJob;
  const back: SharedJob = engineJob;
  const sharedScored = null as unknown as SharedScoredJob;
  const engineScored: EngineScoredJob = sharedScored;
  const sharedComp = null as unknown as SharedComp;
  const engineComp: EngineComp = sharedComp;
  assert.equal(back, null);
  assert.equal(engineScored, null);
  assert.equal(engineComp, null);
  const engineSource = readFileSync(join(SRC, "engine", "types.ts"), "utf8");
  assert.match(engineSource, /export type \{ Comp, Job, Lang, Period, ScoredJob \} from "\.\.\/shared\/api\.ts";/);
  assert.doesNotMatch(engineSource, /export interface (Job|ScoredJob|Comp)\b/);
});
