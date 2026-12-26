import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import plugin from "../.opencode/plugins/agents-orchestrator/index.js";
import {
  buildFollowUpPrompt,
  buildInitialReviewPrompt,
  normalizePrUrl,
  parsePrUrl,
} from "../.opencode/plugins/agents-orchestrator/workflows/pr-review.js";

function mockContext() {
  const tools = new Map();
  const storage = new Map();
  const sessions = [];
  const prompts = [];
  const ctx = {
    location: { directory: process.cwd() },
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
  assert.doesNotMatch(initial, /gh pr create/);

  const followUp = buildFollowUpPrompt(state, 2, "Added the requested regression test.");
  assert.match(followUp, /Review round 2/);
  assert.match(followUp, /Added the requested regression test/);
});

test("open_pr creates a PR, persists state and starts a reviewer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-gh-"));
  const bin = join(dir, "gh");
  writeFileSync(bin, "#!/bin/sh\necho https://github.com/example/repo/pull/42\n");
  chmodSync(bin, 0o755);
  const realPath = process.env.PATH;
  process.env.PATH = `${dir}:${realPath ?? ""}`;
  try {
    const { ctx, tools, storage, sessions, prompts } = mockContext();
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
    const saved = storage.get("orchestrator:pr-review:https://github.com/example/repo/pull/42");
    assert.equal(saved.rounds, 1);
    assert.equal(saved.task, "Valid empty boards must stay alive.");

    const skipped = mockContext();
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
  }
});

test("request_pr_review starts one reviewer and caps follow-up rounds at two", async () => {
  const { ctx, tools, prompts, sessions } = mockContext();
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

  await assert.rejects(
    review.execute(
      { url, message: "Third attempt" },
      { sessionID: "parent-1", agent: "build", signal: new AbortController().signal },
    ),
    /maximum 2 review rounds/,
  );
});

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
    const saved = storage.get(`orchestrator:${item.workflow}:${item.key}`);
    assert.equal(saved.rounds, 2);
    assert.equal(saved.agent, item.agent);
  }
});

test("specialist agents keep narrow read-only permissions", () => {
  const agents = [
    "code-reviewer",
    "security-reviewer",
    "release-auditor",
    "docs-reviewer",
    "production-tester",
  ];
  for (const agent of agents) {
    const text = readFileSync(`.opencode/agents/${agent}.md`, "utf8");
    const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(match, `${agent}: frontmatter`);
    const front = parseYaml(match[1]) as {
      name: string;
      permissions: { action: string; resource: string; effect: string }[];
    };
    assert.equal(front.name, agent);
    assert.ok(front.permissions.some((p) => p.action === "edit" && p.effect === "deny"));
    assert.ok(front.permissions.some((p) => p.action === "subagent" && p.effect === "deny"));
    for (const secret of ["**/.env*", "**/.dev.vars*", "**/.wrangler/**", "~/.ssh/**", "~/.config/gh/**"]) {
      assert.ok(
        front.permissions.some((p) => p.action === "read" && p.resource === secret && p.effect === "deny"),
        `${agent}: denies reading ${secret}`,
      );
    }
    const shellAllows = front.permissions
      .filter((p) => p.action === "shell" && p.effect === "allow")
      .map((p) => p.resource);
    for (const forbidden of ["git branch*", "git diff*", "git log*", "git show*", "npm test", "node --test *", "npx vitest run *"]) {
      assert.ok(!shellAllows.includes(forbidden), `${agent}: must not allow ${forbidden}`);
    }
    for (const allowed of shellAllows) {
      assert.ok(
        allowed.startsWith("git ") && !allowed.includes("*") ||
          allowed.startsWith("node scripts/") ||
          allowed.startsWith("node ./scripts/"),
        `${agent}: narrow shell rule ${allowed}`,
      );
    }
  }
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
  for (const agent of ["code-reviewer", "security-reviewer", "release-auditor", "docs-reviewer", "production-tester"]) {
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
  assert.equal(release.version, "0.9.87");
  assert.match(sessions.at(-1).title, /0\.9\.87/);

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
  assert.match(prod.scope, /@[0-9a-f]+$|^detached@/);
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
