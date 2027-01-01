# Company aggregation catalog

The shared company directory is aggregated in two layers:

1. **Build-time catalog (SQLite)** — normalized companies, segments, boards,
   source provenance and registry sweep state. Only the `company-index` workflow
   (or a local `npm run build:index`) writes it.
2. **Serving index (signed JSON)** — a compact, denormalized per-country catalog
   derived from the database, verified by the browser with Ed25519 before import.
   The signed snapshot carries at most `MAX_BOARDS` (20,000) boards; when the
   R2 catalog grows past that, the snapshot keeps boards ordered by open roles
   descending, then platform and ident in code-unit order while the catalog
   retains every discovered board for later builds and future sharded serving.

The browser never downloads the aggregation database and never classifies a
company.

## Sources

| Market | Source | Cadence | Licence / attribution |
|---|---|---|---|
| IL | [israelhightech.com/directory](https://www.israelhightech.com/directory/) | each weekly build | public directory; names fetched at runtime |
| IL | [Israel Corporations Authority companies register](https://data.gov.il/dataset/ica_companies) (`ica_companies`, CKAN resource `f004176c-b85f-4542-8901-7b3176f9a054`) | one bounded 32,000-row window per weekly build | data.gov.il "Other (Open)"; attribution stored with the source: contains information from the Israel Corporations Authority companies database, published on data.gov.il |
| US | [Wikipedia US technology company categories](https://en.wikipedia.org/w/api.php) | each weekly build | public API |
| US | [USAspending.gov recipient awards API](https://api.usaspending.gov/docs/endpoints?endpoint=/api/v2/search/spending_by_category/recipient/) | one 100-recipient page per segment per weekly build | U.S. federal government public data (public domain); attribution: contains data from USAspending.gov, U.S. Department of the Treasury |
| US | [New York State active corporations](https://data.ny.gov/Economic-Development/Active-Corporations-Beginning-1800/n9v6-gdp6) (`n9v6-gdp6`) | one bounded 16,000-row keyset window per US backfill run | data.ny.gov OPEN-NY Terms of Use; attribution: New York State Department of State |
| US | [Texas active franchise taxpayers](https://data.texas.gov/dataset/Active-Franchise-Taxpayers/9cir-efmm) (`9cir-efmm`) | one bounded 16,000-row keyset window per US backfill run | Public Domain; attribution: Texas Comptroller of Public Accounts |

Job-feed attribution (not a company-catalog input): the US collection run reads
the [USAJOBS.gov Search API](https://developer.usajobs.gov/api-reference/get-api-search)
for bounded keyword pages. The data is U.S. Office of Personnel Management
public job-announcement data; this is an unofficial integration and is not
endorsed by OPM.

The registry adapter requests only active companies (`סטטוס חברה = פעילה`),
ordered by company number `asc`, through the public CKAN `datastore_search`
API. It validates the record field contract, keeps English-named rows that can
form ASCII ATS slugs, skips names already in the directory, and wraps the
cursor at the end of the register. Care-of and other personal fields are never
read or stored.

The JSON API is used instead of the CSV download (which returns 403 to
datacentre addresses) and `datastore_search_sql` (disabled on the portal).

For the US, the keyless USAspending recipient category endpoint is queried with
NAICS codes mapped to every shared segment (`USASPENDING_SEGMENT_NAICS`). The
response is a unique recipient page with name, UEI and recipient ID (no
personal contacts); names already known are skipped, and verified ATS hits are
stored with the source segment label attached. Each segment has its own page
cursor in `sweep_state`, advancing while `page_metadata.hasNext` is true and
wrapping to page 1 at the end; a failed discovery does not advance that
segment's cursor. Coverage is federal award recipients (skewed toward
contractors) rather than every US private employer, and no domain is returned.

For the US state-registry backfill, the keyless Socrata SODA API pages active
New York corporations (`n9v6-gdp6`, ordered by `dos_id`) and Texas active
franchise taxpayers (`9cir-efmm`, ordered by `taxpayer_number`) with keyset
queries (`$where=<id> > '<last>'&$order=<id>&$limit=...`). Only registry id and
company name are read; personal/contact columns are never requested or stored.
Names are deduplicated per window, checked against already-known names, and
verified ATS hits are stored in the US catalog for segment classification. Each
source has a text cursor in `sweep_text_state` (id or `done`); the backfill
moves from New York to Texas when a short page completes a source and records
`us_backfill_completed_at` once both are done. This is a one-time seed pass:
with ~4.3M NY and ~3.6M TX rows it is expected to run for days across
self-chained bounded windows (about 16k rows each), not a weekly job.

## Catalog schema

`AGGREGATION_STATE` points to the SQLite file (default
`out/aggregation/state.sqlite`). In the workflow it is stored in R2 at
`aggregation/<market>/state.sqlite` and downloaded before the build and uploaded
after publishing the signed index.

| Table | Purpose |
|---|---|
| `segments` | Shared taxonomy id, label and model context |
| `companies` | Canonical company ID, country, name, normalized name, provenance |
| `company_segments` | Many-to-many company → segment labels with source/confidence/time |
| `boards` | ATS board ident, company, open roles, first/last seen, active state |
| `board_classification` | Cache of classification attempts, including explicit empty results |
| `discovery_sources` | Source URL, licence, attribution, `last_modified` |
| `sweep_state` | Per country/source numeric registry cursor |
| `sweep_text_state` | Per country/source opaque keyset cursor (US state registries) |
| `run_log` | Build summaries for auditability |

Company IDs are deterministic (`<cc>:<normalized_name>`). The previous signed
index seeds an empty catalog so history survives the first run of a new state
file. The previous index is verified against `INDEX_PUBLIC_KEY` before merging.

## Segment classification

Only new or unclassified boards are sent to the model, in batches of up to 20.
Evidence is the board name plus at most eight current open-role titles from its
ATS board; posting bodies are not stored. The classifier prompt lists the
allowed segments from `src/shared/segments.ts` and accepts 0–3 ids only from
that list. Unknown ids are dropped, malformed replies fail the batch (the build
warns and keeps the boards unclassified), and both label sets and explicit
empty answers are cached in the catalog so later weekly builds do not repeat
the call. A market can narrow the taxonomy with `segments:` in its market YAML;
the default is the full shared list.

## Serving index v2

The signed index carries `version: 2` and optional `companyId`, `segments` and
`token` fields on each board. Segment ids are sorted/deduplicated in canonical
bytes; unknown segment ids fail schema validation. The browser verifies the
signature, stores segments and Comeet tokens on imported boards
(`boards.segments`, `boards.token`), and the CV planner returns 0–3 segment ids
from the CV.

At collection time boards are narrowed to boards matching those segments plus
unclassified boards. If the plan names no segments (e.g. a cross-industry
profession) or no classified board matches, the whole directory is used. This
keeps relevance high without silently dropping unlabelled employers.


## Curated public board seeds

ATS platforms that cannot be discovered from a company name alone use a small,
reviewed seed file: `seeds/il-boards.json` (rules in
[`seeds/README.md`](../seeds/README.md)).

- **Comeet:** company UID + the employer's public Careers API token.
- **Workday:** public `host/site` pair (for example
  `example.wd5.myworkdayjobs.com/ExampleCareers`).

`loadSeedBoards(market)` validates every entry (known ATS, no duplicates,
Comeet token present, Workday `host/site` shape). When seeds are auto-loaded the
index build also runs `checkSeedBoards` against their public endpoints: only a
definitive 401/403/404/410 drops the seed with a warning; transient 429/network
errors and every live board with zero current roles (including a Workday board
with zero market roles) keep it. The seeds are recorded before
scanning and classified like any other board. The serving index carries an
optional signed `token` field for Comeet; the browser imports it into
`boards.token` so the Comeet adapter can call the public API. Manual
`discover -- <url>` also parses `*.myworkdayjobs.com` URLs directly.

Workday collection now sends the market's country name in the board request's
`searchText` (e.g. `Israel`) and skips detail requests for postings whose list
location is outside the market. Empty or purely generic remote summaries still
fetch details to resolve a country, while foreign remote summaries are skipped
just like foreign on-site locations. This surfaces Israel roles on large
global boards without scanning every global posting.

Workable's adapter reads the global country feed
(`jobs.workable.com/api/v1/jobs?location=...`) and also collects per-company
widget accounts for stored Workable boards (seeded, imported, or added by the
operator CLI/API). Widget and feed postings deduplicate by the provider job id, with
a derived fallback. Discovery does not mass-probe Workable widgets by name, and
Workable remains marked as a feed source so a missing posting in the country
feed never deactivates another company's widget board. The shared catalog does
not need Workable boards for feed coverage.

Jooble for IL stays disabled until a key issued for `il.jooble.org` and
per-market secret selection for the hosted Worker exist (the request endpoint
remains `https://jooble.org/api/{key}`).

## Audit

Run `npm run audit:index -- --market IL` for a read-only summary of the signed
index (boards, roles, segments, companies, duplicate names), optionally with
`--catalog <state.sqlite>` for the aggregation catalog and `--runtime-db
<jobs.db>` for local board-yield history. See [`AUDIT.md`](./AUDIT.md) for the
report schema, commands and the 2026-12-25 IL baseline plus post-seed
snapshot. The rebuilt index includes the curated Comeet and Workday boards.

## Workflows

### Self-chaining ICA backfill (one-time full-register pass)

`.github/workflows/ica-backfill.yml` is dispatched manually and then chains
itself after every successful window; it has no hourly cron. Its `backfill` job
shares the `company-index-il` concurrency group with the weekly IL index job so
only one writer updates the R2 catalog at a time. A separate `queue-next` job
(no concurrency group) runs after the backfill job finishes and releases the
group: a pending weekly IL index starts first, and the next backfill queues
behind it instead of cancelling it. Each run:

1. restores `aggregation/il/state.sqlite` from R2;
2. exits as a fast no-op once `catalog_meta.ica_backfill_completed_at` is set;
3. otherwise runs `npm run backfill:ica` (`scripts/backfill-ica.ts`) which runs
   one bounded 16,000-row ICA window via `backfill: "ica"` (timeout 120 minutes;
   override with `ICA_BACKFILL_WINDOW`), skips the high-tech
   directory scan, classifies new hits and signs the IL index;
4. publishes `companies/il/current.json`, the legacy root key, and the updated
   catalog state to R2;
5. lets its `queue-next` job dispatch the next run only when the catalog state
   was uploaded, the cursor advanced, and the cycle is not complete.

The sweep marks the cycle complete when its last window wraps the cursor back
to 0; the backfill records that timestamp in the catalog. With ~400k active
rows this takes about 25 back-to-back windows (~12 hours) from one manual
dispatch, after which the loop stops itself. A run that fails to advance the
cursor does not dispatch a successor, avoiding an infinite failure loop.

### Self-chaining US registry backfill (one-time seed pass)

`.github/workflows/us-backfill.yml` mirrors the ICA loop for the US state
registries and has no cron. It is dispatched manually; its `backfill` job shares
the `company-index-us` concurrency group with the weekly US index job, and its
separate `queue-next` job dispatches the successor only after the backfill job
releases the group, so a pending weekly US index starts first and the next
backfill queues behind it. Each run restores `aggregation/us/state.sqlite` from
R2:

1. exits as a fast no-op once `catalog_meta.us_backfill_completed_at` is set;
2. otherwise runs `npm run backfill:us` (`scripts/backfill-us.ts`) with
   `backfill: "us"` and one bounded 16,000-row registry window (timeout 120
   minutes; override with `US_BACKFILL_WINDOW`), skipping the Wikipedia scan and
   the weekly USAspending page;
3. classifies new hits, signs the US index and publishes
   `companies/us/current.json` plus the updated catalog state to R2;
4. lets its `queue-next` job dispatch the next run only when the state was
   uploaded, the cursor advanced, and the cycle is not complete.

The sweep advances New York (`ny_corporations`) first, then Texas
(`tx_franchise`); a short page marks that source `done` and the next run moves
to the next source. The loop stops when both sources are `done` or if a run
fails to advance, avoiding an infinite failure loop. New York/Texas are free
public registries; the US market stays gated as **United States (coming soon)**
for normal visitors while this seed pass runs.

### Weekly company index

`.github/workflows/index.yml` runs weekly (Sunday 04:17 UTC) and on manual
dispatch, one matrix job per market:

1. download `aggregation/<slug>/state.sqlite` from R2 (warn and start fresh if
   absent or credentials are unset);
2. run the existing market scan (Israel high-tech directory / US Wikipedia);
3. for Israel run one bounded registry window (`sweepIsraelRegistry`); for the
   US run one bounded USAspending recipient page per segment
   (`sweepUsaSpending`);
4. classify only unclassified boards when `OPENCODE_API_KEY` + `LLM_MODEL` are
   configured;
5. sign and self-verify the v2 index, publish `companies/<slug>/current.json`
   (and legacy root key for IL), then upload the updated catalog state.

A scan failure or an empty index fails the build closed; a registry or
classification outage warns and publishes the boards already known. The
workflow has read-only repository permissions and never runs on pull requests.
