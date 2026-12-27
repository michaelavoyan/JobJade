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
