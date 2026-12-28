import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { type Env } from "../src/worker/index.ts";
import { chat } from "../src/engine/score/llm.ts";
import {
  LLM_WIRE_ADAPTERS,
  type ChatResult,
  type LlmWireOptions,
} from "../src/shared/llm-wire.ts";
import {
  LLM_PROVIDER_IDS,
  LLM_PROVIDERS,
  type LlmProvider,
} from "../src/shared/providers.ts";

const KEY = "secret-key";
const MODEL = "test-model";
const SESSION = "run-12345678";

interface Fixture {
  payload: unknown;
  expected: LlmWireResult;
}

const FIXTURES: Record<LlmProvider, Fixture> = {
  anthropic: {
    payload: {
      model: "echoed-model",
      content: [
        { type: "text", text: "hel" },
        { type: "tool_use", text: "ignored" },
        { type: "text", text: "lo" },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: 12, output_tokens: 7 },
    },
    expected: {
      text: "hello",
      model: MODEL,
      tokensIn: 12,
      tokensOut: 7,
      finishReason: "end_turn",
    },
  },
  opencode: {
    payload: {
      model: "echoed-model",
      choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 12,
        completion_tokens: 7,
        cost: 0.01,
        opencode: { allowance: 0.02 },
      },
    },
    expected: {
      text: "hello",
      model: MODEL,
      tokensIn: 12,
      tokensOut: 7,
      finishReason: "stop",
      costUsd: 0.01,
      allowanceUsd: 0.02,
    },
  },
  deepseek: {
    payload: {
      model: "echoed-model",
      choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 7, cost: 0.01 },
    },
    expected: {
      text: "hello",
      model: MODEL,
      tokensIn: 12,
      tokensOut: 7,
      finishReason: "stop",
      costUsd: 0.01,
    },
  },
  openai: {
    payload: {
      model: "echoed-model",
      choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 7, cost: 0.01 },
    },
    expected: {
      text: "hello",
      model: MODEL,
      tokensIn: 12,
      tokensOut: 7,
      finishReason: "stop",
      costUsd: 0.01,
    },
  },
};

function options(): LlmWireOptions {
  return {
    apiKey: KEY,
    model: MODEL,
    system: "sys",
    user: "usr",
    maxTokens: 100,
    temperature: 0,
    session: SESSION,
    allowThinking: false,
  };
}

function parseBody(body: string): Record<string, unknown> {
  return JSON.parse(body) as Record<string, unknown>;
}

test("every provider adapter builds its own request and normalizes the response", () => {
  assert.deepEqual(Object.keys(LLM_WIRE_ADAPTERS).sort(), [...LLM_PROVIDER_IDS].sort());

  const anthropic = LLM_WIRE_ADAPTERS.anthropic.build(options());
  assert.equal(anthropic.url, "https://api.anthropic.com/v1/messages");
  assert.deepEqual(anthropic.init.headers, {
    "content-type": "application/json",
    "x-api-key": KEY,
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true",
  });
  assert.deepEqual(parseBody(anthropic.init.body), {
    model: MODEL,
    max_tokens: 100,
    temperature: 0,
    system: "sys",
    messages: [{ role: "user", content: "usr" }],
  });

  const opencode = LLM_WIRE_ADAPTERS.opencode.build(options());
  assert.equal(opencode.url, "https://opencode.ai/inference/go/v1/chat/completions");
  assert.deepEqual(opencode.init.headers, {
    "content-type": "application/json",
    authorization: `Bearer ${KEY}`,
    "user-agent": "jobjade/0.1",
    "x-opencode-session": SESSION,
  });
  assert.deepEqual(parseBody(opencode.init.body), {
    model: MODEL,
    max_tokens: 100,
    temperature: 0,
    thinking: { type: "disabled" },
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "usr" },
    ],
  });

  const deepseek = LLM_WIRE_ADAPTERS.deepseek.build(options());
  assert.equal(deepseek.url, "https://api.deepseek.com/chat/completions");
  assert.deepEqual(deepseek.init.headers, {
    "content-type": "application/json",
    authorization: `Bearer ${KEY}`,
  });
  assert.deepEqual(parseBody(deepseek.init.body), {
    model: MODEL,
    max_tokens: 100,
    temperature: 0,
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "usr" },
    ],
  });

  const openai = LLM_WIRE_ADAPTERS.openai.build(options());
  assert.equal(openai.url, "https://api.openai.com/v1/chat/completions");
  assert.deepEqual(openai.init.headers, {
    "content-type": "application/json",
    authorization: `Bearer ${KEY}`,
  });
  assert.deepEqual(parseBody(openai.init.body), parseBody(deepseek.init.body));

  for (const provider of LLM_PROVIDER_IDS) {
    assert.deepEqual(
      LLM_WIRE_ADAPTERS[provider].parse(FIXTURES[provider].payload, { model: MODEL }),
      FIXTURES[provider].expected,
      provider,
    );
  }
});

test("provider adapters honor explicit base URL and thinking options", () => {
  const shared: LlmWireOptions = {
    ...options(),
    baseUrl: "https://gateway.example/v1/",
    allowThinking: true,
  };
  for (const provider of LLM_PROVIDER_IDS) {
    const request = LLM_WIRE_ADAPTERS[provider].build(shared);
    assert.ok(request.url.startsWith("https://gateway.example/v1"), provider);
    if (provider !== "anthropic") {
      assert.equal(request.url, "https://gateway.example/v1/chat/completions", provider);
    }
    const body = parseBody(request.init.body);
    assert.equal(body.thinking, undefined, `${provider} must honor allowThinking`);
  }
});

function llmRequest(payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://jobjade.com/api/llm", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
}

const allowLimit: NonNullable<Env["RUN_LIMIT"]> = {
  idFromName: () => "id",
  get: () => ({
    fetch: async () => new Response(JSON.stringify({ allowed: true }), { status: 200 }),
  }),
};

function workerEnv(provider: LlmProvider): Env {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    RUN_LIMIT: allowLimit,
    OWNER_LLM_PROVIDER: provider,
    OWNER_LLM_MODEL: MODEL,
    OWNER_LLM_KEY: KEY,
  };
}

test("engine and Worker paths share requests and normalized results for every provider", async () => {
  const originalFetch = globalThis.fetch;
  const ENV_KEYS = [
    "ANTHROPIC_API_KEY",
    "OPENCODE_API_KEY",
    "DEEPSEEK_API_KEY",
    "OPENAI_API_KEY",
    "LLM_MODEL",
    "LLM_PROXY",
    "LLM_TEMPERATURE",
    "LLM_THINKING",
  ] as const;
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  const calls: { url: string; init?: RequestInit }[] = [];
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    for (const provider of LLM_PROVIDER_IDS) {
      calls.length = 0;
      for (const key of ENV_KEYS) delete process.env[key];
      process.env[LLM_PROVIDERS[provider].envKey] = KEY;
      process.env.LLM_MODEL = MODEL;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response(JSON.stringify(FIXTURES[provider].payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      const engineResult = await chat("sys", "usr", 100);
      const response = await worker.fetch(
        llmRequest(
          { system: "sys", user: "usr", maxTokens: 100 },
          { "x-opencode-session": SESSION },
        ),
        workerEnv(provider),
      );
      assert.equal(response.status, 200, provider);
      const workerResult = (await response.json()) as LlmWireResult;

      assert.equal(calls.length, 2, `${provider} upstream calls`);
      const [engineCall, workerCall] = calls;
      assert.equal(workerCall.url, engineCall.url, `${provider} endpoint`);
      assert.deepEqual(
        parseBody(String(workerCall.init?.body)),
        parseBody(String(engineCall.init?.body)),
        `${provider} request body`,
      );

      const engineHeaders = Object.fromEntries(new Headers(engineCall.init?.headers).entries());
      const workerHeaders = Object.fromEntries(new Headers(workerCall.init?.headers).entries());
      const engineSession = engineHeaders["x-opencode-session"];
      const workerSession = workerHeaders["x-opencode-session"];
      delete engineHeaders["x-opencode-session"];
      delete workerHeaders["x-opencode-session"];
      assert.deepEqual(workerHeaders, engineHeaders, `${provider} headers`);
      if (provider === "opencode") {
        assert.match(String(engineSession), /^[A-Za-z0-9._:-]{8,128}$/);
        assert.equal(workerSession, SESSION);
      } else {
        assert.equal(engineSession, undefined, `${provider} engine session`);
        assert.equal(workerSession, undefined, `${provider} worker session`);
      }

      assert.deepEqual(workerResult, engineResult, `${provider} normalized result`);
      assert.deepEqual(engineResult, FIXTURES[provider].expected, `${provider} engine result`);
    }
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("engine applies LLM_THINKING and provider base URL overrides", async () => {
  const originalFetch = globalThis.fetch;
  const ENV_KEYS = [
    "ANTHROPIC_API_KEY",
    "OPENCODE_API_KEY",
    "DEEPSEEK_API_KEY",
    "OPENAI_API_KEY",
    "LLM_MODEL",
    "LLM_PROXY",
    "LLM_TEMPERATURE",
    "LLM_THINKING",
    "OPENCODE_BASE_URL",
    "DEEPSEEK_BASE_URL",
    "OPENAI_BASE_URL",
  ] as const;
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.LLM_MODEL = MODEL;
    for (const provider of ["opencode", "deepseek", "openai"] as const) {
      for (const key of ENV_KEYS) delete process.env[key];
      process.env.LLM_MODEL = MODEL;
      process.env[LLM_PROVIDERS[provider].envKey] = KEY;
      const baseEnv = LLM_PROVIDERS[provider].baseUrlEnv!;
      process.env[baseEnv] = "https://gateway.example/v1/";
      if (provider === "opencode") process.env.LLM_THINKING = "enabled";
      let seenUrl = "";
      let seenBody: Record<string, unknown> = {};
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenBody = parseBody(String(init?.body));
        return new Response(JSON.stringify(FIXTURES[provider].payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;
      const result = await chat("sys", "usr", 100);
      assert.equal(seenUrl, "https://gateway.example/v1/chat/completions", provider);
      assert.equal(seenBody.thinking, undefined, `${provider} thinking config`);
      assert.deepEqual(result, FIXTURES[provider].expected, provider);
    }

    for (const key of ENV_KEYS) delete process.env[key];
    process.env.LLM_MODEL = MODEL;
    process.env.OPENCODE_API_KEY = KEY;
    process.env.LLM_THINKING = "disabled";
    let disabledBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      disabledBody = parseBody(String(init?.body));
      return new Response(JSON.stringify(FIXTURES.opencode.payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    await chat("sys", "usr", 100);
    assert.deepEqual(disabledBody.thinking, { type: "disabled" });
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
