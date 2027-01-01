# <img src="docs/icon.svg" width="40" height="40" alt="" /> JobJade

[![JobJade pipeline: upload a CV, AI plans the search, finds companies, scores roles with reasons, and learns from your choices — open the live site](docs/readme-hero.svg)](https://jobjade.com)

> **An AI-driven job search that learns you.**
> Upload a CV. The model decides what to search for, scores the postings that
> fit, and recalibrates itself from the jobs you apply to and skip.
>
> Named for **jade**, the gemstone long associated with clarity, luck and
> renewal — a calm, valuable find for your next move.

[Live site](https://jobjade.com) ·
[How it works](#-how-it-works) ·
[Run it](#-run-it) ·
[Docs](#-for-contributors)


---

## ✨ Why

Job hunting is a search problem with too much noise: hundreds of postings, most
of them the wrong level, the wrong place or the wrong field.

JobJade reads your CV, works out what you should be looking for, and reads the
career pages of the companies that hire for it. You get a short list, scored
and explained. No keyword lists to maintain, no filters to tune.

## 🧠 How it works

| | Step | What happens |
|---|---|---|
| 1 | **Plan** | The model reads the CV and decides the field, the tracks, the segments, the roles to exclude and the filter policies. The plan is reused until the CV or the market changes. |
| 2 | **Find companies** | JobJade starts from a signed company directory rebuilt weekly. If no directory is available yet, one explicit scan probes the public company lists and ATS slugs; curated Comeet and Workday seeds are carried in the weekly signed index; no jobs are fetched or scored. You can refresh the directory whenever you want. The US market remains owner-debug/coming soon. |
| 3 | **Fetch** | **Find jobs** reads every stored company and its open postings. Collection does not drop by title; the deterministic prefilter decides what reaches the model. |
| 4 | **Score** | A deterministic prefilter drops wrong-country, excluded-title, clearance/citizenship-required, duplicate and below-floor postings first (each with a recorded reason). Every survivor goes to the model, 0–100 against your profile, with reasons in plain words. Scores below 20 are stored but never shown; only postings at 20% or above are listed, best first. Cards flow in three columns on desktop, under the form once it ends; search, min fit (blank means the 20% floor), Remote and Hybrid stay in the address bar. |
| 5 | **Learn** | Your **Applied** and **Skip** decisions become calibration: the next run is scored against your own choices. |

The plan is the model's, not a config file: no forced field catalog and no
keyword list. The scoring rubric is prose in the prompt, and the model decides
every score; the deterministic prefilter only removes obvious mismatches before
the prompt.

This makes a run cost model calls in proportion to the directory, not to a
shortlist. Expect minutes and a real token bill, not seconds.

## 🔎 Where the jobs come from

Company career pages, read from their public APIs — never scraped:

| | Platform | Covers |
|---|---|---|
| 🟢 | **Greenhouse** | companies' own job boards |
| 🔵 | **Lever** | companies' own job boards |
| 🟣 | **Ashby** | companies' own job boards |
| 🟠 | **Comeet** | Israeli companies' careers sites |
| 🟡 | **Workable** | a country-wide feed plus per-company boards |
| ⚪ | **HiBob** | companies that run careers on HiBob |
| 🟤 | **Workday** | enterprise career sites |
| 🔴 | **SmartRecruiters** | companies that run careers on SmartRecruiters |
| 🟠 | **Adzuna** | a country-wide feed in 16 markets |
| 🔎 | **Jooble** | a licensed aggregated feed |
| 🏛️ | **USAJOBS** | the public US federal job feed |
| 🌍 | **RemoteOK** | a global remote-jobs feed |

Comeet and Workday boards come from curated public seeds in
[`seeds/il-boards.json`](seeds/il-boards.json) where name probing cannot reach
them; Workable reads both a global posting feed and per-company boards for
stored companies, and RemoteOK is a global posting feed.

A company-list scan probes the public name lists and ATS slugs (no search key
is needed). **Start setup and search** refreshes the signed weekly index when
available before each search and only scans if no directory exists;
**Settings → Your data → Refresh company list** tries the index first and then
runs a fresh scan, and an early search continues the sweep it started. LinkedIn and Indeed are out of scope by design: neither offers a
public search API, and scraping breaches their terms. Aggregated reach comes
from public feeds (Adzuna, Jooble, USAJOBS), not a scraper.

An Israeli run reads
[israelhightech.com/directory](https://www.israelhightech.com/directory/); the
weekly IL index build also advances a bounded window of the Israel Corporations
Authority register and includes curated Comeet/Workday seeds. A US run reads
public Wikipedia US technology and software company categories and the USAJOBS
federal feed; the weekly US build adds USAspending recipients. Name probes
target the platforms that accept a company slug.

## 🔁 It learns you

Mark jobs **Applied** or **Skipped** and the next run is scored against what you
actually chose: those postings travel with the prompt, with the scores they
received. Nothing is fine-tuned — the judgement is recalibrated on every run.

It starts at **5 applied and 10 skipped**. Below that a handful of clicks is
noise, so the scorer runs on your profile alone.

If you write a note when you skip something — "too far", "no more adtech" — the
page proposes a rule. Nothing changes until you confirm it.


## 🚀 Run it

The product's app is a static site at `https://jobjade.com/` that keeps
everything in your browser: SQLite in OPFS, settings in IndexedDB. No account,
no JobJade server. It opens directly in the app; before a CV, the **How it works**
guide is shown inline with the animated pipeline, then stays available as a
popup from the footer or **Settings → About**. The guides remain generated
static HTML at their own paths, while About, the privacy notice and terms live
in the app. The interface is available in English, Hebrew (RTL), Russian and
Georgian from the language picker in the header.

```bash
git clone https://github.com/michaelavoyan/JobJade.git
cd JobJade
npm install
IS_SETTINGS_ON=true npm run dev:web  # app only, http://127.0.0.1:5174/
```

`IS_SETTINGS_ON` is required by Vite: `true` shows per-user key fields, `false`
uses the owner proxy. A dev server or build without it fails.

Then, on the page:

1. Read the **How it works** guide shown on the page; it stays available as a popup from the footer or **Settings → About**.
2. Add your model key in **Settings** (owner-mode deployments supply it).
3. Drop your CV — PDF, Word or Markdown.
4. Choose your country.
5. Press **Start setup and search** — it refreshes the signed weekly company directory before searching; if no directory exists it finds companies that hire for your kind of role first. Once companies are found, **Search the N companies found so far** starts the search and keeps the sweep going. Results stream in while the run is still working.

Support is voluntary and changes nothing: the full product stays free. See
[Support](#support); the site shows the Support entries when `SUPPORT_URL` or
`TIP_URL` is set at build time.

Company names come from the weekly signed index (Israeli high-tech directory,
Israel Corporations Authority registry, US Wikipedia categories and USAspending
recipients, plus curated Comeet/Workday seeds), the public name lists probed by a
scan, or a careers URL added by the operator with `npm run discover -- <url>`.
RemoteOK is a global posting feed; Workable is a feed plus per-company boards
for stored companies. No web-search key is required.

To build the public pages and the app: `IS_SETTINGS_ON=true npm run build:web`,
then run
`npm run preview:web` locally or serve `dist/web` from a host that sets
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` on `/` and `/assets/*`. Details in
[`docs/WEB.md`](docs/WEB.md) and [`docs/SEO.md`](docs/SEO.md).

The Node CLI, scheduler and local server are optional, for power users and the
engine's tests: [`docs/SERVER.md`](docs/SERVER.md).

## 🔒 Private by default

Your CV, jobs and decisions stay in the browser that opened the site. What
leaves is limited to what a feature needs: CV, profile and posting text go to
the model provider; public job boards, ATS APIs and company directories receive
requests. The Cloudflare Worker relays allowlisted ATS/feed calls in every mode
and proxies model calls in owner mode so the key stays in a secret. When
enabled, anonymous aggregate analytics and sanitized error reports also go to
Cloudflare and Sentry without CV, job or profile content; the privacy notice
lists the full details.

**Settings** in the header holds the keys (with Show/Hide), appearance, data and the guide: export a copy, import one with confirmation, open the privacy notice or terms, or clear everything in this browser. Clear data also resets the address filters (min fit, search, Remote, Hybrid); import does the same.

## 👋 After you decide

| | |
|---|---|
| **Apply** | Opens the job. Nothing is saved. |
| **✓ Applied** | Saves it and clears it from the list. |
| **✕ Skip** | Hides it from every future list. |

Changed your mind? **Undo**, or restore from **hidden**. Your choice stays
counted in the record either way.

## 🛠 For contributors

Eight packages — `ui`, `web`, `worker`, `shared`, `server`, `engine`, `index`, `storage` —
with the rules in [`AGENTS.md`](AGENTS.md), enforced by `npm test`.

| Read | For |
|---|---|
| [`docs/ENGINE.md`](docs/ENGINE.md) | a run, discovery, the profile path |
| [`docs/ALGORITHM.md`](docs/ALGORITHM.md) | the run, end to end, in pseudocode |
| [`docs/FIELDS.md`](docs/FIELDS.md) | the run plan: target, tracks, limits |
| [`docs/LEARNING.md`](docs/LEARNING.md) | decisions → calibration → measurement |
| [`docs/WEB.md`](docs/WEB.md) | the local-first site |
| [`docs/SEO.md`](docs/SEO.md) | static public pages, metadata, translations and launch checks |
| [`docs/ANALYTICS.md`](docs/ANALYTICS.md) | free, cookieless analytics flags, events and queries |
| [`docs/OBSERVABILITY.md`](docs/OBSERVABILITY.md) | SLIs, SLOs, logs, alerts, dashboards and privacy guardrails |
| [`docs/RUNBOOK.md`](docs/RUNBOOK.md) | production incident and alert procedures |
| [`docs/AGENTIC_FLOW.md`](docs/AGENTIC_FLOW.md) | the animated agent delivery workflow: review loops, specialist missions and the merge gate |
| [`docs/PROXY.md`](docs/PROXY.md) | owner mode and the diagnostics flag |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | why it is built this way |
| [`docs/AGGREGATION.md`](docs/AGGREGATION.md) | the company aggregation catalog, weekly registry sweep, segment classification and signed index v2 |
| [`docs/AUDIT.md`](docs/AUDIT.md) | read-only index/catalog/yield audit command and IL baseline |
| [`seeds/README.md`](seeds/README.md) | curated public Comeet and Workday board seeds |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | the plan for the run architecture, scoring, UI events and the company index |
| [`docs/RELEASE.md`](docs/RELEASE.md) | how a release is cut |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | contribution rules, checks and license terms |
| [`CLA.md`](CLA.md) | contributor license agreement |
| [`NOTICE`](NOTICE) | copyright, trademark and third-party notice |

Everything else lives in [`docs/`](docs): storage, server, deployment, secrets,
the React page and the trunk-based workflow.

```bash
npm test          # type-check, then the Node suite
npm run test:ui   # the component tests
IS_SETTINGS_ON=true npm run build:web  # required before the browser smoke
npm run test:web  # the site in a real browser
```

> **Status: early prototype.** Built for one person and a hi-tech job search in
> Israel. The design anticipates more markets and fields; the interface and
> scoring will change. Issues and pull requests are welcome.

## Support <img src="docs/heart.svg" width="24" height="24" alt="" />

<a href="https://github.com/sponsors/michaelavoyan"><img src="docs/support-button.svg" width="178" height="44" alt="Support JobJade on GitHub Sponsors" /></a>

JobJade is free to use. If it saves you time, you can support
development through [GitHub Sponsors](https://github.com/sponsors/michaelavoyan),
or send a one-time tip without a GitHub account via
[Ko-fi](https://ko-fi.com/michaelavoyan).

Donations help cover model, feed and hosting costs. They are voluntary: they
buy no credits, priority or extra features, are not a purchase, and are not a
charitable donation. The site shows **Support** in the header, footer and
Settings, and the after-value card, when `SUPPORT_URL` or `TIP_URL` is set at
build time.

## 📄 License

Functional Source License 1.1 (FSL-1.1-MIT), converting to MIT on the second
anniversary of each release — see [LICENSE](LICENSE), [NOTICE](NOTICE) and
[CLA.md](CLA.md). Personal and internal use is granted; offering a competing
hosted or managed service is not permitted under this license. Contributions
must follow [CONTRIBUTING.md](CONTRIBUTING.md) and the contributor terms in
[CLA.md](CLA.md).
