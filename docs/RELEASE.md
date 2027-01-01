# Releases

How a release is cut, and what each one contained. The process is short because
the repository is protected: nothing reaches `main` except through a pull
request.

---

## Cutting a release

1. **Bump the version** in `package.json` and `package-lock.json` (both the
   root `version` and `packages[""]`), add `docs/releases/vX.Y.Z.md`, and open a
   PR. No feature code in that PR.
2. **Merge it.** `main` requires a green `test` check; the admin can bypass, but
   the release PR should be green.
3. **Tag from `main`:**

   ```bash
   git tag -a vX.Y.Z -m "JobJade X.Y.Z"
   git push origin vX.Y.Z
   ```

4. **The `release` workflow does the rest.** Pushing a `v*` tag runs it, and it
   refuses to publish unless all four hold:

   - `npm test` passes
   - the tag equals `package.json`'s version
   - the tagged commit is an ancestor of `main`
   - no release with that tag exists yet

   Then it creates the GitHub release. The same tag also triggers the `deploy`
   workflow, which runs the suite, builds `dist/web` and ships it.

5. **Verify:** the run is green, the release page renders, and the notes name
   what was and was not verified.

### If publication fails

A `v*` tag cannot be moved or deleted (tag protection), so the fix is a
**retry**, not a new tag:

1. Fix the cause on `main` — usually a missing or empty
   `docs/releases/<tag>.md` — and merge it.
2. Run the `release` workflow manually with the tag as the input:
   **Actions → release → Run workflow**.

The workflow checks out the tag for the code and reads the notes from `main`, so
the notes can be corrected without touching the tag.

### Release notes are required

Commit `docs/releases/vX.Y.Z.md` before tagging; the workflow **fails** without
it. One file per tag, named exactly like the tag. Generated notes are not a
fallback.

A note must contain:

- what changed, in the user's terms
- what was actually verified — tests, platforms, live runs
- **what was not verified** — the paths nobody exercised
- known limits, stated plainly

A note that only lists features is incomplete.

### Continuous integration

| Job | Required | Purpose |
|---|---|---|
| `test` | yes | Node 24, the declared floor |
| `test-next` | no | Node 26, early warning |
| `web` | no | real-browser smoke of static docs pages and app at `/` |
| `audit` | no | `npm audit --omit=dev --audit-level=high` |
| `size` | no | PR diff size warning (excludes tests, docs and lockfiles) |

Most workflow jobs run with read-only token permissions. The exceptions are
`release`'s publish job (`contents: write`), the `github-agent` publish job
(`contents: write`, `pull-requests: write`, `issues: write` to push an
`agent/fix-*` branch and open a draft PR or diagnosis issue; its detection,
agent and validation jobs stay read-only), and the `ica-backfill` /
`us-backfill` queue-next jobs (`actions: write` to dispatch the next backfill
window after the backfill job releases the shared catalog concurrency group).
`test`, `release` and `github-agent` can also be started by hand with
`workflow_dispatch`.

### Secrets

Neither the CI jobs nor the release workflow needs a repository secret. Tests
are offline, and publishing uses the built-in `GITHUB_TOKEN` with `contents:
write`.

The live `integration` workflow (weekly model smoke), `validate-market`
(weekly bounded end-to-end check), `company-index`, the backfill workflows,
`deploy` and `github-agent` (only its secret-bearing model step) read provider
keys from **repository secrets** and run only on schedule, `workflow_dispatch`
or a `v*` tag deploy — never on `pull_request`, where a fork could read them.
The full inventory and policy are in [`SECRETS.md`](./SECRETS.md).

### Rules

- **Never move a published tag.** Fix forward with a new patch.
- **Semver by capability:** a new thing the agent can do is a minor release;
  fixes are a patch.
- **The version in `package.json` must match the tag.** A tarball that claims
  to be a different version is a bug.

---

## History

In-repo notes exist for every release from `v0.1.0` through `v0.16.0` (132
files under [`docs/releases/`](./releases/)). The table below preserves the
early milestones; later notes are the release pages themselves.

| Tag | Date | What it was |
|---|---|---|
| `v0.1.0` | 2026-12-16 | First JobJade release and clean repository baseline; Terms and Privacy effective 16 December 2026 with Privacy notice effective-date sentence. |
| `v0.2.0` | 2026-12-16 | Jade palette across the icon, header mark, support heart and dark/light themes; new jade-to-mint brand gradient. |
| `v0.2.1` | 2026-12-16 | Renamed the tab icon URL to `favicon-jade.svg` so browsers drop cached earlier icons. |
| `v0.3.0` | 2026-12-16 | Graphite surfaces with jade reserved for controls in both themes; dark is charcoal graphite, light is porcelain graphite. |
| `v0.3.1` | 2026-12-16 | CV step greets the loaded candidate by name instead of showing the generic “Your CV” heading. |
| `v0.4.0` | 2026-12-16 | Adopted the chosen graphite mirror-pair mark as the app icon, tab icon and header mark. |
| `v0.4.1` | 2026-12-17 | Lightened the graphite logo tile background and rim by 20% while keeping the jade Js unchanged. |
| `v0.4.2` | 2026-12-17 | Restored the original `1-mirror-pair-base` logo tile and rim everywhere. |
| `v0.4.3` | 2026-12-17 | CV greeting uses punctuation: “Welcome, {name}!”. |
| `v0.5.0` | 2026-12-17 | Skeleton loading bars for the header subtitle, wizard widgets and match results on reload; no empty-template flash. |

Each release page carries the full notes, also published at
<https://github.com/michaelavoyan/JobJade/releases>. Recent milestones include
the weekly signed index and aggregation catalog, Web-search discovery removal,
curated Comeet/Workday seeds, Workday market filtering, daily seed health, and
the FSL/NOTICE/CLA licensing package (v0.9.82–v0.9.86).

---

## Before a release

```bash
npm test             # builds the page, type-checks, runs the suite
npm run test:ui      # component tests
IS_SETTINGS_ON=true npm run build:web # required; builds dist/web for the browser test
npm run test:web                      # browser test against dist/web
npm run health       # optional CLI: scheduler, last run, backups, directory
```

Then read the digest the product actually produced, not the one you expected.
The last release was delayed by a defect that was only visible in that output.
