# Engine architecture

Diagrams only. For the reasoning see [`DECISIONS.md`](./DECISIONS.md); for the
package rules see [`../AGENTS.md`](../AGENTS.md); for learning see
[`LEARNING.md`](./LEARNING.md).

---

## 1. A run

```
   profile.yaml · market.yaml
            │
            ▼
   plan.ts ──▶ model ──▶ run-plan.json      field · tracks · segments · filters · sources
            │                              reused while its input key matches
            ▼
   engine/backup.ts ──▶ config/backups/jobs-<stamp>.db   (one, when decisions/rules change or weekly)
                                     │
                                     ▼
   directory ──▶ boards              stored boards + curated seeds; scan actions refresh names
                                     │
                                     ▼
   ingest/            adapters, one per platform, plus the global feeds
                                     │
                                     ▼
   enrich/            clean html · language · salary · city
                                     │
                                     ▼
   storage/           upsert · content-hash skip · score reuse by prompt key
                                     │
                                     ▼
   score/             prefilter · survivors scored · samples · strict JSON
                                     │
                                     ├────────▶ scores below 20 are stored, never listed
                                     ▼
   storage/           scores + variant + rule version · learning_runs
                                     │
                                     ▼
   deliver/           digest.md · telegram (optional)
                                     │
                                     ▼
   audit.ts           runs/<stamp>-<action>.json (one snapshot per command)
```

The plan comes first because everything downstream is scoped by it: which titles
are in a track, which functions are excluded, which segments narrow collection
and which filter policies apply. `engine/run/run.ts` (through the
`pipeline.ts` barrel) owns this order. Nothing else decides it. Every collaborator is injected through `PipelineDeps`, so the order
is testable without a model.

---

## 2. Entry points

```
   cli.ts                      server/server.ts        web/worker.ts
 (npm run …)                   (optional HTTP)         (the page)
      │                               │                       │
      │ direct calls                  │ Node adapter          │ browser adapter
      │                               │ + SSE                 │ + SSE
      │                               └──────────┬────────────┘
      │                                          ▼
      │                                engine/api.ts (shared /api backend)
      │                                          │
      └──────────────────────────────────────────┼──────────▶ engine/
     run/run.ts (exported via pipeline) · concurrency · discovery · discover-list/run · ingest · enrich
     filter · score · learn · profile · deliver · report · schedule
     agent/plan · agent/status · agent/execute · boards
                                                 │
                                                 ▼
                storage/db.ts (plus build-time aggregation/catalog.ts and browser web/shims/sqlite.ts)
```

The browser worker and local server use the same API backend and route contract
(`engine/api.ts`, `shared/api-routes.ts`); only transport and storage adapters
differ. The CLI remains a direct engine entry point.

---

## 3. Discovery

Name lists, registry sweeps and curated seeds all feed one directory. No search
provider or credential is involved.

```
   scan/follow                         build:index (weekly)             manual discover
   ───────────                         ─────────────────────            ───────────────
   IL: israelhightech.com              same public seeds                careers URL
   US: Wikipedia categories            + IL ICA registry window         (Greenhouse, Lever,
                                       + US USAspending/page           Ashby, Comeet, Workable, Workday)
                                       + curated Comeet/Workday seeds
        │                                   │                               │
        └───────────────────────────────────┴───────────────────────────────┘
                                            │
                                            ▼
                                   slug candidates (name/domain)
                                            │
                                            ▼
                         identity check + public endpoint response
                                            │
                                            ▼
                               boards with ≥1 open role → storage.boards
```

- Web-search discovery was removed; `/api/search` and search keys no longer
  exist and the CLI rejects the leftover `discover-web` script. Discovery uses
  public name lists, registries and curated seeds only.
- The company-list sweep runs for `scan`/`follow` modes; CLI `run` enables it
  unless `--no-company-list` is passed, while browser search disables it. When
  enabled, Israel reads the israelhightech.com directory (~900 names with
  domains) and the US reads Wikipedia US technology/software categories. Names
  already stored or attempted within `COMPANY_LIST_TTL_DAYS` (7) are skipped;
  slug guesses are verified against the board's own identity (Greenhouse,
  Ashby, Lever, SmartRecruiters, and HiBob by direct tenant match or its
  public careers-page title, proxied through `/api/ats` in the browser).
  `DISCOVER_ON_RUN` adds the market's configured category list to the same
  directory sweep during `scan` and `run` before collection, and in `follow`'s
  sweep after the initial stored-board collection/scoring (merged with any
  provider names, never a second sweep; a provider that already reads those
  categories, like US Wikipedia, supplies its own category list without the
  per-run name cap and is not fetched twice). Provider slug
  probes and URL detection live in
  each `engine/ingest/<source>.ts` module behind `ingest/discovery.ts` and
  `ingest/detect.ts`; `endpoints.ts` builds per-provider API URLs, leaving
  `discover-list.ts` and `discover.ts` as generic orchestration.
- Workday and Comeet cannot be found from a company name alone; their public
  board locators live in `seeds/il-boards.json` (Workday `host/site`, Comeet UID
  + public token) and are health-checked and included in the signed weekly
  index. A scan without an imported index only probes the public company lists.
- The weekly `company-index` build (`.github/workflows/index.yml`) additionally
  sweeps a bounded Israel Corporations Authority registry window for IL and a
  bounded USAspending recipient page per segment for US; curated seeds are
  merged before classification.
- `discover-list` remembers probed names with `COMPANY_LIST_TTL_DAYS` (7), so
  recent failed guesses are skipped and older ones are retried; the operator
  command `npm run discover -- <url>` detects supported ATS/Workday/Comeet/
  Workable URLs through the provider detector registry. Workable also reads
  per-company widget boards for stored Workable companies and dedupes them
  against its country feed.
- Each adapter fetches its companies in parallel under the `company` key; the
  `ats:<host>` keys keep one employer's platform from being hammered.
- `collect` reads `boards` from storage. There is no company file.
- **Resumable catch-up:** `engine/collection-policy.ts` owns the collection
  policy inputs (plan segments, enabled board sources, tuning), due selection
  and freshness classification; storage returns board and checkpoint rows.
  Collection selects enabled boards for the active plan segments and enabled
  market sources, prioritizing never-collected boards,
  then stale boards by open roles/recent yield, while skipping fresh boards and
  honoring a retry cooldown after failures. It fetches bounded batches
  (`COLLECTION_BATCH_BOARDS`, default 25), persists jobs and `board_sync`
  checkpoints after each batch, fetches due market feeds once (`feed_sync`),
  and stops after `COLLECTION_MAX_BOARDS` (200) or
  `COLLECTION_TIME_BUDGET_MS` (180s). The remaining boards stay queued for the
  next search; a closed tab loses at most the in-flight batch. The follow
  early-search phase runs existing boards through the same bounded loop.
  Defaults: `COLLECTION_STALE_MS` 30 min, `COLLECTION_RETRY_MS` 1 h.

---

## 4. Scoring

```
   survivors (job × track)
        │
        ▼
   batch of BATCH_SIZE ──▶ prompt ──▶ model ──▶ strict JSON   (logs every 500)
                              ▲                     │
                              │                     ▼
                    learning block          parse · retry · split on truncation
                    (only when earned)             │
                                                   ▼
                                          one score per job per track
                                          + reasons + flags
```

- **Temperature 0.** Scoring is a measurement, not a writing task.
- **`SCORE_SAMPLES`** (1–3, default 1) repeats the call and averages. The model
  disagrees with itself by up to 16 points between identical runs.
- **A failed batch is never written as 0.** It is reported and left unscored.
- **`variant` and the rule version** are stored with every score, so a learned
  score is distinguishable from a baseline one and old rules are not compared
  with new.
- **Shadow scoring** repeats a bounded subset without learning, so `eval` has a
  baseline twin to compare against. It rotates through postings so coverage
  grows.

---

## 5. Profile

```
   CV (pdf · docx · md)
        │
        ▼
   profile/extract.ts ──▶ model ──▶ normalise
        │
        ▼
   profile/write.ts ──▶ config/profile.yaml
                        (preferences carried over)
```

A scanned PDF is refused rather than turned into an empty profile.

---

## 6. Packages

```
src/web (site/worker) ──▶ src/ui, src/engine, src/storage, src/index, src/shared, templates
src/engine ──▶ src/storage, src/index, src/shared
src/server (optional) ──▶ src/engine, src/storage, src/shared
```

Enforced by `tests/structure.test.ts`.
