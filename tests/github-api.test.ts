import { test } from "node:test";
import assert from "node:assert/strict";
import { createGitHubApi } from "../scripts/github-api.ts";

test("the shared GitHub client validates repository names and resolves env", () => {
  assert.throws(() => createGitHubApi({ repository: "" }), /GITHUB_REPOSITORY is required/);
  assert.throws(() => createGitHubApi({ repository: "not-a-repo" }), /GITHUB_REPOSITORY is required/);
  const previousRepository = process.env.GITHUB_REPOSITORY;
  const previousToken = process.env.GITHUB_TOKEN;
  const previousGhToken = process.env.GH_TOKEN;
  const previousApiUrl = process.env.GITHUB_API_URL;
  try {
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_API_URL;
    process.env.GITHUB_REPOSITORY = "example/repo";
    process.env.GH_TOKEN = "fallback-token";
    const api = createGitHubApi();
    assert.equal(api.repository, "example/repo");
    assert.equal(api.url("/actions"), "https://api.github.com/actions");
    assert.equal(api.url("actions"), "https://api.github.com/actions");
  } finally {
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
    if (previousGhToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = previousGhToken;
    if (previousApiUrl === undefined) delete process.env.GITHUB_API_URL;
    else process.env.GITHUB_API_URL = previousApiUrl;
  }
});

test("GITHUB_TOKEN takes precedence over the GH_TOKEN fallback", async () => {
  const previousRepository = process.env.GITHUB_REPOSITORY;
  const previousToken = process.env.GITHUB_TOKEN;
  const previousGhToken = process.env.GH_TOKEN;
  let seenAuth: string | undefined;
  try {
    process.env.GITHUB_REPOSITORY = "example/repo";
    process.env.GITHUB_TOKEN = "primary-token";
    process.env.GH_TOKEN = "fallback-token";
    const api = createGitHubApi({
      fetchFn: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        seenAuth = (init?.headers as Record<string, string>).authorization;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });
    await api.getJson("/ok");
    assert.equal(seenAuth, "Bearer primary-token");
  } finally {
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
    if (previousGhToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = previousGhToken;
  }
});

test("the shared GitHub client sends headers, strips origins from errors and rejects absolute URLs", async () => {
  let seenHeaders: Record<string, string> | undefined;
  let seenUrl = "";
  const api = createGitHubApi({
    repository: "example/repo",
    token: "secret-token",
    apiUrl: "https://api.example.test/",
    userAgent: "test-agent/1.0",
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenHeaders = init?.headers as Record<string, string>;
      if (String(input).endsWith("/fail")) {
        return new Response("nope", { status: 403 });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  });
  assert.deepEqual(await api.getJson("/ok"), { ok: true });
  assert.equal(seenUrl, "https://api.example.test/ok");
  assert.equal(seenHeaders?.authorization, "Bearer secret-token");
  assert.equal(seenHeaders?.accept, "application/vnd.github+json");
  assert.equal(seenHeaders?.["x-github-api-version"], "2022-11-28");
  assert.equal(seenHeaders?.["user-agent"], "test-agent/1.0");
  await assert.rejects(() => api.getJson("/fail"), /GitHub API 403 for \/fail/);
  assert.throws(
    () => api.url("https://evil.example/collect"),
    /GitHub API paths must be relative/,
  );
});
