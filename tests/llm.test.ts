import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chat, provider, requireModel } from "../src/engine/score/llm.ts";
import { scheduler } from "../src/engine/concurrency.ts";
import { configDir, setConfigDir, templatesDir } from "../src/engine/util.ts";

const KEYS = [
  "ANTHROPIC_API_KEY",
  "OPENCODE_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENAI_API_KEY",
  "LLM_MODEL",
  "LLM_THINKING",
  "LLM_PROXY",
  "LLM_TIMEOUT_MS",
] as const;

function withEnv(vars: Partial<Record<(typeof KEYS)[number], string>>, fn: () => void): void {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const key of KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(vars)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const key of KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}


async function withEnvAsync<T>(
  vars: Partial<Record<(typeof KEYS)[number], string>>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const key of KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(vars)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const key of KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("no key means no provider", () => {
  withEnv({}, () => assert.equal(provider(), null));
});

test("a DeepSeek key alone selects DeepSeek", () => {
  withEnv({ DEEPSEEK_API_KEY: "sk-test" }, () => assert.equal(provider(), "deepseek"));
});

test("an OpenAI key alone selects OpenAI", () => {
  withEnv({ OPENAI_API_KEY: "sk-test" }, () => assert.equal(provider(), "openai"));
});

test("Anthropic wins when several keys are present", () => {
  withEnv(
    { ANTHROPIC_API_KEY: "a", DEEPSEEK_API_KEY: "d", OPENAI_API_KEY: "o" },
    () => assert.equal(provider(), "anthropic"),
  );
});

test("DeepSeek is preferred over OpenAI", () => {
  withEnv(
    { DEEPSEEK_API_KEY: "d", OPENAI_API_KEY: "o" },
    () => assert.equal(provider(), "deepseek"),
  );
});

test("an OpenCode key alone selects OpenCode Go", () => {
  withEnv({ OPENCODE_API_KEY: "oc" }, () => assert.equal(provider(), "opencode"));
});

test("OpenCode is preferred over DeepSeek and OpenAI", () => {
  withEnv(
    { OPENCODE_API_KEY: "oc", DEEPSEEK_API_KEY: "d", OPENAI_API_KEY: "o" },
    () => assert.equal(provider(), "opencode"),
  );
});

test("Anthropic still wins over OpenCode", () => {
  withEnv(
    { ANTHROPIC_API_KEY: "a", OPENCODE_API_KEY: "oc" },
    () => assert.equal(provider(), "anthropic"),
  );
});

test("an empty key is treated as absent", () => {
  withEnv({ DEEPSEEK_API_KEY: "" }, () => assert.equal(provider(), null));
});

test("requireModel refuses to guess a model id", () => {
  withEnv({}, () => assert.throws(() => requireModel(), /LLM_MODEL is not set/));
});

test("requireModel returns the configured id", () => {
  withEnv({ LLM_MODEL: "deepseek-chat" }, () => assert.equal(requireModel(), "deepseek-chat"));
});

test("scoring asks the model for no sampling noise", async (t) => {
  const saved = { model: process.env.LLM_MODEL, anthropic: process.env.ANTHROPIC_API_KEY };
  process.env.LLM_MODEL = "test-model";
  process.env.ANTHROPIC_API_KEY = "test-key";
  delete process.env.OPENCODE_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.OPENAI_API_KEY;

  let sent: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
    sent = JSON.parse(init.body) as Record<string, unknown>;
    return new Response(
      JSON.stringify({ content: [{ type: "text", text: "{}" }], usage: {} }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    await chat("system", "user", 100);
    assert.equal(sent.temperature, 0, "a measurement must not sample");
  } finally {
    for (const [key, value] of [
      ["LLM_MODEL", saved.model],
      ["ANTHROPIC_API_KEY", saved.anthropic],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("the OpenAI-compatible providers ask for the same", async (t) => {
  const saved = { model: process.env.LLM_MODEL, opencode: process.env.OPENCODE_API_KEY };
  process.env.LLM_MODEL = "test-model";
  process.env.OPENCODE_API_KEY = "test-key";
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.OPENAI_API_KEY;

  let sent: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
    sent = JSON.parse(init.body) as Record<string, unknown>;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "{}" } }], usage: {} }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    await chat("system", "user", 100);
    assert.equal(sent.temperature, 0);
    assert.deepEqual(sent.thinking, { type: "disabled" }, "OpenCode reasoning is disabled by default");
  } finally {
    for (const [key, value] of [
      ["LLM_MODEL", saved.model],
      ["OPENCODE_API_KEY", saved.opencode],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("OpenCode requests retry Safari network errors and keep thinking off", async (t) => {
  await withEnvAsync(
    { LLM_MODEL: "test-model", OPENCODE_API_KEY: "test-key" },
    async () => {
      let calls = 0;
      t.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
        calls++;
        if (calls === 1) throw new TypeError("Load failed");
        const body = JSON.parse(init.body) as Record<string, unknown>;
        assert.deepEqual(body.thinking, { type: "disabled" });
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "{}" } }], usage: {} }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });
      const result = await chat("system", "user", 100);
      assert.equal(result.text, "{}");
      assert.equal(calls, 2);
    },
  );
});

test("owner proxy requests carry the active market header", async (t) => {
  const before = configDir();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-proxy-market-"));
  copyFileSync(join(templatesDir(), "market.us.yaml"), join(dir, "market.yaml"));
  setConfigDir(dir);
  let seen = "";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    seen = new Headers(init.headers).get("x-jobjade-market") ?? "";
    return new Response(
      JSON.stringify({ text: "{}", model: "owner-model", tokensIn: 1, tokensOut: 1, finishReason: "stop" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  try {
    await withEnvAsync({ LLM_PROXY: "1", LLM_MODEL: "owner-model" }, async () => {
      const result = await chat("system", "user", 100);
      assert.equal(result.text, "{}");
    });
    assert.equal(seen, "us");
  } finally {
    setConfigDir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the owner proxy retries an empty truncated reply with a larger budget", async (t) => {
  await withEnvAsync({ LLM_PROXY: "1", LLM_MODEL: "owner-model" }, async () => {
    const budgets: number[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { maxTokens: number };
      budgets.push(body.maxTokens);
      const empty = budgets.length === 1;
      return new Response(
        JSON.stringify(
          empty
            ? { text: "", model: "owner-model", tokensIn: 10, tokensOut: body.maxTokens, finishReason: "length" }
            : { text: "{}", model: "owner-model", tokensIn: 10, tokensOut: 5, finishReason: "stop" },
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const result = await chat("system", "user", 100);
    assert.equal(result.text, "{}");
    assert.deepEqual(budgets, [100, 200]);
  });
});

test("the model timeout starts when the request gets its concurrency slot", async (t) => {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const key of KEYS) delete process.env[key];
  process.env.LLM_MODEL = "test-model";
  process.env.DEEPSEEK_API_KEY = "test-key";
  process.env.LLM_TIMEOUT_MS = "120";
  const { scheduler } = await import("../src/engine/concurrency.ts");
  scheduler.reset();
  scheduler.configure({ limits: { llm: { start: 1, min: 1, max: 1 } } });
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    const signal = init?.signal;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 80);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(signal.reason ?? new Error("aborted"));
        },
        { once: true },
      );
    });
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
        model: "test-model",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  try {
    const results = await Promise.all([chat("system", "user"), chat("system", "user")]);
    assert.equal(results.length, 2, "a queued call must not spend its timeout waiting for a slot");
  } finally {
    for (const key of KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    scheduler.reset();
    scheduler.configure({ limits: { llm: { start: 4, min: 1, max: Number.POSITIVE_INFINITY } } });
  }
});

test("an HTTP 429 inside llmFetch reaches the scheduler backoff", async (t) => {
  await withEnvAsync(
    { LLM_MODEL: "test-model", OPENCODE_API_KEY: "test-key" },
    async () => {
      scheduler.reset();
      scheduler.configure({ limits: { llm: { start: 4, min: 1, max: 12 } } });
      let calls = 0;
      t.mock.method(globalThis, "fetch", async () => {
        calls++;
        return new Response(JSON.stringify({ error: "rate limited" }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      });
      try {
        await assert.rejects(() => chat("system", "user", 100), /429|rate/i);
        const stats = scheduler.stats().find((entry) => entry.key === "llm");
        assert.ok(calls >= 2);
        assert.ok(stats && stats.throttled > 0, "the scheduler records the 429 failures");
        assert.ok(stats && stats.limit < 4, "the llm concurrency limit backs off after 429s");
      } finally {
        scheduler.reset();
        scheduler.configure({ limits: { llm: { start: 4, min: 1, max: Number.POSITIVE_INFINITY } } });
      }
    },
  );
});
