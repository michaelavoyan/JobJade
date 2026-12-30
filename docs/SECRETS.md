# Secrets management

How credentials are stored, injected, rotated, and kept away from forks.

The short version: **a secret exists only when a workflow consumes it.**
`integration` reads the provider keys, `deploy` reads the Cloudflare token and
syncs owner keys and Sentry DSNs to the Worker, and `company-index` reads the
signing key, Cloudflare credentials, `OPENCODE_API_KEY`/`LLM_MODEL` for segment
classification.

---

## 1. Principles

1. **No unused secrets.** A credential in repository settings that no job reads
   is exposure without benefit.
2. **Fork pull requests never see secrets.** Any job that uses one runs only on
   `workflow_dispatch`, a schedule on the default branch, or a `v*` tag deploy —
   never `pull_request`, never `pull_request_target`.
3. **Least privilege per job.** Workflows declare `permissions`; only `release`
   publish and `github-agent` publish get scoped `contents: write`;
   detection, model and validation jobs stay read-only, and the backfill
   `queue-next` jobs get `actions: write` only for self-dispatch.
4. **Automation gets its own keys.** A CI key is separate from the one in a
   developer's `.env`, with its own budget, so one can be revoked without
   breaking the other.
5. **Revoke first, create second.** On exposure the old key dies immediately;
   a new one is issued afterwards.

---

## 2. Inventory

| Name | Purpose | Where it runs today | Repository secret? |
|---|---|---|---|
| `OPENCODE_API_KEY` | model scoring, weekly board segment classification and GithubAgent workflow fixes | local `.env`, `integration`, `company-index`, `validate-market`, `deploy`, `ica-backfill`, `us-backfill` workflows, and `github-agent`'s model step only | **yes** |
| `ANTHROPIC_API_KEY` | alternative provider | local `.env` | no |
| `OPENAI_API_KEY` | alternative provider | local `.env` | no |
| `DEEPSEEK_API_KEY` | alternative provider | local `.env` | no |
| `TELEGRAM_BOT_TOKEN` | optional digest push | local `.env` | no |
| `TELEGRAM_CHAT_ID` | optional digest target | local `.env` | no |
| `CLOUDFLARE_API_TOKEN` | deploy the site and upload R2 index objects | `deploy`, `company-index`, `ica-backfill`, `us-backfill` workflows | **yes** |
| `CLOUDFLARE_ACCOUNT_ID` | account for deploy/R2 operations | `deploy`, `company-index`, `ica-backfill`, `us-backfill` workflows | **yes** |
| `IS_SETTINGS_ON` | build flag: key fields or owner proxy | `deploy` build (test CI uses non-secret `true`) | **yes** |
| `OWNER_LLM_PROVIDER`, `OWNER_LLM_MODEL` | owner-mode provider and model | Worker secrets | Cloudflare |
| `OWNER_LLM_KEY` | owner-mode model key | Worker secret | Cloudflare |
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | Adzuna US job feed via `/api/adzuna` proxy | `deploy` -> Worker secrets, `validate-market` workflows, local `.env` | **yes** (when Adzuna is enabled) |
| `JOOBLE_KEY` | Jooble US keyword feed via `/api/jooble` proxy (an IL key must be issued for `il.jooble.org` and needs per-market worker selection) | `deploy` -> Worker secret, `validate-market` workflows, local `.env` | **yes** (when Jooble is enabled) |
| `USAJOBS_API_KEY`, `USAJOBS_USER_AGENT` | official US federal job feed via `/api/usajobs` proxy (contact email sent as User-Agent) | `deploy` -> Worker secrets, `validate-market` workflows, local `.env` | **yes** (when USAJOBS is enabled) |
| `DEBUG_IPS` | addresses allowed to see diagnostics | Worker secret | Cloudflare |
| `DEBUG_UI` | whether diagnostics exist at all | Worker variable, `wrangler.jsonc` | no |
| `OWNER_LLM_DAILY`, `OWNER_LLM_DAILY_TOKENS`, `OWNER_ADZUNA_DAILY`, `OWNER_ADZUNA_COUNTRIES`, `OWNER_JOOBLE_DAILY`, `OWNER_USAJOBS_DAILY` | owner-funded per-address daily call/token limits and Adzuna country allowlist | Worker variables, `wrangler.jsonc` | no |
| `INDEX_SIGNING_KEY` | signs the weekly company index | `company-index`, `ica-backfill`, `us-backfill` workflows | **yes** |
| `SENTRY_DSN`, `SENTRY_DSN_US` | HTTPS public client DSNs for error reporting (default/EU and US market; HTTP/malformed ignored) | build, Worker secrets | no (repository variables; public client keys) |
| `APP_VERSION` | release string for `/api/health` | Worker secret, synced from `package.json` | no (derived) |
| `GITHUB_TOKEN` | publish a release / self-dispatch backfill workflows / read the Actions API for workflow health / open GithubAgent draft PRs and diagnosis issues | `release`, `ica-backfill`, `us-backfill`, `monitor`, `github-agent` workflows | built in, not stored |

The site's model keys are the user's own. They are entered in
Settings or imported from a `.env`, stored in the browser's IndexedDB, and sent
only to the chosen provider. They are not repository secrets and never reach
GitHub.

**Not secrets, and not stored as such:** `LLM_MODEL`, `MIN_SCORE`,
`SCORE_SAMPLES`, `AGENT_*`, `JOBCONFIG_DIR`, paths, thresholds. These are
configuration. Putting them in secrets only hides them from the people who need
to read them.

---

## 3. Current state

- Repository secrets: **`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
  `IS_SETTINGS_ON`, `OPENCODE_API_KEY`, `INDEX_SIGNING_KEY`**;
  optional **`ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `JOOBLE_KEY`, `USAJOBS_API_KEY`,
  `USAJOBS_USER_AGENT`** for the Adzuna, Jooble and USAJOBS proxies (the deploy
  workflow skips them with a warning when unset)
- Repository variables: **`LLM_MODEL`, `OWNER_LLM_PROVIDER`,
  `INDEX_PUBLIC_KEY`, optional `SUPPORT_URL`, `TIP_URL`,
  `ANALYTICS_ON`, `ANALYTICS_TOKEN`, `SENTRY_DSN` and `SENTRY_DSN_US`** (configuration,
  readable; `SUPPORT_URL` is the GitHub Sponsors page, `TIP_URL` the Ko-fi
  one-time tip page, the analytics flags enable free cookieless Cloudflare
  analytics, and the Sentry DSNs route sanitized errors by market — see
  [`ANALYTICS.md`](./ANALYTICS.md))
- Workflows reading them: **`company-index`** (signing/R2 state and model key,
  weekly/manual), **`integration`** (model key, weekly/manual),
  **`validate-market`** (model and optional source keys, weekly/manual),
  **`deploy`** (Cloudflare token and the owner-key sync, tags/manual),
  **`ica-backfill` / `us-backfill`** (Cloudflare/R2, model and signing keys,
  dispatch/self-chained), and **`github-agent`** (model key only in its
  secret-bearing model step on schedule/manual; detection, model and validation
  jobs are read-only, while the clean publish job uses a write-scoped built-in
  `github.token` to push an `agent/fix-*` branch and open draft PRs or
  diagnosis issues; never merges, tags or deploys).
  **`seed-health`** is read-only and secret-free; **`monitor`** is read-only and
  secret-free apart from the built-in `github.token` used for `actions: read`
  workflow-health checks (not a stored repository secret).
- CI needs none: the suite is offline
- Release needs none: `GITHUB_TOKEN` is provided per job

The CLI reads keys from `.env`, which is gitignored. `.env.example` carries the
names with empty values. `INDEX_PUBLIC_KEY` is also copied into local `.env` to
verify the published signed index for `npm run sync-index` and automatic CLI
sync; `PUBLISHED_INDEX_ORIGIN`, `INDEX_SYNC_TIMEOUT_MS` and
`SYNC_PUBLISHED_INDEX` tune that sync. The site uses per-browser keys in
Settings, or the Worker secrets in owner mode.

---

## 4. What GitHub Actions cannot do here

A scheduled workflow cannot replace the local agent:

- `config/jobs.db` is not persisted between runs; each run starts from a fresh
  checkout.
- Artifacts are not a database. Downloading and re-uploading the file every run
  is a worse, unbacked copy of what `config/backups/` already does locally.
- The product's value is a stateful directory, scores, labels and calibration.

So CD is **release publishing plus the static deploy**. The stateful job-search
agent and the database stay local; the separately scoped `github-agent`
workflow only responds to failed operational workflows and opens draft PRs or
diagnosis issues for human review.

---

## 5. The integration workflow

`.github/workflows/integration.yml` is the weekly consumer of the provider keys
(Sunday 05:17 UTC, plus manual dispatch); the deploy workflow also copies them
to the Worker in owner mode. It proves the model provider still answers with one tiny call — the model name
and output tokens are printed.

Nothing is written to the repository; the job starts from a fresh checkout.

Run it with **Actions → integration → Run workflow**, or:

```bash
gh workflow run integration.yml
gh run watch
```

It costs a few tokens. Secrets are passed to a single step
each via `env`, never at job level, and the job cannot run on a pull request.

### Creation

```bash
gh secret set OPENCODE_API_KEY
```

`gh` prompts for the value; it is encrypted at rest by GitHub and cannot be read
back afterwards. Never commit a value, never put one in a workflow file.

### Injection pattern

The real workflow uses `workflow_dispatch` plus a weekly schedule, a repository
guard, per-step `env`, and `contents: read`. Environment approval was considered
and left off: the job runs only in this repository for the owner.

Rules for the job:

- pass secrets through `env:` for one step, not job-wide
- no `set -x`, no `printenv`, no writing them to files or artifacts
- GitHub masks exact values in logs; do not transform them first
- keep the run small: one tiny model call, not a full run

---

## 6. Rotation

| Trigger | Action |
|---|---|
| suspected exposure | revoke at the provider, then rotate |
| scheduled | 90 days for provider keys; 180 for the bot token |
| an employee or agent leaves | rotate anything they could read |

Runbook:

1. Revoke the old key at the provider.
2. Create the new one with the same scope and a budget cap.
3. `gh secret set <NAME>`.
4. Update the local `.env`.
5. Run the consuming workflow with `workflow_dispatch`; verify one success.
6. Delete the old key from the provider's list.

When a key is rotated, update **both** places: `gh secret set <NAME>` for the
workflow and the local `.env`. The workflow is the check that the new value is
valid.

### Removed search credentials

Web-search discovery was removed in v0.9.54. The legacy GitHub secret
`SERPER_API_KEY`, the `OWNER_SEARCH_PROVIDER` variable, and the Worker secrets
`OWNER_SEARCH_KEY` / `OWNER_SEARCH_PROVIDER` were deleted; no workflow or
Worker route reads them.

---

## 7. Guardrails to enable once

These are repository settings, not code:

- **Secret scanning** and **push protection** — blocks a key before it lands.
- **Environment approval for `integration`** — optional; not configured
  because the job runs only in this repository on schedule/manual dispatch.
- **Renovate digest pinning** — already configured, so an action tag cannot
  change what runs.

---

## 8. What we will not do

- Use unscoped long-lived cloud credentials. The deploy/R2 workflows currently
  use scoped `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets; migrating
  to OIDC is a future goal.
- No secrets in `pull_request` jobs, even read-only ones.
- No secrets in the repository, an artifact, a release, or a log.
- No secret for configuration that a maintainer may need to read.
