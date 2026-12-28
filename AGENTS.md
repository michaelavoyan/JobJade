# JobJade — architecture rules

These are binding for every change. If a change needs to break one, the rule
changes first, deliberately, in this file.

## Engineering design principles

Best practices are the primary design rule; existing bad code is not precedent.
Apply SOLID, separation of concerns, dependency inversion through explicit
abstractions, single source of truth/DRY, composition over inheritance, narrow
interfaces and simplicity. Provider-specific details belong in provider modules;
generic orchestration depends on abstractions or registries, never concrete
hosts, response shapes or provider rules.

When a change touches or extends a pattern that violates these principles,
refactor the cause in the same change or as a small preparatory change instead
of copying it. A defect fix closes the gap with a regression test or a
mechanical guard where practical. The independent architecture reviewer must
block (`REQUEST_CHANGES`) on violations of these principles, including
pre-existing patterns the change extends, and must not accept convention or
prior code as justification.

## Frontend and React practices

These apply to UI changes; the local-first Vite SPA and engine worker remain
the architecture, so do not add Next.js, SSR or module-federation machinery
without a deliberate architecture change.

- **Feature boundaries.** Group cohesive UI behavior by domain/feature (as
  `ui/components/wizard`, `matches`, `hidden`, `learning` already do) and keep
  shared primitives in `ui/components`, `ui/hooks`, `ui/state` or `shared/`.
  Features do not import another feature's internals; expose a narrow public
  entry only when a feature genuinely needs cross-feature use. Component props
  and state types stay with their feature. Prefer one feature seam over
  copy-pasted variants; do not reorganize unrelated files merely for fashion.
- **Composition and hooks.** Prefer composition, children/slots and focused
  custom hooks over configuration-heavy components or boolean-prop sprawl.
  Keep JSX components focused on layout/rendering; put state, effects and data
  transformations in hooks/handlers. Use controlled inputs only where
  validation, formatting or cross-field sync needs them.
- **State ownership.** Server/async state belongs in TanStack Query with the
  shared query keys and explicit invalidation; URL/navigation state belongs in
  URL search params; local UI state in `useState`/`useReducer` colocated with
  its component; shared client state in Zustand through atomic selectors; static
  configuration through props/context. Do not duplicate derived state in
  effects — compute it during render — and model complex async or multi-step
  flows with discriminated unions or reducers so impossible states are
  unrepresentable.
- **Network boundary.** HTTP calls go through `src/ui/api/client.ts` or the
  engine's adapter boundary, never ad hoc inside components. Use AbortSignal
  for cancellable requests, central retry/timeout handling, runtime guards for
  untrusted external payloads, and rollback optimistic updates on failure.
- **Rendering and performance.** Push rapidly changing state into leaf
  components, offload heavy computation to the worker/off the UI thread,
  virtualize long lists and code-split heavy/route widgets where justified, and
  use transitions/deferred rendering for expensive UI. Do not add manual memo
  wrappers without a measured reason or an explicit compiler strategy; measure
  bundle and render impact. Keep accessibility semantics and keyboard behavior
  in shared/accessible primitives.
- **TypeScript and resilience.** Keep strict TypeScript, use discriminated
  unions for async/variant state, avoid `any`/unsafe casts, and type native
  element wrappers with their real DOM props. Error boundaries isolate
  independent UI regions; never inject unsanitized HTML; respect the documented
  local-first key storage model and never introduce new secret stores casually.
- **Tests.** Cover pure logic/hooks/reducers with unit tests, user flows with
  React Testing Library and accessible queries, and critical real-browser paths
  with Playwright. New behavior needs config/data validation, unit logic,
  boundary/API and UI-state/interaction coverage before it is finished.

## Layout

```
src/
  cli.ts        command entry point — the only file at the root of src/
  ui/           React components, hooks and state
  web/          the local-first site: entry, browser storage; builds dist/web
  worker/       the Cloudflare Worker: static assets and the owner-key proxy
  shared/       shared contracts, DTOs and browser-safe helpers
  server/       the optional HTTP transport and Node API adapter
  engine/       everything that decides
  index/        signed company index schema, signing, verification and public key
  storage/      SQLite and its queries
tests/          the packages, one file per module; the page in tests/react
templates/      config starting points, no personal data
dist/           the built page, gitignored
```

## Responsibilities

**`shared/`** — shared contracts, DTOs and browser-safe helpers (including the
privacy-safe Sentry transport) used by the engine, index, server, Worker, web
app and page. It imports only its own files; no Node-only APIs, storage or UI
dependencies.

**`ui/`** — React components, hooks and state. It renders what the backend
returns and collects input; it holds no business logic. It may import only its
own files and `shared/` (types and helpers) — never server, engine,
storage, worker or index code.

**`web/`** — the local-first site: the entry, the worker and the browser shims.
The worker hosts the engine against browser storage and answers the same
`/api/*` routes; `bridge.ts` maps `fetch` and `EventSource` to it. It builds to
`dist/web`, may import the engine, storage, index, UI, shared code and
templates, and never the server or Worker. SQLite lives in OPFS, config in
IndexedDB.

**`worker/`** — the Cloudflare Worker. It serves `dist/web`, relays allowlisted
ATS/feed requests in every mode, and proxies model requests in owner mode so
keys stay in Worker secrets. It may import `shared/` and its own files only. It
holds no domain logic: it forwards, it does not filter or score.

**`server/`** — the optional local HTTP transport: SSE, static files, request
validation and the Node adapter for the shared API backend in `engine/api.ts`.
It may import `engine/`, `storage/`, `shared/` and its own files. It must not
contain domain rules: no filtering, no scoring, no parsing.

**`engine/`** — everything that decides. Pipeline, discovery, ingestion,
enrichment, filtering, scoring, profile extraction, delivery, reporting, and
the shared `/api` backend (`engine/api.ts`) used by both the browser worker and
local server. It may import `storage/`, `index/`, `shared/` and its own files;
never `server/` or `ui/`.

**`index/`** — the shared company index: schema, canonical JSON, signing,
browser verification and public key. It may import `shared/` and its own files,
and is used by the engine (build) and web (verify). No UI, server, storage or
network logic.

**`storage/`** — the database and its queries. It stores what the engine gives
it and returns rows. It must not contain business rules. Under `src/`, SQL lives in
`src/storage/db.ts`; the only explicit exceptions are `engine/aggregation/catalog.ts`
(standalone build-time catalog) and `web/shims/sqlite.ts` (browser SQLite
adapter), enforced by `tests/structure.test.ts`. Read-only operator queries in
`scripts/` are outside that runtime boundary.

**`cli.ts`** — argument parsing and command dispatch. Thin: it calls the engine
and prints results.

## Allowed dependencies

```
web ──▶ engine ──▶ storage
 │        │
 │        ├──▶ index ──▶ shared
 │        ├──▶ shared
 │        └──▶ engine/types.ts
 ├──▶ index
 ├──▶ storage
 ├──▶ ui
 ├──▶ templates
 └──▶ shared

server ──▶ engine ──▶ storage        (optional: CLI and HTTP tests)
server ──▶ storage
server ──▶ shared
worker ──▶ shared
```

- `shared/` imports only its own files.
- `index/` imports only its own files and `shared/`.
- `engine/` may import `storage/`, `index/`, `shared/` and its own files; never
  `server/` or `ui/`.
- `storage/` may import `engine/types.ts`, `engine/util.ts` and its own
  `db.ts` only. It must not import enrich, filter, score or anything else with
  behaviour.
- `server/` may import `engine/`, `storage/`, `shared/` and its own files; it is
  optional.
- `worker/` may import `shared/` and its own files only.
- `web/` may import `engine/`, `storage/`, `index/`, `ui/`, `shared/`,
  templates and its own files; never `server/` or `worker/`.
- `ui/` imports only its own files and `shared/`; it is never server, engine,
  storage, worker or index code.
- Nothing imports `server/` or `ui/` except the entry points.

`tests/structure.test.ts` enforces this mechanically. A violation fails the
suite.

## Where new code goes

| Adding | Goes to |
|---|---|
| A new job source | `engine/ingest/<name>.ts`, registered in `engine/ingest/index.ts` |
| A new filter rule | `engine/filter/<rule>.ts` (`location.ts`, `prefilter.ts`, `title.ts`) and its caller under `engine/run/` or `engine/ingest/` as appropriate |
| A new starter field preset | `engine/fields.ts`, one entry |
| A new scoring rule or prompt change | `engine/score/` |
| A new screen or control | `src/ui/components/` and, if it needs data, a route in `src/shared/api-routes.ts` with its handler in `src/engine/api.ts` |
| A request or response shape | `src/shared/api.ts`, imported by both sides |
| A new LLM provider wire adapter | `src/shared/providers.ts` metadata and `src/shared/llm-wire.ts` adapter |
| A new provider host, ATS route, feed proxy contract or CSP origin | `src/shared/provider-directory.ts` and `src/shared/provider-proxies.ts`; the Worker and security headers consume them |
| A provider health check, seed validator, API URL builder or board mapper | That provider module under `src/engine/ingest/`, registered in `src/engine/ingest/provider-registry.ts` |
| A provider scheduler limit or host cap | Provider descriptor registered in `src/engine/provider-limits.ts` |
| A new `/api` route | `src/shared/api-routes.ts` plus its handler in `src/engine/api.ts` |
| A new table or query | `src/storage/db.ts` |
| A new command | `src/cli.ts` plus a script in `package.json` |

## Conventions

- Node code runs directly on Node: no build step, no bundler, no transpiler.
  The page is the exception: React + Vite, built to `dist/web` and gitignored.
  The optional local server still builds its standalone page to `dist/ui`;
  `./start.sh` does that and refuses to start without it.
- Dependencies stay few. A new dependency needs a reason in the PR.
- The page never manages companies and has no manual add-company control.
  Companies enter through discovery, the signed index or Import; the CLI
  `discover` command and shared add-company seam are operator tooling only.
  Do not add company-adding UI without deliberately changing this rule.
- `config/`, `.env`, `runs/` and `out/` are gitignored. Nothing personal ships.
- Every post starts at the directory in the database, never a file in the repo.
- Tests are offline by default: no network, no model calls.
- Every new implementation ships with full test coverage: config/data
  validation, unit logic, boundary/API routes, UI states and interactions, and
  a real-browser smoke path where practical. Do not report an implementation as
  finished with an untested path.

## Public content

The repository is public. Never put a real employer or customer name in
documentation, screenshots, examples, tests, commit messages or pull-request
text. Use **Example Name** and **example name**. Integration providers (ATS
platforms, feeds and model vendors) are named only where a document cannot be
accurate without them.

## Delivery review workflow

The independent project architect and code reviewer role is defined in
`.opencode/agents/code-reviewer.md` (`code-reviewer` subagent); `/review-pr`
launches it manually from the UI.
`.opencode/plugins/agents-orchestrator/` is the generic orchestration runtime
(`runtime.js`: run state, child sessions, rounds) with mission workflows under
`workflows/`; `workflows/pr-review.js` provides `open_pr` and
`request_pr_review`.

Before asking the user for merge approval on an implementation PR:

1. Create the PR with `open_pr({ title, body, task })` instead of shell
   `gh pr create`. It creates the PR, stores its review state, and starts a
   fresh `code-reviewer` child session with the original task/acceptance
   criteria. It skips automatic review for draft PRs or `review: false`.
   Never pass the implementation conversation, rationale or draft defense.
2. If the PR was created outside OpenCode or review failed to start, call
   `request_pr_review({ url, task })` after checking out the PR branch;
   `/review-pr` remains the manual UI fallback. `open_pr` currently supports
   base `main` only.
3. The project architect and code reviewer work locally and read-only: no
   `gh`, GitHub comments, edits, commits, pushes, merges or test execution.
   They inspect the diff, code, tests, docs and architecture through restricted
   read-only git metadata and file reads, and return `APPROVE`,
   `REQUEST_CHANGES` or `NEEDS_INFO` with evidence. They own architectural
   integrity and block on design-practice violations (SOLID, separation of
   concerns, dependency inversion/abstractions, provider-specific logic outside
   provider modules, copied bad patterns), broken package boundaries or
   dependency direction, misplaced code, duplicate or parallel implementations,
   weakened structure tests, or architecture changes that are not deliberate
   and documented. They cannot run branch code; implementers run tests and
   report results.
4. On `REQUEST_CHANGES` or `NEEDS_INFO`, fix the blocking items and push to the
   PR branch, then call `request_pr_review({ url, message })` to send the next
   round to the same reviewer session. Repeat until the reviewer returns
   `APPROVE` with nothing left to fix; there is no fixed round cap. Escalate
   only on unresolved disagreement or a user decision.
5. Code reviewer approval is a quality gate, not merge authorization. Present
   the final summary to the user and wait for explicit approval before merging.

### Specialist missions

The same runtime and iterative read-only workflow serve additional specialists:

- `security_review({ target?, task?, message? })` — starts or continues the
  `security-reviewer` agent (`.opencode/agents/security-reviewer.md`). `target`
  keys the persisted run (default `current`, resolved to the current git branch
  or `detached@sha`); `/security-review` is the manual UI fallback.
- `release_audit({ version?, task?, message? })` — starts or continues the
  `release-auditor` agent (`.opencode/agents/release-auditor.md`).
  `version` keys the run (default: actual version from `package.json`);
  `/release-audit` is the manual fallback.
- `docs_review({ target?, task?, message? })` — starts or continues the
  `docs-reviewer` agent (`.opencode/agents/docs-reviewer.md`). `target` keys the
  run (default `current`, resolved to the current git branch or `detached@sha`);
  `/docs-review` is the manual fallback.
- `production_test({ scope?, task?, message? })` — starts or continues the
  `production-tester` agent (`.opencode/agents/production-tester.md`) for
  read-only checks of `https://jobjade.com` via `scripts/health-check.ts` and
  `scripts/production-smoke.ts`; `scope` keys the run (default current git
  branch or `detached@sha`), `/production-test` is the manual fallback. It
  returns `PASS`/`FAIL`/`NEEDS_INFO`, never uploads CVs, writes data, starts
  runs or triggers paid provider calls, and must run only on a trusted
  checkout because the scripts execute branch code.

Each workflow persists state under
`orchestrator:<repo-hash>:<workflow>:<key>` and reuses the same session for
follow-up messages. Keys are workflow-specific: PR URL for `pr-review`, package
version for `release-audit`, and branch/target/scope for the other missions.
The orchestrator does not auto-loop or parse verdicts: the implementer calls
the tool again with `message` after each fix and repeats until the specialist
reports no remaining blockers — `APPROVE` for reviewers and `PASS` for
`production-tester` — with no fixed round cap. A new commit on the same branch
keeps the same default branch key, so default follow-ups continue the same
session. Pass an explicit new scope, version or branch when starting a
genuinely fresh run. Specialist agents never edit files, commit, push, tag or
merge, and only the primary `build` session may call orchestrator tools.
`open_pr` is the orchestrator tool that creates the PR with `gh` (base `main`
only); the implementer still pushes the branch before calling it. Specialist
approval never replaces user approval.

### Developer subagent

`.opencode/agents/developer.md` is the scoped implementation helper launched by
the primary `build` session with a handoff brief in an isolated worktree. It
may edit only source, tests, docs, scripts, seeds, templates and `README.md`,
run the exact allowlisted test/build and read-only git commands, and must leave
changes uncommitted. It cannot read `.env*`, `config/`, `runs/`, `out/` or
credentials, use network tools/subagents, edit `package.json`, or commit, push,
merge, tag, change branches or call `gh`. The `build` session remains team lead
and integrates all work after review.

## Branching and delivery (trunk-based)

`main` is the trunk. It is always releasable. Work that is not ready to face
users ships dark behind a flag, not on a branch.

- **Short-lived branches.** One branch, one concern, one developer (or one
  developer and their agents). Open the PR the same day; a day is the target,
  two days is the limit. Merge it and delete it.
- **No long-lived branches.** No `develop`, no release branches, no shared
  feature branches. A release is a tag on trunk, published by the `release`
  workflow.
- **Red trunk is reverted first.** Revert the change that broke it, then fix it
  forward in a new PR. Never stack new work on a red trunk.
- **Incomplete work is flagged.** New behaviour ships behind an env or config
  flag (`DISCOVER_ON_RUN`, `SCORE_SAMPLES`, `AGENT_PAUSED` are examples), with
  both paths tested. Remove the flag when the feature stops being optional.
- **Long refactors use branch by abstraction.** Add the seam in trunk, move
  callers, delete the old path — in a sequence of small changes, not one branch
  that lives for weeks.
- **Schema changes are expand/contract.** Add nullable columns and new tables,
  write both paths, migrate, then remove the old shape in a later change. Trunk
  must start against the previous database at every commit.
- **Small PRs.** One concern, roughly 400 changed lines or fewer excluding tests
  and lockfiles. Separate refactoring from behaviour changes.
- **CI is required.** `test` runs on Node 24; `test-next` runs Node 26 as an
  advisory early warning. The admin bypass is for an emergency, and an emergency
  is followed by a revert and a note, not by habit.

The full practice, mapped to this repository, is in
[`docs/TRUNK.md`](./docs/TRUNK.md).

## Secrets

- A repository secret exists only when a workflow consumes it. Nothing is
  stored "just in case".
- Jobs that use a secret run only on `workflow_dispatch`, a schedule on the
  default branch, or a `v*` tag deploy. Never on `pull_request` or
  `pull_request_target`: a fork could read the value.
- Local keys live in `.env`, which is gitignored. `.env.example` carries names
  with empty values.
- Configuration is not a secret. Model names, thresholds and paths stay in
  `.env` or YAML where a maintainer can read them.
- Rotation and incident steps are in [`docs/SECRETS.md`](./docs/SECRETS.md).
