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
export const DEFAULT_WORKFLOWS = [
  "company-index",
  "ica-backfill",
  "us-backfill",
  "seed-health",
  "monitor",
  "validate-market",
  "integration",
  "deploy",
  "release",
  "github-agent",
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

async function getJson(
  url: string,
  token: string,
  fetchFn: typeof fetch,
): Promise<unknown> {
  const response = await fetchFn(url, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "jobjade-workflow-health/1.0",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url.replace(/^https?:\/\/[^/]+/, "")}`);
  }
  return await response.json();
}

function parseWorkflows(value: unknown): ApiWorkflow[] {
  if (!value || typeof value !== "object" || !Array.isArray((value as { workflows?: unknown }).workflows)) {
    throw new Error("invalid GitHub workflows response");
  }
  const workflows = (value as { workflows: unknown[] }).workflows;
  if (
    !workflows.every(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof (entry as { id?: unknown }).id === "number" &&
        typeof (entry as { name?: unknown }).name === "string",
    )
  ) {
    throw new Error("invalid GitHub workflows response");
  }
  return workflows as ApiWorkflow[];
}

function parseRuns(value: unknown): ApiRun[] {
  if (!value || typeof value !== "object" || !Array.isArray((value as { workflow_runs?: unknown }).workflow_runs)) {
    throw new Error("invalid GitHub workflow runs response");
  }
  const runs = (value as { workflow_runs: unknown[] }).workflow_runs;
  if (
    !runs.every(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof (entry as { id?: unknown }).id === "number" &&
        typeof (entry as { status?: unknown }).status === "string" &&
        ((entry as { conclusion?: unknown }).conclusion === null ||
          typeof (entry as { conclusion?: unknown }).conclusion === "string") &&
        typeof (entry as { html_url?: unknown }).html_url === "string" &&
        typeof (entry as { created_at?: unknown }).created_at === "string",
    )
  ) {
    throw new Error("invalid GitHub workflow runs response");
  }
  return runs as ApiRun[];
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
  const workflows = parseWorkflows(
    await getJson(
      `${apiUrl}/repos/${repository}/actions/workflows?per_page=100`,
      token,
      fetchFn,
    ),
  );
  const byName = new Map(workflows.map((workflow) => [workflow.name, workflow]));
  const missing: string[] = [];
  const failures: WorkflowFailure[] = [];
  let checked = 0;
  for (const name of watched) {
    const workflow = byName.get(name);
    if (!workflow) {
      missing.push(name);
      continue;
    }
    const run = parseRuns(
      await getJson(
        `${apiUrl}/repos/${repository}/actions/workflows/${workflow.id}/runs?status=completed&per_page=1`,
        token,
        fetchFn,
      ),
    )[0];
    if (!run) continue;
    checked++;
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

export interface WorkflowHealthSummary {
  lines: string[];
  errors: string[];
  failed: boolean;
}

/**
 * Missing watched workflows are reported and skipped: the CI workflow-name
 * drift guard keeps the watched list in sync with .github/workflows. Only a
 * failed, timed-out, startup-failed or action-required latest completed run
 * fails the check.
 */
export function summarizeWorkflowHealth(result: WorkflowHealthResult): WorkflowHealthSummary {
  const lines: string[] = [];
  const errors: string[] = [];
  for (const name of result.missing) {
    lines.push(`skip ${name}: workflow not found in this repository`);
  }
  for (const failure of result.failures) {
    lines.push(
      `FAIL ${failure.workflow}: ${failure.conclusion} · ${failure.createdAt} · ${failure.url}`,
    );
  }
  if (result.failures.length) {
    errors.push(
      `workflow health failed (${result.failures.length}/${result.checked} latest completed runs): ` +
        result.failures.map((failure) => failure.workflow).join(", "),
    );
  } else {
    lines.push(
      `workflow health green (${result.checked} latest completed runs ok` +
        (result.missing.length ? `; skipped ${result.missing.length} missing` : "") +
        ")",
    );
  }
  return { lines, errors, failed: result.failures.length > 0 };
}

async function main(): Promise<void> {
  const summary = summarizeWorkflowHealth(await checkWorkflowHealth());
  for (const line of summary.lines) console.log(line);
  for (const error of summary.errors) console.error(error);
  if (summary.failed) process.exit(1);
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
