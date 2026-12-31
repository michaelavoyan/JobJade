# Runbook

Short procedures for alerts and production incidents.

## Site down or bad headers

1. Check the monitor workflow and `curl -sI https://jobjade.com/`.
2. Verify `/` returns 200 with `X-Robots-Tag: noindex, nofollow`,
   `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy:
   require-corp`, CSP, `X-Frame-Options: DENY`, HSTS and `X-Content-Type-Options:
   nosniff`.
3. Check the latest `deploy` workflow run and Cloudflare Worker deployment.
4. Roll back:
   ```bash
   npm exec -- wrangler rollback
   ```
   or Worker → Deployments → Rollback in Cloudflare.
5. Re-run the synthetic check:
   ```bash
   HEALTH_URL=https://jobjade.com node scripts/health-check.ts
   ```

## Worker 5xx spike

1. Open Cloudflare Worker metrics and filter by route.
2. Check Sentry for the same release/time window.
3. Check Worker logs for `worker_error`, `upstream_error`, `daily_limit` and
   `worker_misconfigured` events. Logs contain only coarse fields; never copy
   request bodies or keys into issues.
4. If an owner provider returns 401/403, rotate the repository secret and
   redeploy so the Worker secret sync updates.
5. If caused by a deployment, roll back and open a fix PR.

## Search or scan failures

1. Query `jobjade_events`: `search_completed` / `first_scan_completed` grouped by
   `result`, `locale`, `mode`.
2. Check Sentry for `run:*` / worker errors.
3. Verify provider/board endpoints and owner daily limits.
4. Confirm the failure is surfaced to the user (not an empty success).

## Validate a market before launch

Run `npm run validate:market -- --market <CC>` locally, or dispatch the weekly
`validate-market` workflow with a market code or blank for every country. It
runs a bounded real plan → collect → prefilter → model score → digest and writes
`out/validation/<cc>.json`. See [`VALIDATION.md`](./VALIDATION.md).

## Company index missing, stale or rejected

1. Run the `company-index` workflow manually; pass a market code to rebuild
   only that country, or leave it blank for every market.
2. Confirm R2 has `companies/il/current.json` and
   `companies/us/current.json`; check `INDEX_SIGNING_KEY` is present.
3. Verify `GET /api/companies?market=IL` returns payload + signature; the
   synthetic check validates market, board count and age.
4. Signature failures in browser/Sentry point to an `INDEX_PUBLIC_KEY` /
   `INDEX_SIGNING_KEY` mismatch; rotate both and redeploy, then rebuild.
5. A local CLI/server directory that is stale means the local sync did not run:
   put `INDEX_PUBLIC_KEY` in `.env` and run `npm run sync-index`; `run`/`collect`
   also sync best-effort unless `SYNC_PUBLISHED_INDEX=0` or `--no-index-sync`.

## Curated seed health failure

1. Open the failed daily `seed-health` matrix job (IL × `comeet`, `workday`,
   `hibob`) and read its job summary for the unhealthy seed.
2. Check the board's public endpoint. A definitive 401/403/404/410 is dead:
   verify the employer's current public board and update or remove the entry in
   [`seeds/il-boards.json`](../seeds/il-boards.json). A valid 200 response with
   zero roles is a live board with no current openings (`ok: true`, `roles: 0`,
   and `totalRoles` for a market-filtered Workday board), not a failure.
3. 429 and network errors are transient and stay green; rerun locally with
   `npm run audit:index -- --market IL --verify-seeds --seed-ats <ats>
   --strict-seeds` before changing a seed.
4. The weekly `company-index` build remains the authoritative seed check and
   drops definitively dead seeds with a warning.

## Analytics contract rejection spike

1. Check `analytics_rejected` Worker logs and recent deploy release.
2. Verify client/shared event allowlists match the Worker contract.
3. If unexpected, disable `ANALYTICS_ON` and redeploy, then fix.

## Suspected PII in telemetry

1. Stop ingestion: unset `SENTRY_DSN`, `SENTRY_DSN_US` and/or `ANALYTICS_ON` in
   repository variables and redeploy.
2. Inspect affected logs/events without copying personal data into issues.
3. Rotate any exposed keys/secrets (Cloudflare, owner provider, Sentry).
4. Add a regression test to `tests/sentry.test.ts`, `tests/worker.test.ts` or
   `tests/analytics.test.ts` before re-enabling.
5. Record what happened and the fix in `docs/releases/` / `docs/DECISIONS.md`.

## Post-deploy canary failure

1. `Verify deployment` runs `scripts/health-check.ts` with
   `EXPECTED_RELEASE`; it retries a release mismatch for a bounded propagation
   window, so a failure means the Worker secret/version did not sync.
2. Confirm `Sync release version to the Worker` succeeded.
3. Re-run the check or redeploy; if `/api/health` 404s, confirm the Worker
   bundle actually updated.

## Monitor failure

- `.github/workflows/monitor.yml` is read-only and secret-free. Re-run it
  manually from Actions or locally:
  ```bash
  HEALTH_URL=https://jobjade.com node scripts/health-check.ts
  GITHUB_REPOSITORY=michaelavoyan/JobJade node scripts/workflow-health.ts --exclude monitor
  ```
  Set `GITHUB_TOKEN` when running locally if the anonymous GitHub API rate limit
  is low.
- It also checks the latest completed run of every operational workflow
  **except `monitor` itself**: excluding its own prior run prevents an old
  monitor failure from keeping every later check red after the underlying
  incident is fixed. `github-agent` still watches `monitor`. A failed,
  timed-out, startup-failed or action-required run prints the workflow,
  conclusion, time and run URL; open that run, fix the cause, and re-dispatch or
  push the fix so the next monitor check clears. In-progress, queued, cancelled
  and missing watched workflows are skipped; the CI drift test keeps the watched
  list equal to `.github/workflows/*.yml` minus `.github/workflows/test.yml`
  and the monitor check itself excludes `monitor`. Cancelled runs are skipped
  within up to ten recent completed runs to find the latest non-cancelled
  result, so a concurrency cancellation cannot hide an older failure within
  that window.
- A failed monitor run is the alert; use the checks above.

## GithubAgent failure responder

- `.github/workflows/github-agent.yml` runs on GitHub-hosted runners every 15
  minutes, independent of any developer machine. It detects a failed
  operational workflow, runs `github-agent` on a fresh
  `agent/fix-<workflow>-<run>` branch with no GitHub token and no repository
  code execution, then a separate secret-free job applies the patch and runs
  `npm test && npm run test:ui`. A fresh publish job pushes the branch and
  opens a draft PR, or opens a diagnosis issue when the agent produced no
  repository changes. If validation fails, the workflow fails before opening a
  PR or issue.
- Trigger it manually with `gh workflow run github-agent.yml --ref main`.
  Inspect the workflow run, the draft PR or the `GithubAgent could not fix ...`
  issue. It never merges or deploys; complete the normal review and release
  flow. Existing agent branches or open diagnosis issues prevent duplicate
  attempts for the same failed run.

## Production smoke test

Run the extended read-only production check:

```bash
node scripts/production-smoke.ts            # HTTP checks + Chromium UI shell
node scripts/production-smoke.ts --no-browser
```

It checks live routes, headers, redirects, metadata, IL/US signed-index
freshness, API contracts and the browser UI shell. Browser mode sets DNT/GPC
and blocks non-GET, analytics and third-party requests (it assumes automatic
Cloudflare Web Analytics injection is disabled, matching the manual-token
setup); it never uploads CVs, enters keys, starts runs or triggers paid
provider calls. The production-tester
agent (`/production-test` or the `production_test` tool) wraps the same checks.
