import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { strFromU8 } from "fflate";
import { unzipBounded } from "../src/engine/profile/archive.ts";
import { loadMarket, loadProfile } from "../src/engine/config.ts";
import { enabledSourceNames } from "../src/engine/ingest/index.ts";
import { planInputKey, savePlan, type RunPlan } from "../src/engine/plan.ts";
import { configDir, setConfigDir } from "../src/engine/util.ts";
import { open, setMeta } from "../src/storage/db.ts";
import { startServer } from "../src/server/server.ts";

const PLAN: RunPlan = {
  version: 1,
  createdAt: "2026-12-27T00:00:00.000Z",
  field: { id: "it", label: "Hi-Tech", context: "", excludeTitles: [] },
  tracks: [
    {
      key: "b",
      label: "Engineering Manager",
      enabled: true,
      weight: 1,
      order: 1,
      brief: "leads engineers",
      title_include: ["manager"],
      title_exclude: [],
    },
  ],
  segments: [],
  filters: { locationPolicy: "", seniorityPolicy: "", payPolicy: "" },
  sources: ["greenhouse"],
};

function seedConfig(dir: string): void {
  writeFileSync(
    join(dir, "market.yaml"),
    [
      "country: IL",
      "currency: ILS",
      "comp_period: month",
      'company_list: ""',
      "country_names: [Israel]",
      "currency_markers: { ILS: [₪] }",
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
      "cv_file: cv.pdf",
      "field: it",
      "experience: { total_years: 10, management_years: 3 }",
      "domains: [mobile]",
      "stack: [Kotlin]",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(dir, "tracks.yaml"),
    "tracks:\n  b:\n    label: Engineering Manager\n    brief: leads engineers\n    title_include: [manager]\n",
    "utf8",
  );
  setConfigDir(dir);
  savePlan(PLAN);
  const db = open();
  const market = loadMarket();
  setMeta(db, "plan.key", planInputKey(loadProfile(), market, enabledSourceNames(market)));
  db.close();
}

function sseEvents(text: string): { event: string; data: unknown }[] {
  return text
    .split("\n\n")
    .map((block) => block.trim())
    .filter(Boolean)
    .flatMap((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (!event || !data) return [];
      return [{ event, data: JSON.parse(data) as unknown }];
    });
}

test("local server smoke covers settings, export/import, follow and run", async () => {
  const beforeDir = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-server-smoke-"));
  const savedEnv = {
    LLM_MODEL: process.env.LLM_MODEL,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    OPENCODE_API_KEY: process.env.OPENCODE_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  };
  seedConfig(dir);
  const server = startServer({ port: 0, cfgDir: dir });
  try {
    const port = await new Promise<number>((resolve) => {
      if (server.listening) resolve((server.address() as AddressInfo).port);
      else server.once("listening", () => resolve((server.address() as AddressInfo).port));
    });
    const base = `http://127.0.0.1:${port}`;
    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const initialSettings = await (await fetch(`${base}/api/settings`)).json();
    assert.deepEqual(initialSettings, { provider: null, model: null, hasLlmKey: false });
    const saved = await post("/api/settings", {
      provider: "deepseek",
      llmKey: "sk-test",
      model: "smoke-model",
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), {
      provider: "deepseek",
      model: "smoke-model",
      hasLlmKey: true,
    });
    assert.equal(process.env.DEEPSEEK_API_KEY, "sk-test");
    assert.equal(process.env.LLM_MODEL, "smoke-model");
    assert.ok(existsSync(join(dir, "run-plan.json")));
    assert.ok(existsSync(join(dir, "settings.json")));

    const exported = await fetch(`${base}/api/export`);
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get("content-type"), "application/zip");
    const zip = new Uint8Array(await exported.arrayBuffer());
    const entries = unzipBounded(
      zip,
      new Set(["jobs.db", "profile.yaml", "market.yaml", "tracks.yaml"]),
      { maxEntries: 10, maxUncompressedBytes: 2_000_000 },
    );
    assert.ok(entries["jobs.db"]?.length);
    assert.match(strFromU8(entries["profile.yaml"] ?? new Uint8Array()), /Test Candidate/);

    const feedback = await post("/api/feedback", { jobId: "missing", label: "applied" });
    assert.equal(feedback.status, 404);
    assert.equal((await post("/api/undo", { all: true })).status, 200);

    const imported = await fetch(`${base}/api/import`, {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: zip,
    });
    assert.equal(imported.status, 200);
    assert.deepEqual(await imported.json(), { ok: true });
    assert.deepEqual(await (await fetch(`${base}/api/decisions`)).json(), { decisions: [] });
    assert.deepEqual(await (await fetch(`${base}/api/settings`)).json(), {
      provider: null,
      model: null,
      hasLlmKey: false,
    });
    assert.equal(existsSync(join(dir, "settings.json")), false, "import clears saved settings");
    assert.equal(existsSync(join(dir, "run-plan.json")), false, "import clears the stale run plan");
    assert.equal(process.env.DEEPSEEK_API_KEY, undefined, "import clears the applied settings key");
    savePlan(PLAN); // restore the fixture plan so the offline smoke reuses it

    for (const action of ["run", "follow"]) {
      const response = await fetch(`${base}/api/run?action=${action}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
      const events = sseEvents(await response.text());
      const done = events.find((entry) => entry.event === "done");
      assert.ok(done, `${action} emits done`);
      const payload = done.data as { code: number | null; summary: unknown; error?: string };
      assert.equal(payload.code, 0, `${action} succeeds: ${payload.error ?? ""}`);
      assert.ok(payload.summary, `${action} carries a summary`);
    }

    const addedBoard = await post("/api/discover", {
      url: "https://apply.workable.com/example-co/",
    });
    assert.equal(addedBoard.status, 200);
    const addedBody = (await addedBoard.json()) as {
      company: { name: string; source: string };
      boards: number;
      note: string | null;
    };
    assert.deepEqual(addedBody.company, { name: "example-co", source: "workable" });
    assert.equal(addedBody.note, null);
    const boardsAfterAdd = addedBody.boards;
    assert.ok(boardsAfterAdd >= 1);
    const renamed = await post("/api/discover", {
      url: "https://apply.workable.com/example-co/",
      name: "Renamed",
    });
    assert.equal(renamed.status, 200);
    const renamedBody = (await renamed.json()) as {
      company: { name: string; source: string };
      boards: number;
    };
    assert.equal(renamedBody.company.name, "example-co", "existing board name is preserved");
    assert.equal(renamedBody.boards, boardsAfterAdd);
    const malformed = await post("/api/discover", { url: "https://jobs.lever.co/" });
    assert.equal(malformed.status, 400);
    assert.match(((await malformed.json()) as { error: string }).error, /Lever board/);
    const unsupported = await post("/api/discover", { url: "https://example.com/careers" });
    assert.equal(unsupported.status, 400);
    assert.match(((await unsupported.json()) as { error: string }).error, /unsupported host/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    setConfigDir(beforeDir);
    rmSync(dir, { recursive: true, force: true });
  }
});


test("local server settings preserve .env keys, and reset clears settings env", async () => {
  const { createNodeBackend } = await import("../src/server/api-adapter.ts");
  const { provider } = await import("../src/engine/score/llm.ts");
  const beforeDir = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-server-settings-"));
  const keys = ["LLM_PROXY", "LLM_MODEL", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENCODE_API_KEY"] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  seedConfig(dir);
  for (const key of keys) delete process.env[key];
  process.env.DEEPSEEK_API_KEY = "env-key";
  process.env.LLM_MODEL = "env-model";
  let backend: ReturnType<typeof createNodeBackend> | null = null;
  try {
    backend = createNodeBackend();
    const savedModel = await backend.request("/api/settings", "POST", {
      provider: "deepseek",
      model: "ui-model",
    });
    assert.equal(savedModel.status, 200);
    assert.equal(process.env.DEEPSEEK_API_KEY, "env-key", "saving a model keeps .env keys");
    assert.equal(process.env.LLM_MODEL, "ui-model");
    assert.equal(provider(), "deepseek");

    backend.db.close();
    backend = createNodeBackend();
    assert.equal(process.env.DEEPSEEK_API_KEY, "env-key", "restart keeps .env keys");
    assert.equal(process.env.LLM_MODEL, "ui-model");
    assert.equal(provider(), "deepseek");

    const explicit = await backend.request("/api/settings", "POST", {
      provider: "openai",
      llmKey: "sk-openai",
      model: "gpt-smoke",
    });
    assert.equal(explicit.status, 200);
    assert.equal(provider(), "openai", "explicit Settings provider overrides ambient .env");
    assert.equal(process.env.OPENAI_API_KEY, "sk-openai");
    assert.equal(process.env.DEEPSEEK_API_KEY, undefined, "other ambient provider keys are suppressed");
    assert.equal(process.env.LLM_MODEL, "gpt-smoke");

    const reset = await backend.request("/api/reset", "POST", {});
    assert.equal(reset.status, 200);
    assert.equal(provider(), null);
    assert.equal("DEEPSEEK_API_KEY" in process.env, false);
    assert.equal("LLM_MODEL" in process.env, false);
    const settings = await backend.request("/api/settings", "GET");
    assert.equal((settings.body as { hasLlmKey: boolean }).hasLlmKey, false);
    const state = await backend.request("/api/state", "GET");
    assert.equal((state.body as { llm: { configured: boolean } }).llm.configured, false);
  } finally {
    backend?.db.close();
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    setConfigDir(beforeDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
