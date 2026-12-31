# Observability

How JobJade observes its static site, browser Worker engine and Cloudflare
Worker without collecting CV, job, profile, filter-text, decision or API-key
content.

## Principles

1. Observe behaviour, not user data: no free-form strings, prompts, queries,
   notes, job text or keys.
2. Aggregate or sanitized only: no user/session IDs, cookies, replay or
   fingerprinting.
3. Every alert maps to a runbook or owner action.
4. Redaction and schema rejection are tested in CI.
5. Use free-tier native tooling first: Cloudflare metrics/logs, Workers Analytics
   Engine and Sentry.

## Service level indicators

| Journey | SLI | Target |
|---|---|---|
| App load | `/` and `/assets/*` non-5xx ratio | 99.9% monthly |
| App load | Core Web Vitals p75 | LCP ≤2.5s, INP ≤200ms, CLS ≤0.1 |
| CV upload | `cv_upload_succeeded / (succeeded + failed)` excluding cancel | ≥98% |
| First search | `search_completed(ok) / (ok + error)` excluding cancel | ≥95% |
| First scan | `first_scan_completed(ok) / (ok + error)` excluding cancel | ≥95% |
| Browser reliability | Crash-free loads; error volume trend | ≥99% crash-free |
| Company index | Weekly publish success; IL index age | 99% of weeks; ≤192h (8 days) |
| Worker proxy | Non-upstream 5xx ratio; provider 429/5xx tracked separately | 5xx <1% per 5m |
| Privacy | Sanitized log/error tests pass; no PII findings | 100% |

`/api/llm` latency depends on the provider; track provider timeout/error rate
and p95 separately rather than promising a latency SLO the owner does not
control.

## Telemetry layers

### Cloudflare Worker

- Cloudflare built-in Worker metrics provide requests, status codes, CPU and
  duration per route.
- `src/worker/index.ts` writes sanitized JSON lines to Workers Logs through
  `logEvent()`:
  - `worker_error` on caught LLM, ATS, Adzuna, Jooble, USAJOBS and top-level
    fetch exceptions
  - `upstream_error` on provider failures (provider, status, upstream status)
  - `daily_limit` when the owner-funded daily limit returns 429
  - `index_unavailable` when the R2 company index read fails
  - `analytics_rejected` when a funnel payload fails the allowlist
  - `request_error` for every 4xx/5xx response
  - `request_ok` for a deterministic 2% sample of successful requests
  - `worker_misconfigured` when an owner key/provider is missing
- `logEvent()` accepts only a fixed field allowlist: `route`, `operation`,
  `provider`, `status`, `upstreamStatus`, `durationMs`, `market`, `reason`,
  `kind`. Unknown fields are dropped, strings are newline-stripped and capped,
  and request bodies, headers, IPs, prompts, queries and keys are never passed.
- `GET /api/health` returns `{ ok: true, release }` with `Cache-Control:
  no-store` and `X-Robots-Tag: noindex`; it exposes no configuration or internals.
  The deploy workflow syncs `APP_VERSION` to the Worker so the canary can verify
  the live release.

### Browser and local web worker

- Sentry receives sanitized errors from browser, local web worker and
  Cloudflare Worker (see `docs/ANALYTICS.md`), routed to EU/default or US
  projects by market. No Session Replay, DOM breadcrumbs or page content.
- Safe aggregate reliability events in the fixed analytics allowlist:
  - `first_match_ready` — first scored batch arrives during a run
  - `early_search_clicked` — user chooses to search discovered companies early
  - `worker_boot_failed` — local web worker emits an error
  - `area_filter_used` — area chips are saved (`selected`) or cleared (`cleared`); no area value is sent
- Cloudflare Web Analytics can provide cookieless Core Web Vitals/RUM when
  `ANALYTICS_TOKEN` is configured; no separate RUM SDK is used.
- Owner diagnostics (`GET /debug` true via `DEBUG_UI` + `DEBUG_IPS`) show the
  live engine search log in the page: per-source collection times, company-list
  sweep elapsed time, scoring batch summaries/retries, stage times and host
  throttling. The panel is hidden for normal visitors and keeps the last run's
  lines so the slow stage can be inspected after completion.

### Product funnel

`POST /api/analytics` accepts only the fixed allowlist and writes aggregate rows
to Cloudflare Workers Analytics Engine `jobjade_events`. Full event and privacy
contract: [`ANALYTICS.md`](./ANALYTICS.md).

Decision events (Applied/Skipped), job views, match-filter text and per-user
history are intentionally not collected.

### Company index and workflows

- The weekly `company-index` workflow runs one matrix job per market
  (`npm run build:index -- --market <CODE>`), signs each payload and publishes
  `companies/il/current.json` and `companies/us/current.json` to R2; a failure in
  one market does not block the others.
- `scripts/health-check.ts` is the synthetic check:
  - `/` returns 200 with app shell, noindex and COOP/COEP isolation headers
  - `/api/health` returns `{ ok: true }` (and expected release in deploy canary)
  - `/api/companies?market=IL` returns payload + signature, valid IL index and
    age within `MAX_INDEX_AGE_HOURS` (default 192h / 8 days in monitoring; deploy canary uses 720h)
  - `GET /api/analytics` returns 405 JSON, proving the endpoint is live without
    writing a row.
- `scripts/production-smoke.ts` is the extended read-only production smoke:
  static docs/language pages, robots/sitemap/manifest, redirects and 404, IL/US
  signed-index freshness, API contracts, and a Playwright browser UI shell check
  with DNT/GPC and request interception blocking non-GET, analytics and
  third-party requests (automatic Web Analytics injection must be disabled).
  Run with `--no-browser` when Chromium is unavailable.
  The `production-tester` agent (`/production-test`, `production_test` tool)
  wraps these checks.
- `.github/workflows/monitor.yml` runs the synthetic production check and the
  latest completed-run check for every operational workflow except `monitor`
  itself (`company-index`, `ica-backfill`, `us-backfill`, `seed-health`,
  `validate-market`, `integration`, `deploy`, `release`, `github-agent`) every
  30 minutes and on manual dispatch. The monitor excludes its own previous run
  (`--exclude monitor`) so an old transient failure cannot keep future monitor
  runs red forever; `github-agent` still watches `monitor`, and a failed monitor
  run remains visible in Actions. The workflow step fails when the latest
  non-cancelled completed run has conclusion `failure`, `timed_out`,
  `startup_failure` or `action_required`, printing the workflow, time and run
  URL; in-progress, queued, cancelled and missing workflows are skipped, and
  cancelled runs are skipped by inspecting up to ten recent completed runs so
  a cancellation cannot hide an older failure within that window. Invalid
  `--exclude` arguments, API errors and a check that verifies no workflows fail
  the job. It is read-only and secret-free.
- `.github/workflows/github-agent.yml` runs on GitHub-hosted runners every 15
  minutes (and on manual dispatch), independent of any local machine. It checks
  the latest completed operational workflow runs (excluding itself), picks the
  first failure without an existing `agent/fix-*` branch or open diagnosis
  issue, and runs OpenCode with the `github-agent` agent for that failure. The
  detection and model jobs are read-only; the model step gets `OPENCODE_API_KEY`
  and `LLM_MODEL` with no GitHub token and no shell access to repository code
  (only read-only git inspection), writes a patch artifact, and never publishes
  raw model output in PRs or issues. A separate secret-free validation job applies that patch in
  a fresh checkout, verifies changed paths with the trusted `main` script, and
  runs `npm test && npm run test:ui`. The publish job runs only after validation
  succeeds, checks out a fresh `main` without persisted credentials, applies
  the same patch, verifies changed paths, pushes an `agent/fix-*` branch with
  hooks disabled, and opens a draft PR with `contents: write`,
  `pull-requests: write`, `issues: write` and `actions: read`; when the agent
  produced no changes it opens a diagnosis issue without raw agent log content.
  It never merges, tags or deploys, runs only from `refs/heads/main`, and never
  runs on pull requests.
- The deploy workflow runs `scripts/health-check.ts` as a release canary after syncing
  `APP_VERSION`, `SENTRY_DSN` and `SENTRY_DSN_US`. When `EXPECTED_RELEASE` is
  set, `/api/health` release mismatches retry within a bounded budget
  (`HEALTH_RELEASE_ATTEMPTS` default 15, `HEALTH_RELEASE_RETRY_MS` default
  2000ms) so a Worker secret propagating to edge nodes does not fail a healthy
  deploy.

## Alerts

Configure these in the alerting surfaces available to the owner:

### Immediate / page

| Condition | Source | Action |
|---|---|---|
| `/` non-200 or missing isolation/noindex headers | monitor workflow / Cloudflare | Roll back deployment; see RUNBOOK |
| `/api/health` failed or release mismatch after deploy | deploy canary / monitor | Check deploy, Worker version and `APP_VERSION` sync |
| Worker 5xx >5% over 5m | Cloudflare Worker metrics | Inspect Sentry/Worker logs; check providers and keys |
| New Sentry issue or >3× error spike | Sentry alerts | Triage issue; fix or rollback |
| Owner provider 401/403 | Worker `upstream_error` log | Rotate/re-sync owner key |
| IL/US index missing/stale >8 days or watched operational workflow failed | monitor / GitHub Actions | Inspect the failed run linked by `scripts/workflow-health.ts`; fix the cause; re-dispatch the workflow |
| Analytics/Sentry ingestion stops | Cloudflare/Sentry | Check DSN/analytics variables and endpoint |

### Warning / daily review

- Search or scan success below SLO for 1h
- CV upload failure rate >5%
- IL index age approaching 8 days
- Fallback scan/no-index rate rising
- Daily limit 429s unusually high
- Sentry error budget burn

Do not alert on user cancellations, expected form-validation 4xx, recovered
retries or single failed browser fetches.

### Sentry alert rules (configure in Sentry UI/API)

The repository cannot create Sentry alert rules without a Sentry management auth
token. Configure these once per project (EU and US):

1. **New issue** in project → immediate email.
2. **Regression** on a released issue → immediate email.
3. **Error count spike** for any issue >3× its 7-day hourly baseline → email.
4. **Release regression**: new issue first seen in latest release with >5 events
   in 5 minutes → email.

Alerts should link to [`RUNBOOK.md`](./RUNBOOK.md).

## Dashboards

1. **Service health** — Cloudflare Worker requests, 4xx/5xx, CPU/duration;
   monitor workflow status.
2. **Funnel** — Analytics Engine `jobjade_events` queries from
   [`ANALYTICS.md`](./ANALYTICS.md), plus `first_match_ready` and
   `early_search_clicked` counts.
3. **Client health** — Sentry issue count, release health, error rate; Core Web
   Vitals if Cloudflare Web Analytics token is configured.
4. **Data pipeline** — `company-index` run status, IL/US board counts, index age,
   signature/fallback failures from Worker logs and browser verification errors.
5. **Privacy checks** — CI redaction/log tests, `analytics_rejected` count,
   alert if it spikes after a deploy.

## Privacy guardrails

- Fixed allowlists for analytics events and Worker log fields.
- No request bodies, headers, IPs, prompts, queries, notes or keys in logs.
- No CV/job/profile/decision analytics; no user IDs or session IDs.
- Sentry redacts tokens/JWTs/emails/query strings and skips aborted/cancelled
  errors plus injected in-app browser/extension scripts and CefSharp/Outlook
  SafeLinks bridge rejections; no replay or full tracing.
- `docs/ANALYTICS.md` and the privacy notice disclose aggregate analytics and
  sanitized error reporting.
- Suspected telemetry leak: disable DSN/analytics variables, inspect/redact,
  rotate keys if involved, document in `RUNBOOK.md`.

## Rollout status

- [x] Phase 1: SLOs documented, `/api/health` added, synthetic monitor and deploy
  canary added, Sentry alert-rule definitions documented.
- [x] Phase 2: sanitized structured Worker logs, new aggregate browser events,
  index freshness checks, redaction/log tests.
- [x] Phase 3: dashboards/runbook definitions, canary checks, monitor workflow.
- [ ] Manual external setup: configure the four Sentry alert rules in both Sentry
  projects and set `ANALYTICS_TOKEN` if Core Web Vitals RUM is wanted. These
  require dashboard/API credentials not present in the repository.
