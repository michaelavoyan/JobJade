# Storage architecture

Diagrams only. For the engine see [`ENGINE.md`](./ENGINE.md); for the package
rules see [`../AGENTS.md`](../AGENTS.md).

One SQLite file per config directory: `config/jobs.db`, opened with WAL.
Snapshots live in `config/backups/` (Node/CLI only; browser runs skip snapshots and rely on Export).

---

## 1. Tables

```
┌────────────────────────┐      ┌────────────────────────┐
│         jobs           │      │       job_hashes       │
│ id             hash PK │      │ job_id           PK    │
│ source · company       │      │ content_hash           │
│ title · url            │      └────────────────────────┘
│ locations · remote     │
│ hybrid                 │        compact fingerprint for
│ description            │        the unchanged-row check
│ description_hash       │
│ comp · lang · country  │
│ first_seen · last_seen │
│ active · evaluated     │
└───────────┬────────────┘
            │
   ┌────────┴─────────┬──────────────────┬───────────────────┐
   ▼                  ▼                  ▼                   ▼
┌────────────┐  ┌────────────┐  ┌─────────────────┐  ┌───────────────┐
│   scores   │  │  rejects   │  │    decisions    │  │ discovery_    │
│            │  │            │  │                 │  │ attempts      │
│ job_id  ┐  │  │ job_id  ┐  │  │ job_id PK       │  │ name PK       │
│ track   ┘PK│  │ track   ┘PK│  │ label (stage)   │  │ at · outcome  │
│ score      │  │ reason     │  │ note            │  └───────────────┘
│ reasons    │  │ at         │  │ at · updated_at │   names already
│ flags      │  └────────────┘  └────────┬────────┘   probed or skipped
│ model      │   bounded sample          │            by a company-list
│ profile_   │                           ▼            sweep
│  hash      │                  ┌─────────────────┐
│ scored_at  │                  │  decision_log   │
│ variant    │                  │ id · job_id     │
│ learning_  │                  │ label · note    │
│  at        │                  │ action · at     │
│ learning_  │                  └─────────────────┘
│  version   │                   set / cleared,
└────────────┘                   append-only

┌──────────────────────┐  ┌──────────────────────┐  ┌──────────────────────┐
│     job_best         │  │      boards          │  │    reject_stats      │
│ job_id PK            │  │ ats + ident PK       │  │ reason PK            │
│ track · score        │  │ token                │  │ n                    │
│ active · remote      │  │ name · open_roles    │  └──────────────────────┘
│ title_lower          │  │ verified_at · misses │   exact counts per
│ company_lower        │  │ enabled              │   filter reason
│ first_seen           │  │ segments · mask      │
└──────────────────────┘  └──────────────────────┘
 trigger-maintained best   the tenant directory:
 score per posting         no company file exists

┌──────────────────────┐  ┌──────────────────────┐  ┌──────────────────────┐
│    shadow_scores     │  │    learning_runs     │  │ learning_constraints │
│ job_id + track   PK  │  │ id PK                │  │ id PK                │
│ score · model        │  │ at · labels          │  │ kind · value · note  │
│ version · at         │  │ version · payload    │  │ job_id · status · at │
└──────────────────────┘  └──────────────────────┘  └──────────────────────┘
 the same posting scored    what derivations went    proposed → confirmed
 without learning          into a score             → rejected

┌──────────────────────┐  ┌──────────────────────┐  ┌──────────────────────┐
│     board_yield      │  │     policy_runs      │  │        runs          │
│ ats + ident + at PK  │  │ id PK                │  │ id PK                │
│ fetched · eligible   │  │ at · version · plan  │  │ started · finished   │
│ matched              │  │ result · run_id      │  │ collected · new_jobs │
└──────────────────────┘  └──────────────────────┘  │ filtered · scored    │
 what each board produced   what the agent planned    │ tokens · cost · errs │
 per run                    and what happened         └──────────────────────┘

┌──────────────────────┐  ┌──────────────────────┐  ┌──────────────────────┐
│      board_sync      │  │      feed_sync       │  │         meta         │
│ ats + ident PK       │  │ source PK            │  │ key PK · value       │
│ last_attempt_at      │  │ last_attempt_at      │  │ score.prompt_key     │
│ last_success_at      │  │ last_success_at      │  │ score.pending        │
│ status · fetched     │  │ status · fetched     │  │ index.<MARKET>.at    │
└──────────────────────┘  └──────────────────────┘  │ backup.at            │
 collection checkpoints    feed freshness state      │ backup.data          │
 for resumable catch-up                             │ read_model.job_best  │
                                                     └──────────────────────┘
```

`runs` records every session; `meta` holds the score prompt fingerprint, the
pending-scoring marker, signed-index snapshot freshness, backup state and read
model version beside the indexed tables.

---

## 2. What owns what

```
  engine/ingest     ──writes──▶  jobs · job_hashes · boards (open_roles)
  engine/filter     ──writes──▶  rejects · reject_stats
  engine/score      ──writes──▶  scores · shadow_scores · learning_runs
                                meta (score.prompt_key)
  engine/learn      ──writes──▶  learning_constraints   proposals only
  engine/run        ──writes──▶  runs · board_yield · policy_runs · meta ·
                                board_sync · feed_sync
  engine/run/score  ──writes──▶  job_best (via jobs/scores triggers)
  server/cli        ──writes──▶  decisions · decision_log · boards ·
                                discovery_attempts · meta (backup)
```

Under `src/`, SQL is confined to `src/storage/db.ts`, with two documented
exceptions enforced by `tests/structure.test.ts`: `src/engine/aggregation/catalog.ts`
owns the separate build-time aggregation catalog schema and queries, and
`src/web/shims/sqlite.ts` adapts SQLite WASM to the Node-style API. Operator
audit scripts under `scripts/` may run read-only queries directly. Business
policy lives in engine functions that pass explicit decisions to storage:
board retirement in `engine/boards.ts`, collection selection, due and freshness
classification in `engine/collection-policy.ts`, constraint withdrawal in
`engine/decisions.ts`, and backup retention/signature policy in
`engine/backup.ts`. Decisions are written by the page and `npm run feedback`,
and constraints from the page and CLI through shared storage functions.

---

## 3. The job lifecycle

```
  collected ──▶ stored                       active = 1
                   │
                   ▼
        deterministic prefilter (every active posting)
                   │
        ┌──────────┴────────────────────────────┐
        │ dropped                               │ kept
        ▼                                       ▼
  rejects sample + reject_stats         has a stored score?
  reason recorded; never scored         ├─ no  ──▶ score every track
                                        └─ yes ──▶ keep score
                                                   │
                                    ┌──────────────┴──────────────┐
                                    │ score < 20                  │ score ≥ 20
                                    ▼                             ▼
                          job_best row stored,           job_best row stored,
                          read query hides it            read query lists it
                                                              │
                                             ┌────────────────┴───────────┐
                                             │ applied / skipped          │ nothing yet
                                             ▼                            ▼
                                      decisions row                 stays visible
                                      hidden from lists
                                             │ undo
                                             ▼
                                      decisions row deleted
                                      decision_log keeps "cleared: <label>"
```

Two things to notice:

- every scored posting gets a `job_best` row, but the read query applies the
  **20% display floor**: scores below 20 are stored and never listed, so low or
  "not for this candidate" scores stay auditable without appearing in the list;
  a **failed score** is never stored as zero
- a decision **hides** the posting at read time, and undo deletes the row — but
  `decision_log` is append-only, so the fact that a choice was made survives
- undo also **withdraws unconfirmed constraints** proposed from that decision's
  note, in the same transaction; a rule the user confirmed stays, because it is
  their statement rather than the decision's

The `evaluated` column remains for legacy readers, but pending scoring is
derived from the stored `scores` rows (`scoredJobIds`) rather than a per-job
flag: a full pass prefilters all active postings and scores only those with no
stored score, so rejected rows are never rewritten one by one.

---

## 4. When rows are rewritten

```
   description text changed   ──▶ description_hash differs
                                  └─▶ job row updated, its scores dropped,
                                      evaluated = 0, rescored on the next pass

   another tracked field      ──▶ content_hash differs
   changed                        └─▶ job row updated; scores kept unless text changed

   profile, tracks, prompt,   ──▶ meta score.prompt_key differs
   model or learning changed       └─▶ scores, rejects, reject_stats cleared once,
                                       active postings prefilted, survivors
                                       rescored (800-char excerpt)

   learning rules changed     ──▶ learning_version differs
                                  └─▶ old shadow pairs reported as stale,
                                      never compared with new ones

   posting gone from source   ──▶ active = 0
                                  └─▶ still on record, never listed

   unchanged posting          ──▶ content_hash matches
                                  └─▶ no row write

   board fetches zero 14 runs ──▶ boards.enabled = 0
                                  └─▶ dead-feed retirement not auto-revived by repair
                                  └─▶ re-enabled by `npm run boards -- revive --all`,
                                      `npm run boards -- revive <name>`, or a new
                                      discovery/import upsert
```

Change detection is a hash comparison over the tracked fields in
`job_hashes`, which is why re-running a collection does not duplicate rows or
rewrite unchanged ones. Scoring is separate: a repeat run with the same prompt
identity and unchanged profile/tracks/model/learning reuses stored scores and
only sends new or changed postings to the model; any identity change invalidates
once and rescores the survivors.

---

## 5. The queries that matter

```
  the shortlist                       prefilter candidates
  ─────────────                       ────────────────────
  SELECT jb.track, jb.score,          SELECT id, source, company, title,
         s.reasons, s.flags, j.*        url, locations, remote, hybrid,
    FROM job_best jb                    '' AS description, posted_at,
    JOIN jobs j ON j.id = jb.job_id     comp, lang, country
    JOIN scores s                       FROM jobs
      ON s.job_id = jb.job_id           WHERE active = 1
     AND s.track = jb.track             ORDER BY first_seen DESC
    LEFT JOIN decisions d
      ON d.job_id = jb.job_id          "what is active, without
    WHERE jb.score >= ?                 copying descriptions"
      AND d.job_id IS NULL
      AND jb.active = 1                pending for the model
    ORDER BY jb.score DESC,             ───────────────────
             jb.job_id                 SELECT DISTINCT job_id FROM scores
  "what is worth reading"              kept postings minus scored ids;
                                       full rows loaded by id only for those

  shadow pairs                        discovery memory
  ────────────                        ────────────────
  scores ⨝ shadow_scores              SELECT name FROM
  ON job_id + track                   discovery_attempts
  WHERE versions match                "do not probe again"
  "learned vs baseline, same rules"

  reject counts                       reject sample
  ─────────────                       ─────────────
  SELECT reason, n FROM reject_stats  SELECT ... FROM rejects
  ORDER BY n DESC                     bounded sample per reason
```

The left join is what makes a decision disappear from every future list without
deleting anything. The version equality is what keeps a comparison honest when
the learning rules change. `job_best` holds the best score per posting and is
kept current by triggers on `jobs` and `scores`.

---

## 6. Indexes

| Index | Serves |
|---|---|
| `jobs_company` | grouping and diagnostics |
| `jobs_first_seen` | candidate ordering |
| `jobs_active_evaluated` | legacy pending readers and activity filters |
| `jobs_source_active` | per-source deactivation on collection |
| `scores_track` | ranking within a track |
| `scores_job_score` | best score per posting |
| `scores_score` | score distribution and yield scans |
| `boards_enabled_roles` | enabled-board directory listing |
| `boards_segments_mask` | segment-filtered collection |
| `rejects_reason` | reject diagnostics |
| `job_best_open_score` | the shortlist query |

`jobs.id`, `boards (ats, ident)`, `scores (job_id, track)`, `job_best.job_id`,
`shadow_scores (job_id, track)`, `rejects (job_id, track)`,
`decisions.job_id`, `discovery_attempts.name`, `job_hashes.job_id`,
`reject_stats.reason`, `board_sync (ats, ident)`, `feed_sync.source`, `meta.key`
and the learning/policy ids are primary keys, so they are indexed by definition.

---

## 7. Backups

```
   decisions or rules changed        once a week, as a floor        npm run backup
              │                              │                            │
              └──────────────┬───────────────┘                            │
                             ▼                                            ▼
              VACUUM INTO config/backups/jobs-<stamp>.db  ◀───────────────┘
                             │
                             ▼
                    keep the newest one
```

Jobs are refetched, scores recomputed and boards rediscovered, so copying those
on every run was mostly waste. The signature that decides a snapshot covers the
`decisions` rows (count and `updated_at`) and each `learning_constraints` row
with its status — a confirmed rule changes the signature even though its `at`
does not move. `meta` stores `backup.data` and `backup.at` so unchanged
installations only snapshot on the weekly floor.

`VACUUM INTO` is used rather than copying the file: the database is in WAL mode,
so a plain copy can miss the last transactions. A snapshot is consistent by
construction. The newest snapshot is the only full copy kept; `npm run backup`
forces one.
