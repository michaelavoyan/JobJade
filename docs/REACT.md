# The React page — architecture and migration record

> **Status:** implemented. The React components live in `src/ui`; the
> local-first site in `src/web` assembles and deploys them. Build, storage and
> hosting are in [`WEB.md`](./WEB.md); this document records the React
> architecture and the migration to it.

The page used to be three plain files — `index.html`, `style.css` and an
886-line `app.js` that manipulated the DOM by hand. It worked. It also grew
streaming output, optimistic updates, a four-step wizard, a hidden-jobs panel
and a learning review, which is a state machine written by hand. This document
says what replaced it, what the replacement costs, and how the swap was done
without a flag day.

---

## 1. What changed

| Before | After |
|---|---|
| plain files, no build | Vite build to `dist/web` |
| DOM built and patched by hand | React components |
| data fetched ad hoc, refreshed by rewriting the page | one query cache with explicit invalidation |
| toast and run state in module variables | two small Zustand stores |
| tests evaluated `app.js` in jsdom | Testing Library against components |

**Goal:** the same product, made maintainable at the point where the page had
become a hand-written state machine.

**Non-goals:** a router, server-side rendering, a component library, theming,
internationalisation, or moving business logic into the browser. At the time
the server owned the data; the later local-first site moved the engine into a
worker (see [`WEB.md`](./WEB.md)). React still only renders and collects input.

---

## 2. Rules

Written into `AGENTS.md` before the first React commit:

- `src/ui/` holds the React components; `src/web/` is the entry and worker,
  built by Vite to `dist/web/`.
- `dist/` is gitignored. CI and the deploy workflow build the site.
- `src/ui/` may import its own files and shared types and browser-safe helpers
  from `src/shared/`; never server or engine code.
- `src/web/` may use the engine and storage; it never imports the server.
- One screen, so no router.

`DECISIONS.md` 12 (“No build step”) now applies to Node code only; decision 26
records the page's build and what would reverse it.

---

## 3. Structure

```
src/
  shared/api.ts            request/response DTOs, imported by both sides
  shared/env.ts            .env parsing shared by Settings import and Node loadEnv
  ui/
    index.html             Vite entry
    main.tsx               QueryClient + <App/>
    App.tsx
    analytics.ts           optional cookieless funnel events
    storage.ts             browser storage helpers
    theme.ts               appearance: system, light or dark
    api/client.ts          the only place that calls fetch; validates JSON and forwards AbortSignal
    state/
      queries.ts           keys, profile write scopes, defaults, invalidation set
      run.ts               the live run
      results.ts           whether the scored cards predate the current CV
      debug.ts             diagnostics: on only for the owner's address
      guide.ts             How it works popup open state
      privacy.ts           whether the privacy notice is open
      terms.ts             terms dialog
      support.ts           support card/prompt and enabled flag
      toast.ts             one toast with optional Undo
    run/
      session.ts           one EventSource session per page
    hooks/
      useBusy.ts           disables conflicting controls during writes/runs; a scope keeps its own save live
      useQueuedSave.ts     serializes/coalesces fast local writes with rollback
      useDebouncedValue.ts delays fast-changing inputs (Matches, HiddenPanel)
      useFeedback.ts       optimistic decision, rollback, Undo
      useDecisions.ts      hidden rows, free-text search, restore, stage change
      useLearning.ts       learning read and constraint writes
      useProfileMutations.ts  CV, market, regions, remote-abroad, interests
      useRunStream.ts      run start/stop wiring
      useElapsed.ts        ticking timer for the run panel
      useMasonry.ts        row spans so cards flow under the wizard
      useScrollRestoration.ts  restores the page scroll position
    components/
      Header.tsx           title, status, language menu, Settings
      Footer.tsx           copyright, version, links and dialogs
      BrandMark.tsx        the shared vector mark
      Guide.tsx            inline guide, on-demand dialog and gate
      progressText.ts      plain progress and stage sentences
      Privacy.tsx          Privacy notice dialog
      Terms.tsx            Terms dialog
      Support.tsx          support dialog and prompt
      SupportHeart.tsx     support heart icon
      Toast.tsx
      RunControls.tsx      Find jobs / early search and live status
      RunPanel.tsx         page-level progress, Stop and elapsed timer
      ProgressPanel.tsx    stage-by-stage panel for a run and a CV read
      SearchDiagnostics.tsx  owner diagnostics panel
      SettingsDialog.tsx   settings sections, import/export/clear
      SettingsPanel.tsx    the key fields (autosaved) and .env import
      ResetDialog.tsx      the destructive confirmation
      Loading.tsx          skeleton placeholders
      Dialog.tsx           accessible modal primitive: trap, Escape stack, focus restore, backdrop
      LanguageMenu.tsx     header language picker
      wizard/              CvStep, FieldStep, MarketStep, InterestsStep, Wizard,
                           HowItWorks
      matches/             Matches, JobCard
      hidden/              HiddenPanel, HiddenRow, MatchedText
      learning/            LearningPanel, ConstraintRow
    i18n/                  en, he, ru, ka dictionaries
    styles.css             the two theme palettes and all component styles
src/web/                   the browser worker, bridge and site entry
dist/web/                  build output, gitignored
vite.web.config.ts
```

Feature folders do not import each other's internals. `App` composes the
`hidden` and `learning` panels into `Matches` as children, keeping the results
layout intact without coupling sibling features.

---

## 4. Runtime

```
development                         production
────────────                        ──────────
IS_SETTINGS_ON=true npm run dev:web  :5174   IS_SETTINGS_ON=true npm run build:web
  worker + HMR                        any static host with COOP/COEP
  browser storage                     dist/web
```

The API shapes did not change: the site maps the same routes to the worker.
The optional local server keeps the HTTP origin guard and SSE contract for the
CLI path; the static root there is `dist/ui`.

---

## 5. State management

The decision is **which state belongs to whom**:

| Kind | Owner | Tool |
|---|---|---|
| server data (jobs, decisions, learning, state) | the database | TanStack Query |
| a live run (SSE) | the session | Zustand |
| small UI flags (dialog, guide, diagnostics, toast) | the session | Zustand stores |

| form input not yet saved | the component | `useState` |

No state is duplicated: the browser caches what the server returns and
invalidates it after a mutation. The database stays the source of truth.

### 5.1 Queries

```ts
keys = {
  state: ["state"],
  settings: ["settings"],
  jobsRoot: ["jobs"],
  jobs: (min = MIN_DISPLAY_SCORE, q = "", remote = false, hybrid = false) =>
    ["jobs", min, q, remote, hybrid],
  decisions: ["decisions"],
  decisionSearch: (query: string) => ["decisions", "search", query],
  learning: ["learning"],
}
```

Defaults: `staleTime: 0` (the API sends `no-store`), `gcTime: 5 min`,
`retry: 1`, `refetchOnWindowFocus: true`. `state` also polls every 20 seconds,
replacing the old `setInterval`; `jobs` keeps the previous page while a new
threshold loads. Queries pass React Query's `AbortSignal` into `api.getState`,
`api.getJobs`, `api.getDecisions`, `api.searchDecisions`, `api.getLearning` and
`api.getSettings`, so
unmounting or cancelling a query cancels its fetch. Every client response passes
through the shared runtime validators in `shared/api-validate.ts`; malformed
JSON or payloads fail as typed `ApiError` kinds (`invalid-json`,
`invalid-payload`, alongside HTTP failures) so queries and mutations surface a
handled error rather than reaching the UI with corrupt data. All requests use
one transport helper with the timeout policy in `API_TIMEOUTS` (reads 30 s,
uploads 120 s, import/export 60 s, analytics 5 s), composing the caller's
`AbortSignal` with the timeout. `api.sendAnalytics` is the analytics transport,
keeping the POST behind the client with `keepalive` and the five-second timeout
(`analytics.ts` never calls `fetch` directly).

### 5.2 Invalidation

One helper, `invalidateAfterDecision`, names what a decision touches: `jobs`,
`decisions`, `learning`, `state`.

| Mutation | Invalidates |
|---|---|
| feedback, undo, restore all, finished run | jobs, decisions, learning, state |
| constraint confirm / reject | `learning` |
| CV, market, interests | `state` |
| regions, remote-abroad | `state`, `jobsRoot` |
| settings save / .env import | `settings`, `state` |

**Optimistic edits with rollback where needed.** A decision removes the card
and prepends the hidden row before the server answers, offers Undo in the
toast, and restores the snapshot with a fixed failure message on failure. Area
and interest chips stay live while `useQueuedSave` serializes and coalesces
writes to the newest value, rolling back to the last saved value on failure;
the interest field also keeps focus while chips are added. Restoring hidden
rows is not optimistic: the list updates after the refetch, with no busy
indicator. Hidden-panel search uses `useDebouncedValue`, `useDecisions` for the
full count and `useDecisionSearch` for `GET /api/decisions?q=` hits with match
evidence; `MatchedText` renders server-provided `{ text, matched }` segments as
text plus `<mark>` (never HTML), `HiddenRow` shows title/company highlights and
bounded context snippets for note/location/description/stage when they explain
uncovered query terms, and `HiddenPanel` announces `Showing {shown} of {total}
hidden` on successful non-empty searches. `decisionSearch` keys share the `["decisions"]`
prefix so `invalidateAfterDecision` refreshes both the full and searched lists. Constraint decisions disable their action buttons until the
save settles and report failure in a toast rather than toggling optimistically.

### 5.3 Stores

```ts
// run.ts
{ status, startedAt, progress, phase, stage, counters, foundCompanies, earlySearch,
  label, summary, kind, start(label), setProgress(value), setPhase(value),
  setStage(name), addBatch(value), addCompanies(names), setEarlySearch(value),
  log(line), finish(message, summary, bad), fail(message) }
// progress = { stage: "directory" | "collect" | "score", done, total, found?, postings? }

// toast.ts
{ toast: { message, undo?, note?, kind? } | null, show(toast), dismiss() }

// guide.ts
{ show, open(), close() }
```

Selectors keep an SSE log line from re-rendering the job list. Context was
rejected because every event would re-render every consumer; Redux because
there is no time travel, middleware or shared domain state to justify it.

### 5.4 The run stream

The stream lives outside React in `src/ui/run/session.ts` (one per page, survives dialog/component unmount). Events:

```
run(url, label, describe) → EventSource
  stage     → setStage(name), clear stale progress
  progress  → structured {stage, done, total, found?, postings?}
  batch     → add counters + coalesced invalidate jobsRoot
  companies → append newly found company names (capped in the panel)
  log       → label (shown only in debug view)
  done      → close, describe(done), invalidate afterRun
  error     → close, "Connection lost — try again."
```

Every SSE payload is parsed and validated (`parseRunLog`, `parseRunProgress`,
`parseRunStage`, `parseRunBatch`, `parseRunCompanies`, `parseRunDone`); malformed
events are ignored, and an unreadable `done` event fails the stream instead of
applying partial state.

Visitor status renders `progressLine ?? stageLine`; the run panel adds outcome steps, a real `done/total` progress bar, found company names and the early-search action. The elapsed timer lives in the run panel, not the inline status. The store is reset to idle in test setup between cases.

### 5.5 Dependencies

Runtime: `react`, `react-dom`, `@tanstack/react-query`, `zustand`, plus
browser-engine packages `yaml`, `fflate`, `unpdf`, `@sqlite.org/sqlite-wasm`,
`@noble/hashes` and `path-browserify`. Everything else is dev-only (Vite,
Vitest, Testing Library, Playwright, types).

---

## 6. Components

```
App
├─ Header                 title, CV file name, status pill, Settings
├─ main (board grid; useMasonry spans on desktop)
│  ├─ Wizard
│  │  ├─ CvStep           upload, drag-and-drop, read status
│  │  ├─ FieldStep        read-only plan target and tracks
│  │  ├─ MarketStep       country, currency and period
│  │  ├─ InterestsStep    chips: comma, Enter, blur, backspace
│  │  └─ SearchRun        Find jobs / Start setup, live status, early search
│  └─ Matches            accepts children at the results boundary
│     ├─ results-top      heading, Search, min fit (blank at 20 floor), Remote, Hybrid, hint
│     ├─ JobCard[]        score band, reasons, flags, Applied/Skip tints
│     ├─ HiddenPanel → HiddenRow[]     (supplied by App)
│     └─ LearningPanel → ConstraintRow[] (supplied by App)
├─ Footer                 copyright, How it works, Privacy, Terms, License
├─ RunPanel               page-level progress and Stop
├─ GuideGate              on-demand guide dialog + reopen
├─ PrivacyGate, TermsGate, SupportGate, SupportPrompt
└─ Toast
```

The learning panel sits in the results column. State is read by containers and
passed down; presentational components receive data and callbacks.

---

## 7. Styling

`src/ui/styles.css` holds the two token palettes, the board masonry grid, the guide/settings dialogs, card bands and key tints. No CSS-in-JS, Tailwind or component library.

---

## 8. Testing

| Layer | Runner | Notes |
|---|---|---|
| engine, server, storage | `node:test` | offline; the Node suite |
| components and hooks | Vitest + Testing Library | jsdom; fetch stubbed at `api/client.ts` |

The legacy suite was a parity checklist: every one of its 40 assertions was
replaced before `tests/ui.test.ts` was deleted. `npm test` builds the page,
type-checks and runs the Node suite; `npm run test:ui` runs the page's tests.

---

## 9. Build and CI

- `IS_SETTINGS_ON=true npm run build:web` → `dist/web`.
- `npm test` builds the standalone local-server UI (`dist/ui`) first via
  `pretest` because the optional API tests assert it; the site is built
  separately by CI and the deploy workflow.
- Required CI job: `npm ci && npm run check:markets`, then
  `IS_SETTINGS_ON=true npm run build:web`, `npm test` (whose `pretest` builds
  `dist/ui` once) and `npm run test:ui`; the browser job builds `dist/ui`,
  `dist/web` with `IS_SETTINGS_ON=true`, then runs `npm run test:web` and
  `npm run test:server`.
- Releases are source releases; the install builds. `dist/` is not committed.
- The `size` job in the `test` workflow measures the PR diff (excluding tests,
  docs and lockfiles), not bundle size.

Bundle budget: **300 KB** uncompressed target. The current app bundle is over 500 KB uncompressed including the engine and UI (and the worker loads separately), so it exceeds the target; the budget remains a target rather than a hard gate.

---

## 10. The migration

Every phase merged to trunk; both pages shipped behind `UI_IMPL=legacy|react`
until the last one, so `main` stayed usable and releasable throughout.

| Phase | Landed |
|---|---|
| **R0** | Vite, React, the flag, two static roots, shared package, CI build; legacy unchanged and still default |
| **R1** | DTOs, typed client, query cache, header; server payloads annotated with the shared types |
| **R2** | matches, job cards, optimistic decisions with Undo, hidden panel; bundle 265 KB |
| **R3** | the wizard steps; profile writes share one mutation key |
| **R4** | learning panel: gates, Use it, comparison, constraints; shared min-score store |
| **R5** | SSE run stream and Find jobs |
| **R6** | parity, flag removed, legacy page and its tests deleted, screenshot regenerated |

Later, the **Companies** step was removed: the URL
contract confused more than it helped, and the directory is data that the CLI
builds. The page now reads whatever boards its database holds; see
[`WEB.md`](./WEB.md).

Two defects were found by running the built page rather than by the suite:

1. **A posting scored in two tracks came back twice.** `scores` is keyed by
   posting and track; `topScored` returned both rows and `countScored` counted
   rows, so the same card appeared twice and the hint disagreed with the list.
   Fixed to one row per posting (best track) and a count of postings, with a
   store test. The legacy page had the same bug; React's duplicate keys made it
   visible.
2. **A JSX text escape rendered literally** (`\u201c` in a constraint note).
   Fixed with the characters themselves; the component test had used a regex
   that matched either way.

The last verification was a real run in Chromium against a copy of the
database, with scoring off: the stream went from the start label to the funnel,
the button came back, and no console errors appeared.

---

## 11. Out of scope

- router or multi-page navigation
- SSR or a hosted deployment
- moving scoring, filtering or any decision into the browser
- a design-system rewrite
- replacing the server API with GraphQL or tRPC

---

## 12. Rollback

There is no flag any more. Rollback is reverting the change; the API, database
and configuration were never part of it.
