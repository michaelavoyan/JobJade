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
npx wrangler@4.170.0 r2 object get \
  jobjade-companies/aggregation/il/state.sqlite \
  --file /tmp/il-state.sqlite --remote
npm run audit:index -- --market IL --catalog /tmp/il-state.sqlite

# Also inspect local board-yield history in this checkout
npm run audit:index -- --market IL \
  --catalog /tmp/il-state.sqlite --runtime-db config/jobs.db
```

Options: `--market <CC>` (default `IL`), `--base-url <url>` (default
`https://jobjade.com`), `--report-dir <dir>` (default `out/audit`), optional
`--catalog <state.sqlite>`, optional `--runtime-db <jobs.db>`. The command
writes `out/audit/<cc>.json` and prints a concise summary. If
`INDEX_PUBLIC_KEY` is set, the signature is verified before parsing; otherwise
the report says `signatureVerified: false`.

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
  the shared catalog.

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
  (`lever:gostudion`, 22 runs) and 10 boards had 14 consecutive empty runs.
  This reflects one local database, not the shared catalog.
- **Coverage note:** this baseline predates `seeds/il-boards.json`. The signed
  index had boards only on the five ATS platforms above; curated seeds now add
  verified public Comeet (UID + public company token) and Workday (`host/site`)
  boards on the next index build, carried as signed `token` fields where
  required. Workable is covered by its global country feed and does not need
  shared-index boards. Jooble for IL remains disabled: a `jooble.org` key covers
  the US only, and a key issued for `il.jooble.org` is required. The endpoint
  path stays `https://jooble.org/api/{key}`; local CLI can use an IL key as
  `JOOBLE_KEY`, while the hosted Worker needs a separate per-market secret
  selection.

This baseline is also why the monitor's index-age default was aligned to the
weekly build cadence (8 days / 192h), allowing one missed weekly build instead
of flagging a normal week as stale.
