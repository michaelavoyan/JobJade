# Deployment

The site deploys from GitHub Actions **when a version is tagged**, not on every
merge. It is live at <https://jobjade.com> (custom domain on the Worker; the
`workers.dev` hostname is disabled and any other host redirects to the apex).
Tests run before the deploy; a pull request never receives the Cloudflare
token.

`jobjade.com` and `www.jobjade.com` are declared in `wrangler.jsonc` under
`routes` with `custom_domain: true`; the Worker serves the canonical apex and
301-redirects `www.jobjade.com` to `jobjade.com`. `wrangler deploy` creates the
Worker, attaches the domains and creates their DNS records on the Cloudflare
zone. The deploy workflow syncs the owner keys to the Worker before deploying
the new bundle, so model identity and Worker model switch together.

```
version PR merged → tag vX.Y.Z on main → deploy workflow
                                      → verify tag → tests → build → sync owner secrets → deploy
```

The tag must be on `main`, exist, and match `package.json`; both `release` and
`deploy` call the shared `.github/actions/validate-release-tag` action in a
read-only verify job before running tag code (it also provisions Node 24;
release notes remain a `release`-only check). `npm run build:web`
emits the app at `dist/web/index.html` plus the static public pages, sitemap,
robots, manifest and 404 page under `dist/web`; see [`SEO.md`](./SEO.md). The
app is `/`, and the static docs pages sit beside it in
`dist/web/<page>/index.html`.

## One-time setup

### 1. Keep the Cloudflare Git integration off

The Worker was originally connected to the repository, which made Cloudflare
deploy every push. It is disconnected now: the GitHub workflow is the only
deployer. If it is ever reconnected, **Settings → Build → disconnect the Git
repository**, or both systems will deploy.

### 2. Create a Cloudflare API token

Dashboard → **My Profile → API Tokens → Create Token → Edit Cloudflare Workers**.
Scope it to your account. It needs:

- **Account → Workers Scripts → Edit**
- **Account → Account Settings → Read**

Copy the token once; it is not shown again.

Find the **Account ID** in the dashboard URL or under Workers & Pages.

### 3. Store both as repository secrets

```bash
gh secret set CLOUDFLARE_API_TOKEN
gh secret set CLOUDFLARE_ACCOUNT_ID
```

Or GitHub → Settings → Secrets and variables → Actions.

They are read by `.github/workflows/deploy.yml`, `.github/workflows/index.yml`,
`.github/workflows/ica-backfill.yml` and `.github/workflows/us-backfill.yml`
(tag/schedule/manual dispatch only — never on `pull_request`).

## Owner-key mode

Set the repository secret `IS_SETTINGS_ON=false` to use keys stored in Worker
secrets: Settings keeps its panel but loses the key fields, and the keys never
enter the bundle. The build flag is passed by the deploy workflow.

The deploy also syncs the owner values from GitHub to the Worker:

| Worker secret | Source |
|---|---|
| `OWNER_LLM_PROVIDER` | repository variable `OWNER_LLM_PROVIDER` |
| `OWNER_LLM_MODEL` | repository variable `LLM_MODEL` (also baked into the build as `LLM_MODEL` for score identity) |
| `OWNER_LLM_KEY` | secret `OPENCODE_API_KEY` |

So rotating the GitHub secret is enough; the next deploy updates the Worker.
The owner-LLM sync runs only when `IS_SETTINGS_ON=false`.

The Adzuna secrets `ADZUNA_APP_ID` / `ADZUNA_APP_KEY`, the Jooble secret
`JOOBLE_KEY`, and the USAJOBS credentials `USAJOBS_API_KEY` /
`USAJOBS_USER_AGENT` are also synced to Worker secrets in either settings mode
for the `/api/adzuna`, `/api/jooble` and `/api/usajobs` proxies; a missing key
prints a warning and that feed skips. The current `JOOBLE_KEY` is US-only; IL
needs a key issued for `il.jooble.org` plus per-market secret selection (see
decision 134 in [`DECISIONS.md`](./DECISIONS.md)).

`ANALYTICS_ON` (optional, default off) and `ANALYTICS_TOKEN` (optional public
Cloudflare Web Analytics token) are repository **variables** read by the deploy
build. Set `ANALYTICS_ON=true` to enable the free anonymous funnel events and
the manual beacon loader; set `ANALYTICS_TOKEN` only if using the manual
Cloudflare Web Analytics snippet (see [`ANALYTICS.md`](./ANALYTICS.md)). The
Worker's `ANALYTICS` Analytics Engine binding is declared in `wrangler.jsonc`
and its dataset is created on the first write.

`SENTRY_DSN` and `SENTRY_DSN_US` are optional public client DSNs read by the
build and synced to the Worker as secrets by the deploy workflow. The deploy
also syncs `APP_VERSION` and runs `scripts/health-check.ts` as a release
canary; the scheduled `monitor` workflow runs the same check every 30 minutes
without secrets. See [`OBSERVABILITY.md`](./OBSERVABILITY.md) and
[`RUNBOOK.md`](./RUNBOOK.md). `SENTRY_DSN`
handles Israel/default errors (EU project) and `SENTRY_DSN_US` handles
US-market errors (US project), falling back to `SENTRY_DSN` when unset. Leave
both unset to disable error reporting. See [`ANALYTICS.md`](./ANALYTICS.md).

`SUPPORT_URL` and optional `TIP_URL` are repository **variables**, read by the
deploy build. Set `SUPPORT_URL` to
`https://github.com/sponsors/michaelavoyan` for the GitHub Sponsors page and
`TIP_URL` to a one-time tip page such as `https://ko-fi.com/michaelavoyan` (no
GitHub account needed for the donor). When both are unset or empty, the header,
footer and Settings hide the support entries and the after-value card never
appears.

`DEBUG_IPS` is not synced — it is set once by hand and survives deploys:

```bash
npm exec -- wrangler secret put DEBUG_IPS   # e.g. 2a0d:6fc0:315:e800::/64
```

`DEBUG_UI` lives in `wrangler.jsonc` and applies on the next deploy. Setup, security and local use
are in [`PROXY.md`](./PROXY.md).

## Cutting a version

1. Bump `package.json`, add `docs/releases/vX.Y.Z.md`, merge the release PR.
2. Tag that commit on `main` and push the tag:
   ```bash
   git tag -a vX.Y.Z -m "JobJade X.Y.Z"
   git push origin vX.Y.Z
   ```
3. The release and deploy workflows run from the tag. The release publishes the
   notes; the deploy ships `dist/web`.

## What happens on a deploy

```
npm ci
npm test          # typecheck + the Node suite
npm run test:ui   # component tests
npm run build:web # dist/web
npm exec -- wrangler deploy
```

The deploy is serialized (`deploy-production`); a second push waits rather than
overlapping. `wrangler.jsonc` uses `not_found_handling: "none"` because the
Worker returns the real 404 page and `/app/*` legacy redirects itself;
`run_worker_first` keeps canonical redirects and headers on every request.
`dist/web/_headers` mirrors the same rules for hosts that read it.

## Manual deploy

Actions → **deploy** → Run workflow with an existing `vX.Y.Z` tag, or:

```bash
gh workflow run deploy.yml -f tag=vX.Y.Z
```

A local deploy needs `IS_SETTINGS_ON=false LLM_MODEL=<owner model> npm run build:web`,
plus `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment:

```bash
npm exec -- wrangler deploy
```

Manual dispatch runs the workflow's tests/build and secret sync; a bare local
`wrangler deploy` skips the workflow-only secret syncs (`OWNER_*`,
Adzuna/Jooble/USAJOBS, `APP_VERSION`, Sentry DSNs).

## Rollback

Cloudflare keeps versions. Either use the dashboard (Worker → Deployments →
Rollback), or:

```bash
npm exec -- wrangler rollback
```

The database is in each visitor’s browser, so a rollback changes only the code.

## Verify

```bash
curl -sI https://jobjade.com/ | grep -iE 'x-robots-tag|cross-origin|cache-control|content-security-policy|x-frame-options|strict-transport-security|x-content-type-options'
curl -sI https://jobjade.com/en/ | grep -iE 'HTTP/|x-robots-tag'
curl -sI https://jobjade.com/guides | grep -iE 'HTTP/|location'
curl -sI https://jobjade.com/how-it-works/ | grep -iE 'HTTP/|location'
curl -sI https://jobjade.com/privacy/ | grep -iE 'HTTP/|location'
curl -sI https://jobjade.com/app | grep -iE 'HTTP/|location'
curl -sI https://jobjade.com/not-a-real-page | grep -i 'HTTP/'
curl -s https://jobjade.com/robots.txt
curl -s https://jobjade.com/sitemap.xml
```

Expected: `/` is the app shell, carrying `X-Robots-Tag: noindex, nofollow`, CSP/X-Frame-Options/HSTS/nosniff,
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` (SQLite in OPFS and its module
worker need that isolation, or the app will not start); `/app` redirects 301 to
`/`; retired `/how-it-works/`, `/about/`, `/privacy/` and `/terms/` paths
redirect 301 to `/`; static docs pages end in a slash and serve generated HTML
without the app bundle; unknown URLs return HTTP 404; `/en/`, `/he/`, `/ru/` and
`/ka/` are indexable and listed in the sitemap; the sitemap lists only indexable
docs pages and excludes `/`.
