/**
 * Checks the latest run of each operational GitHub workflow so a failed
 * scheduled build or backfill shows up in the monitor workflow instead of
 * waiting for an index to go stale.
 *
 * Uses the public GitHub Actions API with the workflow's read-only GITHUB_TOKEN
 * when present; no repository secrets are read.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_API_URL = "https://api.github.com";
const DEFAULT_WORKFLOWS = [
  "company-index",
  "ica-backfill",
  "us-backfill",
  "seed-health",
  "monitor",
  "validate-market",
  "integration",
  "deploy",
  "release",
] as const;
const FAILED_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "startup_failure",
  "action_required",
]);

interface ApiWorkflow {
  id: number;
  name: string;
  path: string;
}

interface ApiRun {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
  display_title?: string;
  head_branch?: string;
}

export interface WorkflowFailure {
  workflow: string;
  runId: number;
  conclusion: string;
  createdAt: string;
  url: string;
}

export interface WorkflowHealthResult {
  checked: number;
  missing: string[];
  failures: WorkflowFailure[];
}

export interface WorkflowHealthOptions {
  repository?: string;
  token?: string;
  apiUrl?: string;
  workflows?: readonly string[];
  fetchFn?: typeof fetch;
}

async function getJson<T>(
  url: string,
  token: string,
  fetchFn: typeof fetch,
): Promise<T> {
  const response = await fetchFn(url, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "jobjade-workflow-health/1.0",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url.replace(/^https?:\/\/[^/]+/, "")}`);
  }
  return (await response.json()) as T;
}

export async function checkWorkflowHealth(
  options: WorkflowHealthOptions = {},
): Promise<WorkflowHealthResult> {
  const repository = (options.repository ?? process.env.GITHUB_REPOSITORY ?? "").trim();
  if (!/^[^/]+\/[^/]+$/.test(repository)) {
    throw new Error("GITHUB_REPOSITORY is required (owner/repo)");
  }
  const token = (options.token ?? process.env.GITHUB_TOKEN ?? "").trim();
  const apiUrl = (options.apiUrl ?? process.env.GITHUB_API_URL ?? DEFAULT_API_URL).replace(/\/+$/, "");
  const watched = options.workflows ?? DEFAULT_WORKFLOWS;
  const fetchFn = options.fetchFn ?? fetch;
  const workflowResponse = await getJson<{ workflows: ApiWorkflow[] }>(
    `${apiUrl}/repos/${repository}/actions/workflows?per_page=100`,
    token,
    fetchFn,
  );
  const byName = new Map(workflowResponse.workflows.map((workflow) => [workflow.name, workflow]));
  const missing: string[] = [];
  const failures: WorkflowFailure[] = [];
  let checked = 0;
  for (const name of watched) {
    const workflow = byName.get(name);
    if (!workflow) {
      missing.push(name);
      continue;
    }
    const runs = await getJson<{ workflow_runs: ApiRun[] }>(
      `${apiUrl}/repos/${repository}/actions/workflows/${workflow.id}/runs?per_page=1`,
      token,
      fetchFn,
    );
    const run = runs.workflow_runs[0];
    if (!run) continue;
    checked++;
    if (run.status !== "completed") continue;
    const conclusion = run.conclusion ?? "";
    if (!FAILED_CONCLUSIONS.has(conclusion)) continue;
    failures.push({
      workflow: name,
      runId: run.id,
      conclusion,
      createdAt: run.created_at,
      url: run.html_url,
    });
  }
  return { checked, missing, failures };
}

async function main(): Promise<void> {
  const result = await checkWorkflowHealth();
  for (const name of result.missing) {
    console.log(`skip ${name}: workflow not found in this repository`);
  }
  for (const failure of result.failures) {
    console.log(
      `FAIL ${failure.workflow}: ${failure.conclusion} · ${failure.createdAt} · ${failure.url}`,
    );
  }
  if (result.failures.length) {
    console.error(
      `workflow health failed (${result.failures.length}/${result.checked} latest runs): ` +
        result.failures.map((failure) => failure.workflow).join(", "),
    );
    process.exit(1);
  }
  console.log(`workflow health green (${result.checked} latest runs ok)`);
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
