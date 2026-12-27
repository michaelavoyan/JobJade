import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOwnerMode } from "../src/engine/settings.ts";
import { envObject } from "../src/engine/util.ts";

test("owner mode sets proxy mode and the effective model identity", () => {
  const env = envObject();
  const saved = { proxy: env.LLM_PROXY, model: env.LLM_MODEL };
  try {
    applyOwnerMode(" owner-model ");
    assert.equal(env.LLM_PROXY, "1");
    assert.equal(env.LLM_MODEL, "owner-model");
    applyOwnerMode("");
    assert.equal(env.LLM_PROXY, "1");
    assert.equal("LLM_MODEL" in env, false);
  } finally {
    if (saved.proxy === undefined) delete env.LLM_PROXY;
    else env.LLM_PROXY = saved.proxy;
    if (saved.model === undefined) delete env.LLM_MODEL;
    else env.LLM_MODEL = saved.model;
  }
});


test("owner model identity is wired from deploy config through Vite and worker", async () => {
  const { readFileSync } = await import("node:fs");
  const vite = readFileSync("vite.web.config.ts", "utf8");
  const build = readFileSync("src/web/build.ts", "utf8");
  const worker = readFileSync("src/web/worker.ts", "utf8");
  assert.match(vite, /__LLM_MODEL__:\s*JSON\.stringify\([^\n]*process\.env\.LLM_MODEL/);
  assert.match(build, /export const OWNER_LLM_MODEL/);
  assert.match(worker, /applyOwnerMode\(OWNER_LLM_MODEL\)/);
});


test("owner mode model identity survives a saved settings.json and backend construction", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { configDir, setConfigDir } = await import("../src/engine/util.ts");
  const { applySettings, loadSettings } = await import("../src/engine/settings.ts");
  const { ApiBackend } = await import("../src/engine/api.ts");
  const { nodeApiAdapter, createNodeBackend } = await import("../src/server/api-adapter.ts");
  const { provider } = await import("../src/engine/score/llm.ts");
  const env = envObject();
  const keys = ["LLM_PROXY", "LLM_MODEL", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENCODE_API_KEY"] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, env[key]]));
  const beforeDir = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-owner-settings-"));
  try {
    setConfigDir(dir);
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ provider: "deepseek", llmKey: "saved-key", model: "saved-model" }),
      "utf8",
    );
    for (const key of keys) delete env[key];
    // Worker order: saved settings first, owner mode second, backend last.
    applySettings(loadSettings());
    applyOwnerMode("owner-model");
    const backend = new ApiBackend({ adapter: nodeApiAdapter() });
    try {
      assert.equal(provider(), "proxy");
      assert.equal(env.LLM_MODEL, "owner-model");
    } finally {
      backend.db.close();
    }
    const nodeBackend = createNodeBackend();
    nodeBackend.db.close();
  } finally {
    setConfigDir(beforeDir);
    rmSync(dir, { recursive: true, force: true });
    for (const key of keys) {
      if (saved[key] === undefined) delete env[key];
      else env[key] = saved[key];
    }
  }
});
