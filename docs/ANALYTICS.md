# Analytics

JobJade uses only free, privacy-friendly analytics. There are no advertising
cookies, third-party tracking pixels, session-replay tools or paid plans.

The implementation has two layers:

1. **Page views and Core Web Vitals** — Cloudflare Web Analytics, cookieless.
2. **Anonymous funnel events** — a first-party `POST /api/analytics` endpoint
   writing aggregate rows to Cloudflare Workers Analytics Engine (free Workers
   plan: 100,000 data points written/day and 10,000 read queries/day).

Both are **off by default in source, dev, tests and pull-request builds** and
are enabled only by repository variables read by the deploy workflow. Separate
sanitized error reporting to Sentry is described below.

## Privacy contract

- No cookies, localStorage IDs, user IDs or session IDs.
- Events are a fixed allowlist; only coarse dimensions are allowed.
- Never collected: name, email, CV text or filename, job titles, company names,
  match-filter text, interests, locations, notes, application decisions or API
  keys. The endpoint rejects unknown fields with HTTP 400; nothing is
  "sanitized" into storage.
- The Worker endpoint requires a same-origin `Origin` and JSON, caps the body
  at 512 bytes, applies a transient in-memory 60-events/minute burst limit per
  connecting address (IPv6 keyed by `/64`, never logged or written to analytics
  storage), and returns `204` without storing anything if no Analytics Engine
  binding exists.
- The browser respects Do Not Track and Global Privacy Control. If either is
  set, neither the Cloudflare beacon nor first-party events are sent.
- The shared privacy notice in `src/shared/legal.ts`, its Hebrew/Russian/Georgian
  translations and the in-app Privacy notice dialog describe the analytics behavior.

The endpoint does not create a per-visitor profile: each accepted request is
one aggregate `(event, locale, mode, result)` data point with a count of `1`.

## Events

| Event | When it fires | Optional properties |
|---|---|---|
| `app_open` | The app shell boots | `locale`, `mode` |
| `cv_upload_started` | A CV file is chosen or dropped | `locale`, `mode` |
| `cv_upload_succeeded` | CV extraction finishes | `locale`, `mode` |
| `cv_upload_failed` | CV extraction fails or is cancelled | `locale`, `mode`, `result` |
| `first_scan_started` | The first company scan starts | `locale`, `mode` |
| `first_scan_completed` | The first company scan ends | `locale`, `mode`, `result` |
| `search_started` | Find jobs or the early follow search starts | `locale`, `mode` |
| `search_completed` | A search ends | `locale`, `mode`, `result` |
| `first_match_ready` | First scored batch arrives during a run | `locale`, `mode` |
| `early_search_clicked` | User starts searching discovered companies early | `locale`, `mode` |
| `worker_boot_failed` | Local web worker emits an error | `locale`, `mode`, `result` |
| `area_filter_used` | Area chips are saved or cleared | `locale`, `mode`, `result` (`selected` or `cleared`; never which areas) |

Allowed property values:

- `locale`: `en`, `he`, `ru`, `ka`
- `mode`: `owner` (site-supplied keys) or `byok` (keys in Settings)
- `result`: `ok`, `error`, `cancelled`, `selected`, `cleared` (`selected`/`cleared` are only used by `area_filter_used`)

The contract lives in `src/shared/analytics.ts`; the Worker handler is in
`src/worker/index.ts`; the client loader is `src/ui/analytics.ts` and its POST goes
through `api.sendAnalytics` in `src/ui/api/client.ts` with a five-second timeout; the static
pages' optional beacon loader is in `src/web/public/theme.js`.

## Enabling it

The deploy workflow passes two repository variables to `npm run build:web`:

| Variable | Value | Purpose |
|---|---|---|
| `ANALYTICS_ON` | `true` | Enables the first-party funnel events and Cloudflare beacon loader |
| `ANALYTICS_TOKEN` | Cloudflare Web Analytics site token | Optional: page views/Core Web Vitals beacon; leave empty to use Cloudflare's automatic setup or page views only |

Configure with GitHub → Settings → Secrets and variables → Actions → Variables,
or:

```bash
gh variable set ANALYTICS_ON --body true
gh variable set ANALYTICS_TOKEN --body "<cloudflare-web-analytics-token>"
```

The Analytics Engine dataset is created automatically the first time the
deployed Worker writes a data point; no manual dashboard resource is needed.

If you set `ANALYTICS_TOKEN`, **disable automatic Web Analytics injection for
the zone** or leave the token unset. Running both the manual snippet and
Cloudflare's automatic injection sends duplicate page views. The manual loader
inside the app and `theme.js` respects Do Not Track/Global Privacy Control;
Cloudflare's automatic injection does not consult our script.

For Search Console, Bing Webmaster Tools and Yandex Webmaster, verify the domain
manually and submit `https://jobjade.com/sitemap.xml`. No accounts or tokens are
stored in this repository.

## Querying

Open Cloudflare dashboard → **Workers & Pages → Analytics Engine →
`jobjade_events`** or use the SQL API. Reading data needs a Cloudflare API token
with **Account → Account Analytics → Read**; that token is operational and is
not committed or stored in GitHub secrets.

Example queries (the `double1` field is always `1`; `_sample_interval` accounts
for Analytics Engine sampling):

```sql
-- Events in the last 7 days
SELECT blob1 AS event, SUM(_sample_interval * double1) AS events
FROM jobjade_events
WHERE timestamp >= NOW() - INTERVAL '7' DAY
GROUP BY event
ORDER BY events DESC;

-- Funnel totals in the last 30 days
SELECT
  SUM(IF(blob1 = 'app_open', _sample_interval * double1, 0)) AS app_opens,
  SUM(IF(blob1 = 'cv_upload_started', _sample_interval * double1, 0)) AS cv_starts,
  SUM(IF(blob1 = 'cv_upload_succeeded', _sample_interval * double1, 0)) AS cv_success,
  SUM(IF(blob1 = 'first_scan_completed', _sample_interval * double1, 0)) AS first_scans,
  SUM(IF(blob1 = 'search_completed', _sample_interval * double1, 0)) AS searches
FROM jobjade_events
WHERE timestamp >= NOW() - INTERVAL '30' DAY;

-- Outcomes and languages
SELECT blob2 AS locale, blob3 AS mode, blob4 AS result, SUM(_sample_interval * double1) AS events
FROM jobjade_events
WHERE blob1 IN ('cv_upload_failed', 'first_scan_completed', 'search_completed')
  AND timestamp >= NOW() - INTERVAL '30' DAY
GROUP BY locale, mode, result
ORDER BY events DESC;
```

Column mapping: `blob1` event, `blob2` locale, `blob3` mode, `blob4` result.
Free-tier limits apply to writes and read queries; keep dashboards and queries
lean and do not poll in a tight loop.

## Error reporting (Sentry)

When `SENTRY_DSN` or `SENTRY_DSN_US` is set to a valid HTTPS DSN, browser,
web-worker and Cloudflare Worker errors are sent to Sentry through its HTTP
envelope endpoint without adding an SDK dependency; HTTP or malformed DSNs are
ignored. Both are public client DSNs: `SENTRY_DSN` is the
default / Israel project in the EU region, and `SENTRY_DSN_US` is the optional
US-market project in the US region. They are passed to the web build as
`__SENTRY_DSN__` and `__SENTRY_DSN_US__`, and synced to the Worker as secrets.

Routing follows the selected market: Israel and unknown markets use
`SENTRY_DSN`; the US market uses `SENTRY_DSN_US` and falls back to `SENTRY_DSN`
when the US DSN is unset. The browser and local web worker update the market
from `/api/state` and `/api/market`; proxied engine requests carry the coarse
`x-jobjade-market` header so the Cloudflare Worker picks the same project.

Only sanitized error type/message, parsed stack frames (URL queries stripped),
release, environment and coarse context labels (`source`, `operation`, `phase`,
`route`, `market`) are sent. Bearer tokens, JWTs, API-key patterns and email
addresses are redacted before sending; CV text, job text, profiles, filter text
and keys are never attached. User-cancelled/aborted errors are skipped.

Leave both DSN variables unset to disable all error reporting. The privacy
notice (`src/shared/legal.ts` and translations) discloses this behavior.

## Verification checklist

- `npm test` covers payload validation, unknown-field/PII rejection, origin and
  content-type checks, body size, method handling and the optional binding.
- `npm run test:ui` covers DNT/GPC behavior and confirms test builds send no
  analytics requests.
- With `IS_SETTINGS_ON=true ANALYTICS_ON=true ANALYTICS_TOKEN=... npm run build:web`, inspect
  `dist/web/index.html`, a static page and `404.html`: the meta token appears
  only when both are set, and the app bundle loads the beacon only in production.
- After deploy, check the browser network panel: no `/api/analytics` requests
  when the flag is off; with DNT/GPC on, no beacon script and no event requests.
- In Analytics Engine, verify `jobjade_events` receives rows only with the four
  expected blob values.

## Not implemented on purpose

- Session replay, heatmaps, click maps, cross-site pixels or fingerprinting.
- Custom user properties, free-form strings, per-user history or cohort IDs.
- A cookie banner or consent-recorded analytics; the design avoids tracking
  cookies entirely.
- Paid analytics plans or hosted "free trials" that require a payment method.
