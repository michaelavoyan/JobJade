# Roadmap: the correct run, scoring, UI and company index

**Status: all four items implemented (see Progress at the bottom).** This is
the plan of record for replacing the shortcut designs left by the incremental
work historically labeled up to v0.15.0 (a planning label, not a released
package version); the "Current state" sections describe the state *before*
each item, kept for context.

Decisions taken for this plan:

- **Budgets.** No hard cap by default; `RunOptions.budget` can set a token or
  cost ceiling, and a run that hits it stops and reports `partial`. Cost is
  always reported.
- **Company index.** Built weekly in CI, signed with Ed25519, served by the
  Worker from R2. No route lets a browser write it.
- **Prefilter.** A posting may be dropped before the model only for a
  deterministic reason: wrong country, a title the plan excludes, or a duplicate.
  Plausible titles still get a model verdict.

---

## 1. Engine run architecture

**Goal.** One explicit run model: options in, events out, bounded queues, retry
and cancellation defined per stage.

### Current state

- `pipeline.ts` reads `env()` for behaviour (historical names; later replaced
  by `RunOptions` and some removed): `SKIP_DISCOVERY`, `SKIP_COMPANY_LIST`,
  `SCORE_NEW_ONLY`, `COMPANY_LIST`, `DISCOVER_ON_RUN`, `BATCH_SIZE`,
  `LLM_CONCURRENCY`, `SCORE_SAMPLES`, `LEARNING_SHADOW`, `MIN_SCORE`,
  `COMPANY_LIST_TTL_DAYS`, `MAX_DIGEST_ROWS`. One of them (`SKIP_DISCOVERY`)
  was silently dead.
- `runFollow` runs three inline loops with `setTimeout(100)` polling and an
  unbounded `queue: Board[][]`.
- A failed batch is logged and dropped.
- Progress reaches the page as log text plus one `progress` event; the UI guesses
  the stage from that text.

### Target design

- **`RunOptions`** (no `env()` inside `pipeline.ts`):

  ```ts
  interface RunOptions {
    mode: "search" | "scan" | "follow";
    discover: boolean;
    companyList: boolean;
    scoreNew: boolean;
    batchCompanies: number;
    budget: { maxTokens?: number; maxCostUsd?: number };
  }
  ```

  CLI, web API and worker translate their inputs at the edge. Credentials stay in
  `.env`; behaviour does not.

- **`RunEvents`**: `stage(name)`, `progress({checked,total,found})`,
  `batch({companies,postings,scored})`, `log(text)`, `summary(...)`. The web
  layer maps these to SSE; the CLI prints them.
- **`BoundedQueue<T>`** with capacity 4 batches. `push` awaits when full, so the
  sweep slows down instead of growing memory. `close()`; `take()` resolves
  `undefined` when closed and empty.
- **Workers**: sweep, one collector, one scorer. Each has a contract and a retry
  policy.
- **Retry**: transient (`429`, `5xx`, network) → three attempts with exponential
  backoff and jitter, honouring `Retry-After`; permanent (`4xx`) → fail the batch,
  record it, continue.
- **Cancellation**: every request uses `AbortSignal.any([runSignal, timeout])`;
  the queue closes; workers exit at the next await; attempts already probed are
  recorded.
- **Stages as data**: `plan → collect-existing → sweep/collect/score → summary`,
  emitted as stage events.

### Files

`src/engine/pipeline.ts` splits into `run/run.ts` (orchestrator),
`run/collect-stage.ts`, `run/score-stage.ts`, `run/queue.ts`, `run/types.ts`.
`src/engine/api.ts` builds `RunOptions`; `src/cli.ts` maps flags.

### Tests

Queue capacity and backpressure; retry on 429 then success; no retry on 404;
abort mid-sweep leaves boards and attempts; a failed batch does not stop the run;
the follow run still collects the existing directory before the first batch.

### Done when

No `env()` in `pipeline.ts` decides behaviour; a full queue pauses probing; a
stopped run is resumable; failed batches appear in the summary.

**Effort:** 7–10 days.

---

## 2. Scoring pipeline

**Goal.** Spend tokens only on plausible postings, score the best first, write
scores in one place.

### Current state

- Every posting goes to the model.
- Order is insertion order, so the first visible batch is arbitrary.
- Collector and scorer both write; no budget cap.

### Target design

- **Deterministic prefilter:** country/market, plan exclusions, seniority and pay
  floors, duplicate content hash. Rejected rows go to `rejects` with a reason.
- **Priority queue:** score by cheap signal (title strength, location, recency,
  board yield) so the first batches hold the best candidates.
- **Single writer:** the collector writes `jobs`, the scorer writes `scores`,
  transactions per batch only.
- **Budget:** stop at `maxTokens`/`maxCostUsd`, mark the run `partial`, say so.
- **Batch events** carry `{scored, rejected, remaining}`.

### Files

`src/engine/filter/` (new), `src/engine/score/rerank.ts`,
`src/engine/run/score-stage.ts`, `src/storage/db.ts` (`rejects` reason codes,
`content_hash` index).

### Tests

A sales title never reaches the model; a duplicate is scored once; the highest
signal posting is in the first batch; a budget stop is reported.

**Done when** a narrow plan sends materially fewer postings to the model and the
first batch is the best set.

**Effort:** 4–6 days.

---

## 3. UI: events, not polling

**Goal.** The page reflects run state from events, not parsed text or timers.

### Current state

- `stageOf(label)` guesses the stage from log text.
- `Matches` invalidates the job list every 4 seconds while running.
- Run state is `status + label + kind`; “what is happening” is a string.

### Target design

- **State machine:** `idle → planning → collecting → scoring → done | failed |
  cancelled`, with counters `{companies, postings, scored, remaining}`.
- **SSE events:** `stage`, `batch`, `progress`, `log`, `done`. No text parsing.
- **Batch event → targeted refetch** (prefix invalidation), not a timer.
- **Accessibility:** panel is `aria-live="polite"`; Stop is reachable from every
  run.
- **Behaviour tests:** a batch event makes the card appear; a cancelled run is
  neutral; no string assertions on copy.

### Files

`src/ui/state/run.ts`, `src/ui/run/session.ts`,
`src/ui/components/RunPanel.tsx`, `src/ui/components/matches/Matches.tsx`,
`src/engine/api.ts`, `src/web/bridge.ts`.

**Done when** no code parses log text for state and no polling timer exists in
the match list.

**Effort:** 3–5 days.

---

## 4. Company index

**Goal.** One signed, centrally built index; no browser repeats a 15-minute
sweep, and no client can poison it.

### Current state

`/api/companies` is an unauthenticated Cache API entry written by any browser
that finishes a scan. It is advisory by construction.

### Target design

- **Build in CI**, scheduled weekly: directory probe plus market sweep, boards
  verified with open roles, written as a versioned artifact
  `{version, builtAt, market, boards:[{ats,ident,name,roles}]}`.
- **Sign with Ed25519** in CI; the public key ships in the app. Clients verify
  with WebCrypto before importing; tampering fails closed.
- **Serve from R2/KV**: immutable objects per version plus a pointer; Worker
  returns `{index, signature, etag}`; Cache API for hot reads. No write route.
- **Client import:** verify → validate schema and limits → upsert → search.
  Show `built <date>`; fall back to the previous index if verification fails.
- **Self-hosted:** the local-first build keeps the scan and says it has no shared
  index.

### Files

`.github/workflows/index.yml`, `src/index/` (schema, canonical JSON, sign,
verify), `src/worker/index.ts`, `src/engine/api.ts`, UI labels,
`docs/PROXY.md`.

### Tests

Signature accepted/rejected; schema limits; GET returns index + etag; POST is
gone; stale index usable and labelled.

**Done when** a new visitor imports a verified index in seconds and no browser can
write it.

**Effort:** 6–8 days plus CI/R2 setup.

---

## Sequencing

| Step | Depends on | Note |
|---|---|---|
| 1. Run architecture | — | Later items plug into options and events |
| 2. Scoring | 1 | Priority and budget need the stages |
| 3. UI events | 1 | Event types must exist first |
| 4. Company index | independent | Worker + CI; can run in parallel |

## Progress

- [x] 1. Run architecture — `RunOptions` (tuning and signal included),
      `RunEvents`, `BoundedQueue`, `withRetry`; `pipeline.ts` no longer calls
      `env()` and is now a barrel over `run/deps.ts`, `run/collect-stage.ts`,
      `run/score-stage.ts` and `run/run.ts`. Environment tuning is read once at
      the edge (`run/tuning.ts`).
- [x] 2. Scoring pipeline — deterministic prefilter with recorded reasons,
      best-signal-first ordering, one writer for scores. The token/cost budget is
      enforced by the follow orchestrator; a plain search has no cap yet.
- [x] 3. UI events — the run store carries the stage and batch counters, the
      panel maps stage names to steps, and a batch invalidates the job list.
      The 4-second poll is gone. The final event carries structured `RunProgress` (`directory`/`collect`/`score`, done/total, found/postings), the visitor status renders plain sentences, the elapsed timer lives only in the panel, and the follow run waits for the plan, collects the existing companies, then continues the sweep while new batches are collected and scored.
- [x] 4. Company index — schema, Ed25519 signing, browser verification, a
      Worker route that only reads R2, and a weekly CI build. The unauthenticated
      write route is gone. Requires the one-time bucket, key and variable setup
      in `docs/PROXY.md`; until then the route answers `{payload:null}` and the
      page scans as before.
