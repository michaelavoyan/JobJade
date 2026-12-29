import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import plugin from "../.opencode/plugins/agents-orchestrator/index.js";
import { storageScope } from "../.opencode/plugins/agents-orchestrator/runtime.js";
import {
  buildFollowUpPrompt,
  buildInitialReviewPrompt,
  normalizePrUrl,
  parsePrUrl,
} from "../.opencode/plugins/agents-orchestrator/workflows/pr-review.js";
import {
  AGENT_NAMES,
  COMMON_GIT_SHELL_ALLOWS,
  DEVELOPER_EDIT_ALLOWS,
  DEVELOPER_SHELL_ALLOWS,
  GITHUB_AGENT_SHELL_ALLOWS,
  PRODUCTION_SHELL_ALLOWS,
  RELEASE_TAG_SHELL_ALLOWS,
  SECRET_RESOURCES,
  SPECIALIST_AGENTS,
  permissionsFor,
  updateAgentFile,
  type AgentPermission,
} from "../scripts/agent-policy.ts";

function makeFeatureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-feature-"));
  execFileSync("git", ["init", "-q", "-b", "feature-test"], { cwd: dir });
  execFileSync(
    "git",
    ["-c", "user.email=example@example.test", "-c", "user.name=Example Name", "commit", "--allow-empty", "-q", "-m", "init"],
    { cwd: dir },
  );
  return dir;
}

function mockContext(directory = process.cwd()) {
  const tools = new Map();
  const storage = new Map();
  const sessions = [];
  const prompts = [];
  const ctx = {
    location: { directory },
    storage: {
      async get(key) {
        return storage.get(key);
      },
      async set(key, value) {
        storage.set(key, value);
      },
    },
    session: {
      async create(input) {
        const session = { id: `review-session-${sessions.length + 1}`, ...input };
        sessions.push(session);
        return session;
      },
      async prompt(input) {
        prompts.push(input);
        return {};
      },
      async remove() {
        return {};
      },
    },
    tool: {
      async transform(callback) {
        callback({
          add(tool) {
            tools.set(tool.name, tool);
          },
          namespace() {},
        });
      },
    },
  };
  return { ctx, tools, storage, sessions, prompts };
}

test("PR orchestration parses and validates PR URLs", () => {
  assert.equal(
    parsePrUrl("Creating pull request...\nhttps://github.com/example/repo/pull/42\n"),
    "https://github.com/example/repo/pull/42",
  );
  assert.equal(parsePrUrl("no URL here"), null);
  assert.equal(
    normalizePrUrl("https://github.com/example/repo/pull/42"),
    "https://github.com/example/repo/pull/42",
  );
  assert.equal(normalizePrUrl("https://github.com/example/repo/pull/42/files"), null);
  assert.equal(normalizePrUrl("https://example.com/pull/42"), null);
});

test("review prompts carry task and round context without raw shell commands", () => {
  const state = {
    url: "https://github.com/example/repo/pull/42",
    number: 42,
    title: "Fix example behavior",
    branch: "fix/example",
    base: "main",
    task: "Valid empty boards must stay alive.",
  };
  const initial = buildInitialReviewPrompt(state);
  assert.match(initial, /PR #42/);
  assert.match(initial, /Valid empty boards must stay alive/);
  assert.match(initial, /fix\/example \(base main\)/);
  assert.match(initial, /project architect/i);
  assert.match(initial, /package boundaries/i);
  assert.match(initial, /consolidation/i);
  assert.match(initial, /SOLID/i);
  assert.match(initial, /software design best practices/i);
  assert.match(initial, /provider-specific logic in provider modules/i);
  assert.match(initial, /frontend\/React practices/i);
  assert.match(initial, /Existing bad patterns are not precedent/i);
  assert.doesNotMatch(initial, /gh pr create/);

  const followUp = buildFollowUpPrompt(state, 2, "Added the requested regression test.");
  assert.match(followUp, /Review round 2/);
  assert.match(followUp, /Added the requested regression test/);
  assert.match(followUp, /project architect/i);
  assert.match(followUp, /package boundaries and consolidation/i);
  assert.match(followUp, /SOLID/i);
  assert.match(followUp, /provider-specific logic in provider modules/i);
});

test("open_pr creates a PR, persists state and starts a reviewer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-gh-"));
  const bin = join(dir, "gh");
  writeFileSync(bin, "#!/bin/sh\necho https://github.com/example/repo/pull/42\n");
  chmodSync(bin, 0o755);
  const realPath = process.env.PATH;
  process.env.PATH = `${dir}:${realPath ?? ""}`;
  const featureRepo = makeFeatureRepo();
  try {
    const { ctx, tools, storage, sessions, prompts } = mockContext(featureRepo);
    await plugin.setup(ctx);
    const open = tools.get("open_pr");
    const result = JSON.parse(
      (
        await open.execute(
          {
            title: "Fix example behavior",
            body: "What changed and verified.",
            task: "Valid empty boards must stay alive.",
          },
          { sessionID: "parent-1", agent: "build", signal: new AbortController().signal },
        )
      ).content,
    );
    assert.equal(result.url, "https://github.com/example/repo/pull/42");
    assert.equal(result.number, 42);
    assert.equal(result.state, "running");
    assert.equal(result.reviewSessionID, "review-session-1");
    assert.equal(sessions[0].agent, "code-reviewer");
    assert.equal(sessions[0].parentID, "parent-1");
    assert.match(prompts[0].text, /Valid empty boards must stay alive/);
    const saved = storage.get(
      `orchestrator:${storageScope(featureRepo)}:pr-review:https://github.com/example/repo/pull/42`,
    );
    assert.equal(saved.rounds, 1);
    assert.equal(saved.task, "Valid empty boards must stay alive.");

    const skipped = mockContext(featureRepo);
    await plugin.setup(skipped.ctx);
    const optOut = JSON.parse(
      (
        await skipped.tools.get("open_pr").execute(
          { title: "Docs", body: "Docs only.", task: "Docs task", review: false },
          { sessionID: "parent-2", agent: "build", signal: new AbortController().signal },
        )
      ).content,
    );
    assert.equal(optOut.state, "skipped");
    assert.equal(optOut.skippedReason, "review:false");
    assert.equal(skipped.sessions.length, 0);
  } finally {
    process.env.PATH = realPath;
    rmSync(dir, { recursive: true, force: true });
    rmSync(featureRepo, { recursive: true, force: true });
  }
});

test("open_pr rejects non-main base and skips draft PRs", async () => {
  const repo = makeFeatureRepo();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-gh-"));
  const bin = join(dir, "gh");
  writeFileSync(bin, "#!/bin/sh\necho https://github.com/example/repo/pull/43\n");
  chmodSync(bin, 0o755);
  const realPath = process.env.PATH;
  process.env.PATH = `${dir}:${realPath ?? ""}`;
  try {
    const { ctx, tools, sessions, prompts } = mockContext(repo);
    await plugin.setup(ctx);
    const context = { sessionID: "parent-1", agent: "build", signal: new AbortController().signal };
    await assert.rejects(
      tools.get("open_pr").execute(
        { title: "t", body: "b", task: "x", base: "develop" },
        context,
      ),
      /only base main is supported/,
    );
    const draft = JSON.parse(
      (
        await tools.get("open_pr").execute(
          { title: "Draft", body: "Body", task: "Task", draft: true },
          context,
        )
      ).content,
    );
    assert.equal(draft.state, "skipped");
    assert.equal(draft.skippedReason, "draft PR");
    assert.equal(sessions.length, 0);
    assert.equal(prompts.length, 0);
  } finally {
    process.env.PATH = realPath;
    rmSync(dir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("request_pr_review continues follow-up rounds on the same reviewer until approval", async () => {
  const featureRepo = makeFeatureRepo();
  const { ctx, tools, prompts, sessions } = mockContext(featureRepo);
  try {
    await runRequestReviewTest(ctx, tools, prompts, sessions);
  } finally {
    rmSync(featureRepo, { recursive: true, force: true });
  }
});

async function runRequestReviewTest(
  ctx: ReturnType<typeof mockContext>["ctx"],
  tools: ReturnType<typeof mockContext>["tools"],
  prompts: ReturnType<typeof mockContext>["prompts"],
  sessions: ReturnType<typeof mockContext>["sessions"],
) {
  await plugin.setup(ctx);
  assert.ok(tools.has("open_pr"));
  assert.ok(tools.has("request_pr_review"));
  assert.deepEqual(tools.get("open_pr").input.required, ["title", "body", "task"]);

  const review = tools.get("request_pr_review");
  const url = "https://github.com/example/repo/pull/42";
  const first = JSON.parse(
    (
      await review.execute(
        { url, task: "Valid empty boards must stay alive." },
        { sessionID: "parent-1", agent: "build", signal: new AbortController().signal },
      )
    ).content,
  );
  assert.equal(first.round, 1);
  assert.equal(first.reviewSessionID, "review-session-1");
  assert.equal(sessions[0].agent, "code-reviewer");
  assert.equal(sessions[0].parentID, "parent-1");
  assert.match(prompts[0].text, /Valid empty boards must stay alive/);

  const second = JSON.parse(
    (
      await review.execute(
        { url, message: "Added the requested regression test." },
        { sessionID: "parent-1", agent: "build", signal: new AbortController().signal },
      )
    ).content,
  );
  assert.equal(second.round, 2);
  assert.equal(second.reviewSessionID, "review-session-1");
  assert.equal(prompts[1].sessionID, "review-session-1");
  assert.match(prompts[1].text, /Review round 2/);

  const third = JSON.parse(
    (
      await review.execute(
        { url, message: "Second confirmed fix." },
        { sessionID: "parent-1", agent: "build", signal: new AbortController().signal },
      )
    ).content,
  );
  assert.equal(third.round, 3);
  assert.equal(third.reviewSessionID, "review-session-1");
  assert.equal(prompts[2].sessionID, "review-session-1");
  assert.match(prompts[2].text, /Review round 3/);
}

test("specialist workflows start their named agent and continue persisted state", async () => {
  const { ctx, tools, storage, sessions, prompts } = mockContext();
  await plugin.setup(ctx);
  const cases = [
    {
      tool: "security_review",
      workflow: "security-review",
      agent: "security-reviewer",
      arg: { target: "branch-x" },
      key: "branch-x",
      prompt: "Security review target: branch-x",
    },
    {
      tool: "release_audit",
      workflow: "release-audit",
      agent: "release-auditor",
      arg: { version: "v0.9.88" },
      key: "0.9.88",
      prompt: "Release audit: Target version: v0.9.88",
    },
    {
      tool: "docs_review",
      workflow: "docs-review",
      agent: "docs-reviewer",
      arg: { target: "docs/" },
      key: "docs/",
      prompt: "Documentation review target: docs/",
    },
    {
      tool: "production_test",
      workflow: "production-test",
      agent: "production-tester",
      arg: { scope: "jobjade.com-scope" },
      key: "jobjade.com-scope",
      prompt: "Production test target: https://jobjade.com",
    },
  ];
  for (const item of cases) {
    const tool = tools.get(item.tool);
    assert.ok(tool, `${item.tool} registered`);
    const context = {
      sessionID: `parent-${item.tool}`,
      agent: "build",
      signal: new AbortController().signal,
    };
    const first = JSON.parse(
      (
        await tool.execute(
          { ...item.arg, task: `Task for ${item.tool}` },
          context,
        )
      ).content,
    );
    assert.equal(first.round, 1);
    assert.equal(first.state, "running");
    const session = sessions.at(-1);
    assert.equal(session.agent, item.agent);
    assert.equal(session.parentID, `parent-${item.tool}`);
    const prompt = prompts.at(-1);
    assert.match(prompt.text, new RegExp(item.prompt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(prompt.text, new RegExp(`Task for ${item.tool}`));

    const second = JSON.parse(
      (
        await tool.execute(
          { ...item.arg, message: "Fixed the reported issue." },
          context,
        )
      ).content,
    );
    assert.equal(second.round, 2);
    assert.equal(second.sessionID, first.sessionID);
    assert.equal(prompts.at(-1).sessionID, first.sessionID);
    const saved = storage.get(
      `orchestrator:${storageScope(ctx.location.directory)}:${item.workflow}:${item.key}`,
    );
    assert.equal(saved.rounds, 2);
    assert.equal(saved.agent, item.agent);
  }
});

test("code-reviewer carries project-architect responsibilities", () => {
  const text = readFileSync(".opencode/agents/code-reviewer.md", "utf8");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "frontmatter");
  const front = parseYaml(match[1]) as { description: string };
  assert.match(front.description, /project architect/i);
  const body = text.slice(match[0].length);
  assert.match(body, /independent architect and code reviewer/i);
  assert.match(body, /Architecture responsibilities \(blocking review areas\)/);
  assert.match(body, /consolidated and consistent/i);
  assert.match(body, /AGENTS\.md/);
  assert.match(body, /dependency graph/i);
  assert.match(body, /`index\/`\s+imports only/);
  assert.match(body, /`shared\/` imports only its own files/);
  assert.match(body, /tests\/structure\.test\.ts/);
  assert.match(body, /duplicate/i);
  assert.match(body, /SOLID/);
  assert.match(body, /software design best practices/i);
  assert.match(body, /Existing wrong patterns are not precedent/);
  assert.match(body, /provider modules/i);
  assert.match(body, /feature\/domain\s+boundaries/);
  assert.match(body, /state ownership/i);
  assert.match(body, /Architecture assessment:/);
});

test("binding architecture rules and manual review command require design best practices", () => {
  const rules = readFileSync("AGENTS.md", "utf8");
  assert.match(rules, /## Engineering design principles/);
  assert.match(rules, /Best practices are the primary design rule/);
  assert.match(rules, /SOLID/);
  assert.match(rules, /Provider-specific details belong in provider modules/);
  assert.match(rules, /## Frontend and React practices/);
  assert.match(rules, /Feature boundaries/);
  assert.match(rules, /State ownership/);
  assert.match(rules, /TanStack Query/);
  assert.match(rules, /Design-practice violations|design-practice violations/);
  const command = readFileSync(".opencode/commands/review-pr.md", "utf8");
  assert.match(command, /SOLID/);
  assert.match(command, /frontend\/React practices/i);
  assert.match(command, /refactoring of bad patterns/i);
});

function permissionsOf(agent: string): AgentPermission[] {
  const text = readFileSync(`.opencode/agents/${agent}.md`, "utf8");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, `${agent}: frontmatter`);
  const front = parseYaml(match[1]) as { name: string; permissions: AgentPermission[] };
  assert.equal(front.name, agent);
  return front.permissions;
}

function commonPolicySignature(permissions: AgentPermission[]): string {
  return JSON.stringify(
    permissions
      .filter((permission) => permission.action !== "shell" || permission.effect !== "allow")
      .sort((a, b) =>
        `${a.action}\u0000${a.resource}\u0000${a.effect}`.localeCompare(
          `${b.action}\u0000${b.resource}\u0000${b.effect}`,
        ),
      ),
  );
}

test("specialist agents keep narrow read-only permissions", () => {
  for (const agent of SPECIALIST_AGENTS) {
    const permissions = permissionsOf(agent);
    assert.ok(permissions.some((p) => p.action === "edit" && p.effect === "deny"));
    assert.ok(permissions.some((p) => p.action === "subagent" && p.effect === "deny"));
    for (const secret of SECRET_RESOURCES) {
      for (const action of ["read", "grep", "glob"]) {
        assert.ok(
          permissions.some(
            (p) => p.action === action && p.resource === secret && p.effect === "deny",
          ),
          `${agent}: denies ${action} ${secret}`,
        );
      }
    }
    for (const action of ["edit", "subagent", "shell", "webfetch", "websearch"]) {
      assert.ok(
        permissions.some((p) => p.action === action && p.resource === "*" && p.effect === "deny"),
        `${agent}: has baseline ${action} deny`,
      );
    }
    for (const action of ["edit", "subagent", "webfetch", "websearch"]) {
      assert.ok(
        !permissions.some((p) => p.action === action && p.effect === "allow"),
        `${agent}: no ${action} allow can bypass baseline deny`,
      );
    }
    const shellAllows = permissions
      .filter((p) => p.action === "shell" && p.effect === "allow")
      .map((p) => p.resource);
    assert.ok(shellAllows.length > 0);
    if (agent === "production-tester") {
      assert.deepEqual([...shellAllows].sort(), [...PRODUCTION_SHELL_ALLOWS].sort());
    } else {
      const expectedGit = [
        ...COMMON_GIT_SHELL_ALLOWS,
        ...(agent === "release-auditor" ? RELEASE_TAG_SHELL_ALLOWS : []),
      ];
      assert.deepEqual([...shellAllows].sort(), expectedGit.sort(), `${agent}: exact shell allowlist`);
    }
    assert.ok(
      permissions.some((p) => p.action === "websearch" && p.resource === "*" && p.effect === "deny"),
    );
  }
});

test("specialist agents share one permission policy with only intentional shell differences", () => {
  const baseline = commonPolicySignature(permissionsOf("code-reviewer"));
  for (const agent of SPECIALIST_AGENTS) {
    assert.equal(
      commonPolicySignature(permissionsOf(agent)),
      baseline,
      `${agent}: non-shell policy drifted from the shared specialist policy`,
    );
  }
  const shellAllows = (agent: string) =>
    permissionsOf(agent)
      .filter((p) => p.action === "shell" && p.effect === "allow")
      .map((p) => p.resource)
      .sort();
  const gitOnly = [...COMMON_GIT_SHELL_ALLOWS].sort();
  assert.deepEqual(shellAllows("code-reviewer"), gitOnly);
  assert.deepEqual(shellAllows("security-reviewer"), gitOnly);
  assert.deepEqual(shellAllows("docs-reviewer"), gitOnly);
  assert.deepEqual(
    shellAllows("release-auditor"),
    [...COMMON_GIT_SHELL_ALLOWS, ...RELEASE_TAG_SHELL_ALLOWS].sort(),
  );
  assert.deepEqual(shellAllows("production-tester"), [...PRODUCTION_SHELL_ALLOWS].sort());
});

test("specialist agents cannot invoke orchestrator tools", async () => {
  const { ctx, tools } = mockContext();
  await plugin.setup(ctx);
  const denied = [
    ["open_pr", { title: "t", body: "b", task: "x" }],
    ["request_pr_review", { url: "https://github.com/example/repo/pull/42" }],
    ["security_review", { task: "x" }],
    ["release_audit", { task: "x" }],
    ["docs_review", { task: "x" }],
    ["production_test", { task: "x" }],
  ];
  for (const agent of AGENT_NAMES) {
    for (const [name, input] of denied) {
      const tool = tools.get(name);
      assert.ok(tool, `${name} registered`);
      await assert.rejects(
        tool.execute(input, {
          sessionID: "parent-specialist",
          agent,
          signal: new AbortController().signal,
        }),
        /caller agent .* is not allowed/,
        `${agent} must not call ${name}`,
      );
    }
  }
});

test("release_audit and production_test derive scoped default keys", async () => {
  const { ctx, tools, sessions } = mockContext();
  await plugin.setup(ctx);
  const release = JSON.parse(
    (
      await tools.get("release_audit").execute(
        {},
        { sessionID: "parent-1", agent: "build", signal: new AbortController().signal },
      )
    ).content,
  );
  const packageVersion = JSON.parse(readFileSync("package.json", "utf8")).version as string;
  assert.equal(release.version, packageVersion);
  assert.match(sessions.at(-1).title, new RegExp(packageVersion.replaceAll(".", "\\.")));

  const prod = JSON.parse(
    (
      await tools.get("production_test").execute(
        {},
        { sessionID: "parent-1", agent: "build", signal: new AbortController().signal },
      )
    ).content,
  );
  assert.equal(prod.target, "https://jobjade.com");
  assert.notEqual(prod.scope, "current");
  assert.ok(prod.scope.startsWith("detached@") || !prod.scope.includes(" "));
});

test("default scope follow-up stays on the same session", async () => {
  const { ctx, tools, sessions, prompts } = mockContext();
  await plugin.setup(ctx);
  const tool = tools.get("security_review");
  const context = { sessionID: "parent-1", agent: "build", signal: new AbortController().signal };
  const first = JSON.parse((await tool.execute({ task: "Review default scope." }, context)).content);
  const second = JSON.parse((await tool.execute({ message: "Re-check after fixes." }, context)).content);
  assert.equal(first.round, 1);
  assert.equal(second.round, 2);
  assert.equal(second.sessionID, first.sessionID);
  assert.equal(sessions.length, 1);
  assert.equal(prompts.length, 2);
});

test("PR workflows reject main and detached checkouts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-main-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    execFileSync(
      "git",
      ["-c", "user.email=example@example.test", "-c", "user.name=Example Name", "commit", "--allow-empty", "-q", "-m", "init"],
      { cwd: dir },
    );
    const { ctx, tools } = mockContext(dir);
    await plugin.setup(ctx);
    const context = { sessionID: "parent-1", agent: "build", signal: new AbortController().signal };
    await assert.rejects(
      tools.get("open_pr").execute({ title: "t", body: "b", task: "x" }, context),
      /cannot create a PR from branch "main"/,
    );
    await assert.rejects(
      tools.get("request_pr_review").execute(
        { url: "https://github.com/example/repo/pull/42", task: "x" },
        context,
      ),
      /cannot infer the PR branch/,
    );
    execFileSync("git", ["checkout", "-q", "--detach", "HEAD"], { cwd: dir });
    await assert.rejects(
      tools.get("request_pr_review").execute(
        { url: "https://github.com/example/repo/pull/43", task: "x" },
        context,
      ),
      /cannot infer the PR branch/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("request_pr_review rejects follow-up from a different checkout branch", async () => {
  const repo = makeFeatureRepo();
  try {
    const { ctx, tools } = mockContext(repo);
    await plugin.setup(ctx);
    const context = { sessionID: "parent-1", agent: "build", signal: new AbortController().signal };
    const url = "https://github.com/example/repo/pull/42";
    const review = tools.get("request_pr_review");
    const first = JSON.parse((await review.execute({ url, task: "Initial task." }, context)).content);
    assert.equal(first.round, 1);
    execFileSync("git", ["checkout", "-q", "-b", "other-branch"], { cwd: repo });
    await assert.rejects(
      review.execute({ url, message: "Follow-up from wrong branch." }, context),
      /does not match stored PR branch/,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("request_pr_review validates stored skipped state branch too", async () => {
  const repo = makeFeatureRepo();
  const dir = mkdtempSync(join(tmpdir(), "jobjade-gh-"));
  const bin = join(dir, "gh");
  writeFileSync(bin, "#!/bin/sh\necho https://github.com/example/repo/pull/44\n");
  chmodSync(bin, 0o755);
  const realPath = process.env.PATH;
  process.env.PATH = `${dir}:${realPath ?? ""}`;
  try {
    const { ctx, tools } = mockContext(repo);
    await plugin.setup(ctx);
    const context = { sessionID: "parent-1", agent: "build", signal: new AbortController().signal };
    const created = JSON.parse(
      (
        await tools.get("open_pr").execute(
          { title: "Skip review", body: "Body", task: "Task", review: false },
          context,
        )
      ).content,
    );
    assert.equal(created.state, "skipped");
    execFileSync("git", ["checkout", "-q", "-b", "other-branch"], { cwd: repo });
    await assert.rejects(
      tools.get("request_pr_review").execute({ url: created.url, task: "Task" }, context),
      /does not match stored PR branch/,
    );
  } finally {
    process.env.PATH = realPath;
    rmSync(dir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("request_pr_review requires a task when no state exists", async () => {
  const { ctx, tools } = mockContext();
  await plugin.setup(ctx);
  const review = tools.get("request_pr_review");
  await assert.rejects(
    review.execute(
      { url: "https://github.com/example/repo/pull/99" },
      { sessionID: "parent-1", agent: "build", signal: new AbortController().signal },
    ),
    /task is required/,
  );
});

test("all agent permission files match the canonical policy", () => {
  for (const agent of AGENT_NAMES) {
    const text = readFileSync(`.opencode/agents/${agent}.md`, "utf8");
    assert.deepEqual(permissionsOf(agent), permissionsFor(agent), `${agent}: generated permissions`);
    assert.equal(text, updateAgentFile(text, agent), `${agent}: synced frontmatter`);
    assert.ok(
      text.startsWith(`---\nname: ${agent}\n`),
      `${agent}: frontmatter name matches file`,
    );
  }
  execFileSync(process.execPath, ["scripts/sync-agent-permissions.ts", "--check"], {
    cwd: process.cwd(),
  });
});

test("the github agent edits workflows but cannot run repo code, commit, push, use gh or read secrets", () => {
  const text = readFileSync(".opencode/agents/github-agent.md", "utf8");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "github-agent: frontmatter");
  const front = parseYaml(match[1]) as {
    name: string;
    mode: string;
    permissions: AgentPermission[];
  };
  assert.equal(front.name, "github-agent");
  assert.equal(front.mode, "primary");
  const permissions = front.permissions;
  const has = (action: string, resource: string, effect: string) =>
    permissions.some(
      (p) => p.action === action && p.resource === resource && p.effect === effect,
    );
  assert.ok(has("edit", "*", "deny"));
  assert.ok(has("edit", ".github/**", "allow"));
  assert.ok(has("edit", "src/**", "allow"));
  assert.ok(!has("edit", "package.json", "allow"));
  for (const secret of SECRET_RESOURCES) {
    for (const action of ["read", "grep", "glob"]) {
      assert.ok(has(action, secret, "deny"), `github-agent denies ${action} ${secret}`);
    }
  }
  const shellAllows = permissions
    .filter((p) => p.action === "shell" && p.effect === "allow")
    .map((p) => p.resource);
  const forbidden = /^(git (add|commit|push|merge|rebase|tag|checkout|switch)( |$)|gh( |$))/;
  assert.ok(shellAllows.length > 0);
  assert.deepEqual([...shellAllows].sort(), [...GITHUB_AGENT_SHELL_ALLOWS].sort());
  assert.ok(shellAllows.every((command) => !forbidden.test(command)));
  assert.ok(shellAllows.every((command) => !/^npm /.test(command)), "no repo-code execution while the model key is present");
  assert.ok(!shellAllows.some((command) => /\s(--output|--no-index|--exec)/.test(command)));
  assert.match(text, /Leave all changes uncommitted/);
  assert.match(text, /Never commit, push/);
  assert.match(text, /separate secret-free workflow job validates/);
  assert.match(text, /Do not run tests, builds or npm commands/);
  assert.match(text, /operational/);
});

test("the developer agent has scoped edit, shell and git-read permissions", () => {
  const text = readFileSync(".opencode/agents/developer.md", "utf8");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "developer: frontmatter");
  const front = parseYaml(match[1]) as {
    name: string;
    mode: string;
    permissions: AgentPermission[];
  };
  assert.equal(front.name, "developer");
  assert.equal(front.mode, "subagent");
  const permissions = front.permissions;
  assert.deepEqual(permissions, permissionsFor("developer"));
  const has = (action: string, resource: string, effect: string) =>
    permissions.some(
      (p) => p.action === action && p.resource === resource && p.effect === effect,
    );
  assert.ok(has("edit", "*", "deny"));
  for (const path of DEVELOPER_EDIT_ALLOWS) assert.ok(has("edit", path, "allow"), `edit ${path}`);
  const editAllows = permissions
    .filter((p) => p.action === "edit" && p.effect === "allow")
    .map((p) => p.resource)
    .sort();
  assert.deepEqual(editAllows, [...DEVELOPER_EDIT_ALLOWS].sort());
  assert.ok(!editAllows.includes("package.json"), "package scripts stay lead-owned");
  for (const action of ["subagent", "shell", "webfetch", "websearch"]) {
    assert.ok(has(action, "*", "deny"), `baseline ${action} deny`);
  }
  for (const action of ["subagent", "webfetch", "websearch"]) {
    assert.ok(
      !permissions.some((p) => p.action === action && p.effect === "allow"),
      `${action}: no allow may bypass baseline deny`,
    );
  }
  for (const secret of SECRET_RESOURCES) {
    for (const action of ["read", "grep", "glob"]) {
      assert.ok(has(action, secret, "deny"), `developer denies ${action} ${secret}`);
    }
  }
  const shellAllows = permissions
    .filter((p) => p.action === "shell" && p.effect === "allow")
    .map((p) => p.resource)
    .sort();
  assert.deepEqual(shellAllows, [...DEVELOPER_SHELL_ALLOWS].sort());
  for (const command of shellAllows) {
    assert.ok(!command.includes("*"), `exact shell command required: ${command}`);
    assert.doesNotMatch(command, /[;&|<>]/);
    assert.ok(
      /^(git (status|diff|log|show|rev-parse|merge-base|ls-files)( |$)|git branch (--show-current|--list)$)/.test(
        command,
      ) ||
        /^npm (test|run (typecheck|test:ui|test:web|test:server|build:web|build:ui|build:markets|check:markets|check:agents))$/.test(
          command,
        ),
      `scoped command: ${command}`,
    );
  }
  assert.ok(
    !shellAllows.includes("npm run sync:agents"),
    "mutating agent-policy command is lead-only",
  );
  const forbidden = /^(git (add|commit|push|merge|rebase|tag|checkout|switch)( |$)|gh( |$))/;
  assert.ok(shellAllows.every((command) => !forbidden.test(command)));
  assert.ok(!shellAllows.some((command) => /\s(--output|--no-index|--exec)/.test(command)));
  assert.match(text, /read `AGENTS\.md`/);
  assert.match(text, /git status --short/);
  assert.match(text, /git rev-parse HEAD/);
  assert.match(text, /stop and report the blocker/);
  assert.match(text, /Leave changes uncommitted/);
  assert.match(text, /Summary of changes/);
  assert.match(text, /Files changed/);
  assert.match(text, /Commands run and exact results/);
  assert.match(text, /edit only the allowed paths \(source, tests, docs, scripts, seeds, templates, README\.md\)/);
  assert.doesNotMatch(text, /allowed paths[^\n]*package\.json/);
  assert.match(text, /package\.json.*outside the developer's edit scope/s);
});
