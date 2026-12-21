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
   plan.ts ──▶ model ──▶ run-plan.json      field · tracks · exclusions · queries
            │                              reused while its input key matches
            ▼
   storage/backup.ts ──▶ config/backups/jobs-<stamp>.db   (one, when decisions change or weekly)
                                     │
                                     ▼
   discoverBeforeRun ──▶ boards     every run · every city × ATS + plan queries
                                     │
                                     ▼
   ingest/            adapters, one per platform, plus the global feeds
                                     │
                                     ▼
   enrich/            clean html · language · salary · city
                                     │
                                     ▼
   storage/           upsert · dedupe by description hash · queue pending
                                     │
                                     ▼
   score/             every posting · batches · temperature 0 · strict JSON
                                     │
                                     ├────────▶ a 0 is stored, never listed
                                     ▼
   storage/           scores + variant + rule version · learning_runs
                                     │
                                     ▼
   deliver/           digest.md · telegram (optional)
                                     │
                                     ▼
   audit.ts           runs/<stamp>.log and runs/<stamp>.json
```

The plan comes first because everything downstream is scoped by it: which titles
are in a track, which functions are excluded, which extra queries to add.
`pipeline.ts` owns this order. Nothing else decides it. Every collaborator is
injected through `PipelineDeps`, so the order is testable without a model.

---

## 2. Entry points

```
   cli.ts                       server/server.ts        web/worker.ts
 (npm run …)                    (optional HTTP)         (the page)
      │                               │                       │
      │ direct calls                  │ direct calls          │ hosts the
      │                               │ + SSE                 │ engine, SSE
      └───────────────┬───────────────┴───────────────────────┘
                      ▼
                  engine/
     pipeline · concurrency · discovery · discover-list · ingest · enrich
     filter · score · learn · profile · deliver · report · schedule
                      │
                      ▼
                storage/db.ts · storage/backup.ts
```

The server never reimplements the pipeline, so the page and the terminal
cannot disagree.

---

## 3. Discovery

Three inputs, one directory. The public company list does not depend on a search
key: it runs in both cases.

```
   COMPANY_LIST (IL)        COMPANY_LIST (US)        manual discover
   ──────────               ─────────────            ─────────────────
   Wikipedia categories     USAspending.gov          israelhightech.com
        │                        │                         │
        ▼                        ▼                         ▼
   ATS urls                company names             company names
        │                        │                         │
        │                        └───────────┬─────────────┘
        │                                    ▼
        │                              slug candidates
        │                              (name and website)
        ▼                                    │
   GET the board ──────────────┬─────────────┘
                               │
                               ▼
                    identity check: the board must
                    name the company we asked for
                               │
                               ▼
                    boards with ≥1 open role
                               │
                               ▼
                          the directory
```

- Company discovery uses the public name lists; web-search discovery was removed.
  every city in the market against every ATS domain; the plan's queries are
  added, never substituted, so a narrow plan cannot hide the rest of the market.
- Queries run through one keyed scheduler (`search` key, `SEARCH_CONCURRENCY`
  start, optional global fuse): results are stored by query position, so the candidate set
  and its order are unchanged. A 429 halves the search limit and pauses only
  that key; a failure stops queued queries and the ones in flight finish.
- Search finds boards by query; it is precise and needs a credential.
- The name-probing path guesses slugs and verifies them. Measured yield on the
  three original platforms: about one board per fifteen names.
- `discover-list` remembers every Wikipedia name it probed, so a daily run does
  not ask the same companies again.
- `COMPANY_LIST=1` adds a public company list for the market: Israel reads its
  ~900-name public directory, and the US reads Wikipedia US technology/software
  company categories. Names are read in full on every scan; names already in
  the directory are skipped and the rest are probed against the platforms that
  accept a company slug (Greenhouse, Ashby, Lever, SmartRecruiters, Workable,
  HiBob; Workday and Comeet cannot be addressed by name). A name that produced
  no board is remembered for seven days (`COMPANY_LIST_TTL_DAYS`), so later
  runs only probe new names.
- Each adapter fetches its companies in parallel under the `company` key; the
  `ats:<host>` keys keep one employer's platform from being hammered.
- `collect` reads `boards` from storage. There is no company file.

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
src/ui (components) ──▶ src/web (worker) ──▶ src/engine ──▶ src/storage
src/server (optional) ──▶ src/engine ──▶ src/storage
```

Enforced by `tests/structure.test.ts`.
