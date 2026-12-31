import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_WORKFLOWS,
  checkWorkflowHealth,
  summarizeWorkflowHealth,
  watchedWorkflowsExcluding,
  watchedWorkflowsFromArgs,
} from "../scripts/workflow-health.ts";

type FakeRun = {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
};

const seenUrls: string[] = [];

function fakeFetch(
  workflows: { id: number; name: string; path: string }[],
  runs: Record<number, FakeRun[]>,
): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    seenUrls.push(url);
    const body = url.includes("/actions/workflows?")
      ? { workflows }
      : (() => {
          const match = url.match(/workflows\/(\d+)\/runs/);
          const all = runs[Number(match?.[1])] ?? [];
          return {
            workflow_runs: url.includes("status=completed")
              ? all.filter((run) => run.status === "completed")
              : all,
          };
        })();
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

test("workflow health CLI can exclude the monitor's own previous run", () => {
  const withoutMonitor = DEFAULT_WORKFLOWS.filter((name) => name !== "monitor");
  assert.deepEqual(watchedWorkflowsFromArgs([]), DEFAULT_WORKFLOWS);
  assert.deepEqual(watchedWorkflowsFromArgs(["--exclude", "monitor"]), withoutMonitor);
  assert.deepEqual(watchedWorkflowsFromArgs(["--exclude=monitor"]), withoutMonitor);
  assert.deepEqual(
    watchedWorkflowsExcluding(["monitor", "deploy"]),
    DEFAULT_WORKFLOWS.filter((name) => name !== "monitor" && name !== "deploy"),
  );
  assert.ok(DEFAULT_WORKFLOWS.includes("monitor"), "other callers still watch monitor");
  for (const [args, expected] of [
    [["--exclude"], /--exclude requires a workflow name/],
    [["--exclude", "--all"], /--exclude requires a workflow name/],
    [["--exclude", "monitr"], /unknown workflow: monitr; available:/],
    [["--exclude="], /--exclude requires a workflow name/],
    [["--unknown"], /unknown argument: --unknown/],
  ] as const) {
    assert.throws(() => watchedWorkflowsFromArgs(args), expected, args.join(" "));
  }
  assert.throws(
    () => watchedWorkflowsFromArgs(DEFAULT_WORKFLOWS.flatMap((name) => ["--exclude", name])),
    /no workflows left/,
  );
  assert.throws(
    () => watchedWorkflowsExcluding(["monitr"]),
    /unknown workflow: monitr; available:/,
  );
});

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

test("workflow health reports the latest completed failure even while a newer run is in progress", async () => {
  seenUrls.length = 0;
  const fetchFn = fakeFetch(
    [
      { id: 1, name: "monitor", path: "monitor.yml" },
    ],
    {
      1: [
        { id: 50, status: "in_progress", conclusion: null, html_url: "https://example/50", created_at: "2026-12-29T02:00:00Z" },
        { id: 49, status: "completed", conclusion: "failure", html_url: "https://example/49", created_at: "2026-12-29T01:30:00Z" },
      ],
    },
  );
  const result = await checkWorkflowHealth({
    repository: "owner/repo",
    workflows: ["monitor"],
    fetchFn,
  });
  assert.ok(seenUrls.some((url) => url.includes("status=completed")), "queries completed runs");
  assert.equal(result.checked, 1);
  assert.deepEqual(
    result.failures.map((failure) => [failure.workflow, failure.runId]),
    [["monitor", 49]],
  );
});

test("workflow health skips cancelled runs and reports missing workflows", async () => {
  const fetchFn = fakeFetch(
    [
      { id: 1, name: "company-index", path: "index.yml" },
      { id: 2, name: "us-backfill", path: "us-backfill.yml" },
    ],
    {
      1: [
        { id: 12, status: "completed", conclusion: "cancelled", html_url: "https://example/12", created_at: "2026-12-29T01:00:00Z" },
        { id: 11, status: "completed", conclusion: "success", html_url: "https://example/11", created_at: "2026-12-28T01:00:00Z" },
      ],
      2: [
        { id: 23, status: "completed", conclusion: "cancelled", html_url: "https://example/23", created_at: "2026-12-29T01:00:00Z" },
        { id: 22, status: "completed", conclusion: "success", html_url: "https://example/22", created_at: "2026-12-28T01:00:00Z" },
      ],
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

test("a latest cancelled run cannot hide an older completed failure", async () => {
  seenUrls.length = 0;
  const fetchFn = fakeFetch(
    [{ id: 1, name: "company-index", path: "index.yml" }],
    {
      1: [
        { id: 12, status: "completed", conclusion: "cancelled", html_url: "https://example/12", created_at: "2026-12-29T15:00:00Z" },
        { id: 11, status: "completed", conclusion: "failure", html_url: "https://example/11", created_at: "2026-12-27T11:14:56Z" },
      ],
    },
  );
  const result = await checkWorkflowHealth({
    repository: "owner/repo",
    workflows: ["company-index"],
    fetchFn,
  });
  const runsUrl = seenUrls.find((url) => /\/actions\/workflows\/\d+\/runs\?/.test(url));
  assert.ok(runsUrl, "queries workflow runs");
  const params = new URL(runsUrl, "https://api.github.com").searchParams;
  assert.equal(params.get("status"), "completed");
  assert.equal(params.get("per_page"), "10", "reads the documented ten-run window");
  assert.equal(result.checked, 1);
  assert.deepEqual(
    result.failures.map((failure) => [failure.workflow, failure.runId, failure.conclusion]),
    [["company-index", 11, "failure"]],
  );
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

test("workflow health CLI summary fails closed when no workflows were checked", () => {
  const summary = summarizeWorkflowHealth({ checked: 0, missing: [], failures: [] });
  assert.equal(summary.failed, true);
  assert.match(summary.errors.join("\n"), /checked no workflows/);
});

test("workflow health CLI summary fails only on failed runs and skips missing workflows", () => {
  const missingSummary = summarizeWorkflowHealth({
    checked: 1,
    missing: ["removed-workflow"],
    failures: [],
  });
  assert.equal(missingSummary.failed, false);
  assert.deepEqual(missingSummary.errors, []);
  assert.ok(missingSummary.lines.some((line) => line.includes("skip removed-workflow")));
  assert.ok(missingSummary.lines.some((line) => line.includes("skipped 1 missing")));

  const failedSummary = summarizeWorkflowHealth({
    checked: 2,
    missing: [],
    failures: [
      {
        workflow: "us-backfill",
        runId: 22,
        conclusion: "failure",
        createdAt: "2026-12-27T09:03:01Z",
        url: "https://example/22",
      },
    ],
  });
  assert.equal(failedSummary.failed, true);
  assert.match(failedSummary.errors.join("\n"), /workflow health failed \(1\/2 latest completed runs\): us-backfill/);
  assert.match(failedSummary.lines.join("\n"), /FAIL us-backfill: failure · 2026-12-27T09:03:01Z · https:\/\/example\/22/);
});

test("workflow health rejects malformed API responses and runs-list errors", async () => {
  const malformed = (async () =>
    new Response(JSON.stringify({ workflows: "not-a-list" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  await assert.rejects(
    () =>
      checkWorkflowHealth({
        repository: "owner/repo",
        workflows: ["monitor"],
        fetchFn: malformed,
      }),
    /invalid GitHub workflows response/,
  );

  let calls = 0;
  const runsFail = (async (input: RequestInfo | URL) => {
    calls++;
    if (String(input).includes("/runs")) {
      return new Response("down", { status: 503 });
    }
    return new Response(JSON.stringify({ workflows: [{ id: 1, name: "monitor", path: "monitor.yml" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  await assert.rejects(
    () =>
      checkWorkflowHealth({
        repository: "owner/repo",
        workflows: ["monitor"],
        fetchFn: runsFail,
      }),
    /GitHub API 503/,
  );
  assert.equal(calls, 2);
});
