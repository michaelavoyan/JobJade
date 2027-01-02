# The local-first site

The app is a static site at `/`. There is no JobJade application server, no
account and no database outside the browser; the Cloudflare Worker relays
allowlisted ATS/feed requests in every mode and proxies model calls in owner
mode. Everything the product knows lives in the browser profile that opened it. The site opens directly in the app; static docs
pages (`/en/`, `/guides/`, its five guides and the translated landing pages
`/he/`, `/ru/`, `/ka/`) remain at their own paths with no app bundle, and only a tiny
`/theme.js` applies the shared theme before paint. The how-it-works guide,
About, privacy notice and terms live in the app. See [`SEO.md`](./SEO.md).

## Run it

```bash
npm install
IS_SETTINGS_ON=true npm run dev:web    # app only, http://127.0.0.1:5174/
IS_SETTINGS_ON=true npm run build:web  # dist/web: app at /, static docs pages at their paths
npm run preview:web                    # serve dist/web on http://127.0.0.1:5174
```

`IS_SETTINGS_ON` is required by Vite (`true` for per-user keys, `false` for
the owner proxy); a dev server or build without it fails.

The deployed site is <https://jobjade.com>. Deployment
is a `v*` tag; see [`DEPLOY.md`](./DEPLOY.md).

The `/` app and its `/assets/*` files need `Cross-Origin-Opener-Policy: same-origin`
and `Cross-Origin-Embedder-Policy: require-corp` (plus same-origin resource
policy) because SQLite's OPFS filesystem and its module worker need that
isolation. The Vite dev server and `scripts/serve-web.ts` set them for the app;
the Worker sets them on `/` and `/assets/*`. Static docs pages do not request
isolation or executable app JavaScript. On another static host, copy
`src/web/public/_headers` (Netlify, Cloudflare Pages) or set the matching
headers there.

## Public site and app

`npm run build:web` removes `dist/web`, lets Vite emit the app into `dist/web`
with `base: "/"`, then `scripts/build-seo.ts` copies `src/web/public` and writes
the static docs pages, `sitemap.xml` and `404.html` into `dist/web` without
overwriting the app's `index.html`. The Worker serves the app at `/` with
`X-Robots-Tag: noindex, nofollow`, redirects old `/app` and `/app/*` links to
their root paths, redirects missing trailing slashes on static pages, returns a
real 404 status and keeps `/api/*` JSON and noindex. See [`SEO.md`](./SEO.md)
for the URL map, metadata, translations and launch checklist.

## Themes

Two palettes share one set of tokens, so a component names an intent and not a
colour: surfaces (`--bg`, `--panel`, `--panel-2`, `--border`, `--hover`), text
(`--text`, `--muted`, `--reason`, `--link`), brand (`--accent`, `--on-accent`,
`--mark-bg`, `--on-brand`) and status (`--good`, `--bad`, `--warn`, `--danger`).

- **Dark — Graphite.** A charcoal-graphite page (`#0b0d0e`) with graphite panels (`#121618`, `#191e21`), hairline borders (`#2a3135`), cool graphite text and mint-jade controls (`#63d9b8`) carrying near-black text. Status colours are mint (`#58d6a5`), amber (`#f0c266`) and coral (`#c97a8a`).
- **Light — Porcelain graphite.** A light graphite page (`#eff2f1`) with white cards (`#ffffff`), hairline borders (`#ccd6d3`), graphite text and deep jade controls (`#0b7660`) carrying white text. Status colours are `#0b7a4b`, `#8a5b00` and `#b24a5c`.
- Cards use the band as a 4px left rule and keep the score in ink; 80+ earns **Best fit**. **Applied** carries a quiet green tint and **Skip** a quiet red one; both pass AA in both themes.

Every button, input and card reads from those tokens. Buttons have four
different looks in both themes (enabled, hover, pressed, disabled), and a busy
button keeps the accent instead of looking switched off. Focus is a ring
(`--focus-ring`), not only a border swap. Text contrast is checked against WCAG
AA for the text and status pairs; disabled text is deliberately quieter.

While a run replaces the list, the previous cards fade but stay readable:
`--stale-opacity` is `.55` in dark and `.72` in light, because a uniform 35%
fade on white read as a broken page rather than as stale results. The light
surfaces follow the graphite palette: body `#eff2f1`, header, footer and panels
`#ffffff`, border `#ccd6d3`.

The icon (`favicon-mirror.svg`, `docs/icon.svg`) is the chosen graphite tile with the mirrored jade J pair; the header mark uses the same vector mark. The mobile browser chrome (`theme-color`) follows the page surface. Bundle size is a documented target, not a CI gate.

## First open

Before a CV, the page shows the **How it works** guide inline (instead of a separate “What happens next” block): a compact CSS-only pipeline animation (CV → Country → Companies → Matches, reduced-motion aware), four plain-language steps — add your CV, choose where to work, use the weekly company directory (keep the tab open while a run is in progress), then search, score and choose — and a plain note that data stays in the browser and scores are suggestions. The popup does not open automatically; the same content remains available on demand from the footer **How it works** button or **Settings → About → How it works**, where **Get started**, Escape or the backdrop dismisses it. The page also explains itself where the visitor is: the first-run panel when a CV exists but no directory does, and the live progress panel while a run is in flight.

The **What** step is read-only: the target and its tracks come from the run
plan, which the model derives from the CV. There is no selector and no forced
catalog (starter presets remain fallback defaults only); a profile without a CV
has no target and cannot run. The target is
planned at the start of a run, so a fresh CV has no plan until the first run. A
new CV rewrites the profile, so the scored cards are marked **outdated** until
the next run replaces them.

While a run is in flight existing cards stay visible and update as scoring
batches arrive; the heading says **updating** and Apply/Skip stay locked until
the run ends, while open-posting links remain usable. A failed run leaves the
previous cards in place.

## Diagnostics

The funnel counts, the reject reasons, the plan's tracks and exclusions and the
CV's years line are the owner's diagnostics, not the product. The page asks
`/debug` once per load; the Worker answers true only when `DEBUG_UI` is on and
the caller's address is in `DEBUG_IPS`. See [`PROXY.md`](./PROXY.md).

`./start.sh` (the optional Node page) is separate and does not implement the
Worker `/debug` gate; Vite dev and `npm run preview:web`
(`scripts/serve-web.ts`) answer `/debug` true.

## The first run

Before a CV there is one action, the drop zone, and the inline **How it works**
guide immediately below it explains the upload: four steps with the animated
CV → Country → Companies → Matches pipeline — add your CV, choose where to
work, find companies from the weekly directory, then search, score and choose.
**Where** and **Also open to** stay hidden until a CV has been read: before one
there is nothing to decide. The field and the roles come from the CV; on a fresh
first run the country defaults to the detected market — the coarse Cloudflare
`CF-IPCountry` hint from `/api/geo` when available, otherwise the browser
language region or a shipped-market time zone — only when that market template
exists; any existing or changed choice is kept and the visitor can change it. Where a
market defines `location_regions` (Israel: Center, North, South, Jerusalem;
US: 50 states and DC grouped by Census region into Northeast, Midwest, South
and West), **Where** also shows multi-select **Area** controls. Labels and
groupings come from the market config (`location_labels`, `location_groups`),
so any country reuses the same UI without code changes. Without groups the
control is a flat chip row (Israel); with groups it is a searchable popover of
config-labelled checkbox rows grouped by region, with per-group **Select all** /
**Clear** actions and a global **Clear areas** action. Selected areas appear as
removable full-name chips while the popover is closed; saved areas are area
keys (US postal codes), and an older saved group key expands to its areas.
Below the area picker, **Include remote roles outside my selected areas (same country only)** is an
unchecked opt-in saved in `profile.locations.remote_abroad_ok` via
`/api/remote-abroad`. Country eligibility is independent of remote status and
of this checkbox: only postings with positive evidence of the selected country
in their locations pass, while foreign-country remote roles, `Remote - EMEA`,
and generic `Remote`/`Worldwide`/`Anywhere`/no-location roles are dropped as
`other-country`. The checkbox only controls whether same-country remote roles
outside the selected areas are allowed; it never includes foreign remote roles
and does not lift `remote_deny_regions`. Empty means everywhere; postings with
unknown locations remain included at the area stage, while known postings
outside the selected areas are dropped before the model (`outside-region`) to
save tokens.
US state postal codes are accepted as whole location segments (`Ann Arbor,
MI`), with a collision guard so foreign country codes like `Berlin, DE` or
`Tel Aviv, IL` are not mistaken for states. An ambiguous city named without a
state (for example `Portland` or `Aurora`) counts as unknown and is always kept.
The US market and its state area picker remain owner-debug only. The match pane tells
a visitor that adding a CV unlocks search, and that filters unlock once jobs
are found; it promises matches rather than a button that cannot be pressed; the
drop zone is the only action before a CV. While a rerun replaces existing
results, the filters stay usable and only the decision buttons lock. The
**Remote** and **Hybrid** work-mode toggles combine as a union and keep their
state in the address bar (`remote=1`, `hybrid=1`). **min fit** is blank at the
20% floor and can be raised to 100; scores below 20 are stored but never
displayed, and the API clamps any lower request to the 20% floor. The hidden
jobs panel lists decided postings with a free-text search for jobs related to a
description such as “javascript developer”: it matches title, company, your
decision note, locations, posting description and stage with English stemming,
abbreviation/role aliases and a one-way JavaScript→related-technology
expansion, and restore clears the decision to bring the posting back. While a
search is active, results highlight the actual matched words in title/company
and show a short bounded snippet from the note, location, description or stage
when those fields explain terms the title/company do not, plus a `Showing
{shown} of {total} hidden` count on non-empty results.

On a fresh install with a CV and no directory the page shows a compact
**first-run screen** with the **Start setup and search** button and the
keep-tab-open/owner-cost note. The explanatory paragraph is not repeated there;
the pre-CV guide already explained the weekly directory and automatic fallback.
**Start setup and search** refreshes the signed company directory, then searches.

Before every **Find jobs** / **Start setup and search** the page posts `/api/companies/sync`; the backend fetches the signed company index (`GET /api/companies?market=<market code from the template manifest>`), verifies its Ed25519 signature and age, and merges it when it is newer than the last snapshot imported for that market. This also runs when the browser already has companies, so an older directory catches up instead of staying frozen; missing boards enter enabled, existing boards keep their local retired/miss state and refresh their metadata and segments. Importing on a fresh browser replaces the first-run screen with the normal search. When no newer index is available, an existing directory is still searched. Only when the directory is empty does it find companies that hire for the candidate's kind
of role — reading the CV, checking the public directory against the platforms
the market enables, no postings and no scoring — then searches their open
positions and scores them. In owner mode the note on the first-run screen adds that
owner-funded access uses a large share of the daily limit.

While the scan finishes, the result stays on screen for two seconds and the
button is disabled, so a second start cannot overlap the chained search.

The page renders structured progress, not log lines: outcome-based steps, a real
progress bar driven by `done / total`, and live detail such as `Finding companies —
142 of 909 names checked, 37 with open roles`, `Reading job boards — 4 of 9
companies, 1,210 postings so far` (bounded board batches) or `Reading job boards —
2 of 4 sources, 350 postings so far` (feeds and sweep adapters), and
`Scoring postings — 800 of 3,163 checked`.
Newly found company names are streamed through a `companies` event and capped in
the panel. The elapsed timer lives only in the run panel. Once ten companies
exist, the progress panel offers **Search the 37 companies found so far**. The
panel says completed batches are saved and the next search continues from them.

That action runs `action=follow`. It first waits for the CV plan (the status says `Preparing scoring for the companies found…` while the plan is generated), selects stored boards by the plan's segments, collects them and scores their new postings. Then three workers run at once — the sweep probes the market's public company list, one collector fetches each batch of ten boards it finds, and one scoring worker consumes postings as they arrive. Only new or changed postings are scored (the follow run sets `newOnly` for scoring). The market sweep continues inside the same run rather than waiting for **Refresh company list**. Stopping stops all workers.

There is no separate step strip; the first-run screen and the live status carry the sequence. `collectionPolicyFor()` and `collectionFreshness()` in `engine/collection-policy.ts` own the collection policy inputs (plan segments, enabled board sources, freshness/retry tuning) and classification; storage returns board/checkpoint rows. `/api/state` exposes the plan-scoped result: `staleBoards`, `neverCollected`, `failedBoards` as diagnostics, canonical `dueBoards` (respecting the retry cooldown), and `lastCollectionAt`. The directory line reads `221 companies in the directory · last checked 13 Dec` (using `lastCollectionAt`, falling back to the last company scan), appends `· N to check on the next search` from `dueBoards`, and is hidden while a run refreshes it. A partial run's status line similarly appends `N to check on the next search.` Cached matches stay visible throughout. **Settings →
Your data → Refresh company list** attempts the same signed-index sync first, then
runs the market scan on demand. A non-empty directory from
an import also enables search; the list is not required to be built by this
page. If a run's tab is hidden, the page says a suspended tab can pause it.

**Partial results.** With one model sample (the default), each scoring batch is saved as it completes and its `batch` event invalidates the job query (coalesced by a short timer), so matches stay visible and update as they are scored while the run continues. Apply/Skip stay locked until the run ends; open-posting links remain usable. With `SCORE_SAMPLES` above one, the saved batch is a single sample rather than the combined score, so nothing is saved per batch and the list appears at the end. Closing the tab mid-collection keeps every committed batch: the browser smoke test seeds 26 due boards, closes the tab while the 26th is still held, verifies `/api/state` shows one never-collected board after reopening, and resumes only that board on the next search.

## US market (coming soon; owner-debug enabled)

Each market template also declares its company-list provider/categories, seed
search text and aggregation registry keys. Run `npm run build:markets` after
adding or editing a template to regenerate `src/shared/market-manifest.ts` from
`templates/market.*.yaml`; browser seeding, Worker index routing, the index
build and the index CI matrix all read that single manifest. `npm run
check:markets` verifies the committed manifest is current without modifying it
and CI runs it before `npm run build:web`.

Templates also declare `market_label` and `launch_state` (`public` or
`debug`); the shared `market-options` contract derives option labels and UI
availability from those fields, and the US template uses `launch_state: debug`.

`templates/market.us.yaml` defines the US market with USD/year salaries, US
clearance/citizenship filters, full US state names, and expanded major-city
aliases. The prefilter enforces those patterns when the profile requires
authorization, normalizes annual pay floors to monthly, and drops remote roles
restricted to denied regions. **United States (coming soon)** is shown disabled in production
for normal visitors: `MarketStep` enables it only when the owner diagnostics
flag from `GET /debug` is active (`DEBUG_UI=true` and the caller is in
`DEBUG_IPS`). Selecting it uses the same collector/scoring pipeline as Israel.
The weekly signed index carries separate `companies/il/current.json` and
`companies/us/current.json` objects; for the US the seed comes from public
Wikipedia technology and software company categories, probed against the ATS
platforms, and the weekly US build also sweeps one bounded USAspending
recipient page per segment. Web-search discovery was removed. Adzuna is enabled for the US
and runs through the Worker proxy (server-side secrets) in hosted mode or
`.env` credentials in local CLI; it skips with a warning when unconfigured.
Jooble is enabled for the US as well (a key issued for `jooble.org`), using the
same Worker-proxy pattern; USAJOBS is enabled for the US through the Worker's
narrow keyword feed proxy using the free federal Search API key and contact
email. Comeet stays off for the US.

## Companies

The page has no company management or manual add-company control. The signed
weekly index supplies the directory when available; otherwise **a scan builds
it**: it probes the market's public company list against the ATS platforms that
accept a slug and keeps boards that report open roles. Curated Comeet and
Workday seeds are carried in the weekly signed index; web-search discovery was
removed. **Find jobs** / **Start setup and search** first merge a newer signed
index when available, then collect from the stored boards and skip discovery;
only an empty directory falls back to a scan. There is no
separate scan button: the prerequisite is part of the first search.

A run is owned by the page, not by the component that starts it. The progress
panel and **Stop** live above the wizard, so a scan started from Settings keeps
running after that dialog closes, and a scan started before a CV still shows its
progress. **Stop** aborts the request in flight, not only the next stage.

**Settings → Your data** holds **Refresh company list**, which tries the signed-index sync first (showing a pending label while it waits) and then runs the same market sweep on demand. The directory count and platform list are no longer shown in Settings; one plain note says "Look again for companies hiring in your field and update the list." It reports the companies added, and the run panel shows progress.

For Israel a scan reads a public company directory
([israelhightech.com/directory](https://www.israelhightech.com/directory/));
the weekly build additionally advances one bounded window of the Israel
Corporations Authority active company register from data.gov.il (32,000 rows,
ordered by company number, English-named rows only) and persists the cursor in
the R2 aggregation catalog. For the US it reads public Wikipedia
technology/software company categories and, in the weekly build, one bounded
USAspending recipient page per segment filtered by NAICS. Curated Comeet and
Workday seeds in `seeds/il-boards.json` are merged into the weekly IL catalog.
All sources skip names already in the directory and probe the rest against
every platform that can be addressed by a slug. The Israeli site's public anon
key is read from its own bundle on each run; no key is stored in this
repository. The shared signed index v2 carries employer segments and optional
Comeet tokens, so a CV plan can narrow collection to matching segments (with
unclassified boards still eligible and a full-directory fallback).

There is no search provider or search proxy. RemoteOK is a global posting feed
and Workable reads its country feed plus per-company widget boards for stored
companies; both are available in every mode. Keyed feeds (Adzuna, Jooble,
USAJOBS) use the Worker proxy in hosted mode or `.env` keys locally. The CLI
can still build a directory (`discover-list`, `discover -- <url>`) and
**Import data** brings it in. Import lives in Settings in both modes, so owner
mode has it too.

## Where the data lives

| Data | Place |
|---|---|
| jobs, scores, decisions, boards, constraints | SQLite in OPFS (`/config/jobs.db`) |
| profile, market, tracks | YAML files in a virtual filesystem mirrored to IndexedDB |
| run plan | JSON file in the virtual filesystem; cleared by Import and Clear |
| settings and API keys | `/config/settings.json`, IndexedDB; cleared by Import and Clear |
| SQLite `runs` rows | inside `jobs.db`, so included in Export |
| browser digest files | virtual files in the browser filesystem; not included in Export |
| CLI report snapshots | `runs/<stamp>-<action>.json` on disk (CLI/Node only) |
| backups | not files: **Settings → Export data** produces a zip of `jobs.db`, `README.txt`, `profile.yaml`, `market.yaml` and `tracks.yaml` |

`navigator.storage.persist()` is requested at boot, but browsers may still
evict. **Export before clearing site data.** The export zip contains `jobs.db`,
`README.txt`, `profile.yaml`, `market.yaml` and `tracks.yaml` when present. It
deliberately excludes API keys, settings, the run plan and digest/report files.

## Starting over

**Settings → Your data → Clear data** deletes everything this browser holds — the CV, job history, scores, decisions, notes, keys and settings — after its own confirmation dialog. It removes the OPFS database and config, the IndexedDB mirror, stored settings and cached responses, strips the address filters (`min`, `q`, `remote`, `hybrid`), clears browser storage keys starting with `jobjade` (such as the theme, language choice and monthly support-prompt timestamps) and the session scroll position, and performs a fresh navigation rather than a reload, so no Matches value survives. It cannot be undone; export first. Disabled while a run is in progress.

## Privacy notice

The page says where the data goes rather than asking for consent to a document
nobody reads. Two places carry it:

- a line under the CV drop zone: the CV stays in the browser, and reading it
  sends the text to the model provider;
- **Privacy** in the footer, which opens the same dialog as
  **Settings → About**: the controller and contact, what is stored locally,
  the model and public job-board/directory requests and when they happen, that
  Cloudflare processes
  request metadata and may set a security cookie during a bot challenge, that
  there are no advertising or tracking cookies, that optional cookieless
  analytics counts page views and anonymous aggregate funnel events without
  CV/job content or user identifiers, that sanitized application errors send
  error details, release, route and market to Sentry without CV/job/profile
  content or API keys, provider retention, the user rights, that clearing site
  data deletes everything, and — in owner mode — that the site supplies the
  keys through a proxy and pays for the requests. The optional analytics build
  flags and free Cloudflare tooling are documented in
  [`ANALYTICS.md`](./ANALYTICS.md).

The dialog lives in `src/ui/components/Privacy.tsx`; the owner-mode sentence is
rendered only when `settingsOn` is false. The terms dialog reads the same shared
paragraphs from `src/shared/legal.ts`. The old static `/privacy/`, `/terms/` and
`/about/` pages are retired and redirect to `/`.

## Support

**Support** in the header, footer and **Settings → About** open a voluntary
dialog when the build sets `SUPPORT_URL` or `TIP_URL`. The link goes to an
external payment provider; the app sees no donor identity and stores no
donation record. The after-value card appears once a month after an Applied or
Interview decision, never after a skip, and only when either URL is set; when
both are unset the Support entries and card are hidden.

Nothing is gated. The prompt is dismissible and rate-limited by
`localStorage`. Cost protection for owner-funded runs is a separate Cloudflare
rate limit, not a donation condition.

## Terms of use

**Terms** in the footer opens the binding terms: eligibility, acceptable use,
no employment guarantee, AI output is advice rather than fact, third-party
postings, the FSL license, disclaimers, liability and Israeli law. The same
dialog is linked from **Settings → About**. It lives in
`src/ui/components/Terms.tsx`; there is no account, so no acceptance flow —
continued use is acceptance.

This is product text, not legal review.

## What runs where

The React UI is served at `/`, with `noindex` headers. A worker hosts the
engine and answers `/api/*`, so the app code has no second server. The
browser's `fetch` and `EventSource` are bridged to that worker in
`src/web/bridge.ts`. The postMessage control contract is scoped:
`cancel-upload` aborts only that upload, `cancel-run` cancels only the active
run whose id matches, and abort listeners are removed when a request settles so
a completed upload's timeout cannot cancel a later search. The static pages at `/en/`, `/guides/` and its five guides, plus the
translated `/he/`, `/ru/` and `/ka/` landing pages, are plain generated HTML
under `src/shared/seo-pages.ts` and share no runtime with the app bundle. The "how it works" explanation is inline before a CV and
reopenable as a popup; About lives in Settings, while Privacy and Terms are
dialogs. Retired `/how-it-works/`, `/about/`, `/privacy/` and `/terms/` paths
redirect to `/`.

## Languages

The app starts in the first supported browser language from `navigator.languages`
(`en`, `he`/`iw`, `ru`, `ka`; anything else falls back to English) when no
explicit choice is stored. Picking a language in the header stores
`jobjade.locale.v1` in `localStorage`, which always wins on later visits; the
detected language is not written back, so an unset user keeps following the
system language. The header language picker shows flags and native names for
English, Hebrew, Russian and Georgian. Hebrew switches `<html>` to
`dir="rtl" lang="he"`; Russian uses `lang="ru"` and Georgian uses `lang="ka"`
(both LTR). Translations live in `src/ui/i18n/` with placeholders preserved;
raw postings, company names and model reasons stay in their source language.
All four languages were reviewed and approved (owner confirmation, 2026-12-18;
the expanded 2026-12-19 strings were confirmed by the owner on 2026-12-20;
reviewer names are not recorded in this repository). The 2026-12-20
Hosting privacy paragraph update for first-run market detection, the 2026-12-27
browser-storage privacy sentence update, the 2026-12-28 generic
`{label} (coming soon)` market option, the 25 user-facing toast/run/env/aria
and Settings/Support label strings added for localization cleanup, and the
collection freshness/progress/remaining strings added 2026-12-28, the
2027-01-01 remote-area checkbox label update (`Include remote roles outside my
selected areas (same country only)`), the 2027-01-01 area-stage helper note
update (`No area selected means all areas. Unknown locations are kept when
country matches.`), the 2027-01-01 work-mode filter and hint labels
(`Hybrid`, `hybrid`), the 2027-01-01 minimum-score empty-state message
(`No posting scored {min}% or above — press Find jobs to try again.`), the
2027-01-02 hidden-search placeholder (`Search title, skills or company`), and
the 2027-01-02 hidden-search match context labels (`Your note:`, `Location:`,
`Stage:`, `Showing {shown} of {total} hidden`) are drafts pending native
review; the 2027-01-02 deletion of the false CV-file-stays-in-browser sentence
from the Hebrew, Russian and Georgian landing pages (`src/shared/seo-pages.ts`)
is pending owner/native confirmation (no new translated wording was added); use
the project-local `.opencode/skills/localization-he-ru` skill and its
glossary/QA checklist before editing translations, and update its
`review-status.md` after a review. The
public site's `/en/`, `/he/`, `/ru/` and `/ka/` landing pages are indexable and included
in the sitemap; the site switches language with a no-JavaScript `<details>` menu
of links styled like the app picker, not an automatic redirect. Its header also
has the shared System/Light/Dark theme picker.

## Fields and professions

Fields are not limited to the starter presets. The model reads the field,
tracks and exclusions from the CV during planning; that dynamic `plan.field`
drives scoring prompts, prefilter exclusions, learning, digest labels and
Jooble/USAJOBS keywords (Adzuna is a country-wide feed without keyword input). `src/engine/fields.ts` provides 20 broad starter presets
(Hi-Tech & Software, Product & Design, Data & Analytics, Sales, Marketing,
Finance, HR, Healthcare, Education, Trades, Manufacturing, Logistics, Retail,
Public Sector, Creative, Science, Administrative and more) for fallback/no-plan
paths and UI defaults; custom plan field ids are accepted by track loading,
title matching and the plan view.

## Appearance

**Settings → Appearance** offers **System**, **Light** and **Dark**; the app
header has no appearance picker. The static public pages and the 404 page keep
a System/Light/Dark header picker because they have no Settings panel. Both
sites share `localStorage` key `jobjade.theme.v1`. The choice is applied before the
first render (`/theme.js` on static pages, `initTheme` in the app), and
**System** follows the OS preference while the page is open. The light palette
is a set of CSS variables; no rule is duplicated.

## Settings

One panel, opened from the header, with four sections:

- Fixed title and footer around a scrolling body; Close and the save status are always visible. Escape closes Settings; from Clear data it closes only the reset dialog; focus returns to the opener.
- **Model and search** — visible label, Saved badge and Show/Hide toggle for the key; text fields save on blur, selects on change; the footer says **Saving…** then **Saved**. The label is legacy: the section has a provider select, model field and model key, with no web-search fields. Owner mode has no fields.
- **Appearance** — System, Light or Dark (the only theme control in the app).
- **Your data** — export, import (with its own confirmation and clean navigation), red-tinted clear, and **Refresh company list** to sync the index and run a later market sweep.
- **About** — **How it works**, privacy notice, terms, support.

## Providers

In per-user mode the page calls providers directly, with the user's own keys.
In owner mode (`IS_SETTINGS_ON=false`) model calls go to `/api/llm` on the
Cloudflare Worker, which adds the owner key; see
[`PROXY.md`](./PROXY.md). The provider list is the same:

- Greenhouse, Lever, Ashby, Comeet, SmartRecruiters postings, RemoteOK, the
  company directory and its Supabase endpoint: CORS allowed
- Workable's country feed and per-company widget accounts, HiBob (`/api/job-ad`
  plus the root careers page title used for discovery verification), Comeet
  careers-page token discovery, Workday, and the SmartRecruiters and HiBob slug
  probes: forwarded by the Worker's `/api/ats`, which is allowlisted, adds
  HiBob's tenant header and forwards Workday's POST body
- Anthropic, OpenCode Go, DeepSeek and OpenAI: CORS allowed; Anthropic needs
  its direct-browser header, which the client sends, and OpenCode Go sends its
  session header (the Worker forwards or generates it). Provider request and
  response wire adapters live in `shared/llm-wire.ts` and are shared by the
  engine and the Worker; the Worker adds secret injection, timeouts and daily
  limits around the same adapter

Provider origins, ATS allowed routes/headers, feed-proxy descriptors (route, method, validation, upstream URL/headers, credentials, daily limit, paging and scheduler defaults) and scheduler/seed-health hooks are metadata descriptors (`shared/provider-directory.ts`, `shared/provider-proxies.ts`, `engine/ingest/provider-registry.ts`, `engine/provider-limits.ts`); the Worker, CSP builder and engine dispatch through them.

Adzuna, Jooble and USAJOBS need keys that Settings does not collect. Adzuna is
enabled for the US only (no Israeli coverage); Jooble is enabled for the US with
a key issued for `jooble.org` and disabled for IL (an `il.jooble.org` key is
required, and hosted IL also needs per-market secret selection); USAJOBS is
enabled for the US with a free federal Search API key and contact email. All
three are proxied by the Worker with server-side secrets (or use `.env` keys for
CLI/self-hosted runs). There is no JobJade application server; the Worker relays
model, Adzuna, Jooble, USAJOBS and the allowlisted ATS hosts, and stores nothing.
Collection defaults are 20
Workday pages / 400 details, 5 SmartRecruiters pages of 100 / 100 details, and
40 Workable feed pages; the corresponding env knobs are listed in
[`ALGORITHM.md`](./ALGORITHM.md).

## Importing a `.env`

Settings → **Import .env** reads the file in the page; nothing is uploaded.
The picker accepts any file, because `.env` has no registered extension and an
extension filter can hide it. If your file manager hides dotfiles, show hidden
files first (Cmd+Shift+. on macOS).
It imports:

- one model key, with the same precedence as the local server: Anthropic,
  OpenCode Go, DeepSeek, OpenAI
- `LLM_MODEL`

Other names are reported and ignored. Search keys (`SERPER_API_KEY`,
`BRAVE_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_CSE_ID`) and the
Adzuna/Jooble/USAJOBS keys are among them: web-search discovery was removed, and
the proxy-only feed keys are not available from a browser origin. If several model keys are present, the
highest-precedence one is used and the others are named in the note.

The values are stored in this browser, like keys typed by hand.

## Moving an existing installation

Zip `jobs.db` from `config/` with `profile.yaml`, `market.yaml` and
`tracks.yaml` when present, and use **Import data** in Settings. The importer
accepts only those four files: it ignores `run-plan.json`, backup snapshots
and other files. On success it writes the supplied database and config files,
clears saved settings and the run plan, and replaces the browser database;
a failure restores the previous files and database. API keys and settings are
not included in the backup and must be entered again, and the next run
generates a new plan if needed.

## What is gone, on purpose

- the daily scheduler and the agent: a closed tab runs nothing
- the CLI: the page is the interface
- server-side backups: export is the backup; automatic filesystem snapshots are CLI/Node only, and browser imports wait for config commit with rollback on failure

## Limits

- clearing site data deletes everything
- CV uploads are limited to 12 MB and `.pdf`, `.docx`, `.md` or `.markdown`; DOCX archives and exported-data imports are bounded in entry count and expanded size, and imported files are capped at 64 MB compressed
- browser quota and eviction vary; keep an export
- API keys are readable by any script on the origin; when analytics is enabled
  the only third-party script is Cloudflare's cookieless Web Analytics beacon,
  and sanitized error reports are sent to Sentry's HTTP endpoint, but an XSS
  would still expose keys
- no cross-device sync
