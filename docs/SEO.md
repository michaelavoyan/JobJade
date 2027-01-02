# SEO and the public site

`https://jobjade.com/` opens directly in the local-first app and is `noindex`:
a text-heavy landing page confused non-technical first-time visitors, so the
app is now the main page with a more informative welcome guide. Static pages
remain at their own URLs (`/en/` English landing, `/guides/` and its five
guides, and the translated landing pages `/he/`, `/ru/`, `/ka/`); search
engines get immediate HTML there without loading React, SQLite or PDF.js. The in-app
welcome guide is the single "how it works" explanation; About lives in Settings
and Privacy/Terms are dialogs. The old `/how-it-works/`, `/about/`, `/privacy/`
and `/terms/` pages are retired and redirect to `/`. The only script on those
static pages is the tiny `/theme.js` bootstrap that applies the shared
System/Light/Dark choice before paint.

## URL map

| URL | Purpose | Index |
|---|---|---|
| `/` | The local-first application (main page) | No (`X-Robots-Tag: noindex, nofollow`) |
| `/app/`, `/app/*` | Legacy app path; 301 redirects to `/` (or the matching root path) | No |
| `/how-it-works/`, `/about/`, `/privacy/`, `/terms/` | Retired pages; 301 redirect to `/` | No |
| `/en/` | English product landing page | Yes |
| `/guides/` | Guide hub | Yes |
| `/guides/ai-job-search/` | Using AI without losing judgement | Yes |
| `/guides/private-job-search/` | Local-first privacy and verification checklist | Yes |
| `/guides/cv-job-matching/` | CV → plan → prefilter → score → calibration | Yes |
| `/guides/job-search-without-uploading-cv/` | Local-first CV handling, model boundaries, verification checklist | Yes |
| `/guides/ats-job-search/` | ATS job boards, signed directory, market filtering, no logins/scraping | Yes |
| `/he/`, `/ru/`, `/ka/` | Translated landing pages (x-default points at `/en/`) | Yes |
| `/api/*`, `/debug` | Worker/API endpoints | No (`X-Robots-Tag: noindex`) |
| `/404.html` | Static not-found page | No |
| `/robots.txt`, `/sitemap.xml`, `/manifest.webmanifest` | Crawler and install metadata | — |

Trailing-slash paths are canonical. Every static route redirects its no-slash
form (for example `/guides`, `/guides/ats-job-search`, `/en`, `/he`, `/ru`,
`/ka`), `/index.html` and the old `/app`, `/app/`, `/app/index.html` and
`/app/*` paths redirect permanently to their canonical root paths
(`/app/?q=dev` → `/?q=dev`). The retired
`/how-it-works/`, `/about/`, `/privacy/` and `/terms/` paths — with or without a
trailing slash or `/app` prefix — redirect permanently to `/`. Unknown paths
return the 404 page with HTTP 404 instead of the app shell (`wrangler.jsonc`
uses `not_found_handling: "none"`).
`src/worker/index.ts` redirects every non-`jobjade.com` host (except local
development hosts) to the canonical apex, and `workers.dev` is disabled.

## Source and build

| File | Role |
|---|---|
| `src/shared/seo-routes.ts` | Pure route lists and redirect helper shared by Worker, build and preview server |
| `src/shared/seo-pages.ts` | Page content, metadata, JSON-LD (including FAQPage), per-page dates and HTML rendering |
| `src/shared/legal.ts` | Privacy and terms paragraphs shared by the app dialogs (the old static legal pages are retired) |
| `scripts/build-seo.ts` | Cleans `dist/web`, writes every page to `dist/web/<route>/index.html`, `sitemap.xml`, `404.html`, and copies `src/web/public` |
| `scripts/serve-web.ts` | Local production-like server over `dist/web` used by `preview:web` and the browser smoke test |
| `src/web/public/` | `robots.txt`, `manifest.webmanifest`, `site.css`, `theme.js`, `favicon-mirror.svg`, icons, Open Graph image and `_headers` |
| `src/worker/index.ts` | Canonical and legacy `/app` redirects, `/` noindex and isolation headers, API noindex, 404 handling |

`IS_SETTINGS_ON=true npm run build:web` runs in this order:

1. remove `dist/web`;
2. Vite builds the app with `base: "/"` into `dist/web` (`index.html`, `assets/`);
3. `scripts/build-seo.ts` copies public assets, writes the static docs pages,
   sitemap and 404 page into `dist/web` without overwriting the app's
   `index.html`, and versions `/theme.js` in the app shell.

`IS_SETTINGS_ON=true npm run dev:web` serves the app at
`http://127.0.0.1:5174/`. To inspect the full site, static docs pages and
headers locally, run `IS_SETTINGS_ON=true npm run build:web` then
`npm run preview:web` and open `http://127.0.0.1:5174/`.

## Metadata and structured data

Every indexable page includes:

- unique `<title>` (≤ 60 characters) and meta description (70–160 characters);
- a self-referencing canonical URL on `https://jobjade.com`;
- `hreflang` alternates: the four landing pages (`/en/`, `/he/`, `/ru/`, `/ka/`)
  cross-link each other and point `x-default` at `/en/`; English guides carry
  `hreflang="en"` and `x-default` pointing at themselves;
- Open Graph (`og:*`) with `og:locale`, plus `og:locale:alternate` when the
  page has translations (the four landing pages), and Twitter
  `summary_large_image` tags (with image alt) pointing at
  `/og/jobjade-1200x630.png` (1200×630); guide pages also carry
  `article:published_time`, `article:modified_time` and author metadata;
- theme color `#0b0d0e`, SVG favicon, 32px PNG icon, 180px Apple touch icon
  and web manifest;
- JSON-LD: `WebApplication` + `Organization` on every landing page (`/en/`,
  `/he/`, `/ru/`, `/ka/`); `CollectionPage` + `BreadcrumbList` on `/guides/`;
  `Article` + `BreadcrumbList` on each guide. The English landing page, guide
  hub and all five guides also emit `FAQPage` structured data whose
  `Question`/`Answer` entries match the visible FAQ list on the page.
- Content pages are grounded in the product: the five guides cover AI job
  search, private job search, CV-to-job matching, searching without uploading a
  CV, and ATS job sources. Landing, hub and guides link to the related guides
  so crawlers reach every guide from `/en/` within two clicks.
- `sitemap.xml` carries `xhtml:link` hreflang alternates (including
  `x-default`) for the four-page landing group, and each `<url>` uses that
  page's explicit `modified` date rather than the build timestamp.

No aggregate ratings, review counts, invented job counts, fake employers or
salary data are emitted.

## Internationalization

The Hebrew, Russian and Georgian UI and landing pages were reviewed and approved
by the owner (owner confirmation 2026-12-18; the expanded UI strings added
2026-12-19 were confirmed 2026-12-20; reviewer names are not recorded in this
repository). Later translation drafts and native-review status are tracked in
`.opencode/skills/localization-he-ru/references/review-status.md` and
`docs/WEB.md`, not duplicated here. The landing pages at `/en/`, `/he/`, `/ru/`
and `/ka/` are indexable, appear in the sitemap, cross-link `hreflang`
`en`/`he`/`ru`/`ka`, and point `hreflang="x-default"` at
`https://jobjade.com/en/`. Hebrew sets `lang="he" dir="rtl"`; Russian sets
`lang="ru"` and Georgian sets `lang="ka"`. Static language menus and the
translated landing-page English buttons link to `/en/` rather than the noindex
app root.

No unreviewed landing-page drafts remain (`DRAFT_PATHS` is empty). The
2027-01-02 deletion of the false CV-file-storage sentence from the `/he/`,
`/ru/` and `/ka/` landing pages is pending owner/native confirmation in
`review-status.md`; it adds no new translated wording, so those reviewed pages
remain indexable. If a future translation has not been reviewed:

1. Have a native speaker review and correct the copy in
   `src/shared/seo-pages.ts`.
2. Set `indexable: true` and `reviewed: true` on that page.
3. Move its path from `DRAFT_PATHS` to `INDEXABLE_PATHS` in
   `src/shared/seo-routes.ts`; unreviewed drafts stay `noindex` with no sitemap
   entry.
4. Add any localized guide pages with the same `id` as their English
   counterpart so reciprocal hreflang links are generated automatically.
5. Run `npm test`, `npm run test:ui`, `IS_SETTINGS_ON=true npm run build:web`
   and `IS_SETTINGS_ON=true npm run test:web`.

There is no IP or browser-language redirect; visitors switch language with a
no-JavaScript `<details>` picker styled like the app's language menu (current
flag, `EN`/`HE`/`RU`/`KA` code and caret, opening flags plus native names).

Every static page also carries a System/Light/Dark appearance picker in the
header (and the 404 page has it too); the app header has no appearance picker
and **Settings → Appearance** is the app's theme control. Both sites share the
`jobjade.theme.v1` localStorage key: choosing a theme on a static page applies in
the app and vice versa, "System" follows `prefers-color-scheme` while the page
is open, and the tiny synchronous `/theme.js` in `<head>` sets `data-theme`
before styles paint so there is no flash. The language picker still opens with JavaScript
disabled; the theme chooser needs the tiny script to change and persist the
choice.

The app shell at `/` also carries Open Graph and Twitter Card metadata pointing
at `/og/jobjade-1200x630.png`, so sharing `https://jobjade.com/` in LinkedIn or
other link previews shows the JobJade title, description and logo. Root stays
`noindex` for search engines through `X-Robots-Tag`, with no `meta robots` in
the HTML; social preview crawlers (LinkedInBot, Twitterbot, Slackbot and
similar) get the root without that `X-Robots-Tag` so their thumbnails are not
suppressed.

## Headers, caching and privacy

The Worker mirrors the important rules from `src/web/public/_headers`:

- `/`: `X-Robots-Tag: noindex, nofollow`,
  `Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Embedder-Policy: require-corp` (SQLite OPFS and its module
  worker need isolation);
- `/assets/*`: the same isolation headers (assets must be embeddable under
  COEP) plus `Cache-Control: public, max-age=31536000, immutable`;
- static docs HTML: `Cache-Control: public, max-age=0, must-revalidate`;
- `/site.css` and `/theme.js` are referenced with a content-hash query
  (`?v=<hash>`) and cached `immutable` at that URL; unversioned requests
  revalidate (`max-age=0`), so a deploy cannot leave a stale picker stylesheet
  or theme script in a browser;
- `/api/*` and `/debug`: `X-Robots-Tag: noindex`; `/debug` is `no-store`;
- all HTML: `X-Content-Type-Options: nosniff`, `Referrer-Policy:
  strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, HSTS and a strict
  CSP (`default-src 'self'`; `script-src` allows self, `'wasm-unsafe-eval'`
  for SQLite WASM and Cloudflare Insights; `connect-src` allows self, the BYOK
  model providers, Cloudflare Analytics and Sentry HTTPS ingestion, plus the
  browser-fetched ATS/directory origins: Greenhouse, Lever, Ashby, Comeet,
  RemoteOK, Workable, SmartRecruiters, Adzuna/Jooble, `*.supabase.co`,
  `www.israelhightech.com`, US government registry feeds and Wikipedia). API
  responses use `default-src 'none'` plus `nosniff`, `noindex` and HSTS.

Analytics uses only free, cookieless Cloudflare Web Analytics and a first-party
aggregate event endpoint; there are no advertising pixels and no tracking
cookies. Sanitized error reports are sent to Sentry (EU for Israel/default, US
for the US market) with secrets, emails and URL query strings scrubbed. The shared
privacy notice describes both behaviors, and analytics stays off unless the
deploy workflow's `ANALYTICS_ON` variable is set. Details and privacy limits
are in [`ANALYTICS.md`](./ANALYTICS.md).

## Manual launch checklist

These items are outside the repository and were not performed by the code
change:

- Done (2026-12-25): verified `jobjade.com` in Google Search Console (Domain
  property via DNS TXT) and submitted `https://jobjade.com/sitemap.xml`
  (7 discovered pages at the time). Resubmit the sitemap to pick up the new
  guides and updated `lastmod` dates (10 indexable pages); the app root is
  deliberately `noindex`.
- Verify the domain in Bing Webmaster Tools and Yandex Webmaster (for Russian)
  and submit the same sitemap.
- Run Lighthouse mobile on `/en/`, `/guides/` and the app root `/`; target
  Performance ≥ 90, SEO 100 on docs pages, Accessibility ≥ 95 and CLS ≤ 0.05.
- Test a guide in Google's Rich Results Test and a social Open Graph debugger;
  static docs pages have no app JS (only `/theme.js`) and no web fonts.
- Translations were reviewed and approved (owner confirmation, 2026-12-18;
  expanded 2026-12-19 strings confirmed 2026-12-20); have future copy changes
  re-reviewed before shipping them and track pending drafts in
  `review-status.md`.
- After launch, monitor 404s, indexed pages and non-branded queries in Search
  Console, and improve titles/snippets from real queries instead of generating
  thin city or job-title pages.
- Use genuine launch communities and backlinks (repository homepage, release
  notes, product communities); no spam directories or fake reviews.

## Verified and not verified

Automated checks cover:

- every static route has a page, unique title/description, canonical,
  Open Graph/Twitter (locale alternates on translated landing pages), hreflang
  and x-default, JSON-LD (`WebApplication` + `Organization` on landing pages,
  `CollectionPage` + `BreadcrumbList` on the guide hub, `Article` +
  `BreadcrumbList` on guides, and `FAQPage` whose questions/answers match the
  visible FAQ copy), per-page article/sitemap dates, internal guide links,
  sitemap alternates and zero old brand names;
- the app dialogs use the shared legal copy from `src/shared/legal.ts`;
- the English landing page and reviewed translations are indexable, cross-link
  `hreflang` with `x-default` at `/en/` and appear in the sitemap with
  alternates; `DRAFT_PATHS` is empty, and the build/serving gate keeps any
  future unreviewed draft `noindex`;
- Worker redirects (including `/app` and `/app/*` → root paths and retired
  info pages), 404 status, root app shell headers, asset isolation and API
  noindex;
- static docs page `/guides/` works in a browser with JavaScript disabled, and
  the retired `/how-it-works/`, `/about/`, `/privacy/` and `/terms/` routes
  redirect to `/`;
- every static page and the 404 page offer System/Light/Dark via the shared
  `/theme.js` key, and the choice persists across reload and matches the app;
- the app header has no appearance picker; Settings Appearance remains;
- robots, sitemap, redirects and headers through the local preview server,
  then the full app smoke flow at `/`.

Owner confirmed that all languages were reviewed and approved (2026-12-18;
expanded 2026-12-19 UI strings confirmed 2026-12-20); individual reviewer names
are not recorded in this repository. Not verified here: live Bing/Yandex
verification and indexing, Google indexing status beyond the submitted sitemap,
Lighthouse scores and social-debugger previews. Localized guides beyond the
`/he/`, `/ru/` and `/ka/` landing pages are not written yet.
