/**
 * Canonical permission policy for project subagents.
 *
 * Agent Markdown frontmatter is generated from this module by
 * `scripts/sync-agent-permissions.ts`, so boundary rules cannot drift between
 * the five read-only specialists, the scoped developer helper and GithubAgent.
 */
export type AgentPermission = {
  action: string;
  resource: string;
  effect: string;
};

export const SPECIALIST_AGENTS = [
  "code-reviewer",
  "security-reviewer",
  "release-auditor",
  "docs-reviewer",
  "production-tester",
] as const;

export const DEVELOPER_AGENT = "developer" as const;
export const GITHUB_AGENT = "github-agent" as const;
export const AGENT_NAMES = [...SPECIALIST_AGENTS, DEVELOPER_AGENT, GITHUB_AGENT] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/** Paths and credential stores no subagent may read or search. */
export const SECRET_RESOURCES = [
  ".env*",
  "**/.env*",
  ".dev.vars*",
  "**/.dev.vars*",
  ".wrangler/**",
  "**/.wrangler/**",
  "config/**",
  "**/config/**",
  "graphify-out/**",
  "**/graphify-out/**",
  "runs/**",
  "out/**",
  "~/.ssh/**",
  "**/.ssh/**",
  "~/.config/gh/**",
  "**/.config/gh/**",
  "~/.config/opencode/**",
  "**/.config/opencode/**",
  "~/.local/share/opencode/**",
  "**/.local/share/opencode/**",
  "~/.aws/**",
  "**/.aws/**",
  "~/.git-credentials",
  "**/.git-credentials",
  "~/.netrc",
  "**/.netrc",
  "~/.npmrc",
  "**/.npmrc",
  "~/.config/gcloud/**",
  "**/.config/gcloud/**",
  "~/Library/Keychains/**",
  "**/Library/Keychains/**",
  "/proc/**",
  "**/proc/**",
  "/sys/**",
  "**/sys/**",
  ".git/config",
  "**/.git/config",
] as const;

/** Exact read-only git commands shared by every reviewer. */
export const COMMON_GIT_SHELL_ALLOWS = [
  "git status",
  "git status --short",
  "git diff main...HEAD",
  "git diff main...HEAD --stat",
  "git diff main...HEAD --name-only",
  "git diff --check",
  "git log --oneline -5",
  "git log --oneline -10",
  "git log main..HEAD --oneline",
  "git show --stat HEAD",
  "git rev-parse --abbrev-ref HEAD",
  "git rev-parse HEAD",
  "git merge-base main HEAD",
  "git branch --show-current",
  "git branch --list",
  "git ls-files",
] as const;

export const RELEASE_TAG_SHELL_ALLOWS = [
  "git tag --list",
  "git describe --tags --always",
  "git show-ref --tags",
] as const;

export const PRODUCTION_SHELL_ALLOWS = [
  "node ./scripts/health-check.ts",
  "node ./scripts/production-smoke.ts",
  "node ./scripts/production-smoke.ts --no-browser",
  "node scripts/health-check.ts",
  "node scripts/production-smoke.ts",
  "node scripts/production-smoke.ts --no-browser",
] as const;

/** Developer may edit only implementation, test, docs and safe fixture paths. */
export const DEVELOPER_EDIT_ALLOWS = [
  "src/**",
  "tests/**",
  "docs/**",
  "scripts/**",
  "seeds/**",
  "templates/**",
  "README.md",
] as const;

/** Exact git reads useful while working; no option wildcards or writes. */
export const DEVELOPER_GIT_SHELL_ALLOWS = [
  ...COMMON_GIT_SHELL_ALLOWS,
  "git diff",
  "git diff --stat",
] as const;

/** GithubAgent fixes failed workflows, so it may also edit workflow files. */
export const GITHUB_AGENT_EDIT_ALLOWS = [
  ...DEVELOPER_EDIT_ALLOWS,
  ".github/**",
] as const;

/** Match a repo-relative path against the edit allowlist used by github-agent. */
export function isGithubAgentEditPath(path: string): boolean {
  if (!path || path.startsWith("/") || path.split(/[\\/]/).includes("..")) return false;
  return GITHUB_AGENT_EDIT_ALLOWS.some((rule) =>
    rule.endsWith("/**") ? path.startsWith(`${rule.slice(0, -3)}/`) : path === rule,
  );
}

/** Exact test/build scripts; no npx, arbitrary node execution or shell wildcards. */
export const DEVELOPER_SCRIPT_SHELL_ALLOWS = [
  "npm test",
  "npm run typecheck",
  "npm run test:ui",
  "npm run test:web",
  "npm run test:server",
  "npm run build:web",
  "npm run build:ui",
  "npm run build:markets",
  "npm run check:markets",
  "npm run check:agents",
] as const;

export const DEVELOPER_SHELL_ALLOWS = [
  ...DEVELOPER_GIT_SHELL_ALLOWS,
  ...DEVELOPER_SCRIPT_SHELL_ALLOWS,
] as const;

/**
 * GithubAgent only inspects git metadata while the model key is present; it
 * must not run repository code (tests/builds) in the secret-bearing job.
 * Validation runs in a separate secret-free job.
 */
export const GITHUB_AGENT_SHELL_ALLOWS = [
  ...COMMON_GIT_SHELL_ALLOWS,
  "git diff",
  "git diff --stat",
] as const;

const SPECIALIST_COMMON_SHELL = COMMON_GIT_SHELL_ALLOWS;

const AGENT_SHELL_ALLOWS: Record<AgentName, readonly string[]> = {
  "code-reviewer": SPECIALIST_COMMON_SHELL,
  "security-reviewer": SPECIALIST_COMMON_SHELL,
  "docs-reviewer": SPECIALIST_COMMON_SHELL,
  "release-auditor": [...COMMON_GIT_SHELL_ALLOWS, ...RELEASE_TAG_SHELL_ALLOWS],
  "production-tester": PRODUCTION_SHELL_ALLOWS,
  developer: DEVELOPER_SHELL_ALLOWS,
  "github-agent": GITHUB_AGENT_SHELL_ALLOWS,
};

const EDIT_ALLOWS: Partial<Record<AgentName, readonly string[]>> = {
  developer: DEVELOPER_EDIT_ALLOWS,
  "github-agent": GITHUB_AGENT_EDIT_ALLOWS,
};

export function permissionsFor(agent: AgentName): AgentPermission[] {
  const rules: AgentPermission[] = [];
  rules.push({ action: "edit", resource: "*", effect: "deny" });
  for (const path of EDIT_ALLOWS[agent] ?? []) {
    rules.push({ action: "edit", resource: path, effect: "allow" });
  }
  rules.push({ action: "subagent", resource: "*", effect: "deny" });
  for (const action of ["read", "grep", "glob"]) {
    for (const resource of SECRET_RESOURCES) {
      rules.push({ action, resource, effect: "deny" });
    }
  }
  rules.push({ action: "webfetch", resource: "*", effect: "deny" });
  rules.push({ action: "websearch", resource: "*", effect: "deny" });
  rules.push({ action: "shell", resource: "*", effect: "deny" });
  for (const resource of AGENT_SHELL_ALLOWS[agent]) {
    rules.push({ action: "shell", resource, effect: "allow" });
  }
  return rules;
}

/** Render the canonical YAML permission block for an agent frontmatter. */
export function renderPermissions(agent: AgentName): string {
  return [
    "permissions:",
    ...permissionsFor(agent).flatMap((rule) => [
      `  - action: ${rule.action}`,
      `    resource: ${JSON.stringify(rule.resource)}`,
      `    effect: ${rule.effect}`,
    ]),
  ].join("\n");
}

/** Replace an agent file's frontmatter permission block, preserving its body. */
export function updateAgentFile(text: string, agent: AgentName): string {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) throw new Error(`${agent}: missing frontmatter`);
  const front = match[1];
  const permissionsAt = front.indexOf("\npermissions:");
  if (permissionsAt < 0) throw new Error(`${agent}: missing permissions`);
  const before = front.slice(0, permissionsAt);
  const nextFront = `${before}\n${renderPermissions(agent)}`;
  return `---\n${nextFront}\n---\n${text.slice(match[0].length)}`;
}
