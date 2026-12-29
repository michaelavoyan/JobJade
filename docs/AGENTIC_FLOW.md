# Agentic Delivery Flow

![JobJade agentic delivery flow: build, orchestrate, review, mission specialists, human merge gate](agentic-flow.svg)

> The diagram is animated. Open [`agentic-flow.svg`](./agentic-flow.svg) directly
> in a browser if your Markdown viewer renders it as a static image.
>
> [`AGENTS.md`](../AGENTS.md) is authoritative for the binding rules. This page
> is the visual onboarding overview.

This document describes how changes move through JobJade's delivery workflow:
one implementing agent, persisted run state, an independent project architect
and code reviewer, mission specialists, and a human merge gate.

## Actors

| Actor | Where | Role | Can change the repo or GitHub? |
|---|---|---|---|
| `build` (implementer) | Primary session | Team lead: clarifies tasks, implements/integrates, tests, commits, pushes, calls orchestrator tools, fixes review blockers | Yes |
| `developer` (scoped helper) | `.opencode/agents/developer.md` | Implements a delegated task from a handoff brief in an isolated worktree, runs allowlisted tests/typecheck/build and read-only git checks, reports files/commands/results | Scoped edits only; leaves changes uncommitted; no commits, pushes, merges, tags, network or secrets |
| `github-agent` (GitHub-hosted failure responder) | `.opencode/agents/github-agent.md` | Runs in `.github/workflows/github-agent.yml` every 15 minutes on a GitHub runner, investigates a failed operational workflow, and edits a fix; a separate secret-free job validates `npm test`/`npm run test:ui` and a clean publish job opens a draft PR or diagnosis issue | Scoped edits only (including `.github/**`); no repository-code execution while the model key is present; workflow owns patch transfer, commit, branch push, draft PR and issue; never merges, tags, pushes to main or reads secrets |
| `agents-orchestrator` | `.opencode/plugins/agents-orchestrator/` | Stores run state, starts child sessions, routes follow-up rounds; `open_pr` creates PRs via `gh` | GitHub PR creation only; no repo edits, commits, pushes, merges or tags |
| `code-reviewer` (project architect) | `.opencode/agents/code-reviewer.md` | Reviews correctness and owns architecture/design: SOLID, abstractions, separation of concerns, provider ownership, boundaries, dependency direction, placement, consolidation and consistency against the task and acceptance criteria | No — file reads plus allowlisted read-only git commands |
| `security-reviewer` | `.opencode/agents/security-reviewer.md` | Reviews trust boundaries, secrets, permissions, CI and network safety | No |
| `docs-reviewer` | `.opencode/agents/docs-reviewer.md` | Checks docs and instructions against implementation | No |
| `release-auditor` | `.opencode/agents/release-auditor.md` | Checks versioning, release notes, scope and tags | No |
| `production-tester` | `.opencode/agents/production-tester.md` | Runs read-only checks against `https://jobjade.com` | No |
| User | Primary conversation | Grants merge approval and decides releases | Yes |

Only the primary `build` session may call orchestrator tools. A specialist
caller is rejected before that workflow reads git metadata or files.

## The loop

```mermaid
flowchart LR
  B["build: implement, test, push"] --> O["open_pr"]
  O --> R["project architect (code-reviewer): fresh read-only session"]
  R -->|"APPROVE"| S["specialist missions"]
  R -->|"REQUEST_CHANGES / NEEDS_INFO"| B
  S -->|"blockers"| B
  S -->|"all green"| U["user: explicit merge approval"]
  U --> M["merge to main; release tag → deploy; live health"]
```

The orchestrator does not auto-loop and does not parse verdicts. The
implementer drives every round:

1. **Implement.** Work on a short-lived branch, run the relevant tests and
   checks, commit, and push the branch.
2. **Open the PR.** Call `open_pr({ title, body, task })` instead of shell
   `gh pr create`. The tool currently supports base `main` only. It creates the
   PR, persists review state, and starts a fresh `code-reviewer` (project
   architect) child session with the task and acceptance criteria. Draft PRs
   and `review: false` store a `skipped` state without starting a session.
3. **Review.** The project architect and code reviewer work locally and
   read-only. They have no `gh`, GitHub comments, edits, commits, pushes,
   merges, test execution, web access, or subagents. They inspect the diff,
   code, tests, docs, and architecture using `read`, `grep`, and `glob` file
   tools plus an exact allowlist of read-only `git` metadata shell commands,
   and return `APPROVE`, `REQUEST_CHANGES`, or `NEEDS_INFO` with evidence.
4. **Fix and repeat.** On `REQUEST_CHANGES` or `NEEDS_INFO`, the implementer
   fixes the blocking items, pushes to the PR branch, and calls
   `request_pr_review({ url, message })`. This continues the same reviewer
   session with the next round number. Repeat until the reviewer returns
   `APPROVE` with nothing left to fix. There is no fixed round cap; stop only
   on approval or when the user escalates an unresolved disagreement.
5. **Run specialist missions as needed.** Security, docs, release, and
   production checks are separate calls on the same runtime. Each mission keeps
   its own session and key, and follows up with `message` until it reports no
   remaining blockers.
6. **Ask the user.** Reviewer and specialist approval is a quality gate, not
   merge authorization. Present the final summary and wait for explicit user
   approval before merging.
7. **Merge and ship.** Merge the approved PR to `main` after required CI is
   green. A merge does not deploy. When the change is a release (version bump
   and release notes), push the `v*` tag from `main`; the tag triggers the
   `release` and `deploy` workflows. Verify the workflow runs are green, the
   release page renders, and `/api/health` reports the expected release.

## Architecture stewardship

The `code-reviewer` acts as the project architect in every review round, not
only as a line-level reviewer. Architecture violations are blocking
`REQUEST_CHANGES` findings. The review checks:

- **Design best practices.** Enforce SOLID, separation of concerns,
  dependency inversion through explicit abstractions, DRY/single source of
  truth, composition over inheritance, narrow interfaces and simplicity.
  Provider hosts, response shapes and identity rules belong in provider
  modules; generic orchestration depends on abstractions or registries, never
  concrete providers. For UI/React changes also enforce feature/domain
  boundaries, composition/hooks, correct state ownership (TanStack Query,
  URL, local, Zustand selectors), network/AbortSignal boundaries, runtime
  validation at untrusted edges, worker/leaf/virtualization/code splitting
  where justified, strict discriminated-union types, accessibility semantics,
  and unit/component/real-browser coverage. Existing bad patterns are not
  precedent: if the change copies, extends or touches one, require refactoring
  the cause in the change or a small preparatory change. Defect fixes close
  gaps with tests or mechanical guards. Design-practice violations are
  blocking.
- **Boundaries and placement.** Respect the package responsibilities, allowed
  dependency graph, and "Where new code goes" rules in `AGENTS.md`: no domain
  rules in `server/`, `storage/`, `worker/`, or `cli.ts`; `shared/` imports
  only its own files; `ui/` imports only itself and `shared/`; `index/` imports
  only itself and `shared/`; `web/` never imports `server/` or `worker/`; only
  entry points import `server/` or `ui/`.
- **Consolidation and consistency.** Keep one canonical implementation per
  concept: no duplicate parallel subsystems, utilities, types, schemas, routes,
  or prompts, and no competing sources of truth. Reuse existing seams instead
  of copy-pasting layers.
- **No architectural erosion.** `tests/structure.test.ts` and related checks
  must still enforce the rules. An intentional boundary change updates
  `AGENTS.md`, tests, and docs deliberately; weakened or deleted structure
  checks are never accepted as a shortcut.
- **Contracts and migration.** Shared DTOs stay in `src/shared/api.ts` when
  used by both sides, schema changes use expand/contract, and incomplete
  behavior is flagged per `AGENTS.md`.

The reviewer reports an explicit architecture assessment with each verdict:
boundaries, placement, dependency direction, consolidation/duplication,
consistency with `AGENTS.md`, and drift risk.

## Specialist missions

| Tool | Agent | Default key | Verdicts | Boundary |
|---|---|---|---|---|
| `request_pr_review` | `code-reviewer` (project architect) | PR URL | `APPROVE`, `REQUEST_CHANGES`, `NEEDS_INFO` | Local read-only; file tools plus exact git metadata shell commands; owns architecture review |
| `security_review` | `security-reviewer` | Current branch or `detached@sha` | `APPROVE`, `REQUEST_CHANGES`, `NEEDS_INFO` | Local read-only; file tools plus the same git-only shell allowlist |
| `docs_review` | `docs-reviewer` | Current branch or `detached@sha` | `APPROVE`, `REQUEST_CHANGES`, `NEEDS_INFO` | Local read-only; file tools plus the same git-only shell allowlist |
| `release_audit` | `release-auditor` | Package version from `package.json` | `APPROVE`, `REQUEST_CHANGES`, `NEEDS_INFO` | Local read-only; file tools and read-only git plus tag inspection commands |
| `production_test` | `production-tester` | Current branch or `detached@sha` | `PASS`, `FAIL`, `NEEDS_INFO` | Read-only production checks via two exact scripts only |

Manual slash commands (`/review-pr`, `/security-review`, `/docs-review`,
`/release-audit`, `/production-test`) remain as fallbacks.

### Production mission safety

`production_test` runs `scripts/health-check.ts` and
`scripts/production-smoke.ts` against the canonical `https://jobjade.com`
origin. The tester has no `webfetch`, no `websearch`, no edit or subagent
permission, and shell access limited to the exact script commands. The browser
smoke path:

- rejects non-GET requests, off-origin requests, and unknown API endpoints;
- allows only safe same-origin API reads (`/api/health`, `/api/geo`,
  `/api/companies`);
- sets DNT/GPC and blocks service workers so interception cannot be bypassed;
- never uploads CVs, writes data, starts runs, or triggers paid provider calls.

Because the scripts execute branch code under Node, run this mission only from
a trusted checkout.

## State and session keys

Each run is persisted under:

```text
orchestrator:<repo-hash>:<workflow>:<key>
```

Keys are workflow-specific:

- `pr-review` — PR URL.
- `release-audit` — package version.
- `security-review`, `docs-review`, `production-test` — branch, target, or
  explicit scope; default follow-ups resolve the current branch, fall back to
  `detached@sha`, or, if git metadata is unavailable, the literal `current`.

A state stores the workflow, key, agent, parent session, child session, round
count, status, timestamps, task, and any workflow metadata. Core identity and
lifecycle fields are written after metadata so a metadata update cannot
overwrite them.

Continue an existing run with `message`. The runtime reuses the stored child
session and increments the round count. A new commit on the same branch keeps
the same default key, so default follow-ups stay on the same reviewer session.
Pass an explicit new scope, version or branch when starting a genuinely fresh
run.

Before continuing or starting a PR review run, `request_pr_review` verifies the
checked-out branch against the stored PR branch and rejects `main`, detached
HEAD, or any mismatch. The same check applies to stored `skipped`,
`review_failed`, and active states.

## Permission model

All agent frontmatter permissions are generated from `scripts/agent-policy.ts`
by `scripts/sync-agent-permissions.ts`; `npm run check:agents` and the agent
tests fail on drift (`npm run sync:agents` regenerates them).

Every specialist, the developer agent and GithubAgent deny:

- `subagent`, `webfetch` and `websearch` everywhere;
- root `runs/**` and `out/**`; root and nested `.env*`, `.dev.vars*`,
  `.wrangler`, and `config`; home-local credentials and state under `.ssh`,
  `.config/gh`, `.config/opencode`, `.local/share/opencode`, `.aws`,
  `.git-credentials`, `.netrc`, `.npmrc`, `.config/gcloud`,
  `Library/Keychains`, and `graphify-out`; `/proc` and `/sys`; and
  `.git/config`;
- shell access by default, followed by an exact allowlist with no wildcards.

Specialists also deny `edit` everywhere. Reviewer shell allowlists contain only
named read-only git commands. The production tester shell allowlist contains
only the two Node scripts, both the `scripts/...` and `./scripts/...` forms,
with `--no-browser` allowed only for `production-smoke.ts`.

The developer and GithubAgent are the narrow edit-capable exceptions. The
developer may edit only `src/**`, `tests/**`, `docs/**`, `scripts/**`,
`seeds/**`, `templates/**` and `README.md`, with an exact shell allowlist of
read-only git inspection plus named npm test/build/check scripts. GithubAgent
has the same edit paths plus `.github/**` so it can fix workflow failures, but
its shell allowlist is only read-only git inspection: validation runs in a
separate secret-free job without the model key. Both deny npx, arbitrary
node/node-test arguments, package.json edits, git mutations and `gh`. Tests
assert the baseline denies, absence of web/subagent allows, exact shell
allowlists, generated policy equality, forbidden-command guards and the
standing implementation instructions.

## Example sequence

```text
build:
  git checkout -b fix/example
  npm test
  git commit -am "fix: ..."
  git push -u origin fix/example
  open_pr({ title: "fix: ...", body: "...", task: "..." })

project architect: REQUEST_CHANGES -> blocking item

build:
  # fix item, test, commit, push
  request_pr_review({ url, message: "Fixed item in <sha>. ..." })

project architect: APPROVE

build:
  security_review(...)   # APPROVE
  docs_review(...)       # APPROVE
  release_audit(...)     # APPROVE
  production_test(...)   # PASS

build:
  # present summary; wait for explicit user approval
  # merge PR to main
  # if version changed: push v* tag from main (triggers release + deploy)
  # verify workflow runs, release page and /api/health
```
