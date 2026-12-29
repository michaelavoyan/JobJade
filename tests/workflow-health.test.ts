import { test } from "node:test";
import assert from "node:assert/strict";
import { checkWorkflowHealth } from "../scripts/workflow-health.ts";

type FakeRun = {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
};

function fakeFetch(
  workflows: { id: number; name: string; path: string }[],
  runs: Record<number, FakeRun[]>,
): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes("/actions/workflows?")
      ? { workflows }
      : (() => {
          const match = url.match(/workflows\/(\d+)\/runs/);
          return { workflow_runs: runs[Number(match?.[1])] ?? [] };
        })();
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

test("workflow health reports green when every watched workflow's latest run succeeded", async () => {
  const fetchFn = fakeFetch(
    [
      { id: 1, name: "company-index", path: ".github/workflows/index.yml" },
      { id: 2, name: "us-backfill", path: ".github/workflows/us-backfill.yml" },
    ],
    {
      1: [{ id: 10, status: "completed", conclusion: "success", html_url: "https://example/10", created_at: "2026-12-29T00:00:00Z" }],
      2: [{ id: 20, status: "completed", conclusion: "success", html_url: "https://example/20", created_at: "2026-12-29T00:00:00Z" }],
    },
  );
  const result = await checkWorkflowHealth({
    repository: "owner/repo",
    workflows: ["company-index", "us-backfill"],
    fetchFn,
  });
  assert.equal(result.checked, 2);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.missing, []);
});

test("workflow health reports failed, timed out and startup-failed latest runs", async () => {
  const fetchFn = fakeFetch(
    [
      { id: 1, name: "company-index", path: "index.yml" },
      { id: 2, name: "us-backfill", path: "us-backfill.yml" },
      { id: 3, name: "monitor", path: "monitor.yml" },
      { id: 4, name: "seed-health", path: "seed-health.yml" },
    ],
    {
      1: [{ id: 11, status: "completed", conclusion: "failure", html_url: "https://example/11", created_at: "2026-12-27T11:23:00Z" }],
      2: [{ id: 22, status: "completed", conclusion: "timed_out", html_url: "https://example/22", created_at: "2026-12-27T09:29:00Z" }],
      3: [{ id: 33, status: "completed", conclusion: "startup_failure", html_url: "https://example/33", created_at: "2026-12-28T00:00:00Z" }],
      4: [{ id: 44, status: "completed", conclusion: "success", html_url: "https://example/44", created_at: "2026-12-29T00:00:00Z" }],
    },
  );
  const result = await checkWorkflowHealth({
    repository: "owner/repo",
    workflows: ["company-index", "us-backfill", "monitor", "seed-health"],
    fetchFn,
  });
  assert.equal(result.checked, 4);
  assert.deepEqual(
    result.failures.map((failure) => [failure.workflow, failure.runId, failure.conclusion, failure.url]),
    [
      ["company-index", 11, "failure", "https://example/11"],
      ["us-backfill", 22, "timed_out", "https://example/22"],
      ["monitor", 33, "startup_failure", "https://example/33"],
    ],
  );
});

test("workflow health ignores in-progress, queued, cancelled and missing workflows", async () => {
  const fetchFn = fakeFetch(
    [
      { id: 1, name: "company-index", path: "index.yml" },
      { id: 2, name: "us-backfill", path: "us-backfill.yml" },
    ],
    {
      1: [{ id: 12, status: "in_progress", conclusion: null, html_url: "https://example/12", created_at: "2026-12-29T01:00:00Z" }],
      2: [{ id: 23, status: "completed", conclusion: "cancelled", html_url: "https://example/23", created_at: "2026-12-29T01:00:00Z" }],
    },
  );
  const result = await checkWorkflowHealth({
    repository: "owner/repo",
    workflows: ["company-index", "us-backfill", "removed-workflow"],
    fetchFn,
  });
  assert.equal(result.checked, 2);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.missing, ["removed-workflow"]);
});

test("workflow health fails closed on an API error", async () => {
  const fetchFn = (async () =>
    new Response("rate limited", { status: 403 })) as typeof fetch;
  await assert.rejects(
    () =>
      checkWorkflowHealth({
        repository: "owner/repo",
        workflows: ["company-index"],
        fetchFn,
      }),
    /GitHub API 403/,
  );
});
