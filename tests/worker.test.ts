import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { ipAllowed, logEvent, type Env } from "../src/worker/index.ts";
import { RunLimit } from "../src/worker/run-limit.ts";

const allowLimit: NonNullable<Env["RUN_LIMIT"]> = {
  idFromName: () => "id",
  get: () => ({
    fetch: async () => new Response(JSON.stringify({ allowed: true }), { status: 200 }),
  }),
};

function env(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    RUN_LIMIT: allowLimit,
    ...overrides,
  };
}

function llmRequest(payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://jobjade.com/api/llm", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
}

const realFetch = globalThis.fetch;
function stubFetch(handler: (url: string, init?: RequestInit) => Response): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init)) as typeof fetch;
}

test("the LLM proxy forwards to the owner provider and returns the text", async () => {
  let called = "";
  let authorization = "";
  stubFetch((url, init) => {
    called = url;
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(
      JSON.stringify({
        model: "owner-model",
        choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 2, completion_tokens: 3 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    const response = await worker.fetch(
      llmRequest({ system: "s", user: "u", maxTokens: 100 }),
      env({
        OWNER_LLM_PROVIDER: "deepseek",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "secret-key",
      }),
    );
    assert.equal(response.status, 200);
    assert.equal(called, "https://api.deepseek.com/chat/completions");
    assert.equal(authorization, "Bearer secret-key");
    const body = (await response.json()) as { text: string; tokensIn: number };
    assert.equal(body.text, "hello");
    assert.equal(body.tokensIn, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a provider 429 is forwarded with Retry-After", async () => {
  stubFetch(
    () =>
      new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "2", "content-type": "text/plain" },
      }),
  );

  try {
    const response = await worker.fetch(
      llmRequest({ system: "s", user: "u" }),
      env({
        OWNER_LLM_PROVIDER: "deepseek",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "secret-key",
      }),
    );
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "2");
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /HTTP 429/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("an exhausted daily limit stops before the provider", async () => {
  let called = false;
  stubFetch(() => {
    called = true;
    return new Response("{}", { status: 200 });
  });

  try {
    const response = await worker.fetch(
      llmRequest({ system: "s", user: "u" }, { "cf-connecting-ip": "203.0.113.9" }),
      env({
        OWNER_LLM_PROVIDER: "deepseek",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "secret-key",
        OWNER_LLM_DAILY: "10",
        RUN_LIMIT: {
          idFromName: () => "id",
          get: () => ({
            fetch: async () =>
              new Response(JSON.stringify({ error: "daily limit" }), {
                status: 429,
                headers: { "retry-after": "60" },
              }),
          }),
        },
      }),
    );
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "60");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(called, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("OpenCode requests carry a stable session header", async () => {
  const seen: (string | null)[] = [];
  const bodies: Record<string, unknown>[] = [];
  stubFetch((_url, init) => {
    seen.push(new Headers(init?.headers).get("x-opencode-session"));
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: {} }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    const owner = env({
      OWNER_LLM_PROVIDER: "opencode",
      OWNER_LLM_MODEL: "opencode-model",
      OWNER_LLM_KEY: "secret-key",
    });
    await worker.fetch(
      llmRequest({ user: "u" }),
      owner,
    );
    assert.match(String(seen[0]), /^[0-9a-f-]{8,}$/, "a request without a session gets one");

    await worker.fetch(
      llmRequest({ user: "u" }, { "x-opencode-session": "run-12345678" }),
      owner,
    );
    assert.equal(seen[1], "run-12345678", "the page's session is preserved for caching");

    await worker.fetch(
      llmRequest({ user: "u" }, { "x-opencode-session": "bad header" }),
      owner,
    );
    assert.match(String(seen[2]), /^[0-9a-f-]{8,}$/, "an invalid session is replaced, not forwarded");
    assert.deepEqual(bodies[0].thinking, { type: "disabled" }, "OpenCode reasoning is disabled for plan/scoring");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker provider exceptions are sent to Sentry when SENTRY_DSN is configured", async () => {
  const calls: string[] = [];
  stubFetch((url) => {
    calls.push(url);
    if (url.includes("opencode.ai")) throw new Error("upstream down");
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  try {
    const response = await worker.fetch(
      llmRequest({ user: "u" }),
      env({
        OWNER_LLM_PROVIDER: "opencode",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "secret-key",
        SENTRY_DSN: "https://public-key@o123.ingest.sentry.io/456",
      }),
    );
    assert.equal(response.status, 502);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(calls.some((url) => url.startsWith("https://o123.ingest.sentry.io/api/456/envelope/")));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Worker Sentry routing follows the market header", async () => {
  const calls: string[] = [];
  const EU_DSN = "https://eu-key@o123.ingest.de.sentry.io/456";
  const US_DSN = "https://us-key@o456.ingest.us.sentry.io/789";
  stubFetch((url) => {
    calls.push(url);
    if (url.includes("opencode.ai")) throw new Error("upstream down");
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  try {
    for (const market of ["us", "il"]) {
      const response = await worker.fetch(
        llmRequest({ user: "u" }, { "x-jobjade-market": market }),
        env({
          OWNER_LLM_PROVIDER: "opencode",
          OWNER_LLM_MODEL: "owner-model",
          OWNER_LLM_KEY: "secret-key",
          SENTRY_DSN: EU_DSN,
          SENTRY_DSN_US: US_DSN,
        }),
      );
      assert.equal(response.status, 502);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(calls.some((url) => url.startsWith("https://o456.ingest.us.sentry.io/api/789/envelope/")));
    assert.ok(calls.some((url) => url.startsWith("https://o123.ingest.de.sentry.io/api/456/envelope/")));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("proxy routes reject foreign origins, cross-site requests and non-JSON bodies", async () => {
  let called = false;
  stubFetch(() => {
    called = true;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  const owner = env({
    OWNER_LLM_PROVIDER: "deepseek",
    OWNER_LLM_MODEL: "owner-model",
    OWNER_LLM_KEY: "secret-key",
    ADZUNA_APP_ID: "app-id",
    ADZUNA_APP_KEY: "app-secret",
    JOOBLE_KEY: "jooble-secret",
    USAJOBS_API_KEY: "usajobs-secret",
    USAJOBS_USER_AGENT: "ops@example.test",
  });
  try {
    const cases: [Request, number][] = [
      [
        new Request("https://jobjade.com/api/llm", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://evil.example" },
          body: JSON.stringify({ user: "u" }),
        }),
        403,
      ],
      [
        new Request("https://jobjade.com/api/llm", {
          method: "POST",
          headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
          body: JSON.stringify({ user: "u" }),
        }),
        403,
      ],
      [
        new Request("https://jobjade.com/api/llm", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: JSON.stringify({ user: "u" }),
        }),
        415,
      ],
      [
        new Request("https://jobjade.com/api/adzuna?country=us&page=1", {
          headers: { origin: "https://evil.example" },
        }),
        403,
      ],
      [
        new Request("https://jobjade.com/api/jooble", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://evil.example" },
          body: JSON.stringify({ keywords: "x", location: "US", page: 1 }),
        }),
        403,
      ],
      [
        new Request("https://jobjade.com/api/jooble", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: JSON.stringify({ keywords: "x", location: "US", page: 1 }),
        }),
        415,
      ],
      [
        new Request("https://jobjade.com/api/usajobs?keyword=x&page=1", {
          headers: { origin: "https://evil.example" },
        }),
        403,
      ],
      [
        new Request("https://jobjade.com/api/usajobs?keyword=x&page=1", {
          headers: { "sec-fetch-site": "cross-site" },
        }),
        403,
      ],
      [
        new Request(
          `https://jobjade.com/api/ats?url=${encodeURIComponent("https://example-name.careers.hibob.com/api/job-ad")}`,
          { headers: { origin: "https://evil.example" } },
        ),
        403,
      ],
      [
        new Request(
          `https://jobjade.com/api/ats?url=${encodeURIComponent("https://example.wd5.myworkdayjobs.com/wday/cxs/example/ExampleCareers/jobs")}`,
          { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" },
        ),
        415,
      ],
    ];
    for (const [request, status] of cases) {
      const response = await worker.fetch(request, owner);
      assert.equal(response.status, status, `${request.method} ${request.url}`);
    }
    assert.equal(called, false, "rejected requests never reach upstream");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("LLM proxy bounds payloads and fails closed when the limiter is missing", async () => {
  const owner = {
    ASSETS: { fetch: async () => new Response("asset") },
    OWNER_LLM_PROVIDER: "deepseek",
    OWNER_LLM_MODEL: "owner-model",
    OWNER_LLM_KEY: "secret-key",
  } as Env;
  const huge = await worker.fetch(
    llmRequest({ user: "x".repeat(300 * 1024) }),
    env({
      OWNER_LLM_PROVIDER: "deepseek",
      OWNER_LLM_MODEL: "owner-model",
      OWNER_LLM_KEY: "secret-key",
    }),
  );
  assert.equal(huge.status, 413);
  const hugePrompt = await worker.fetch(
    llmRequest({ user: "x".repeat(200_000) }),
    env({
      OWNER_LLM_PROVIDER: "deepseek",
      OWNER_LLM_MODEL: "owner-model",
      OWNER_LLM_KEY: "secret-key",
    }),
  );
  assert.equal(hugePrompt.status, 413);

  const missing = await worker.fetch(llmRequest({ user: "u" }), owner);
  assert.equal(missing.status, 503);
  assert.match((await missing.json() as { error: string }).error, /rate limiter/);
});

test("LLM proxy caps the system prompt and output token request", async () => {
  let forwarded: Record<string, unknown> = {};
  stubFetch((_url, init) => {
    forwarded = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const owner = env({
    OWNER_LLM_PROVIDER: "deepseek",
    OWNER_LLM_MODEL: "owner-model",
    OWNER_LLM_KEY: "secret-key",
  });
  try {
    const system = await worker.fetch(
      llmRequest({ system: "x".repeat(64_001), user: "u" }),
      owner,
    );
    assert.equal(system.status, 413);
    const ok = await worker.fetch(
      llmRequest({ system: "s", user: "u", maxTokens: 999_999 }),
      owner,
    );
    assert.equal(ok.status, 200);
    assert.equal(forwarded.max_tokens, 32_000, "the upstream request is capped");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the LLM limiter receives a token reservation and fails closed on malformed token budget", async () => {
  let limitUrl = "";
  let called = 0;
  const limiter: NonNullable<Env["RUN_LIMIT"]> = {
    idFromName: () => "id",
    get: () => ({
      fetch: async (url) => {
        limitUrl = url;
        return new Response(JSON.stringify({ allowed: true }), { status: 200 });
      },
    }),
  };
  stubFetch(() => {
    called++;
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const owner = env({
    OWNER_LLM_PROVIDER: "deepseek",
    OWNER_LLM_MODEL: "owner-model",
    OWNER_LLM_KEY: "secret-key",
    OWNER_LLM_DAILY_TOKENS: "50000",
    RUN_LIMIT: limiter,
  });
  try {
    const response = await worker.fetch(
      llmRequest({ system: "abcd", user: "efgh", maxTokens: 100 }, { "cf-connecting-ip": "203.0.113.9" }),
      owner,
    );
    assert.equal(response.status, 200);
    assert.equal(called, 1);
    const params = new URL(limitUrl).searchParams;
    assert.equal(params.get("kind"), "llm");
    assert.equal(params.get("limit"), "1000");
    assert.equal(params.get("tokenLimit"), "50000");
    assert.equal(params.get("tokens"), String(Math.ceil(8 / 3) + 100));

    called = 0;
    const malformed = await worker.fetch(
      llmRequest({ user: "u" }),
      env({
        OWNER_LLM_PROVIDER: "deepseek",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "secret-key",
        OWNER_LLM_DAILY_TOKENS: "many",
      }),
    );
    assert.equal(malformed.status, 503);
    assert.match((await malformed.json() as { error: string }).error, /rate limit/);
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the daily limiter enforces a token budget and resets at UTC midnight", async () => {
  const day = new Date().toISOString().slice(0, 10);
  let stored: {
    day: string;
    llm: number;
    llmTokens?: number;
    calls?: Record<string, number>;
    adzuna?: number;
    jooble?: number;
  } = { day, llm: 0 };
  const limiter = new RunLimit({
    storage: {
      get: async () => stored,
      put: async (_key: string, value: unknown) => {
        stored = value as typeof stored;
      },
    },
  } as never);
  const request = (tokens: number) =>
    limiter.fetch(
      new Request(`https://rate-limit/?kind=llm&limit=10&tokenLimit=1000&tokens=${tokens}`),
    );
  const first = await request(700);
  assert.equal(first.status, 200);
  assert.equal(stored.llm, 1);
  assert.equal(stored.calls?.llm, 1);
  assert.equal(stored.llmTokens, 700);
  const over = await request(400);
  assert.equal(over.status, 429);
  assert.match((await over.json() as { error: string }).error, /token budget/);
  assert.equal(stored.llm, 1, "a rejected token reservation does not consume a request");
  assert.equal(stored.llmTokens, 700);
  const exact = await request(300);
  assert.equal(exact.status, 200);
  assert.equal(stored.llmTokens, 1000);
  stored = { day: "2000-01-01", llm: 99, llmTokens: 1000 };
  const nextDay = await request(100);
  assert.equal(nextDay.status, 200);
  assert.equal(stored.llm, 1);
  assert.equal(stored.llmTokens, 100);
});

test("daily limiter keys IPv6 by /64 prefix", async () => {
  const seen: string[] = [];
  const limiter: NonNullable<Env["RUN_LIMIT"]> = {
    idFromName: (name: string) => {
      seen.push(name);
      return name;
    },
    get: () => ({
      fetch: async () => new Response(JSON.stringify({ allowed: true }), { status: 200 }),
    }),
  };
  const owner = env({
    OWNER_LLM_PROVIDER: "deepseek",
    OWNER_LLM_MODEL: "owner-model",
    OWNER_LLM_KEY: "secret-key",
    RUN_LIMIT: limiter,
  });
  stubFetch(() => new Response(JSON.stringify({ text: "ok" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  try {
    for (const ip of [
      "2a0d:6fc0:315:e800:1962:3729:b8d8:f1b4",
      "2a0d:6fc0:315:e800:aaaa:bbbb:cccc:dddd",
      "2a0d:6fc0:315:e801:aaaa:bbbb:cccc:dddd",
    ]) {
      const response = await worker.fetch(
        llmRequest({ user: "u" }, { "cf-connecting-ip": ip }),
        owner,
      );
      assert.equal(response.status, 200);
    }
    assert.equal(seen.length, 3);
    assert.equal(seen[0], seen[1], "rotated hosts in one /64 share the bucket");
    assert.notEqual(seen[0], seen[2], "a different /64 gets a different bucket");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("ATS proxy only allows JSON API endpoints and rejects HTML/redirects", async () => {
  let status = 200;
  let type = "text/html";
  stubFetch(() => new Response("<html>bad</html>", {
    status,
    headers: { "content-type": type },
  }));
  try {
    const target = "https://example-name.careers.hibob.com/api/job-ad";
    const html = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`),
      env(),
    );
    assert.equal(html.status, 502);
    assert.equal(html.headers.get("content-type"), "application/json");
    assert.equal((await html.json() as { error: string }).error, "upstream returned non-JSON");

    type = "application/json";
    status = 302;
    const redirect = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`),
      env(),
    );
    assert.equal(redirect.status, 502);

    status = 200;
    const ok = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`),
      env(),
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");

    for (const bad of [
      "https://example-name.careers.hibob.com/admin",
      "https://example.wd5.myworkdayjobs.com/other",
      "https://example-name.careers.hibob.com:444/api/job-ad",
    ]) {
      const response = await worker.fetch(
        new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(bad)}`),
        env(),
      );
      assert.equal(response.status, 400, bad);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("non-GET app/debug requests are rejected and API errors omit upstream bodies", async () => {
  const root = await worker.fetch(
    new Request("https://jobjade.com/", { method: "POST" }),
    env(),
  );
  assert.equal(root.status, 405);
  const debug = await worker.fetch(
    new Request("https://jobjade.com/debug", { method: "POST" }),
    env({ DEBUG_UI: "true", DEBUG_IPS: "203.0.113.7" }),
  );
  assert.equal(debug.status, 405);

  stubFetch(() => new Response("secret upstream detail", {
    status: 429,
    headers: { "content-type": "text/plain", "retry-after": "2" },
  }));
  try {
    const failed = await worker.fetch(
      llmRequest({ user: "u" }),
      env({
        OWNER_LLM_PROVIDER: "deepseek",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "secret-key",
      }),
    );
    assert.equal(failed.status, 429);
    assert.equal(failed.headers.get("cache-control"), "no-store");
    assert.equal(failed.headers.get("x-content-type-options"), "nosniff");
    assert.equal(failed.headers.get("retry-after"), "2");
    const body = await failed.json() as { error: string };
    assert.equal(body.error, "deepseek HTTP 429");
    assert.equal(body.error.includes("secret upstream detail"), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("daily limit rejects malformed values and honors explicit zero", async () => {
  for (const value of ["", "   ", "abc", "-1", "1.5"]) {
    const response = await worker.fetch(
      llmRequest({ user: "u" }),
      env({
        OWNER_LLM_PROVIDER: "deepseek",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "secret-key",
        OWNER_LLM_DAILY: value,
      }),
    );
    assert.equal(response.status, 503, value);
    assert.match((await response.json() as { error: string }).error, /rate limit/, value);
  }

  stubFetch(() => new Response(JSON.stringify({ text: "ok" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  try {
    const response = await worker.fetch(
      llmRequest({ user: "u" }),
      env({
        OWNER_LLM_PROVIDER: "deepseek",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "secret-key",
        OWNER_LLM_DAILY: "0",
        RUN_LIMIT: undefined,
      }),
    );
    assert.equal(response.status, 200, "explicit 0 is an opt-out");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("ATS allowlist rejects encoded traversal and unrecognized paths", async () => {
  for (const bad of [
    "https://api.smartrecruiters.com/v1/companies/..%2fadmin/postings",
    "https://api.smartrecruiters.com/v1/companies/example/postings/%2e%2e",
    "https://example.wd5.myworkdayjobs.com/wday/cxs/..%2fexample/site/jobs",
    "https://example.wd5.myworkdayjobs.com/wday/cxs/example/ExampleCareers/%2e%2e/job/x",
    "https://apply.workable.com/api/v1/widget/accounts/..%2fadmin",
  ]) {
    const response = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(bad)}`),
      env(),
    );
    assert.equal(response.status, 400, bad);
  }
});

test("the search proxy route is removed", async () => {
  const response = await worker.fetch(
    new Request("https://jobjade.com/api/search", {
      method: "POST",
      body: JSON.stringify({ query: "lever tel aviv" }),
    }),
    env({
      ASSETS: { fetch: async () => new Response("not found", { status: 404 }) },
      OWNER_SEARCH_PROVIDER: "google",
      OWNER_SEARCH_KEY: "search-key",
      OWNER_SEARCH_CX: "search-cx",
    } as Env),
  );
  assert.equal(response.status, 404);
});

test("owner mode without keys fails clearly", async () => {
  const response = await worker.fetch(
    llmRequest({ user: "u" }),
    env(),
  );
  assert.equal(response.status, 503);
  assert.match((await response.json() as { error: string }).error, /OWNER_LLM_PROVIDER/);
});

test("www and any other host redirect to the apex domain", async () => {
  for (const host of ["www.jobjade.com", "legacy.example"]) {
    for (const path of ["/", "/jobs?q=dev", "/api/companies"]) {
      const response = await worker.fetch(new Request(`https://${host}${path}`), env());
      assert.equal(response.status, 301);
      assert.equal(response.headers.get("location"), `https://jobjade.com${path}`);
    }
  }
});

test("workers.dev redirects to the canonical host", async () => {
  const response = await worker.fetch(
    new Request("https://jobjade.michael-avoyan.workers.dev/"),
    env({ ASSETS: { fetch: async () => new Response("the page", { status: 200 }) } }),
  );
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), "https://jobjade.com/");
});

test("other routes go to the static assets", async () => {
  const response = await worker.fetch(
    new Request("https://jobjade.com/"),
    env({
      ASSETS: { fetch: async () => new Response("the page", { status: 200 }) },
    }),
  );
  assert.equal(await response.text(), "the page");
});

test("the proxy refuses a GET", async () => {
  const response = await worker.fetch(
    new Request("https://jobjade.com/api/llm"),
    env(),
  );
  assert.equal(response.status, 405);
});

test("the company index is served from the bucket and cannot be written", async () => {
  const stored = JSON.stringify({ payload: "{}", signature: "sig" });
  const bucket = { get: async (key: string) => (key === "companies/current.json" ? { text: async () => stored } : null) };

  const served = await worker.fetch(
    new Request("https://jobjade.com/api/companies"),
    env({ COMPANIES: bucket }),
  );
  assert.equal(served.status, 200);
  assert.deepEqual(await served.json(), { payload: "{}", signature: "sig" });

  const empty = await worker.fetch(
    new Request("https://jobjade.com/api/companies"),
    env({}),
  );
  assert.deepEqual(await empty.json(), { payload: null, signature: null });

  const write = await worker.fetch(
    new Request("https://jobjade.com/api/companies", { method: "POST", body: "{}" }),
    env({ COMPANIES: bucket }),
  );
  assert.equal(write.status, 405);

  const missing = await worker.fetch(
    new Request("https://jobjade.com/api/companies"),
    env({ COMPANIES: { get: async () => null } }),
  );
  assert.deepEqual(await missing.json(), { payload: null, signature: null });

  const broken = await worker.fetch(
    new Request("https://jobjade.com/api/companies"),
    env({ COMPANIES: { get: async () => { throw new Error("down"); } } }),
  );
  assert.equal(broken.status, 503);
});

test("the ATS proxy relays bounded discovery HTML without parsing provider details", async () => {
  let type = "text/html";
  let body = '<html><head><title> Example Co Careers </title></head><body>ignored</body></html>';
  stubFetch(() => new Response(body, { status: 200, headers: { "content-type": type } }));
  try {
    const target = "https://example-name.careers.hibob.com/";
    const ok = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`),
      env({}),
    );
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("content-type") ?? "", /text\/html/);
    assert.equal(await ok.text(), body);

    type = "application/json";
    const wrongType = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`),
      env({}),
    );
    assert.equal(wrongType.status, 502);
    assert.match(((await wrongType.json()) as { error: string }).error, /non-HTML/);

    type = "text/html";
    body = `<html>${"x".repeat(300 * 1024)}</html>`;
    const huge = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`),
      env({}),
    );
    assert.equal(huge.status, 502);
    assert.match(((await huge.json()) as { error: string }).error, /too large/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the ATS proxy relays Comeet careers HTML but rejects lookalikes and the API path", async () => {
  const html = '<html><script>window.careers={positionsUrl:"https://api.comeet.co/positions?token=abc12345"}</script></html>';
  stubFetch(() => new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }));
  try {
    const target = "https://www.comeet.com/careers/72.006";
    const ok = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`),
      env({}),
    );
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), html);

    for (const blocked of [
      "https://www.comeet.com/careers-api/2.0/company/72.006/positions?token=x",
      "https://evilcomeet.com/careers/72.006",
      "https://comeet.com.attacker.example/careers/72.006",
    ]) {
      const response = await worker.fetch(
        new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(blocked)}`),
        env({}),
      );
      assert.equal(response.status, 400, blocked);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the ATS proxy forwards only allowlisted hosts", async () => {
  let seen = "";
  let header = "";
  stubFetch((url, init) => {
    seen = url;
    header = new Headers(init?.headers).get("companyidentifier") ?? "";
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  try {
    const target = "https://example-name.careers.hibob.com/api/job-ad";
    const response = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`),
      env({}),
    );
    assert.equal(response.status, 200);
    assert.equal(seen, target);
    assert.equal(header, "example-name", "the tenant header comes from the host");

    const rejected = await worker.fetch(
      new Request(
        `https://jobjade.com/api/ats?url=${encodeURIComponent("https://example.com/x")}`,
      ),
      env({}),
    );
    assert.equal(rejected.status, 400);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the ATS proxy forwards a Workday POST and its body", async () => {
  let seen = "";
  let method = "";
  let body = "";
  stubFetch((url, init) => {
    seen = url;
    method = init?.method ?? "GET";
    body = String(init?.body ?? "");
    return new Response(JSON.stringify({ total: 0, jobPostings: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  try {
    const target =
      "https://example.wd5.myworkdayjobs.com/wday/cxs/example/ExampleCareers/jobs";
    const response = await worker.fetch(
      new Request(`https://jobjade.com/api/ats?url=${encodeURIComponent(target)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 20, offset: 0 }),
      }),
      env({}),
    );
    assert.equal(response.status, 200);
    assert.equal(seen, target);
    assert.equal(method, "POST");
    assert.equal(body, JSON.stringify({ limit: 20, offset: 0 }));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the Adzuna proxy injects server keys and validates fixed parameters", async () => {
  let seen = "";
  stubFetch((url) => {
    seen = url;
    return new Response(JSON.stringify({ results: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  try {
    const response = await worker.fetch(
      new Request("https://jobjade.com/api/adzuna?country=us&page=2"),
      env({ ADZUNA_APP_ID: "app-id", ADZUNA_APP_KEY: "app-secret" }),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const upstream = new URL(seen);
    assert.equal(upstream.origin + upstream.pathname, "https://api.adzuna.com/v1/api/jobs/us/search/2");
    assert.equal(upstream.searchParams.get("app_id"), "app-id");
    assert.equal(upstream.searchParams.get("app_key"), "app-secret");
    assert.equal(upstream.searchParams.get("results_per_page"), "50");
    assert.equal(upstream.searchParams.get("content-type"), "application/json");
    const body = await response.text();
    assert.equal(body.includes("app-secret"), false, "the response never echoes the key");
    assert.deepEqual(JSON.parse(body), { results: [] });

    for (const query of ["country=USA&page=1", "country=us&page=0", "country=us&page=11", "country=us&page=abc"]) {
      const bad = await worker.fetch(
        new Request(`https://jobjade.com/api/adzuna?${query}`),
        env({ ADZUNA_APP_ID: "app-id", ADZUNA_APP_KEY: "app-secret" }),
      );
      assert.equal(bad.status, 400, query);
    }
    const post = await worker.fetch(
      new Request("https://jobjade.com/api/adzuna?country=us&page=1", { method: "POST" }),
      env({ ADZUNA_APP_ID: "app-id", ADZUNA_APP_KEY: "app-secret" }),
    );
    assert.equal(post.status, 405);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the Adzuna proxy reports missing configuration and applies its daily limit", async () => {
  const missing = await worker.fetch(
    new Request("https://jobjade.com/api/adzuna?country=us&page=1"),
    env({}),
  );
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), {
    error: "Adzuna is not configured",
    code: "feed_not_configured",
  });

  let limitUrl = "";
  let called = false;
  stubFetch(() => {
    called = true;
    return new Response("{}", { status: 200 });
  });
  try {
    const limited = await worker.fetch(
      new Request("https://jobjade.com/api/adzuna?country=us&page=1", {
        headers: { "cf-connecting-ip": "203.0.113.5" },
      }),
      env({
        ADZUNA_APP_ID: "app-id",
        ADZUNA_APP_KEY: "app-secret",
        OWNER_ADZUNA_DAILY: "5",
        RUN_LIMIT: {
          idFromName: () => "id",
          get: () => ({
            fetch: async (url) => {
              limitUrl = url;
              return new Response(JSON.stringify({ error: "daily limit" }), {
                status: 429,
                headers: { "retry-after": "60" },
              });
            },
          }),
        },
      }),
    );
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.match(limitUrl, /kind=adzuna/);
    assert.match(limitUrl, /limit=5/);
    assert.equal(called, false, "a limited request never reaches Adzuna");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the Adzuna proxy only routes configured market countries", async () => {
  let called = 0;
  stubFetch(() => {
    called++;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const baseEnv = {
    ADZUNA_APP_ID: "app-id",
    ADZUNA_APP_KEY: "app-secret",
  };
  try {
    const blocked = await worker.fetch(
      new Request("https://jobjade.com/api/adzuna?country=gb&page=1"),
      env({ ...baseEnv, OWNER_ADZUNA_COUNTRIES: "us" }),
    );
    assert.equal(blocked.status, 400);
    assert.match((await blocked.json() as { error: string }).error, /not enabled/);
    assert.equal(called, 0);

    const malformed = await worker.fetch(
      new Request("https://jobjade.com/api/adzuna?country=us&page=1"),
      env({ ...baseEnv, OWNER_ADZUNA_COUNTRIES: "usa" }),
    );
    assert.equal(malformed.status, 503);
    assert.match((await malformed.json() as { error: string }).error, /routing is not configured/);

    const allowed = await worker.fetch(
      new Request("https://jobjade.com/api/adzuna?country=gb&page=1"),
      env({ ...baseEnv, OWNER_ADZUNA_COUNTRIES: "us, gb" }),
    );
    assert.equal(allowed.status, 200);
    assert.equal(called, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the daily limiter keeps an independent Adzuna count", async () => {
  const day = new Date().toISOString().slice(0, 10);
  let stored: { day: string; llm: number; calls?: Record<string, number>; adzuna?: number } = {
    day,
    llm: 1,
  };
  const limiter = new RunLimit({
    storage: {
      get: async () => stored,
      put: async (_key: string, value: unknown) => {
        stored = value as typeof stored;
      },
    },
  } as never);
  const first = await limiter.fetch(new Request("https://rate-limit/?kind=adzuna&limit=1"));
  assert.equal(first.status, 200);
  assert.equal(stored.adzuna, 1);
  assert.equal(stored.calls?.adzuna, 1);
  assert.equal(stored.llm, 1, "the existing LLM count is preserved");
  assert.equal(stored.calls?.llm, 1);
  const second = await limiter.fetch(new Request("https://rate-limit/?kind=adzuna&limit=1"));
  assert.equal(second.status, 429);
  const body = (await second.json()) as { error: string };
  assert.match(body.error, /Adzuna/);
});

test("the USAJOBS proxy injects server credentials and validates query parameters", async () => {
  let seen = "";
  let seenHeaders = new Headers();
  let seenRedirect: RequestInit["redirect"] | undefined;
  stubFetch((url, init) => {
    seen = url;
    seenHeaders = new Headers(init?.headers);
    seenRedirect = init?.redirect;
    return new Response(JSON.stringify({ SearchResult: { SearchResultItems: [] } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const credentials = {
      USAJOBS_API_KEY: "usajobs-secret",
      USAJOBS_USER_AGENT: "ops@example.test",
    };
    const response = await worker.fetch(
      new Request("https://jobjade.com/api/usajobs?keyword=software%20engineer&page=2"),
      env(credentials),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const upstream = new URL(seen);
    assert.equal(upstream.origin + upstream.pathname, "https://data.usajobs.gov/api/search");
    assert.equal(upstream.searchParams.get("Keyword"), "software engineer");
    assert.equal(upstream.searchParams.get("Page"), "2");
    assert.equal(upstream.searchParams.get("ResultsPerPage"), "100");
    assert.equal(upstream.searchParams.get("WhoMayApply"), "public");
    assert.equal(upstream.searchParams.get("Fields"), "Full");
    assert.equal(seenHeaders.get("authorization-key"), "usajobs-secret");
    assert.equal(seenHeaders.get("user-agent"), "ops@example.test");
    assert.equal(seenRedirect, "manual", "upstream redirects are never followed with the secret header");
    const text = await response.text();
    assert.equal(text.includes("usajobs-secret"), false, "the response never echoes the key");

    for (const query of ["", "keyword=&page=1", "keyword=x&page=0", "keyword=x&page=6", "keyword=x&page=abc"]) {
      const bad = await worker.fetch(
        new Request(`https://jobjade.com/api/usajobs?${query}`),
        env(credentials),
      );
      assert.equal(bad.status, 400, query);
    }
    const post = await worker.fetch(
      new Request("https://jobjade.com/api/usajobs?keyword=x&page=1", { method: "POST" }),
      env(credentials),
    );
    assert.equal(post.status, 405);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the USAJOBS proxy rejects upstream redirects and non-JSON bodies", async () => {
  let calls = 0;
  stubFetch(() => {
    calls++;
    return new Response("", {
      status: 302,
      headers: { location: "https://evil.example/steal" },
    });
  });
  try {
    const redirected = await worker.fetch(
      new Request("https://jobjade.com/api/usajobs?keyword=security&page=1"),
      env({ USAJOBS_API_KEY: "usajobs-secret", USAJOBS_USER_AGENT: "ops@example.test" }),
    );
    assert.equal(redirected.status, 502);
    assert.deepEqual(await redirected.json(), { error: "usajobs HTTP 302" });
    assert.equal(calls, 1, "the redirect target is never fetched");
  } finally {
    globalThis.fetch = realFetch;
  }

  stubFetch(
    () =>
      new Response("<html>not json</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  );
  try {
    const html = await worker.fetch(
      new Request("https://jobjade.com/api/usajobs?keyword=security&page=1"),
      env({ USAJOBS_API_KEY: "usajobs-secret", USAJOBS_USER_AGENT: "ops@example.test" }),
    );
    assert.equal(html.status, 502);
    assert.deepEqual(await html.json(), { error: "USAJOBS returned non-JSON" });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the USAJOBS proxy redacts upstream fetch exceptions from responses, logs and Sentry", async () => {
  const logs: string[] = [];
  const sentryBodies: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  stubFetch((url, init) => {
    if (url.startsWith("https://o123.ingest.sentry.io/")) {
      sentryBodies.push(String(init?.body ?? ""));
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error("fetch failed for https://data.usajobs.gov/api/search?key=usajobs-secret");
  });
  try {
    const response = await worker.fetch(
      new Request("https://jobjade.com/api/usajobs?keyword=security&page=1"),
      env({
        USAJOBS_API_KEY: "usajobs-secret",
        USAJOBS_USER_AGENT: "ops@example.test",
        SENTRY_DSN: "https://public@o123.ingest.sentry.io/456",
      }),
    );
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "USAJOBS request failed" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const logged = logs.join("\n");
    assert.equal(logged.includes("usajobs-secret"), false);
    assert.equal(logged.includes("data.usajobs.gov"), false);
    const sentry = sentryBodies.join("\n");
    assert.equal(sentry.includes("usajobs-secret"), false);
    assert.equal(sentry.includes("data.usajobs.gov"), false);
  } finally {
    console.log = originalLog;
    globalThis.fetch = realFetch;
  }
});

test("feed proxies check credentials and validate input before reserving a daily limit slot", async () => {
  let limitCalls = 0;
  const limiter: NonNullable<Env["RUN_LIMIT"]> = {
    idFromName: () => "id",
    get: () => ({
      fetch: async () => {
        limitCalls++;
        return new Response(JSON.stringify({ allowed: true }), { status: 200 });
      },
    }),
  };
  const missingUserAgent = await worker.fetch(
    new Request("https://jobjade.com/api/usajobs?keyword=security&page=1"),
    env({ USAJOBS_API_KEY: "usajobs-secret", RUN_LIMIT: limiter }),
  );
  assert.equal(missingUserAgent.status, 503);
  assert.equal(limitCalls, 0, "incomplete credentials do not consume quota");

  const invalidQuery = await worker.fetch(
    new Request("https://jobjade.com/api/usajobs?keyword=security&page=0"),
    env({
      USAJOBS_API_KEY: "usajobs-secret",
      USAJOBS_USER_AGENT: "ops@example.test",
      RUN_LIMIT: limiter,
    }),
  );
  assert.equal(invalidQuery.status, 400);
  assert.equal(limitCalls, 0, "invalid input does not consume quota");

  const invalidJooble = await worker.fetch(
    new Request("https://jobjade.com/api/jooble", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keywords: "x", location: "US", page: 99 }),
    }),
    env({ JOOBLE_KEY: "jooble-secret", RUN_LIMIT: limiter }),
  );
  assert.equal(invalidJooble.status, 400);
  assert.equal(limitCalls, 0, "invalid Jooble pages do not consume quota");
});

test("the USAJOBS proxy reports missing configuration and applies its daily limit", async () => {
  const missing = await worker.fetch(
    new Request("https://jobjade.com/api/usajobs?keyword=security&page=1"),
    env({}),
  );
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), {
    error: "USAJOBS is not configured",
    code: "feed_not_configured",
  });
  const missingUserAgent = await worker.fetch(
    new Request("https://jobjade.com/api/usajobs?keyword=security&page=1"),
    env({ USAJOBS_API_KEY: "key" }),
  );
  assert.equal(missingUserAgent.status, 503);

  let limitUrl = "";
  let called = false;
  stubFetch(() => {
    called = true;
    return new Response("{}", { status: 200 });
  });
  try {
    const limited = await worker.fetch(
      new Request("https://jobjade.com/api/usajobs?keyword=security&page=1", {
        headers: { "cf-connecting-ip": "203.0.113.7" },
      }),
      env({
        USAJOBS_API_KEY: "usajobs-secret",
        USAJOBS_USER_AGENT: "ops@example.test",
        OWNER_USAJOBS_DAILY: "5",
        RUN_LIMIT: {
          idFromName: () => "id",
          get: () => ({
            fetch: async (url) => {
              limitUrl = url;
              return new Response(JSON.stringify({ error: "daily limit" }), {
                status: 429,
                headers: { "retry-after": "60" },
              });
            },
          }),
        },
      }),
    );
    assert.equal(limited.status, 429);
    assert.match(limitUrl, /kind=usajobs/);
    assert.match(limitUrl, /limit=5/);
    assert.equal(called, false, "a limited request never reaches USAJOBS");
  } finally {
    globalThis.fetch = realFetch;
  }

  stubFetch(() => new Response("unavailable", { status: 503 }));
  try {
    const upstream = await worker.fetch(
      new Request("https://jobjade.com/api/usajobs?keyword=security&page=1"),
      env({ USAJOBS_API_KEY: "usajobs-secret", USAJOBS_USER_AGENT: "ops@example.test" }),
    );
    assert.equal(upstream.status, 503);
    assert.deepEqual(await upstream.json(), { error: "usajobs HTTP 503" });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the daily limiter keeps an independent USAJOBS count", async () => {
  const day = new Date().toISOString().slice(0, 10);
  let stored: {
    day: string;
    llm: number;
    calls?: Record<string, number>;
    adzuna?: number;
    usajobs?: number;
  } = { day, llm: 1 };
  const limiter = new RunLimit({
    storage: {
      get: async () => stored,
      put: async (_key: string, value: unknown) => {
        stored = value as typeof stored;
      },
    },
  } as never);
  const first = await limiter.fetch(new Request("https://rate-limit/?kind=usajobs&limit=1"));
  assert.equal(first.status, 200);
  assert.equal(stored.usajobs, 1);
  assert.equal(stored.calls?.usajobs, 1);
  assert.equal(stored.calls?.llm, 1, "the existing LLM count is preserved");
  const second = await limiter.fetch(new Request("https://rate-limit/?kind=usajobs&limit=1"));
  assert.equal(second.status, 429);
  const body = (await second.json()) as { error: string };
  assert.match(body.error, /USAJOBS/);
});

test("the Jooble proxy injects the secret key and validates its body", async () => {
  let seen = "";
  let body: Record<string, unknown> = {};
  stubFetch((url, init) => {
    seen = url;
    body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(JSON.stringify({ jobs: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const request = (payload: unknown, method = "POST") =>
      new Request("https://jobjade.com/api/jooble", {
        method,
        headers: { "content-type": "application/json" },
        body: method === "POST" ? JSON.stringify(payload) : undefined,
      });
    const response = await worker.fetch(
      request({ keywords: "software engineer", location: "United States", page: 2 }),
      env({ JOOBLE_KEY: "jooble-secret" }),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(seen, "https://jooble.org/api/jooble-secret");
    assert.deepEqual(body, { keywords: "software engineer", location: "United States", page: 2 });
    const text = await response.text();
    assert.equal(text.includes("jooble-secret"), false, "the response never echoes the key");

    const cases: Request[] = [
      request({ keywords: "x", location: "United States", page: 2 }, "GET"),
      request({ keywords: "", location: "United States", page: 1 }),
      request({ keywords: "x", location: "", page: 1 }),
      request({ keywords: "x", location: "United States", page: 0 }),
      request({ keywords: "x", location: "United States", page: 11 }),
      request({ keywords: "x", location: "United States", page: 1, extra: "nope" }),
      new Request("https://jobjade.com/api/jooble", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad",
      }),
    ];
    for (const bad of cases) {
      const result = await worker.fetch(bad, env({ JOOBLE_KEY: "jooble-secret" }));
      assert.ok(result.status === 400 || result.status === 405, `${bad.method} ${bad.url} -> ${result.status}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the Jooble proxy reports missing configuration and applies its daily limit", async () => {
  const missing = await worker.fetch(
    new Request("https://jobjade.com/api/jooble", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keywords: "x", location: "United States", page: 1 }),
    }),
    env({}),
  );
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), {
    error: "Jooble is not configured",
    code: "feed_not_configured",
  });

  let limitUrl = "";
  let called = false;
  stubFetch(() => {
    called = true;
    return new Response("{}", { status: 200 });
  });
  try {
    const limited = await worker.fetch(
      new Request("https://jobjade.com/api/jooble", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.6",
        },
        body: JSON.stringify({ keywords: "x", location: "United States", page: 1 }),
      }),
      env({
        JOOBLE_KEY: "jooble-secret",
        OWNER_JOOBLE_DAILY: "4",
        RUN_LIMIT: {
          idFromName: () => "id",
          get: () => ({
            fetch: async (url) => {
              limitUrl = url;
              return new Response(JSON.stringify({ error: "daily limit" }), {
                status: 429,
                headers: { "retry-after": "60" },
              });
            },
          }),
        },
      }),
    );
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.match(limitUrl, /kind=jooble/);
    assert.match(limitUrl, /limit=4/);
    assert.equal(called, false, "a limited request never reaches Jooble");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the daily limiter keeps an independent Jooble count", async () => {
  const day = new Date().toISOString().slice(0, 10);
  let stored: {
    day: string;
    llm: number;
    calls?: Record<string, number>;
    adzuna?: number;
    jooble?: number;
  } = {
    day,
    llm: 1,
    adzuna: 3,
  };
  const limiter = new RunLimit({
    storage: {
      get: async () => stored,
      put: async (_key: string, value: unknown) => {
        stored = value as typeof stored;
      },
    },
  } as never);
  const first = await limiter.fetch(new Request("https://rate-limit/?kind=jooble&limit=1"));
  assert.equal(first.status, 200);
  assert.equal(stored.jooble, 1);
  assert.equal(stored.calls?.jooble, 1);
  assert.equal(stored.adzuna, 3, "the existing Adzuna count is preserved");
  assert.equal(stored.calls?.adzuna, 3);
  const second = await limiter.fetch(new Request("https://rate-limit/?kind=jooble&limit=1"));
  assert.equal(second.status, 429);
  const body = (await second.json()) as { error: string };
  assert.match(body.error, /Jooble/);
});

test("the daily limiter reads legacy counters into the generic counts map", async () => {
  const day = new Date().toISOString().slice(0, 10);
  let stored: Record<string, unknown> = { day, llm: 0, adzuna: 2 };
  const limiter = new RunLimit({
    storage: {
      get: async () => stored,
      put: async (_key: string, value: unknown) => {
        stored = value as Record<string, unknown>;
      },
    },
  } as never);
  const allowed = await limiter.fetch(new Request("https://rate-limit/?kind=adzuna&limit=3"));
  assert.equal(allowed.status, 200);
  assert.deepEqual(stored.calls, { llm: 0, adzuna: 3 });
  assert.equal(stored.adzuna, 3, "the legacy mirror stays readable for older Worker versions");

  stored = { day, calls: { jooble: 1 }, jooble: 1, llm: 0 };
  const limited = await limiter.fetch(new Request("https://rate-limit/?kind=jooble&limit=1"));
  assert.equal(limited.status, 429);
  const body = (await limited.json()) as { error: string };
  assert.match(body.error, /Jooble/);
});

test("the geo route returns the coarse Cloudflare country only", async () => {
  const call = (headers: Record<string, string>, method = "GET") =>
    worker.fetch(new Request("https://jobjade.com/api/geo", { method, headers }), env({}));
  const us = await call({ "cf-ipcountry": "us" });
  assert.equal(us.status, 200);
  assert.deepEqual(await us.json(), { country: "US" });
  assert.equal(us.headers.get("cache-control"), "no-store");
  assert.equal(us.headers.get("x-robots-tag"), "noindex");
  assert.deepEqual(await (await call({})).json(), { country: null });
  assert.deepEqual(await (await call({ "cf-ipcountry": "XX" })).json(), { country: null });
  assert.deepEqual(await (await call({ "cf-ipcountry": "T1" })).json(), { country: null });
  assert.deepEqual(await (await call({ "cf-ipcountry": "israel" })).json(), { country: null });
  assert.equal((await call({}, "POST")).status, 405);
});

test("diagnostics are for the owner's address only", async () => {
  const fetchDebug = (headers: Record<string, string>, envExtra: Partial<Env>) =>
    worker.fetch(
      new Request("https://jobjade.com/debug", { headers }),
      env(envExtra),
    );

  const allowed = { DEBUG_UI: "true", DEBUG_IPS: "203.0.113.7, 198.51.100.2" };
  const own = await (await fetchDebug({ "CF-Connecting-IP": "203.0.113.7" }, allowed)).json();
  assert.deepEqual(own, { debug: true });

  const other = await (await fetchDebug({ "CF-Connecting-IP": "192.0.2.1" }, allowed)).json();
  assert.deepEqual(other, { debug: false }, "another address sees production");

  const noList = await (await fetchDebug({ "CF-Connecting-IP": "203.0.113.7" }, { DEBUG_UI: "true" })).json();
  assert.deepEqual(noList, { debug: false }, "an empty list admits nobody");

  const off = await (await fetchDebug({ "CF-Connecting-IP": "203.0.113.7" }, { DEBUG_UI: "false", DEBUG_IPS: "203.0.113.7" })).json();
  assert.deepEqual(off, { debug: false });

  const spoofed = await (await fetchDebug({ "X-Forwarded-For": "203.0.113.7" }, allowed)).json();
  assert.deepEqual(spoofed, { debug: false }, "only Cloudflare's header counts");
});

test("health is public-safe and structured logs drop secrets and user text", async () => {
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const health = await worker.fetch(
      new Request("https://jobjade.com/api/health"),
      env({ APP_VERSION: "0.9.22" }),
    );
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("cache-control"), "no-store");
    assert.equal(health.headers.get("x-robots-tag"), "noindex");
    assert.deepEqual(await health.json(), { ok: true, release: "0.9.22" });
    const post = await worker.fetch(
      new Request("https://jobjade.com/api/health", { method: "POST" }),
      env(),
    );
    assert.equal(post.status, 405);

    logEvent("test_event", { route: "/safe", status: 200, secret: "must-not-log" });
    const parsed = JSON.parse(logs.at(-1) ?? "{}") as Record<string, unknown>;
    assert.equal(parsed.route, "/safe");
    assert.equal(parsed.secret, undefined);

    stubFetch(() => {
      throw new Error("upstream down");
    });
    const failed = await worker.fetch(
      llmRequest(
        { system: "private system prompt", user: "my private cv" },
        { "x-jobjade-market": "il" },
      ),
      env({
        OWNER_LLM_PROVIDER: "opencode",
        OWNER_LLM_MODEL: "owner-model",
        OWNER_LLM_KEY: "super-secret-key",
        SENTRY_DSN: "https://public-key@o123.ingest.de.sentry.io/456",
      }),
    );
    assert.equal(failed.status, 502);
    const text = logs.join("\n");
    assert.match(text, /"event":"worker_error"/);
    assert.match(text, /"route":"\/api\/llm"/);
    assert.ok(!text.includes("super-secret-key"));
    assert.ok(!text.includes("my private cv"));
    assert.ok(!text.includes("private system prompt"));
    assert.ok(!text.includes("public-key@"));
  } finally {
    console.log = originalLog;
    globalThis.fetch = realFetch;
  }
});

test("an IPv6 prefix admits the household and nothing else", () => {
  const prefix = "2a0d:6fc0:315:e800::/64";
  assert.equal(ipAllowed("2a0d:6fc0:315:e800:1962:3729:b8d8:f1b4", prefix), true);
  assert.equal(ipAllowed("2a0d:6fc0:315:e800:aaaa:bbbb:cccc:dddd", prefix), true, "rotated host");
  assert.equal(ipAllowed("2a0d:6fc0:315:e801:1962:3729:b8d8:f1b4", prefix), false);
  assert.equal(ipAllowed("203.0.113.7", prefix), false, "another family");
});

test("an entry without a prefix is one exact address", () => {
  assert.equal(ipAllowed("203.0.113.7", "203.0.113.7"), true);
  assert.equal(ipAllowed("203.0.113.8", "203.0.113.7"), false);
  assert.equal(ipAllowed("203.0.113.7", "203.0.113.0/24"), true);
  assert.equal(ipAllowed("203.0.114.7", "203.0.113.0/24"), false);
});

test("a malformed entry admits nobody", () => {
  for (const entry of [
    "nonsense",
    "999.1.1.1",
    "2a0d::/129",
    "2a0d::1/abc",
    "203.0.113.7/",
    "203.0.113.0/24/x",
    "2a0d::/64/x",
  ]) {
    assert.equal(ipAllowed("2a0d:6fc0:315:e800:1962:3729:b8d8:f1b4", entry), false, entry);
  }
});

test("the debug route honours a prefix", async () => {
  const response = await worker.fetch(
    new Request("https://jobjade.com/debug", {
      headers: { "CF-Connecting-IP": "2a0d:6fc0:315:e800:aaaa:bbbb:cccc:dddd" },
    }),
    env({ DEBUG_UI: "true", DEBUG_IPS: "2a0d:6fc0:315:e800::/64" }),
  );
  assert.deepEqual(await response.json(), { debug: true });
});
