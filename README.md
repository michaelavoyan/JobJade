# <img src="docs/icon.svg" width="40" height="40" alt="" /> JobJade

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
| 1 | **Plan** | The model reads the CV and decides the field, the tracks, the roles to exclude and the queries. The plan is reused until the CV or the market changes. |
| 2 | **Find companies** | JobJade starts from a signed company directory rebuilt weekly. If no directory is available yet, one explicit scan searches every city in the market against the ATS platforms plus the public company lists for Israel and the United States (US remains owner-debug/coming soon); no jobs are fetched or scored. You can refresh the directory whenever you want. |
| 3 | **Fetch** | **Find jobs** reads every company in the list, whatever its current titles. Nothing is dropped by a title rule. |
| 4 | **Score** | A deterministic prefilter drops wrong-country, excluded-title, clearance/citizenship-required, duplicate and below-floor postings first (each with a recorded reason). Every survivor goes to the model, 0–100 against your profile, with reasons in plain words. A score of 0 means "not for this candidate": stored, never shown. Everything above 0 is listed, best first. Cards flow in three columns on desktop, under the form once it ends; search, min fit and Remote only stay in the address bar. |
| 5 | **Learn** | Your **Applied** and **Skip** decisions become calibration: the next run is scored against your own choices. |

The plan is the model's, not a config file: no field catalog and no keyword
list. The scoring rubric is prose in the prompt, and the model decides every
number; no rule in the code filters postings in front of it.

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
| 🟡 | **Workable** | a country-wide feed |
| ⚪ | **HiBob** | companies that run careers on HiBob |
| 🟤 | **Workday** | enterprise career sites |
| 🔴 | **SmartRecruiters** | companies that run careers on SmartRecruiters |
| 🟠 | **Adzuna** | a country-wide feed in 16 markets |
| 🔎 | **Jooble** | a licensed aggregated feed |
| 🌍 | **RemoteOK** | a global remote-jobs feed |

A company-list scan probes the public name lists and ATS slugs (no search key is needed). **Start setup and search** imports the signed weekly index when available and only scans if none is ready; **Settings → Your data → Refresh company list** runs a fresh scan, and an early search continues the sweep it started. LinkedIn
and Indeed are out of scope by design: neither offers a public search API, and
scraping breaches their terms. Aggregated reach comes from licensed feeds
(Adzuna, Jooble), not a scraper.

An Israeli run also reads a public company directory,
[israelhightech.com/directory](https://www.israelhightech.com/directory/); a US
run reads public Wikipedia US technology and software company categories. Both
probe every name they do not already have against the platforms that accept a
company slug.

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
npm run dev:web      # app only, http://127.0.0.1:5174/
```

Then, on the page:

1. Read the **How it works** guide shown on the page; it stays available as a popup from the footer or **Settings → About**.
2. Add your model key in **Settings** (owner-mode deployments supply it).
3. Drop your CV — PDF, Word or Markdown.
4. Choose your country.
5. Press **Start setup and search** — it uses the weekly company directory when available and otherwise finds companies that hire for your kind of role first; once companies are found, **Search the N companies found so far** starts the search and keeps the sweep going. Results stream in while the run is still working.

Support is voluntary and changes nothing: the full product stays free. See
[Support](#support); the site shows the link only when `SUPPORT_URL` is set at
build time.

Company names come from the weekly signed index (Israeli high-tech directory,
Israel Corporations Authority registry, US Wikipedia categories and
USAspending recipients), the public name lists probed by a scan, the global
RemoteOK feed, or a careers URL added with `npm run discover -- <url>`. No web
search key is required.

To build the public pages and the app: `npm run build:web`, then run
`npm run preview:web` locally or serve `dist/web` from a host that sets
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` on `/` and `/assets/*`. Details in
[`docs/WEB.md`](docs/WEB.md) and [`docs/SEO.md`](docs/SEO.md).

The Node CLI, scheduler and local server are optional, for power users and the
engine's tests: [`docs/SERVER.md`](docs/SERVER.md).

## 🔒 Private by default

Your CV, jobs and decisions stay in the browser that opened the site. What
leaves is limited to what a feature needs: CV, profile and posting text go to
the model provider; company search queries go to the search provider; public
job boards and company directories receive requests. In owner mode a Cloudflare
Worker proxies model and search calls so the key stays in a secret. When
enabled, anonymous aggregate analytics and sanitized error reports also go to
Cloudflare and Sentry without CV, job or profile content; the privacy notice
lists the full details.

**Settings** in the header holds the keys (with Show/Hide), appearance, data and the guide: export a copy, import one with confirmation, open the privacy notice or terms, or clear everything in this browser. Clear data also resets the address filters (min fit, search, Remote only); import does the same.

## 👋 After you decide

| | |
|---|---|
| **Apply** | Opens the job. Nothing is saved. |
| **✓ Applied** | Saves it and clears it from the list. |
| **✕ Skip** | Hides it from every future list. |

Changed your mind? **Undo**, or restore from **hidden**. Your choice stays
counted in the record either way.

## Optional US source for local runs

To search The [Jobs API](https://thejobsapi.com/) alongside other sources, add
`thejobsapi: { enabled: true }` under `sources` in the US `config/market.yaml`.
Choose a mode in your local `.env` and run `npm run collect`.

- **Try with free sample jobs.** Set `THEJOBSAPI_MODE=preview`. No login or key
  is needed. The 500 shared US jobs refresh daily at midnight UTC.
- **Connect your account.** Set `THEJOBSAPI_MODE=account` and supply your own
  `THEJOBSAPI_KEY`. Requests and jobs returned count toward your account limits.

Collection reads one page of up to 100 jobs by default. Set `THEJOBSAPI_PAGES`
to a number from 1 to 5 to adjust the page budget. The feed sends no CV,
profile or search terms. It uses the local engine without a hosted proxy.

## 🛠 For contributors

Seven packages — `ui`, `web`, `worker`, `shared`, `server`, `engine`, `storage` —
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
| [`docs/PROXY.md`](docs/PROXY.md) | owner mode and the diagnostics flag |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | why it is built this way |
| [`docs/AGGREGATION.md`](docs/AGGREGATION.md) | the company aggregation catalog, weekly registry sweep, segment classification and signed index v2 |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | the plan for the run architecture, scoring, UI events and the company index |
| [`docs/RELEASE.md`](docs/RELEASE.md) | how a release is cut |

Everything else lives in [`docs/`](docs): storage, server, deployment, secrets,
the React page and the trunk-based workflow.

```bash
npm test          # type-check, then the Node suite
npm run test:ui   # the component tests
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

Donations help cover model and search API costs and hosting. They are voluntary:
they buy no credits, priority or extra features, are not a purchase, and are not
a charitable donation. The site shows **Support** in the footer and Settings only
when `SUPPORT_URL` is set at build time.

## 📄 License

Functional Source License 1.1 (FSL-1.1-MIT), converting to MIT on the second
anniversary of each release — see [LICENSE](LICENSE). Personal and internal use
are granted; offering a competing hosted or managed service is not permitted
under this license.
