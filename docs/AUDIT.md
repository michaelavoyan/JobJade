# Index and catalog audit

`npm run audit:index` is a read-only report over the signed company index. It
optionally adds the durable aggregation catalog (`state.sqlite`) and a local
runtime database (`config/jobs.db`). It never writes to either database; the
JSON report and summary go to `out/audit/` (gitignored).

## Run

```bash
# Public signed index only
npm run audit:index -- --market IL

# Also inspect the latest IL catalog state from R2
npm exec -- wrangler r2 object get \
  jobjade-companies/aggregation/il/state.sqlite \
  --file /tmp/il-state.sqlite --remote
npm run audit:index -- --market IL --catalog /tmp/il-state.sqlite

# Also inspect local board-yield history in this checkout
npm run audit:index -- --market IL \
  --catalog /tmp/il-state.sqlite --runtime-db config/jobs.db
```

Options: `--market <CC>` (default `IL`), `--base-url <url>` (default
`https://jobjade.com`), `--report-dir <dir>` (default `out/audit`), optional
`--catalog <state.sqlite>`, optional `--runtime-db <jobs.db>`, optional
`--verify-seeds` (live public seed checks), `--seed-ats <list>` (filter seed
checks by ATS) and `--min-score <n>` (default 65 / `MIN_SCORE`). The command
writes `out/audit/<cc>.json` and prints a concise summary. If `INDEX_PUBLIC_KEY` is set, the signature is verified before
parsing; otherwise the report says `signatureVerified: false`.

## What the report covers

- **Index:** board count and roles by ATS, boards without roles, segment labels
  and empty labels, distinct companies, companies with multiple boards, and
  duplicate company names across different company IDs.
- **Catalog (optional):** active/total boards, segmented vs explicit-empty vs
  pending classification, classification cache source, companies with and
  without segments, `catalog_meta` (for example `ica_backfill_completed_at`),
  sweep cursors and the latest `run_log` summaries.
- **Runtime (optional):** enabled/retired boards by ATS and yield history:
  boards never fetched, boards with all-zero fetched history, and boards whose
  last 14 runs all fetched zero. This is the owner's local runtime history, not
  the shared catalog. The runtime report also includes a per-source funnel:
  collected jobs, active jobs, scored jobs and jobs with a score at or above
  the threshold.
- **Seeds (optional):** live health of every entry in the market seed file —
  Comeet positions count, Workday postings count, HiBob job count, HTTP
  status/error. A Workday board whose market search returns zero is checked
  once more without the filter and reports `roles: 0` with `totalRoles`. A
  valid zero-role response on any ATS is a healthy board with no openings, not
  a dead seed; only 401/403/404/410 is treated as definitely dead by the build,
  while 429/network errors are transient and never drop a seed.

`npm run audit:index -- --verify-seeds --seed-ats comeet,workday` filters the
live checks by ATS; `--strict-seeds` exits non-zero only for dead endpoints (401/403/404/410). The daily `.github/workflows/seed-health.yml` workflow runs one
read-only, secret-free matrix job per ATS (`comeet`, `workday`, `hibob`) and
writes each job summary to GitHub Actions. It intentionally does not collect
jobs or store data.

An explicit-empty classification is a cached model answer of "no segment
matches"; it is not the same as an unclassified pending board.

## Baseline — IL, 2026-12-25

Signed index built `2026-12-23T05:55:18.937Z` (52.4h old at audit time):

| ATS | Boards | Roles | With roles | Segmented | No segment label |
|---|---:|---:|---:|---:|---:|
| Ashby | 669 | 13,475 | 665 | 293 | 376 |
| Greenhouse | 500 | 20,846 | 481 | 451 | 49 |
| HiBob | 4 | 13 | 3 | 4 | 0 |
| Lever | 154 | 4,462 | 152 | 73 | 81 |
| SmartRecruiters | 372 | 23,376 | 371 | 322 | 50 |
| **Total** | **1,699** | **62,172** | **1,672** | **1,143** | **556** |

- **Companies:** 1,695 distinct company IDs on boards; 4 companies have two
  boards; no duplicate company-name groups across distinct IDs.
- **Catalog:** 1,699 active boards, 0 inactive, 0 pending classification; 1,694
  LLM classification cache rows and 5 labels seeded from the previous index.
  5,390 catalog companies (1,580 with segments). `ica_backfill_completed_at` is
  `2026-12-23T05:55:18.937Z`; the ICA sweep cursor is back at 0.
- **Local runtime sample (`config/jobs.db`):** 222 boards in this local
  checkout, 212 enabled and 10 retired; one board always fetched zero
  one board always fetched zero (22 runs), and 10 boards had 14 consecutive empty runs.
  This reflects one local database, not the shared catalog.
- **Coverage note:** this baseline predates `seeds/il-boards.json`; the rebuilt
  index below includes the curated seeds. Curated public Comeet (UID + public
  company token) and Workday (`host/site`) boards are carried as signed `token`
  fields where required. Workable is covered by its global country feed and
  does not need shared-index boards. Jooble for IL remains disabled: a
  `jooble.org` key covers the US only, and a key issued for `il.jooble.org` is
  required. The endpoint path stays `https://jooble.org/api/{key}`; local CLI
  can use an IL key as `JOOBLE_KEY`, while the hosted Worker needs a separate
  per-market secret selection.

This baseline is also why the monitor's index-age default was aligned to the
weekly build cadence (8 days / 192h), allowing one missed weekly build instead
of flagging a normal week as stale.

### Post-seed snapshot — 2026-12-25 12:49 UTC

The rebuilt signed IL index now has **1,727 boards · 62,218 roles · 1,723
companies**: Ashby 671, Greenhouse 503, SmartRecruiters 372, Lever 154, HiBob 4,
Comeet 9 (all with public tokens), Workday 14. Segments: 1,270 labeled,
457 explicit-empty, 0 pending. Catalog: 1,727 active boards, 5,423 companies,
0 inactive. The 23 curated seeds are all present and classified. A live
`--verify-seeds` check on 2026-12-25 found all 9 Comeet seeds healthy; Workday
returned rate-limit 429 from the local network for most boards (transient) and
200 with 10 Israel postings for Example Corp, so Workday checks should be read as
"healthy unless definitive 401/403/404/410". On 2026-12-26 two live global
Workday boards returned zero Israel roles despite 12 and 36 postings without
the filter; the check now distinguishes that from a dead seed while all 23
curated seeds stay (decisions 140 and 141).
