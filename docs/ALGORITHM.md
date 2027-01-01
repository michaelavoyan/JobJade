# The run, in pseudocode

`Find jobs` on the site and `npm run run` in the CLI execute the same function.
This is the whole algorithm, in order, with no framework detail. The code is the
authority; this page is for reading.

On the site, each **Find jobs** / **Start setup and search** first merges a
newer signed weekly index when available; if none arrives an existing directory
is used, and only an empty directory runs the separate **SCAN** action.
`FIND JOBS` disables directory growth during collection, so a search itself
never scans. Web-search discovery was removed. The CLI syncs the same signed
index before `run` and `collect`; the local server syncs when the page calls
`POST /api/companies/sync`.

```text
RUN(db):

  runId = startRun()

  ── 1. PLAN ──────────────────────────────────────────────
  profile = loadProfile()
  market  = loadMarket()
  key     = hash(profile, market, cities, enabledAdapters)

  if storedPlan exists AND meta.plan.key == key AND REPLAN != 1:
      plan = storedPlan                      # same inputs, same prompt: reuse it
  else:
      plan = MODEL.plan(profile, market, capabilities = all adapters)
      savePlan(plan); meta.plan.key = key

  require plan exists, else abort          # no target, no run

  ── 2. BACKUP ────────────────────────────────────────────
  if decisions or learning_constraints changed since the last backup
     OR last backup older than 7 days
     OR no snapshot exists:
       VACUUM INTO one snapshot; keep only the newest

  ── 3. GROW THE DIRECTORY (scan/follow; CLI run unless --no-company-list) ──
  if companyList is enabled and market.company_list names a provider:
      companies = provider.fetch()   # IL: israelhightech.com directory;
                                     # US: Wikipedia categories from market config
      (lists are public; names are fetched at runtime and never committed)

  if DISCOVER_ON_RUN or the discover-list action:
      categories = market.company_list_categories
      add a bounded set of unseen names from those public categories

  Run ONE directory sweep over the merged candidates
  (provider names when enabled + bounded category names when enabled):
      for each name not already in boards and not probed in the last 7 days:
          probe Greenhouse, Ashby, Lever, SmartRecruiters, HiBob
          using slug candidates from the name and its domain
          store each board as it is found (batches of 10), so a sweep stopped
          early still leaves a usable directory
          add boards that report at least one open role
          remember the attempt

  # Curated Comeet/Workday seeds arrive through the signed weekly index.
  # The weekly build also advances the ICA register window (IL) and the
  # USAspending recipient page by NAICS (US), then signs the index.
  # A name probe never scans postings and never needs a search credential.

  ── 4. COLLECT ───────────────────────────────────────────
  COLLECT():

      revive boards that were disabled but still hold postings
      if market feeds are due: fetch each due feed once and record feed_sync
      due boards = enabled boards for plan segments and enabled market sources
                   never collected first, then stale, excluding fresh/retry-waiting
      for bounded batches (default 25) within per-run board/time budget:
          fetch board-scoped adapters for those companies using the plan keywords
          upsert jobs; record board_sync outcomes
          deactivate missing postings only within that batch's companies
      remaining due boards stay queued for the next search (partial catch-up)

  ── 5. SCORE PENDING POSTINGS ────────────────────────────
  SCORE():

      promptKey = hash(system prompt, profile, tracks, learning, provider,
                       model, samples, description length = 800)
      if PROMPT_KEY unchanged or incremental (follow) run:
          keep stored scores; pending = prefilter survivors without a score
      else:
          DELETE scores, rejects, reject_stats
          pending = all prefilter survivors of every active posting

      # A deterministic prefilter drops wrong-country postings, plan-excluded
      # titles, duplicates, clearance/citizenship requirements and below-floor
      # pay before the model, recording each reason in `rejects` and
      # `reject_stats`. Survivors are ordered best-signal first.
      # New/changed ids are the candidates on an incremental run. A
      # score.pending marker present before this run's collection (an
      # unfinished previous pass or committed batch) forces retrying the
      # backlog; a mark made by this run's own batches keeps same-run scoring
      # scoped. A scoring pass clears only the marker generation it started,
      # so a concurrent collection batch stays pending.

      for batches of up to 40 pending jobs (capped by tracks and reply budget),
      four starting calls in flight:
          prompt = rubric + contract + profile + tracks + learning + jobs
          reply  = MODEL(prompt)
          for each job × track:
              store score 0..100 + reasons + flags

      # Scores below 20% are stored, never displayed (0 = "not for this candidate")
      # A failed score is never stored as 0.

  ── 6. DIGEST (optional output) ──────────────────────────
  matches = active, undecided jobs with score ≥ max(MIN_SCORE, 20) (default 65)
  write a markdown digest from the best 15
  push to Telegram if configured

  ── 7. LEDGER ────────────────────────────────────────────
  record board yield
  retire a board only when its feed returned nothing for 14 runs
  finishRun(summary)

  return summary
```

## What a run costs

- **Discovery:** no web-search calls. A scan reads one public company list and
  probes each unseen name against the slug-addressable ATS platforms; the weekly
  build and signed index add registries and curated Comeet/Workday seeds.
- **Company directory:** one request for the public list, then a probe per unseen
  name against every platform the market enables (the page names them); roughly
  six minutes.
- **Collection:** one list request per board, plus paging and description
  requests for Workday and SmartRecruiters; Workday defaults to 20 pages / 400
  details per company (covering the measured seed boards, largest 348 matching
  roles), SmartRecruiters to 5 pages of 100 and 100 details, and Workable to 40
  feed pages (each configurable through env); RemoteOK reads its single global
  feed; USAJOBS reads up to four plan keywords with up to five bounded keyword
  pages.
- **Scoring:** one model call per batch of up to 40 pending postings, four
  starting calls in flight. Every prefilter survivor is scored on a full pass;
  a repeat run with the same prompt identity scores only new or changed
  postings, except an unfinished previous pass retries its pending postings.

Knobs: `ATS_CONCURRENCY` (per host, 1–16; starts at 10), `WORKDAY_CONCURRENCY`
(per tenant, 1–3), `COMPANY_CONCURRENCY`, `LLM_CONCURRENCY` (start only),
`LLM_MAX_CONCURRENCY` (ceiling, default 12), `GLOBAL_CONCURRENCY` (0 or unset =
no fuse), `COMPANY_LIST_TTL_DAYS`, `DISCOVER_ON_RUN`, `DISCOVER_LIMIT`,
`WORKDAY_PAGES`, `WORKDAY_DETAILS`, `SMART_RECRUITERS_MAX_PAGES`,
`SMART_RECRUITERS_DETAILS`, `WORKABLE_MAX_PAGES`, `ADZUNA_PAGES` (3),
`JOOBLE_PAGES` (2), `USAJOBS_PAGES` (2, max 5), `BATCH_SIZE`,
`SCORE_SAMPLES`, `MIN_SCORE`, `REPLAN`, `COLLECTION_BATCH_BOARDS` (default 25),
`COLLECTION_MAX_BOARDS` (200), `COLLECTION_TIME_BUDGET_MS` (180s),
`COLLECTION_STALE_MS` (30 min) and `COLLECTION_RETRY_MS` (1 h); the CLI flag
`--no-company-list` skips the company-list sweep for one run. `DISCOVER_ON_RUN`
probes up to `DISCOVER_LIMIT` unseen names from an explicit category feed; a
provider that covers categories directly (US Wikipedia) supplies its own
category names without that per-run cap. For `run` it happens before
collection; for `follow` the sweep runs after the initial stored-board
collection/scoring. The early search runs `follow`: it waits for the plan,
collects and scores stored boards, then runs the sweep, collector and scorer
concurrently; only new or changed postings are scored.

Every outbound call goes through one keyed scheduler. A 429 halves that key's
limit and pauses only that key; successes raise it again. The scheduler never
drops or reorders tasks on a healthy provider. Provider scheduler defaults are
registered through descriptors: Workday starts at 2 per host (max 3), and each
keyed feed proxy (`adzuna`, `jooble`, `usajobs`) starts at 2 (max 4).

The list is a separate query, not part of the run:

```text
LIST(min = 20, q = "", remote = false, hybrid = false):

  jobs = active postings
         where best track score ≥ clamp(min, 20, 100)
         and no Applied/Skip decision
         and title or company matches q
         and (
           (not remote and not hybrid)
           OR (remote and the posting is remote)
           OR (hybrid and the posting is hybrid)
         )
  order by score descending
```

Two invariants:

1. The plan comes from the model, never from a field or keyword catalog.
2. Every prefilter survivor reaches the model; a deterministic drop is recorded
   in `rejects` with its reason, and scores below 20 are stored but never
   displayed (the list, digest and Telegram clamp the minimum to 20; Matches leaves
   min fit blank while the 20% floor applies).

### Fields

The plan's `field` (id, label, context, exclude titles) and `segments` (0-3
employer industries chosen from the shared taxonomy) are detected from the CV
by the model at runtime and are the authority for the run. `src/engine/fields.ts`
holds a broad starter catalog (Hi-Tech & Software, Product & Design, Data &
Analytics, Sales, Marketing, Finance, Healthcare, Education, Trades, etc.) used
only as presets/defaults for the no-plan UI, hand-written `tracks.yaml` and
fallback paths. A custom field id from the plan is preserved through
`fieldsForProfile`, `plannedProfile`, track loading, title matching, learning,
scoring system/user prompts and the UI's plan view. `fieldsTitleMatcher` builds a
synthetic field for ids not in the preset catalog and `fieldsWithTracks` lists
custom plan tracks with a humanized label.

### Before the model

A deterministic prefilter runs before any token is spent: a posting from
another country (remote or on-site), a title the plan or the market excludes,
an authorization/clearance requirement that must fail, a duplicate of an
opening already queued, and a known pay floor below the candidate's are dropped
and recorded in `rejects` with their reason. Everything else still gets a model
verdict. The survivors are ordered best-signal-first (track title, market city,
work mode, freshness) so the first scoring batch is the best one. The scoring
prompt names each job's work mode (`remote` or `hybrid`) and the profile's
`Remote acceptable` / `Hybrid acceptable` preferences.

### Location

Location is filtered by market and country during collection: the plan's
`locationPolicy` and `market.yaml` decide which country's boards are read.

Markets may also define optional areas in `location_regions` (Israel:
`center`, `north`, `south`, `jerusalem` from canonical city aliases; US: 51
state keys using postal codes, each mapped from the full state name and its
canonical cities). Optional `location_groups` adds sub-category grouping (US
Census regions -> state keys), and `location_labels` supplies the display
labels for group and area keys. The Where step uses the same generic picker for
any country: a flat chip row without groups, or a searchable multi-select
popover grouped by `location_groups` with config-driven full-name checkbox
rows, search matching the active locale label, configured English label or
key, per-group Select all / Clear, and only area keys saved. The **Area**
control saves selected keys in `profile.locations.regions` via `/api/regions`;
a legacy saved group key (`northeast`) expands to its area keys on read and
write. Country eligibility is a hard boundary for every posting, remote or not. A
posting passes the market-country predicate only when it has positive country
evidence in its locations: a configured country name, region/state name, city
alias, market country-code mention, or configured location code. The job's
explicit country field must also match the selected market when present, and no
generic/global/foreign location can bypass the boundary. Remote roles are
therefore included only when their location names the selected country (for
example `Remote - Israel`, `Tel Aviv, Israel`, or `Remote - US` for the US);
remote roles tied to another country, `Remote - EMEA`, and generic
`Remote`/`Worldwide`/`Anywhere`/no-location roles are excluded with reason
`other-country`. Remote roles still respect `remote_deny_regions` (unless they
say worldwide/anywhere/global); opting into remote areas does not lift the country
boundary or that deny list.

Location enrichment records `remote` and `hybrid` separately: remote/hybrid
locale terms and any configured `Remote`/`Hybrid` city aliases, plus explicit
adapter workplace flags (Workable, Comeet, HiBob, SmartRecruiters), set only
their own flag. A posting can match both filters; selecting Remote and Hybrid together
lists either work mode as a union. Historical rows default to non-hybrid until
their source is collected again; rows stored before this split may have kept
hybrid locations as `remote` and therefore still match Remote until refreshed. When at least one area is selected, a deterministic prefilter drops postings
whose recognised cities are all outside the selected areas before any model
call, with reject reason `outside-region`. Postings with unknown/unmapped
locations are always kept at the area stage. Remote roles are kept in a
selected area; same-country remote roles tied to a known area outside the
selection are dropped unless the legacy `profile.locations.remote_abroad_ok`
preference (UI: include remote roles outside my selected areas (same country only)) is true. That
preference defaults to false, is saved by the Where-step checkbox, and only
affects the area stage — it never includes foreign-country or generic remote
roles. The same predicate filters the Matches query and digest so existing
scores for excluded countries/areas are hidden immediately.

Region matching uses whole-word terms and priority rules rather than raw
substrings: longer phrases win over contained shorter ones (`Washington, DC`
over the state `Washington`, `Kansas City` over `Kansas`), city aliases resolve
to their canonical city (`NYC` → `New York`, `Raleigh` → `Raleigh-Durham`), and
an explicit state name resolves a city name shared across states (`Portland,
Maine` is Maine, not Oregon; `Aurora, Illinois` is Illinois). Cities listed in
`location_ambiguous` are treated as unknown when named alone and are always
kept. Markets may also define short place codes in `location_codes` (area code
-> area key; US postal codes map to state keys). Codes are matched only as
complete comma/semicolon-separated location segments, never as substrings:
`Ann Arbor, MI` is accepted and mapped to Michigan, while `Miami` is not `MI`.
Codes that are also ISO country codes (`DE`, `CA`, `IL`, ...) are skipped unless
a recognized city or state term already matches, so `Berlin, DE` and
`Tel Aviv, IL` are not treated as Delaware/Illinois; `Chicago, IL` still
matches through its city alias. Older `market.yaml` files inherit
`location_regions`, `location_groups`, `location_labels`, `location_codes` and
`location_ambiguous` from the shipped template when those fields are absent; a
legacy US config that saved Census regions as `location_regions` is migrated to
the state-key shape. Adding a country needs only a `market.<cc>.yaml` with those
fields and its place data; no UI code is country-specific. The US market,
including its state areas, stays owner-debug only (coming soon). The legacy
`locations.allowed` commute radius still only feeds the scoring prompt when a
CLI install fills it.

