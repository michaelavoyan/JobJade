/**
 * GitHub-hosted agent support for `.github/workflows/github-agent.yml`.
 *
 * Detects failed operational workflows without a local machine, chooses the
 * first failure that has no existing agent branch or open diagnosis issue,
 * and builds the prompt given to OpenCode. All GitHub API reads go through an
 * injectable fetch so the selection logic is tested offline.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  checkWorkflowHealth,
  DEFAULT_WORKFLOWS,
  type WorkflowFailure,
} from "./workflow-health.ts";

/** The agent must not watch its own workflow or it would loop on self-failures. */
export const AGENT_WORKFLOWS = DEFAULT_WORKFLOWS.filter((name) => name !== "github-agent");

const DEFAULT_API_URL = "https://api.github.com";

export interface AgentTask {
  workflow: string;
  runId: number;
  conclusion: string;
  createdAt: string;
  url: string;
  branch: string;
}

export interface GitHubAgentApiOptions {
  repository: string;
  token: string;
  apiUrl?: string;
  fetchFn?: typeof fetch;
}

export interface AgentPlan {
  checked: number;
  missing: string[];
  tasks: AgentTask[];
}

export function branchForFailure(failure: Pick<WorkflowFailure, "workflow" | "runId">): string {
  const slug = failure.workflow
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `agent/fix-${slug || "workflow"}-${failure.runId}`;
}

export function tasksFromFailures(failures: readonly WorkflowFailure[]): AgentTask[] {
  return failures.map((failure) => ({
    workflow: failure.workflow,
    runId: failure.runId,
    conclusion: failure.conclusion,
    createdAt: failure.createdAt,
    url: failure.url,
    branch: branchForFailure(failure),
  }));
}

export function issueMarker(runId: number): string {
  return `<!-- github-agent-run:${runId} -->`;
}

function apiBase(options: GitHubAgentApiOptions): string {
  return (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
}

function headers(token: string): Record<string, string> {
  return {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "jobjade-github-agent/1.0",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

async function getJson(url: string, token: string, fetchFn: typeof fetch): Promise<unknown> {
  const response = await fetchFn(url, {
    headers: headers(token),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url.replace(/^https?:\/\/[^/]+/, "")}`);
  }
  return await response.json();
}

export async function branchExists(
  options: GitHubAgentApiOptions,
  branch: string,
): Promise<boolean> {
  const path = branch.split("/").map(encodeURIComponent).join("/");
  const url = `${apiBase(options)}/repos/${options.repository}/git/ref/heads/${path}`;
  const response = await (options.fetchFn ?? fetch)(url, {
    headers: headers(options.token),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url.replace(/^https?:\/\/[^/]+/, "")}`);
  }
  return true;
}

async function openIssueBodies(options: GitHubAgentApiOptions): Promise<string[]> {
  const body = await getJson(
    `${apiBase(options)}/repos/${options.repository}/issues?state=open&per_page=100`,
    options.token,
    options.fetchFn ?? fetch,
  );
  if (!Array.isArray(body)) throw new Error("invalid GitHub issues response");
  return body.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("invalid GitHub issues response");
    const raw = (entry as { body?: unknown }).body;
    return typeof raw === "string" ? raw : "";
  });
}

/**
 * Return the first failed run that has no existing agent branch and no open
 * diagnosis issue. Existing branches/issues are treated as already reported so
 * scheduled runs do not repeat work or duplicate PRs.
 */
export async function pickTask(
  tasks: readonly AgentTask[],
  options: GitHubAgentApiOptions,
): Promise<AgentTask | null> {
  if (tasks.length === 0) return null;
  const issues = await openIssueBodies(options);
  for (const task of tasks) {
    if (await branchExists(options, task.branch)) continue;
    const marker = issueMarker(task.runId);
    if (issues.some((body) => body.includes(marker))) continue;
    return task;
  }
  return null;
}

export function buildAgentPrompt(
  task: AgentTask,
  logPath = "/tmp/agent/failed-run.log",
  runJsonPath = "/tmp/agent/run.json",
): string {
  return `You are GithubAgent running on GitHub Actions to fix a failed JobJade workflow.

Failure:
- Workflow: ${task.workflow}
- Run ID: ${task.runId}
- Conclusion: ${task.conclusion}
- Created: ${task.createdAt}
- Run URL: ${task.url}
- Branch (already checked out from main): ${task.branch}

Read these files first:
- ${logPath}: failed-step log (may be empty or truncated when GitHub log retention is unavailable)
- ${runJsonPath}: workflow run and job/step metadata
- AGENTS.md and the relevant docs, source and tests for the failing workflow

Then:
1. Identify the root cause from the run metadata, logs, and current repository code. Do not guess; if evidence is missing, say so.
2. Implement the smallest complete fix following AGENTS.md and existing architecture boundaries. Fix causes, not symptoms.
3. Add or update regression tests that would have caught the failure. Keep tests offline.
4. Run the relevant verification within your allowed shell commands, at minimum \`npm test\` when code or tests change; run \`npm run test:ui\` for UI changes and \`npm run check:agents\` if agent permissions changed.
5. Leave all changes uncommitted in the working tree. Never commit, push, create branches, tag, merge, or call gh; the workflow will validate and open a draft PR.

If the failure is operational (missing secret or permission, external outage, transient GitHub infrastructure) and no repository change can fix it, make no edits and explain the root cause and required manual action clearly in your final response. Never put real employer or customer names or secrets in public content.`;
}

function setOutput(name: string, value: string): void {
  if (!process.env.GITHUB_OUTPUT) return;
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function apiOptionsFromEnv(): GitHubAgentApiOptions {
  return {
    repository: (process.env.GITHUB_REPOSITORY ?? "").trim(),
    token: (process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "").trim(),
    apiUrl: process.env.GITHUB_API_URL,
  };
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const args = process.argv.slice(3);

  if (command === "detect") {
    const out = argValue(args, "--out") ?? "/tmp/agent/plan.json";
    const api = apiOptionsFromEnv();
    const health = await checkWorkflowHealth({
      repository: api.repository,
      token: api.token,
      apiUrl: api.apiUrl,
      workflows: AGENT_WORKFLOWS,
    });
    const plan: AgentPlan = {
      checked: health.checked,
      missing: health.missing,
      tasks: tasksFromFailures(health.failures),
    };
    writeJson(out, plan);
    for (const task of plan.tasks) {
      console.log(`failed ${task.workflow}: ${task.conclusion} · ${task.createdAt} · ${task.url}`);
    }
    setOutput("has_tasks", String(plan.tasks.length > 0));
    if (plan.tasks.length === 0) console.log("no failed operational workflows");
    return;
  }

  if (command === "pick") {
    const planPath = argValue(args, "--plan") ?? "/tmp/agent/plan.json";
    const out = argValue(args, "--out") ?? "/tmp/agent/task.json";
    const plan = JSON.parse(readFileSync(planPath, "utf8")) as AgentPlan;
    const task = await pickTask(plan.tasks, apiOptionsFromEnv());
    setOutput("has_task", String(task !== null));
    if (!task) {
      console.log("all failed workflows already have an agent branch or open issue");
      return;
    }
    writeJson(out, task);
    setOutput("branch", task.branch);
    setOutput("run_id", String(task.runId));
    setOutput("workflow", task.workflow);
    setOutput("conclusion", task.conclusion);
    setOutput("created_at", task.createdAt);
    setOutput("url", task.url);
    console.log(`selected ${task.workflow} run ${task.runId} → ${task.branch}`);
    return;
  }

  if (command === "prompt") {
    const taskPath = argValue(args, "--task") ?? "/tmp/agent/task.json";
    const logPath = argValue(args, "--log") ?? "/tmp/agent/failed-run.log";
    const runJsonPath = argValue(args, "--run-json") ?? "/tmp/agent/run.json";
    const out = argValue(args, "--out") ?? "/tmp/agent/prompt.md";
    const task = JSON.parse(readFileSync(taskPath, "utf8")) as AgentTask;
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, buildAgentPrompt(task, logPath, runJsonPath));
    return;
  }

  throw new Error("usage: github-agent.ts <detect|pick|prompt> [--out ...]");
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
