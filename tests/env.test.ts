import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envObject, loadEnv } from "../src/engine/util.ts";
import { parseEnv, parseEnvEntries } from "../src/shared/env.ts";

test("shared .env entries handle export, quotes, comments and value equals", () => {
  const entries = parseEnvEntries(`
# comment
export LLM_MODEL="deepseek-chat"
DEEPSEEK_API_KEY='sk-test'
URL=https://example.test/a?b=c
NOT A KEY
`);
  assert.equal(entries.get("LLM_MODEL"), "deepseek-chat");
  assert.equal(entries.get("DEEPSEEK_API_KEY"), "sk-test");
  assert.equal(entries.get("URL"), "https://example.test/a?b=c");
  assert.equal(entries.size, 3);
});

test("Settings import reads provider precedence, model and unknown warnings", () => {
  const result = parseEnv(`
export OPENAI_API_KEY=o
ANTHROPIC_API_KEY='a'
LLM_MODEL="model-x"
UNKNOWN_KEY=yes
`);
  assert.deepEqual(result.settings, {
    provider: "anthropic",
    llmKey: "a",
    model: "model-x",
  });
  assert.deepEqual(result.used, ["ANTHROPIC_API_KEY", "LLM_MODEL"]);
  assert.ok(result.warnings.some((line) => /OPENAI_API_KEY ignored/.test(line)));
  assert.ok(result.warnings.some((line) => /UNKNOWN_KEY is not used/.test(line)));
});

test("search and unrelated keys are named as unused, not imported", () => {
  const result = parseEnv(
    "GOOGLE_API_KEY=g\nGOOGLE_CSE_ID=c\nSERPER_API_KEY=s\nBRAVE_API_KEY=b\nADZUNA_APP_ID=x\n",
  );
  assert.deepEqual(result.settings, {});
  assert.deepEqual(result.used, []);
  assert.ok(result.warnings.some((line) => /GOOGLE_API_KEY is not used/.test(line)));
  assert.ok(result.warnings.some((line) => /SERPER_API_KEY is not used/.test(line)));
  assert.ok(result.warnings.some((line) => /BRAVE_API_KEY is not used/.test(line)));
  assert.ok(result.warnings.some((line) => /ADZUNA_APP_ID is not used/.test(line)));
});

test("Node loadEnv uses the shared parser and preserves existing values", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-env-"));
  const path = join(dir, ".env");
  const env = envObject();
  const hadA = "JOBJADE_ENV_TEST_A" in env;
  const hadB = "JOBJADE_ENV_TEST_B" in env;
  const previousA = env.JOBJADE_ENV_TEST_A;
  const previousB = env.JOBJADE_ENV_TEST_B;
  try {
    writeFileSync(
      path,
      'export JOBJADE_ENV_TEST_A="from-file"\nJOBJADE_ENV_TEST_B=from-file\n',
      "utf8",
    );
    delete env.JOBJADE_ENV_TEST_A;
    env.JOBJADE_ENV_TEST_B = "already-set";
    loadEnv(path);
    assert.equal(env.JOBJADE_ENV_TEST_A, "from-file");
    assert.equal(env.JOBJADE_ENV_TEST_B, "already-set");
  } finally {
    if (hadA) env.JOBJADE_ENV_TEST_A = previousA;
    else delete env.JOBJADE_ENV_TEST_A;
    if (hadB) env.JOBJADE_ENV_TEST_B = previousB;
    else delete env.JOBJADE_ENV_TEST_B;
    rmSync(dir, { recursive: true, force: true });
  }
});
