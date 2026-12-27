import { expect, test } from "vitest";
import { parseEnv } from "../../src/shared/env.ts";

test("a .env file is read without the shell's help", () => {
  const result = parseEnv(`
# local settings
export LLM_MODEL="deepseek-chat"
DEEPSEEK_API_KEY='sk-test'
`);
  expect(result.settings).toEqual({
    provider: "deepseek",
    llmKey: "sk-test",
    model: "deepseek-chat",
  });
  expect(result.used).toEqual(["DEEPSEEK_API_KEY", "LLM_MODEL"]);
  expect(result.warnings).toEqual([]);
});

test("provider precedence matches the local server", () => {
  const result = parseEnv("OPENAI_API_KEY=o\nANTHROPIC_API_KEY=a\n");
  expect(result.settings.provider).toBe("anthropic");
  expect(result.settings.llmKey).toBe("a");
  expect(result.warnings.join(" ")).toMatch(/OPENAI_API_KEY ignored/);
});

test("search keys are no longer imported by the site", () => {
  const result = parseEnv("GOOGLE_API_KEY=g\nGOOGLE_CSE_ID=c\nSERPER_API_KEY=s\n");
  expect(result.settings).toEqual({});
  expect(result.warnings.join(" ")).toMatch(/GOOGLE_API_KEY is not used by the site/);
  expect(result.warnings.join(" ")).toMatch(/SERPER_API_KEY is not used by the site/);
});

test("unknown keys are named, not imported", () => {
  const result = parseEnv("BRAVE_API_KEY=b\nADZUNA_APP_ID=x\n");
  expect(result.settings).toEqual({});
  expect(result.used).toEqual([]);
  expect(result.warnings).toEqual([
    "BRAVE_API_KEY is not used by the site.",
    "ADZUNA_APP_ID is not used by the site.",
  ]);
});
