# Owner-key mode

There are two ways to supply model keys:

| `IS_SETTINGS_ON` | Key fields | Who pays | Where the key lives |
|---|---|---|---|
| `true` | in Settings | each visitor | their browser |
| `false` | absent | the owner | Cloudflare Worker secrets |

The flag is required; a build without it fails.

## Diagnostics flag

`DEBUG_UI` is a Worker variable, not a build flag: the page asks `/debug` once
per load. It controls the CV's years line, the `What` plan block (field, tracks,
exclusions), the run funnel and the reject reasons. It is `"true"` in
`wrangler.jsonc`, and only addresses in `DEBUG_IPS` receive `true` from
`/debug`.

The answer is true only when `DEBUG_UI` is `"true"` **and** the caller's
`CF-Connecting-IP` appears in `DEBUG_IPS`, a comma-separated allowlist. The
allowlist is a secret, not config, so it stays out of the repository and
survives deploys:

```bash
npm exec -- wrangler secret put DEBUG_IPS   # e.g. 2a0d:6fc0:315:e800::/64,203.0.113.7
```

With the list empty, nobody sees diagnostics. There is no query-parameter
override; the Vite dev server and `npm run preview:web` (`scripts/serve-web.ts`)
answer `/debug` with true instead. The optional Node UI server does not
implement `/debug`.

The second mode uses the Worker proxy in `src/worker/`. The browser calls
`/api/llm`; the Worker adds the key and forwards to the provider. Web-search
discovery and the owner search proxy were removed, so the Worker exposes no
`/api/search`. The Adzuna, Jooble and USAJOBS feeds use the same key-hiding
pattern in every hosted mode: `GET /api/geo` returns the coarse Cloudflare
`CF-IPCountry` value (or `null`) with `no-store`/`noindex` for first-run market
selection; it is not logged or sent to analytics.
`GET /api/adzuna?country=<cc>&page=<n>` validates country/page and calls the
fixed Adzuna endpoint with `ADZUNA_APP_ID` / `ADZUNA_APP_KEY`;
`POST /api/jooble` validates a JSON body of `keywords`, `location` and `page`
and calls the fixed Jooble endpoint with `JOOBLE_KEY` hidden in the upstream
URL; `GET /api/usajobs?keyword=<text>&page=<n>` validates the keyword and page
and calls the fixed USAJOBS Search endpoint with `USAJOBS_API_KEY` and
`USAJOBS_USER_AGENT` headers. **No key is compiled into `dist/web`.**

All three feed proxies share one descriptor-driven handler: upstream redirects
are rejected, responses must be JSON and are capped at 4 MiB, and missing
secrets answer 503 with the machine-readable code `feed_not_configured`. A
provider's 429 or 5xx status is forwarded with `Retry-After`, so the browser's
scheduler backs off on the real status instead of a generic 502. Other upstream
failures stay 502.

## Shared company index

The public company list is aggregated in a normalized SQLite catalog and a
signed per-market JSON index is built **weekly** in CI (and on manual
dispatch). A browser verifies the index before importing anything, so it cannot
be poisoned and no visitor repeats the sweep. See
[`AGGREGATION.md`](./AGGREGATION.md) for the catalog/schema/classification
design.

- **Build:** `.github/workflows/index.yml` runs `npm run build:index -- --market <CODE>`
  weekly as a **matrix job per market** (`fail-fast: false`, per-market
  concurrency group). Each job uses a throwaway runtime config/database, a
  durable aggregation catalog restored from `aggregation/<slug>/state.sqlite`
  in R2, signs a v2 payload with board `companyId`/`segments`, and uploads
  `companies/<code>/current.json`; the IL job also updates the legacy root
  `companies/current.json` during rollout and advances one bounded Israel
  Corporations Authority registry window, while the US job advances one
  bounded USAspending recipient page per segment. A manual dispatch can pass one market
  code to rebuild only that country.
- **Sign:** Ed25519. The private key is the `INDEX_SIGNING_KEY` secret; the raw
  public key is the `INDEX_PUBLIC_KEY` repository variable, compiled into the
  page (`vite.web.config.ts`). A response carrying a different key proves
  nothing, which is why the key is not fetched at runtime.
- **Serve:** the Worker reads the market object from the `COMPANIES` R2 binding
  and returns it (falling back to the legacy root key for IL). There is no write
  route: `POST /api/companies` answers 405.
- **Verify and merge:** every **Find jobs** / **Start setup and search**
  attempts a sync before running, not only a fresh browser. The page posts
  `/api/companies/sync`; the backend fetches the index, checks the signature
  over the canonical bytes, validates the schema (version, market, platform
  names, segment ids, size), requires the index market to match the browser's
  selected market, and rejects an index older than 30 days. A newer snapshot is
  merged (missing boards enter enabled; existing boards keep local
  enabled/misses state while metadata, role counts and segments update) and
  recorded under the market-scoped `index.<MARKET>.at` meta key; the same or an
  older snapshot is a read-only no-op. A bad signature, an old version, a wrong
  market, a stale snapshot or an unknown platform fails closed: the existing
  directory still searches, or the page scans if the directory is empty.
- **Segment filtering:** the CV plan may return 0–3 employer segment ids; the
  engine collects matching boards plus unclassified boards, falling back to the
  whole directory when the plan names none or nothing matches.
- **Local-first:** a local site build without an index public key has no shared
  index, so it scans and `GET /api/companies` answers
  `{payload:null,signature:null}`. The local Node server and CLI can sync the
  published signed index when `INDEX_PUBLIC_KEY` is configured (see
  [`SERVER.md`](./SERVER.md)).
- **Workflow safety:** `company-index` runs only on its schedule or manual
  dispatch, has read-only permissions, and skips build/publish with a warning
  when `INDEX_SIGNING_KEY` is unset. `npm run build:index` verifies its own
  signature and refuses to publish an empty index for any market; the uploaded
  artifact is reused only after the browser-side verification.

### One-time setup

```
npm exec -- wrangler r2 bucket create jobjade-companies
openssl genpkey -algorithm ED25519 -out index-key.pem
```

Add the binding to `wrangler.jsonc`:

```jsonc
"r2_buckets": [{ "binding": "COMPANIES", "bucket_name": "jobjade-companies" }]
```

The bucket is internal infrastructure and is not part of the visible brand.

The signed index requires this setup; without the R2 binding and keys the
route answers `{payload:null}` and the page falls back to a scan. Cloudflare must have R2
enabled on the account before `npm exec -- wrangler r2 bucket create` works; the dashboard
prompts for that one-time activation. Then set `INDEX_SIGNING_KEY` (the PEM,
repository secret), `INDEX_PUBLIC_KEY` (the raw 32-byte public key, base64,
repository variable; `npm run build:index` prints it), and
`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` with permission to upload to
R2. Run the `company-index` workflow manually once, check
`GET /api/companies?market=IL|US` returns a payload and signature, and verify a fresh
visitor imports the boards without scanning. Rotation: create a new Ed25519
pair, update both secret and variable, redeploy the site (the public key is
compiled in), then rebuild the index; rollback is removing the public key or
binding so browsers fall back to the local scan.

## ATS proxy

`/api/ats` is not owner-specific: every mode uses it for allowlisted JSON API
endpoints that send no CORS headers, plus bounded HTML discovery pages where
browsers cannot read cross-origin pages directly. It forwards GET, and POST for
Workday's POST-only listing endpoint, only to allowlisted hosts and paths:

- `jobs.workable.com` (`/api/v1/jobs`), `apply.workable.com`
  (`/api/v1/widget/accounts/...`), `api.smartrecruiters.com`
  (`/v1/companies/.../postings...`)
- `*.careers.hibob.com` (`/api/job-ad`, root `/`), with the tenant header added
  from the hostname
- `*.wdN.myworkdayjobs.com` (`/wday/cxs/...`)
- `comeet.com` / `*.comeet.com` public careers pages (excluding
  `/careers-api/`)

The allowlisted routes and headers come from `shared/provider-directory.ts`
ATS descriptors; CSP connect origins derive from the same provider metadata.

Non-HTTPS URLs, credentials, custom ports, encoded/traversal paths and every
other host or path are rejected with `400`. POST bodies must be JSON
(`Content-Type: application/json`, max 64 KiB; otherwise 415/413). Upstream
3xx redirects and non-JSON API responses are rejected with `502`; JSON success
responses pass through as `application/json` with `no-store` and `nosniff`.
Allowlisted HTML discovery pages must answer 2xx `text/html`, are limited to
256 KiB and pass through raw as `text/html; charset=utf-8` with `no-store` and
`nosniff`; HTML parsing (HiBob page title, Comeet public token) stays in the
engine's ingest/provider modules, never in the Worker. No key is involved and
nothing is stored.

## Configure owner mode

### 1. Build flag

Set the repository secret:

```bash
gh secret set IS_SETTINGS_ON --body false
```

The deploy workflow passes it to `npm run build:web`. With `false`, the site
removes the key fields and the engine uses the proxy. The Adzuna proxy is
available in either mode when `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` repository
secrets are set (and `JOOBLE_KEY` for Jooble; `USAJOBS_API_KEY` and
`USAJOBS_USER_AGENT` for USAJOBS); the deploy workflow syncs them to Worker
secrets.

### 2. Worker secrets

The deploy workflow syncs them from GitHub when `IS_SETTINGS_ON=false`:
`OPENCODE_API_KEY` becomes `OWNER_LLM_KEY` and the `LLM_MODEL` variable becomes
`OWNER_LLM_MODEL`. The provider comes from the `OWNER_LLM_PROVIDER` repository
variable. The build also bakes `LLM_MODEL` as the browser's effective model
identity so changing the model invalidates stored scores on the next deploy.

OpenCode Go requires `x-opencode-session` for routing and prompt caching. The
page sends one per load; the Worker forwards it when it looks like an id and
generates one otherwise, so a request can never go upstream without it.

To set them by hand instead:

```bash
npm exec -- wrangler secret put OWNER_LLM_PROVIDER   # anthropic | openai | deepseek | opencode
npm exec -- wrangler secret put OWNER_LLM_MODEL      # e.g. deepseek-chat
npm exec -- wrangler secret put OWNER_LLM_KEY
```

They are stored by Cloudflare, not in the repository. The key is never in the
bundle; the non-secret model identity is baked into the browser build as
`LLM_MODEL`, so supply `LLM_MODEL=<same model>` when building owner mode and
keep the Worker `OWNER_LLM_MODEL` secret matching it. `OWNER_LLM_PROVIDER` is
not part of the browser prompt key; changing only the provider without changing
the model does not invalidate stored scores. Deploy syncs owner secrets
before uploading the new bundle so a mismatch is self-correcting; on a fresh
Cloudflare account run the initial deploy once so the Worker exists before
secret sync.

### 3. Deploy

Push a `v*` tag. The deploy workflow builds with the flag, bundles the Worker,
and uploads the assets. `wrangler.jsonc` runs the Worker first for every request
(`run_worker_first: true`); it serves API routes, redirects, headers and the
static assets from `dist/web`.

## Security

**The proxy is a public endpoint.** Anyone who can load the site can call it and
spend the owner's key. Four layers apply:

- **Daily limit per address.** A Durable Object counts owner-funded model
  calls (`OWNER_LLM_DAILY`, default 1000), reserved model tokens
  (`OWNER_LLM_DAILY_TOKENS`, default 2,000,000; each call reserves
  `ceil(input chars / 3) + requested maxTokens` before forwarding), Adzuna
  proxy calls (`OWNER_ADZUNA_DAILY`, default 300), Jooble proxy calls
  (`OWNER_JOOBLE_DAILY`, default 100) and USAJOBS proxy calls
  (`OWNER_USAJOBS_DAILY`, default 100); IPv6 callers are keyed by `/64` prefix.
  At a limit it answers 429 with `Retry-After`; counters reset at UTC midnight.
  Owner mode has no own-key fallback for model calls. Explicitly setting
  `OWNER_LLM_DAILY` to `0` disables both LLM call and token limits; setting
  another count limit to `0` disables that feed limit. A missing `RUN_LIMIT`
  binding (unless all applicable limits are explicitly `0`) or
  empty/whitespace/malformed limit fails closed. The Adzuna proxy routes only
  the comma-separated countries in `OWNER_ADZUNA_COUNTRIES` (default `us`);
  malformed values fail closed.
- **Request checks.** Browser-facing proxy routes reject foreign `Origin` and
  any `Sec-Fetch-Site` other than `same-origin`/`none` (missing headers are
  allowed for non-browser clients), require JSON where a body is JSON, and cap
  inputs before forwarding: LLM body 256 KiB (system 64k chars, user 128k
  chars, max 32k tokens), ATS POST 64 KiB, Jooble body 2048 bytes, analytics
  body 512 bytes. USAJOBS accepts only a keyword of 1-120 characters and a
  page from 1 to 5. Oversized bodies return 413; wrong content types return
  415.
- **Cloudflare Access or a WAF rate rule** for burst and abuse protection.
- **Keep the site private** if it must not be public.

Keys in Worker secrets are not exposed to the browser, but they fund every
request. Rotate them like any shared credential.

## Local owner mode

`IS_SETTINGS_ON=false npm run build:web` builds the hidden-settings site, but
`vite preview` has no proxy. Use Wrangler for the full path (provide local
Worker secrets in `.dev.vars` when testing owner mode):

```bash
IS_SETTINGS_ON=false LLM_MODEL=owner-model npm run build:web
npm exec -- wrangler dev
```

## What this changes

- The site is no longer serverless-only: the Worker proxies model calls in
  owner mode and the allowlisted ATS hosts plus Adzuna/Jooble/USAJOBS feed
  endpoints in every mode.
- Owner mode has per-address daily limits by default; tune them in
  `wrangler.jsonc` or put Access/WAF in front for stronger protection.
- Per-user mode is unchanged: Settings visible, direct provider calls.
