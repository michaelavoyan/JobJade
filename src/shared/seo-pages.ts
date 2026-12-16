/**
 * Static SEO pages for https://jobjade.com. Content is plain data plus small
 * hand-written HTML fragments; `renderSeoPage` wraps it in one consistent
 * document with canonical, Open Graph, hreflang and JSON-LD.
 *
 * Keep every claim here backed by the product or the docs. No invented review
 * counts, job counts, employers or salary figures.
 */
import {
  PRIVACY_OWNER_INDEX,
  PRIVACY_OWNER_PARAGRAPH,
  PRIVACY_PARAGRAPHS,
  TERMS_PARAGRAPHS,
} from "./legal.ts";
import { CANONICAL_ORIGIN, INDEXABLE_PATHS } from "./seo-routes.ts";

export type SeoLocale = "en" | "he" | "ru";

export interface SeoPage {
  id: string;
  locale: SeoLocale;
  path: string;
  title: string;
  description: string;
  indexable: boolean;
  /** Locale-specific copy is not indexed until a native speaker signs off. */
  reviewed: boolean;
  heading: string;
  body: string;
  jsonLd: Record<string, unknown>[];
}

export interface SeoOptions {
  ownerMode?: boolean;
  lastModified?: string;
}

/** Versioned public asset URLs; build-seo passes content hashes. */
export interface SeoAssets {
  css: string;
  theme: string;
}

const DEFAULT_ASSETS: SeoAssets = { css: "/site.css", theme: "/theme.js" };

const UPDATED = "2026-12-17";
const REPO = "https://github.com/michaelavoyan/JobJade";
const GITHUB = "https://github.com/michaelavoyan";
const OG_IMAGE = "/og/jobjade-1200x630.png";
const ICON_512 = "/icons/icon-512.png";
const SUPPORT = "https://github.com/sponsors/michaelavoyan";

const AUTHOR = {
  "@type": "Person",
  name: "Michael Avoyan",
  url: `${CANONICAL_ORIGIN}/about/`,
  sameAs: [GITHUB],
};

function breadcrumb(items: [string, string][]): Record<string, unknown> {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map(([name, path], index) => ({
      "@type": "ListItem",
      position: index + 1,
      name,
      item: `${CANONICAL_ORIGIN}${path}`,
    })),
  };
}

function articleLd(
  page: Pick<SeoPage, "title" | "description" | "path">,
  section: string,
): Record<string, unknown> {
  return {
    "@type": "Article",
    headline: page.title,
    description: page.description,
    datePublished: UPDATED,
    dateModified: UPDATED,
    inLanguage: "en",
    articleSection: section,
    author: AUTHOR,
    publisher: {
      "@type": "Organization",
      name: "JobJade",
      url: CANONICAL_ORIGIN,
      logo: { "@type": "ImageObject", url: `${CANONICAL_ORIGIN}${ICON_512}` },
    },
    mainEntityOfPage: { "@type": "WebPage", "@id": `${CANONICAL_ORIGIN}${page.path}` },
  };
}

const CTA = `
<section class="cta-band" aria-labelledby="cta-title">
  <div>
    <h2 id="cta-title">Put your next search to work</h2>
    <p>Open JobJade, drop in your CV and let it find the companies worth reading first. No account, no tracking, free to use.</p>
  </div>
  <a class="button button-primary" href="/app/">Open JobJade</a>
</section>`;

const FAQ_ITEMS = [
  {
    q: "Is JobJade free?",
    a: "Yes. JobJade is free to use, and support is voluntary — it buys no credits, priority or extra features. Model and search keys may be supplied by this deployment (owner mode) or configured by you in Settings.",
  },
  {
    q: "Does my CV stay in the browser?",
    a: "Yes. Your CV, jobs, decisions, notes and keys are stored in this browser. To read the CV or score postings, the CV text, your profile and posting text are sent to the model provider you configured; search queries go to the search provider and public job boards are requested when you search.",
  },
  {
    q: "Do I need an account?",
    a: "No. There is no sign-up, no login and no server-side JobJade database. Everything the page knows lives in the browser that opened it, so export a backup before clearing site data.",
  },
  {
    q: "Does JobJade guarantee interviews or a job?",
    a: "No. Scores and reasons are suggestions, not facts. The model can be wrong, incomplete or biased, and a posting can be filtered before it is judged. Verify every posting and its requirements and decide what to apply to yourself.",
  },
  {
    q: "Which job sources does it read?",
    a: "Company career pages through public ATS APIs such as Greenhouse, Lever, Ashby, Comeet, Workable, HiBob, Workday and SmartRecruiters, plus the RemoteOK feed, licensed feeds where configured, and a public Israeli company directory. It does not scrape LinkedIn or Indeed.",
  },
  {
    q: "Does it work outside Israel?",
    a: "JobJade is an early prototype built for a hi-tech job search in Israel. Its design anticipates more markets and fields, and a US market template exists, but coverage outside Israel is still in progress.",
  },
];

const FAQ_HTML = `
<section class="section" id="faq" aria-labelledby="faq-title">
  <p class="eyebrow">Questions</p>
  <h2 id="faq-title">What people ask before opening it</h2>
  <div class="faq">
    ${FAQ_ITEMS.map(
      (item) => `<details>
      <summary>${item.q}</summary>
      <p>${item.a}</p>
    </details>`,
    ).join("\n    ")}
  </div>
</section>`;

const HOME_BODY = `
<section class="hero" aria-labelledby="hero-title">
  <div class="hero-copy">
    <p class="eyebrow">Local-first AI job search</p>
    <h1 id="hero-title">AI job search that learns you</h1>
    <p class="lede">Upload your CV. JobJade plans the search, finds companies that hire for your kind of role, scores their open postings against your CV, and recalibrates from the jobs you apply to or skip.</p>
    <div class="actions">
      <a class="button button-primary" href="/app/">Open JobJade</a>
      <a class="button button-quiet" href="/how-it-works/">How it works</a>
    </div>
    <p class="fineprint">Free · No account · Your CV stays in this browser</p>
  </div>
  <div class="hero-card" aria-label="JobJade workflow summary">
    <ol class="mini-steps">
      <li><span>1</span><div><strong>Read your CV</strong><br />Field, level and roles become the search plan.</div></li>
      <li><span>2</span><div><strong>Find companies</strong><br />Public career pages are checked for open roles.</div></li>
      <li><span>3</span><div><strong>Score and explain</strong><br />Open postings get a 0–100 fit score and reasons.</div></li>
    </ol>
    <p class="card-note">Your CV, jobs and decisions stay in your browser.</p>
  </div>
</section>

<section class="section" aria-labelledby="why-title">
  <p class="eyebrow">Why</p>
  <h2 id="why-title">Job hunting is a search problem with too much noise</h2>
  <p class="section-lede">Hundreds of postings, most at the wrong level, in the wrong place or in the wrong field. Keyword filters and alerts miss the good ones, and job boards rarely explain why something fits. JobJade reads your CV, works out what to look for, and reads the career pages of the companies that hire for it.</p>
  <div class="grid three">
    <article class="card">
      <h3>A plan from your CV</h3>
      <p>The model derives the field, tracks, excluded roles and search queries from your CV. The plan is reused until your CV or the market changes.</p>
    </article>
    <article class="card">
      <h3>Scores with reasons</h3>
      <p>Every surviving posting is scored 0–100 against your profile with reasons in plain words. Zero means “not for this candidate” and is never listed; everything above zero is listed best first.</p>
    </article>
    <article class="card">
      <h3>Learning from decisions</h3>
      <p>Mark a job Applied or Skipped. The next run includes what you actually chose, so the scoring calibrates to where your own bar sits.</p>
    </article>
  </div>
  <p class="section-link"><a href="/guides/cv-job-matching/">Read how CV-to-job matching and scoring work →</a></p>
</section>

<section class="section split" aria-labelledby="scoring-title">
  <div>
    <p class="eyebrow">How scoring works</p>
    <h2 id="scoring-title">A deterministic filter first, a model for judgement</h2>
    <p>Wrong-country roles, plan exclusions, duplicates and below-floor pay are dropped before the model sees them, and the reason is recorded. Every remaining posting goes to the model for a fit score across your tracks, with reasons.</p>
    <ul class="ticks">
      <li>No keyword list to maintain and no fixed score band.</li>
      <li>Denied decisions like Applied and Skipped stay reversible; nothing is auto-applied.</li>
      <li>Re-scoring runs on every search, so changes in your CV or market show up.</li>
    </ul>
    <p><a href="/how-it-works/">See the full workflow →</a></p>
  </div>
  <aside class="callout">
    <h3>What you stay in control of</h3>
    <p>You decide what to apply to. JobJade never submits applications, never logs into job boards and never scrapes sites without a public API. It is advice, not an employment guarantee.</p>
  </aside>
</section>

<section class="section split" aria-labelledby="privacy-title">
  <div>
    <p class="eyebrow">Private by default</p>
    <h2 id="privacy-title">Your CV, jobs and decisions stay in your browser</h2>
    <p>There is no account and no server-side JobJade database. Data lives in this browser using SQLite in OPFS and IndexedDB. Two kinds of request leave when a feature needs them, and you choose the providers:</p>
    <ul class="ticks">
      <li>CV, profile and posting text go to the model provider to plan and score.</li>
      <li>Company queries go to the search provider; public job boards and directories receive requests, but not your CV or keys.</li>
      <li>No advertising cookies, no analytics scripts and no sale of personal data.</li>
    </ul>
    <p><a href="/guides/private-job-search/">Read the private job search guide →</a> or the <a href="/privacy/">privacy notice</a>.</p>
  </div>
  <aside class="callout">
    <h3>Built for one person's search</h3>
    <p>JobJade is an early prototype built for a hi-tech job search in Israel while its design anticipates more markets and fields. It is free to use; voluntary support covers model and search costs.</p>
  </aside>
</section>

${FAQ_HTML}

${CTA}
`;

const HOME_JSONLD: Record<string, unknown>[] = [
  {
    "@type": "WebSite",
    name: "JobJade",
    url: `${CANONICAL_ORIGIN}/`,
    inLanguage: "en",
  },
  {
    "@type": "SoftwareApplication",
    name: "JobJade",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Any modern web browser",
    url: `${CANONICAL_ORIGIN}/app/`,
    description:
      "Local-first AI job search that reads your CV, finds companies and scores public job postings against your profile.",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    featureList: [
      "CV-based search planning",
      "Company discovery across public ATS job boards",
      "AI fit scoring with plain-language reasons",
      "Calibration from Applied and Skipped decisions",
      "Browser-local CV, jobs and decisions",
    ],
    author: AUTHOR,
  },
  {
    "@type": "FAQPage",
    mainEntity: FAQ_ITEMS.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a },
    })),
  },
];

const HOW_IT_WORKS_BODY = `
<section class="page-head">
  <p class="eyebrow">How it works</p>
  <h1>From CV to a scored short list</h1>
  <p class="lede">JobJade is a fixed pipeline, not an open-ended agent. The model plans the search and judges postings; code decides the order, keeps the data local and records every filtered posting's reason.</p>
  <div class="actions">
    <a class="button button-primary" href="/app/">Open JobJade</a>
    <a class="button button-quiet" href="/guides/">Read the guides</a>
  </div>
</section>

<section class="section" aria-labelledby="steps-title">
  <p class="eyebrow">The pipeline</p>
  <h2 id="steps-title">Four stages, one tab</h2>
  <ol class="steps">
    <li>
      <h3>1. Plan the search from your CV</h3>
      <p>The model reads your CV and derives the field, role tracks, title exclusions and search queries. There is no shipped field catalog and no keyword list in the code. The plan is reused while your CV and market are unchanged; a new CV or market asks for a new plan.</p>
    </li>
    <li>
      <h3>2. Find companies</h3>
      <p>An explicit company scan searches every city in the market across the public ATS platforms the build supports, adds the plan's queries, and keeps companies that have open roles. It reads public APIs from Greenhouse, Lever, Ashby, Comeet, Workable, HiBob, Workday and SmartRecruiters, plus the RemoteOK feed and, for Israel, a public company directory. No jobs are scored during this stage.</p>
      <p class="fineprint">The first scan takes roughly 15–20 minutes; later searches reuse the saved list and are much faster. Keep the tab open while a run is in progress.</p>
    </li>
    <li>
      <h3>3. Fetch and score postings</h3>
      <p>Find jobs reads the open postings from the saved companies. A deterministic prefilter drops wrong-country roles, plan exclusions, duplicates and below-floor pay, recording a reason in the rejects list. Every survivor is scored 0–100 against your CV and tracks by the model, with plain-language reasons. Zero means “not for this candidate” and is stored but never shown; everything above zero appears best first. Results stream in as batches complete.</p>
    </li>
    <li>
      <h3>4. Learn from your decisions</h3>
      <p>Applied, Skipped and later stages become calibration evidence for the next run. It starts at 5 applied and 10 skipped decisions, below which a handful of clicks is noise. Notes on a skipped posting can propose a rule, but nothing changes until you confirm it. Undo restores a hidden posting without erasing the record that the choice was made.</p>
    </li>
  </ol>
</section>

<section class="section split" aria-labelledby="local-title">
  <div>
    <h2 id="local-title">What stays in your browser</h2>
    <p>Your CV file, parsed profile, jobs, scores, decisions, notes, settings and API keys are stored locally in SQLite over OPFS, IndexedDB and browser storage. There is no account and no server-side JobJade database. Settings can export a zip backup and clear everything.</p>
    <p>What leaves, only when a feature needs it:</p>
    <ul class="ticks">
      <li>CV text, your profile and posting text go to the configured model provider.</li>
      <li>Company search queries go to the configured search provider.</li>
      <li>Public job boards and company directories receive requests, and the Cloudflare relay forwards allowlisted ATS calls without storing your CV or results.</li>
    </ul>
  </div>
  <aside class="callout">
    <h2>What JobJade does not do</h2>
    <ul class="ticks">
      <li>It does not create an account, sell data or run analytics.</li>
      <li>It does not auto-apply or log into job boards.</li>
      <li>It does not scrape LinkedIn or Indeed; it uses public APIs and licensed feeds.</li>
      <li>It does not promise interviews, offers or employment.</li>
    </ul>
  </aside>
</section>

<section class="section" aria-labelledby="language-title">
  <h2 id="language-title">Languages and access</h2>
  <p>The app interface is available in English, Hebrew (right-to-left) and Russian. The public documentation site is English-first; translated landing pages are published as drafts until a native speaker reviews them. JobJade runs in a modern browser with OPFS support and asks for persistent storage, though a browser may still evict local data — export a backup before clearing site data.</p>
</section>

${CTA}
`;

const HOW_JSONLD: Record<string, unknown>[] = [
  {
    "@type": "WebPage",
    name: "How JobJade works — from CV to a short list",
    description:
      "The JobJade pipeline: plan from the CV, find companies, fetch and score postings, and calibrate from your decisions.",
    url: `${CANONICAL_ORIGIN}/how-it-works/`,
    inLanguage: "en",
    isPartOf: { "@type": "WebSite", name: "JobJade", url: `${CANONICAL_ORIGIN}/` },
  },
  breadcrumb([
    ["Home", "/"],
    ["How it works", "/how-it-works/"],
  ]),
];

const ABOUT_BODY = `
<section class="page-head">
  <p class="eyebrow">About</p>
  <h1>About JobJade</h1>
  <p class="lede">JobJade is an AI-driven job search that reads your CV, finds companies worth watching and scores their open postings against your profile — while keeping your data in your browser.</p>
</section>

<section class="section prose" aria-labelledby="mission-title">
  <h2 id="mission-title">Why it exists</h2>
  <p>Job hunting is a search problem with too much noise. Most postings are the wrong level, place or field, and job-board filters rarely explain why a role fits or does not. JobJade started as a personal tool for a hi-tech job search in Israel: read the CV, work out what to look for, find the companies that hire for it, and produce a short list you can question.</p>
  <p>The name comes from <strong>jade</strong>, the gemstone long associated with clarity, luck and renewal — a calm, valuable find for your next move. It is an early prototype; the interface and scoring will change, and coverage outside Israel is still in progress.</p>

  <h2 id="who-title">Who builds it</h2>
  <p>JobJade is built and maintained by <strong>Michael Avoyan</strong>. Questions, bug reports and corrections are welcome through the <a href="${REPO}/issues">GitHub repository issues</a>. You can also find the code and release notes in <a href="${REPO}">github.com/michaelavoyan/JobJade</a>.</p>

  <h2 id="transparency-title">Transparency and licensing</h2>
  <ul class="ticks">
    <li>The source is public under FSL-1.1-MIT, converting to MIT on each release's second anniversary. Personal and internal use are granted; offering a competing hosted or managed service is not permitted under that license.</li>
    <li>Product behaviour and architecture decisions are documented in the repository's <code>docs/</code> folder, including the algorithm, privacy and deployment notes.</li>
    <li>No fake reviews, ratings, employer claims or job counts appear on this site.</li>
    <li>Support is voluntary and changes nothing about access. The <a href="${SUPPORT}">GitHub Sponsors</a> page or the one-time <a href="https://ko-fi.com/michaelavoyan">Ko-fi tip</a> are optional ways to cover model and search costs.</li>
  </ul>

  <h2 id="contact-title">Contact</h2>
  <p>Open an issue at <a href="${REPO}/issues">github.com/michaelavoyan/JobJade/issues</a> for product questions, privacy requests related to the proxy, or correction requests. For legal text, see the <a href="/privacy/">privacy notice</a> and <a href="/terms/">terms of use</a>; they are product copy, not legal advice.</p>
</section>

${CTA}
`;

const ABOUT_JSONLD: Record<string, unknown>[] = [
  {
    "@type": "Person",
    name: "Michael Avoyan",
    url: `${CANONICAL_ORIGIN}/about/`,
    mainEntityOfPage: `${CANONICAL_ORIGIN}/about/`,
    sameAs: [GITHUB],
    knowsAbout: ["Job search software", "AI-assisted job matching", "Local-first web applications"],
  },
  breadcrumb([
    ["Home", "/"],
    ["About", "/about/"],
  ]),
];

const GUIDES = [
  {
    path: "/guides/ai-job-search/",
    title: "AI job search: use AI without losing judgement",
    kicker: "Guide",
    summary:
      "Where AI actually helps in a job search, where it can mislead you, and a checklist for evaluating an AI job-search tool before trusting it.",
  },
  {
    path: "/guides/private-job-search/",
    title: "Private job search: keep your CV in your browser",
    kicker: "Guide",
    summary:
      "What “private” should mean for a job-search tool, what leaves your browser in a local-first design, and how to verify the claims.",
  },
  {
    path: "/guides/cv-job-matching/",
    title: "CV-to-job matching: how JobJade scores postings",
    kicker: "Guide",
    summary:
      "How a CV becomes a search plan, how deterministic prefiltering differs from model scoring, and how your decisions calibrate later runs.",
  },
] as const;

const GUIDES_BODY = `
<section class="page-head">
  <p class="eyebrow">Guides</p>
  <h1>Job search guides</h1>
  <p class="lede">Practical explanations of AI-assisted job search, privacy and CV matching — grounded in how JobJade actually works, without promising more than the tool can do.</p>
</section>

<section class="section" aria-labelledby="guide-list-title">
  <h2 id="guide-list-title">Start with the question you have</h2>
  <div class="grid three">
    ${GUIDES.map(
      (guide) => `<article class="card">
      <p class="eyebrow">${guide.kicker}</p>
      <h3><a href="${guide.path}">${guide.title}</a></h3>
      <p>${guide.summary}</p>
      <p class="section-link"><a href="${guide.path}" aria-label="Read ${guide.title}">Read the guide →</a></p>
    </article>`,
    ).join("\n    ")}
  </div>
  <p class="fineprint">More guides will be added when they answer a real question. We do not generate thin pages for every city or job title.</p>
</section>

${CTA}
`;

const GUIDES_JSONLD: Record<string, unknown>[] = [
  {
    "@type": "CollectionPage",
    name: "Job search guides",
    description:
      "Guides to AI job search, private job search and CV-to-job matching from JobJade.",
    url: `${CANONICAL_ORIGIN}/guides/`,
    inLanguage: "en",
    hasPart: GUIDES.map((guide) => ({
      "@type": "Article",
      headline: guide.title,
      url: `${CANONICAL_ORIGIN}${guide.path}`,
    })),
  },
  breadcrumb([
    ["Home", "/"],
    ["Guides", "/guides/"],
  ]),
];

const AI_GUIDE_BODY = `
<section class="page-head">
  <p class="eyebrow">Guide · AI job search</p>
  <h1>AI job search: use AI without losing judgement</h1>
  <p class="lede">AI can read a CV, search for companies and explain why a posting fits. It can also be wrong in confident language. The useful question is not “is this AI?” but “what exactly does it decide, and what do I still check?”</p>
</section>

<section class="section prose" aria-labelledby="where-title">
  <h2 id="where-title">Where AI actually helps</h2>
  <p>A job search has two different problems. One is finding companies that hire for your kind of role; the other is deciding which open postings deserve your attention. AI is most useful in the second, and increasingly in planning the first:</p>
  <ul class="ticks">
    <li><strong>Reading unstructured text.</strong> A CV describes a career in prose. A model can pull out the likely field, seniority, management experience and role tracks without a fixed keyword list.</li>
    <li><strong>Scoring with context.</strong> A title match is weak evidence on its own. A model can compare a posting's description with your profile and give reasons for its fit score.</li>
    <li><strong>Calibrating from your choices.</strong> When you mark roles Applied or Skipped, later scoring can be anchored to your own record instead of a fixed band.</li>
    <li><strong>Explaining, not just ranking.</strong> Reasons in plain words let you disagree with a score instead of treating it as a verdict.</li>
  </ul>

  <h2 id="limits-title">Where AI does not help</h2>
  <p>AI does not guarantee interviews, offers or employment. Scores are suggestions, not facts. A model can be wrong, incomplete or biased, and its output is only as good as the posting text and profile it reads. A posting dropped by a deterministic filter is not judged by the model at all — that is why the filter's reason should be visible.</p>
  <p>AI also does not remove the need to verify a job. Check the company, the role, the location and the requirements against the original posting. An AI tool that auto-applies or hides its reasoning is asking you to trust a black box with your career.</p>

  <h2 id="evaluate-title">How to evaluate an AI job-search tool</h2>
  <ol class="steps">
    <li><h3>Ask what leaves your browser</h3><p>A local-first tool should state which requests go to model and search providers, what is stored locally, and how to export or delete it. Look for a privacy notice, not a vague “we value privacy” line.</p></li>
    <li><h3>Look for reasons, not just percentages</h3><p>A score without reasons cannot be checked. You want to see why a posting ranked where it did, and what was filtered before scoring.</p></li>
    <li><h3>Check what it searches</h3><p>Public ATS APIs and licensed feeds are legitimate. Scraping sites that forbid it puts your accounts and the operator at risk. Ask whether the tool logs into job boards.</p></li>
    <li><h3>Check control and reversibility</h3><p>You should be able to undo a Skipped or Applied decision, confirm any rule a tool proposes, export your data and clear everything in one place.</p></li>
    <li><h3>Be sceptical of outcomes</h3><p>No tool can promise a job or interview. Treat claims of guaranteed outcomes, fake testimonials and invented job counts as red flags.</p></li>
  </ol>

  <h2 id="jobjade-title">How JobJade fits</h2>
  <p>JobJade is a fixed pipeline, not an open-ended agent. The model plans the search from your CV and scores postings; code decides the order, filters obvious mismatches with a recorded reason, and keeps your data in your browser. It never submits applications. It is an early prototype for a hi-tech job search in Israel, free to use, with no account and no tracking cookies.</p>
  <p>Next: <a href="/guides/cv-job-matching/">how CV-to-job matching scores postings</a> or <a href="/guides/private-job-search/">private job search in practice</a>.</p>
</section>

<section class="related" aria-label="Related pages">
  <a href="/how-it-works/">How JobJade works</a>
  <a href="/guides/private-job-search/">Private job search guide</a>
  <a href="/guides/cv-job-matching/">CV-to-job matching guide</a>
</section>

${CTA}
`;

const AI_GUIDE_PAGE = {
  title: "AI job search: use AI without losing judgement",
  description:
    "Where AI helps a job search, where it can mislead you, and a practical checklist for evaluating an AI job-search tool before trusting it.",
  path: "/guides/ai-job-search/",
};

const PRIVATE_GUIDE_BODY = `
<section class="page-head">
  <p class="eyebrow">Guide · Private job search</p>
  <h1>Private job search: keep your CV in your browser</h1>
  <p class="lede">Your CV contains your whole career. Before uploading it to a job-search tool, know what stays on your device, what leaves, and why.</p>
</section>

<section class="section prose" aria-labelledby="what-private-title">
  <h2 id="what-private-title">What “private” should mean</h2>
  <p>Privacy in a job search is not one switch. It is a set of concrete answers: Is there an account? Where is the CV stored? Which third parties receive text, and when? Can you delete it and export it? A local-first design answers those questions by keeping the database in the browser instead of on a server.</p>
  <p>For JobJade, your CV file, parsed profile, jobs, scores, decisions, notes and settings are stored in the browser using SQLite in OPFS, IndexedDB and browser storage. There is no JobJade account and no server-side database of CVs or results.</p>

  <h2 id="leaves-title">What still leaves the browser</h2>
  <p>“Local-first” does not mean nothing leaves. A model cannot score a posting without reading text, and a search cannot run without a query. In JobJade there are three kinds of outbound request, and only when a feature needs them:</p>
  <ul class="ticks">
    <li><strong>Model provider.</strong> When you add a CV or score postings, the CV text, your profile and posting text go to the provider configured in Settings (or supplied by the deployment in owner mode).</li>
    <li><strong>Search provider.</strong> When you search for companies with a search key, the query goes to the search provider.</li>
    <li><strong>Public job sources.</strong> Searching for jobs or refreshing companies requests public job boards and company directories. Those sites receive the request and your IP address, but not your CV or keys. Boards that block browser requests go through a Cloudflare relay with an allowlist.</li>
  </ul>
  <p>The page also asks Cloudflare for request metadata and may set a security cookie during a bot challenge. There are no advertising cookies, no analytics scripts and no sale of personal data. Local storage holds theme, guide and support-prompt flags.</p>

  <h2 id="check-title">A checklist for any job-search tool</h2>
  <ol class="steps">
    <li><h3>Find the data statement</h3><p>Read what is stored, where it is stored, and how to delete it. “We respect your privacy” is not an answer about data location.</p></li>
    <li><h3>List the third parties</h3><p>A provider list should name model, search, hosting and job sources, and say what each receives.</p></li>
    <li><h3>Check for analytics and ad pixels</h3><p>Job-search pages that track you across sites are the opposite of private. Inspect the page source or your browser network panel.</p></li>
    <li><h3>Ensure deletion and export are real</h3><p>You should be able to export a backup and clear all local data without emailing support.</p></li>
    <li><h3>Mind the limits</h3><p>A browser can evict storage, and any script on the page can read local keys. Export before clearing site data, and understand that privacy claims are about the operator's data flow, not a guarantee against every risk.</p></li>
  </ol>

  <h2 id="jobjade-privacy-title">How JobJade fits</h2>
  <p>JobJade is free, has no account and no tracking cookies, and clears its database, config and cached settings from Settings → Clear data after a confirmation dialog. Export produces a zip backup that deliberately excludes API keys. The full wording is in the <a href="/privacy/">privacy notice</a>.</p>
  <p>Next: <a href="/guides/ai-job-search/">using AI without losing judgement</a> or <a href="/guides/cv-job-matching/">how CV-to-job matching works</a>.</p>
</section>

<section class="related" aria-label="Related pages">
  <a href="/how-it-works/">How JobJade works</a>
  <a href="/privacy/">Privacy notice</a>
  <a href="/guides/cv-job-matching/">CV-to-job matching guide</a>
</section>

${CTA}
`;

const PRIVATE_GUIDE_PAGE = {
  title: "Private job search: keep your CV in your browser",
  description:
    "What private job search should mean, what leaves your browser in a local-first tool, and a checklist to verify a job-search tool's privacy claims.",
  path: "/guides/private-job-search/",
};

const CV_GUIDE_BODY = `
<section class="page-head">
  <p class="eyebrow">Guide · CV-to-job matching</p>
  <h1>CV-to-job matching: how JobJade scores postings</h1>
  <p class="lede">A matching score is only useful if you know where it came from. This is how a CV becomes a search plan, how deterministic filtering differs from model judgement, and how your decisions change later runs.</p>
</section>

<section class="section prose" aria-labelledby="plan-title">
  <h2 id="plan-title">From CV to search plan</h2>
  <p>JobJade reads your CV and asks the model for one plan: the field, role tracks, excluded titles and extra search queries. Tracks describe the kind of role worth finding, with level words and function words so a generic leadership title passes only when it fits the track's function. The plan is stored and reused while your CV and market stay the same; changing either asks for a new plan.</p>
  <p>This is why there is no shipped field catalog or keyword list to maintain in the interface. The adapters and safety limits are code; the target is the model's answer about your CV.</p>

  <h2 id="prefilter-title">A deterministic prefilter with recorded reasons</h2>
  <p>Before any model call, a small set of rules drops postings that are clearly not for this search: wrong country, title excluded by the plan, duplicate postings, and below-floor pay where a floor exists. Each dropped posting is recorded with its reason so the funnel is visible in diagnostics. The prefilter is deliberately narrow; it does not decide whether a plausible posting is a good fit.</p>

  <h2 id="score-title">Model scoring, 0–100</h2>
  <p>Every posting that survives the prefilter is sent to the model with your profile and the active tracks. The model returns a 0–100 fit score per track with reasons in plain words. Zero means “not for this candidate”: it is stored but never shown. A failed score is never turned into a zero because that would look like a confident verdict. Everything above zero is listed best first, with cards flowing into columns on desktop.</p>
  <p>Scores are recomputed on every run, never reused from an earlier profile or track set. Scores from different learning rules are not averaged as if they measured the same thing.</p>

  <h2 id="learn-title">How your decisions teach it</h2>
  <p>Marking a job <strong>Applied</strong> or <strong>Skip</strong> records a decision; Undo restores it without erasing the log that the choice was made. Once there are at least 5 applied and 10 skipped decisions, later scoring includes those examples with their scores so the model calibrates to where your bar actually sits. This is calibration in the prompt, not training or fine-tuning the model.</p>
  <p>When you write a note while skipping — “too far”, “no more adtech” — JobJade can propose a lexical rule. The proposal dies with the decision and nothing changes until you confirm the rule. Rejected decisions stay in the history for evaluation, including old scores that are counted as stale rather than averaged.</p>

  <h2 id="limits-match-title">What the score cannot tell you</h2>
  <p>A score is a suggestion from one model reading limited posting text. It can be wrong, incomplete or biased, and a posting filtered before scoring is not judged at all. Verify the company, location, requirements and pay on the original posting; JobJade never applies on your behalf and promises no interview or offer. The <a href="/how-it-works/">full workflow</a> shows where each stage runs.</p>
</section>

<section class="related" aria-label="Related pages">
  <a href="/how-it-works/">How JobJade works</a>
  <a href="/guides/ai-job-search/">AI job search guide</a>
  <a href="/guides/private-job-search/">Private job search guide</a>
</section>

${CTA}
`;

const CV_GUIDE_PAGE = {
  title: "CV-to-job matching: how JobJade scores postings",
  description:
    "How a CV becomes a search plan, how deterministic prefiltering differs from model scoring, and how Applied and Skipped decisions calibrate later runs.",
  path: "/guides/cv-job-matching/",
};

function legalBody(paragraphs: string[]): string {
  return `<article class="legal">
  ${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("\n  ")}
</article>`;
}

const HE_HOME_BODY = `
<section class="page-head">
  <p class="eyebrow">JobJade</p>
  <h1>מקורות חיים ועד רשימה קצרה</h1>
  <p class="lede">JobJade מוצאת חברות שמגייסות לסוג התפקיד שלך, מבקיעה את הפרסומים הפתוחים שלהן מול קורות החיים שלך ומציבה את המתאימים ביותר במקום הראשון.</p>
  <div class="actions">
    <a class="button button-primary" href="/app/">התחל</a>
    <a class="button button-quiet" href="/">English</a>
  </div>
</section>

<section class="section" aria-labelledby="he-steps-title">
  <h2 id="he-steps-title">איך זה עובד</h2>
  <ol class="steps">
    <li><h3>הוסף קורות חיים.</h3><p>JobJade קורא ממנו את התחום, הרמה והתפקידים שלך. הקובץ נשאר בדפדפן הזה.</p></li>
    <li><h3>מצא חברות.</h3><p>הוא בודק רשימות חברות ציבוריות ולוחות דרושים עבור חברות שמגייסות לתפקידים אלה.</p></li>
    <li><h3>חפש וניקוד.</h3><p>פרסומים פתוחים מקבלים ניקוד מול קורות החיים שלך, עם הסיבה לכל ניקוד. אתה מחליט על מה להגיש בקשה.</p></li>
  </ol>
  <p class="fineprint">קורות החיים, המשרות וההחלטות שלך נשארים בדפדפן הזה. רק הטקסט שהדגם קורא והשאילתות שלך נשלחים לספק שתבחר.</p>
</section>

<section class="section" aria-label="Legal">
  <p class="fineprint">This Hebrew landing page is a draft awaiting native review. <a href="/">English home</a> · <a href="/privacy/">Privacy notice</a> · <a href="/terms/">Terms of use</a></p>
</section>
`;

const RU_HOME_BODY = `
<section class="page-head">
  <p class="eyebrow">JobJade</p>
  <h1>От резюме до короткого списка</h1>
  <p class="lede">JobJade находит компании, которые нанимают сотрудников на ваши должности, сравнивает их открытые объявления с вашим резюме и ставит на первое место наиболее подходящих кандидатов.</p>
  <div class="actions">
    <a class="button button-primary" href="/app/">Начать</a>
    <a class="button button-quiet" href="/">English</a>
  </div>
</section>

<section class="section" aria-labelledby="ru-steps-title">
  <h2 id="ru-steps-title">Как это работает</h2>
  <ol class="steps">
    <li><h3>Добавьте свое резюме.</h3><p>JobJade считывает из него вашу сферу деятельности, уровень и роли. Файл остается в этом браузере.</p></li>
    <li><h3>Найдите компании.</h3><p>Он проверяет общедоступные списки компаний и доски вакансий на предмет компаний, которые нанимают на эти должности.</p></li>
    <li><h3>Ищите и оценивайте.</h3><p>Открытые публикации оцениваются по вашему резюме с указанием причины каждой оценки. Вы сами решаете, к чему обращаться.</p></li>
  </ol>
  <p class="fineprint">Ваше резюме, вакансии и решения остаются в этом браузере. Провайдеру, которого вы выберете, отправляются только текст, который читает модель, и ваши поисковые запросы.</p>
</section>

<section class="section" aria-label="Legal">
  <p class="fineprint">This Russian landing page is a draft awaiting native review. <a href="/">English home</a> · <a href="/privacy/">Privacy notice</a> · <a href="/terms/">Terms of use</a></p>
</section>
`;

export const SEO_PAGES: SeoPage[] = [
  {
    id: "home",
    locale: "en",
    path: "/",
    title: "JobJade — AI job search that learns you",
    description:
      "Upload your CV. JobJade plans the search, finds matching companies, scores relevant postings and learns from what you apply to or skip. Free and private.",
    indexable: true,
    reviewed: true,
    heading: "AI job search that learns you",
    body: HOME_BODY,
    jsonLd: HOME_JSONLD,
  },
  {
    id: "how-it-works",
    locale: "en",
    path: "/how-it-works/",
    title: "How JobJade works — from CV to a short list",
    description:
      "The JobJade pipeline: plan from your CV, find companies, prefilter and score postings with reasons, and calibrate scoring from your own decisions.",
    indexable: true,
    reviewed: true,
    heading: "From CV to a scored short list",
    body: HOW_IT_WORKS_BODY,
    jsonLd: HOW_JSONLD,
  },
  {
    id: "about",
    locale: "en",
    path: "/about/",
    title: "About JobJade — built by Michael Avoyan",
    description:
      "Why JobJade exists, who builds it, and how the open-source local-first job search keeps your CV in the browser. Contact and transparency details.",
    indexable: true,
    reviewed: true,
    heading: "About JobJade",
    body: ABOUT_BODY,
    jsonLd: ABOUT_JSONLD,
  },
  {
    id: "guides",
    locale: "en",
    path: "/guides/",
    title: "Job search guides — JobJade",
    description:
      "Practical guides to AI job search, private job search and CV-to-job matching, grounded in how JobJade actually works and what it cannot do.",
    indexable: true,
    reviewed: true,
    heading: "Job search guides",
    body: GUIDES_BODY,
    jsonLd: GUIDES_JSONLD,
  },
  {
    id: "guide-ai-job-search",
    locale: "en",
    path: AI_GUIDE_PAGE.path,
    title: AI_GUIDE_PAGE.title,
    description: AI_GUIDE_PAGE.description,
    indexable: true,
    reviewed: true,
    heading: AI_GUIDE_PAGE.title,
    body: AI_GUIDE_BODY,
    jsonLd: [
      articleLd(AI_GUIDE_PAGE, "AI job search"),
      breadcrumb([
        ["Home", "/"],
        ["Guides", "/guides/"],
        ["AI job search", AI_GUIDE_PAGE.path],
      ]),
    ],
  },
  {
    id: "guide-private-job-search",
    locale: "en",
    path: PRIVATE_GUIDE_PAGE.path,
    title: PRIVATE_GUIDE_PAGE.title,
    description: PRIVATE_GUIDE_PAGE.description,
    indexable: true,
    reviewed: true,
    heading: PRIVATE_GUIDE_PAGE.title,
    body: PRIVATE_GUIDE_BODY,
    jsonLd: [
      articleLd(PRIVATE_GUIDE_PAGE, "Private job search"),
      breadcrumb([
        ["Home", "/"],
        ["Guides", "/guides/"],
        ["Private job search", PRIVATE_GUIDE_PAGE.path],
      ]),
    ],
  },
  {
    id: "guide-cv-job-matching",
    locale: "en",
    path: CV_GUIDE_PAGE.path,
    title: CV_GUIDE_PAGE.title,
    description: CV_GUIDE_PAGE.description,
    indexable: true,
    reviewed: true,
    heading: CV_GUIDE_PAGE.title,
    body: CV_GUIDE_BODY,
    jsonLd: [
      articleLd(CV_GUIDE_PAGE, "CV-to-job matching"),
      breadcrumb([
        ["Home", "/"],
        ["Guides", "/guides/"],
        ["CV-to-job matching", CV_GUIDE_PAGE.path],
      ]),
    ],
  },
  {
    id: "privacy",
    locale: "en",
    path: "/privacy/",
    title: "Privacy notice — JobJade",
    description:
      "JobJade's privacy notice: data stays in your browser, what leaves for model and search providers, how Cloudflare is used and how to clear your data.",
    indexable: true,
    reviewed: true,
    heading: "Privacy notice",
    body: `<section class="page-head"><p class="eyebrow">Legal</p><h1>Privacy notice</h1></section><section class="section">${legalBody(PRIVACY_PARAGRAPHS)}</section>`,
    jsonLd: [
      {
        "@type": "WebPage",
        name: "Privacy notice",
        url: `${CANONICAL_ORIGIN}/privacy/`,
        inLanguage: "en",
      },
      breadcrumb([
        ["Home", "/"],
        ["Privacy", "/privacy/"],
      ]),
    ],
  },
  {
    id: "terms",
    locale: "en",
    path: "/terms/",
    title: "Terms of use — JobJade",
    description:
      "JobJade's terms of use: what the service is, eligibility, acceptable use, your data, third-party postings, licensing, disclaimers and governing law.",
    indexable: true,
    reviewed: true,
    heading: "Terms of use",
    body: `<section class="page-head"><p class="eyebrow">Legal</p><h1>Terms of use</h1></section><section class="section">${legalBody(TERMS_PARAGRAPHS)}</section>`,
    jsonLd: [
      {
        "@type": "WebPage",
        name: "Terms of use",
        url: `${CANONICAL_ORIGIN}/terms/`,
        inLanguage: "en",
      },
      breadcrumb([
        ["Home", "/"],
        ["Terms", "/terms/"],
      ]),
    ],
  },
  {
    id: "home",
    locale: "he",
    path: "/he/",
    title: "JobJade — חיפוש עבודה חכם",
    description: "JobJade קורא את קורות החיים שלך, מוצא חברות מתאימות ומנקד משרות פתוחות — בלי חשבון, עם הנתונים בדפדפן.",
    indexable: false,
    reviewed: false,
    heading: "מקורות חיים ועד רשימה קצרה",
    body: HE_HOME_BODY,
    jsonLd: [],
  },
  {
    id: "home",
    locale: "ru",
    path: "/ru/",
    title: "JobJade — умный поиск работы",
    description: "JobJade читает ваше резюме, находит подходящие компании и оценивает открытые вакансии — без аккаунта, данные остаются в браузере.",
    indexable: false,
    reviewed: false,
    heading: "От резюме до короткого списка",
    body: RU_HOME_BODY,
    jsonLd: [],
  },
];

export { INDEXABLE_PATHS };

interface Chrome {
  lang: string;
  dir: "ltr" | "rtl";
  skip: string;
  home: string;
  howItWorks: string;
  guides: string;
  about: string;
  open: string;
  privacy: string;
  terms: string;
  navLabel: string;
  footerNote: string;
  languagesLabel: string;
  appearance: string;
  themeSystem: string;
  themeLight: string;
  themeDark: string;
}

const CHROME: Record<SeoLocale, Chrome> = {
  en: {
    lang: "en",
    dir: "ltr",
    skip: "Skip to content",
    home: "Home",
    howItWorks: "How it works",
    guides: "Guides",
    about: "About",
    open: "Open JobJade",
    privacy: "Privacy",
    terms: "Terms",
    navLabel: "Primary",
    footerNote: "Local-first AI job search. Your CV and decisions stay in your browser.",
    languagesLabel: "Language",
    appearance: "Appearance",
    themeSystem: "System",
    themeLight: "Light",
    themeDark: "Dark",
  },
  he: {
    lang: "he",
    dir: "rtl",
    skip: "דלג לתוכן",
    home: "JobJade",
    howItWorks: "איך זה עובד",
    guides: "מדריכים",
    about: "אודות",
    open: "התחל",
    privacy: "פרטיות",
    terms: "תנאים",
    navLabel: "ניווט ראשי",
    footerNote: "חיפוש עבודה מקומי. קורות החיים וההחלטות שלך נשארים בדפדפן.",
    languagesLabel: "שפה",
    appearance: "מראה",
    themeSystem: "מערכת",
    themeLight: "אור",
    themeDark: "כהה",
  },
  ru: {
    lang: "ru",
    dir: "ltr",
    skip: "Перейти к содержимому",
    home: "JobJade",
    howItWorks: "Как это работает",
    guides: "Руководства",
    about: "О проекте",
    open: "Начать",
    privacy: "Конфиденциальность",
    terms: "Условия",
    navLabel: "Основная навигация",
    footerNote: "Локальный поиск работы. Ваше резюме и решения остаются в браузере.",
    languagesLabel: "Язык",
    appearance: "Внешний вид",
    themeSystem: "Система",
    themeLight: "Свет",
    themeDark: "Темный",
  },
};

const THEME_OPTIONS = [
  { value: "system", icon: "◐" },
  { value: "light", icon: "☀" },
  { value: "dark", icon: "☾" },
] as const;

/** The same System/Light/Dark picker as the app, driven by /theme.js. */
function themeMenuHtml(chrome: Pick<Chrome, "appearance" | "themeSystem" | "themeLight" | "themeDark">): string {
  const labels = {
    system: chrome.themeSystem,
    light: chrome.themeLight,
    dark: chrome.themeDark,
  };
  return `<details class="theme-menu">
        <summary class="theme-button" aria-label="${escapeHtml(chrome.appearance)}: ${escapeHtml(chrome.themeSystem)}" data-label-prefix="${escapeHtml(chrome.appearance)}">
          <span class="theme-icon" aria-hidden="true">◐</span>
          <span class="theme-label" aria-hidden="true">${escapeHtml(chrome.themeSystem)}</span>
          <span class="lang-caret" aria-hidden="true">▾</span>
        </summary>
        <div class="theme-list" role="group" aria-label="${escapeHtml(chrome.appearance)}">
          ${THEME_OPTIONS.map(
            (option) =>
              `<button type="button" class="theme-option${option.value === "system" ? " active" : ""}" data-theme-choice="${option.value}" aria-pressed="${option.value === "system" ? "true" : "false"}"><span class="theme-icon" aria-hidden="true">${option.icon}</span><span class="theme-option-label">${escapeHtml(labels[option.value])}</span></button>`,
          ).join("\n          ")}
        </div>
      </details>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function absolute(path: string): string {
  return `${CANONICAL_ORIGIN}${path}`;
}

/** Reciprocal hreflang links among reviewed translations of the same page. */
function alternatesFor(page: SeoPage): SeoPage[] {
  if (!page.indexable) return [];
  return SEO_PAGES.filter(
    (candidate) => candidate.id === page.id && candidate.indexable && candidate.reviewed,
  );
}

/** Injects the optional owner-mode legal paragraph into the privacy page. */
export function seoPages(options: SeoOptions = {}): SeoPage[] {
  if (!options.ownerMode) return SEO_PAGES;
  const privacy = SEO_PAGES.find((page) => page.path === "/privacy/");
  if (!privacy) return SEO_PAGES;
  const paragraphs = [...PRIVACY_PARAGRAPHS];
  paragraphs.splice(PRIVACY_OWNER_INDEX, 0, PRIVACY_OWNER_PARAGRAPH);
  return SEO_PAGES.map((page) =>
    page.path === "/privacy/"
      ? {
          ...page,
          body: `<section class="page-head"><p class="eyebrow">Legal</p><h1>Privacy notice</h1></section><section class="section">${legalBody(paragraphs)}</section>`,
        }
      : page,
  );
}

export function renderSeoPage(page: SeoPage, assets: SeoAssets = DEFAULT_ASSETS): string {
  const chrome = CHROME[page.locale];
  const canonical = absolute(page.path);
  const alternates = alternatesFor(page);
  const indexable = page.indexable && page.reviewed;
  const robots = indexable ? "index,follow,max-image-preview:large" : "noindex,nofollow";
  const alternateLinks = indexable
    ? [
        ...alternates.map(
          (alt) =>
            `<link rel="alternate" hreflang="${alt.locale}" href="${escapeHtml(absolute(alt.path))}">`,
        ),
        alternates.length > 0
          ? `<link rel="alternate" hreflang="x-default" href="${escapeHtml(
              absolute(alternates.find((alt) => alt.locale === "en")?.path ?? page.path),
            )}">`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const jsonLd =
    page.jsonLd.length > 0
      ? `<script type="application/ld+json">${JSON.stringify(
          page.jsonLd.length === 1
            ? { "@context": "https://schema.org", ...page.jsonLd[0] }
            : { "@context": "https://schema.org", "@graph": page.jsonLd },
        ).replaceAll("</", "<\\/")}</script>`
      : "";
  const langLinks = [
    { code: "en", label: "English", short: "EN", flag: "🇺🇸", path: "/" },
    { code: "he", label: "עברית", short: "HE", flag: "🇮🇱", path: "/he/" },
    { code: "ru", label: "Русский", short: "RU", flag: "🇷🇺", path: "/ru/" },
  ];
  const currentLang = langLinks.find((link) => link.code === page.locale) ?? langLinks[0];
  const brandHref = page.locale === "en" ? "/" : `/${page.locale}/`;

  return `<!doctype html>
<html lang="${chrome.lang}" dir="${chrome.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<meta name="description" content="${escapeHtml(page.description)}">
<meta name="robots" content="${robots}">
<link rel="canonical" href="${canonical}">
${alternateLinks}
<meta name="theme-color" content="#0b0d0e">
<script src="${escapeHtml(assets.theme)}"></script>
<link rel="icon" href="/favicon-mirror.svg" type="image/svg+xml">
<link rel="icon" href="/icons/icon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="${escapeHtml(assets.css)}">
<meta property="og:type" content="${page.id.startsWith("guide-") ? "article" : "website"}">
<meta property="og:site_name" content="JobJade">
<meta property="og:title" content="${escapeHtml(page.title)}">
<meta property="og:description" content="${escapeHtml(page.description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${escapeHtml(absolute(OG_IMAGE))}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="JobJade — AI job search that learns you">
<meta property="og:locale" content="${{ en: "en_US", he: "he_IL", ru: "ru_RU" }[page.locale]}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(page.title)}">
<meta name="twitter:description" content="${escapeHtml(page.description)}">
<meta name="twitter:image" content="${escapeHtml(absolute(OG_IMAGE))}">
${jsonLd}
</head>
<body>
<a class="skip-link" href="#main">${escapeHtml(chrome.skip)}</a>
<header class="site-head">
  <div class="wrap head-row">
    <a class="brand" href="${brandHref}" aria-label="JobJade home">
      <img src="/favicon-mirror.svg" width="36" height="36" alt="" />
      <span>JobJade</span>
    </a>
    <nav class="site-nav" aria-label="${escapeHtml(chrome.navLabel)}">
      <a href="/how-it-works/">${escapeHtml(chrome.howItWorks)}</a>
      <a href="/guides/">${escapeHtml(chrome.guides)}</a>
      <a href="/about/">${escapeHtml(chrome.about)}</a>
      <details class="lang-menu">
        <summary class="lang-button" aria-label="${escapeHtml(chrome.languagesLabel)}: ${escapeHtml(currentLang.label)}">
          <span class="lang-flag" aria-hidden="true">${currentLang.flag}</span>
          <span class="lang-code" aria-hidden="true">${currentLang.short}</span>
          <span class="lang-caret" aria-hidden="true">▾</span>
        </summary>
        <ul class="lang-list">
          ${langLinks
            .map(
              (link) =>
                `<li><a class="lang-option${link.code === page.locale ? " active" : ""}" href="${link.path}" hreflang="${link.code}" lang="${link.code}"${link.code === page.locale ? ' aria-current="page"' : ""}><span class="lang-flag" aria-hidden="true">${link.flag}</span><span>${escapeHtml(link.label)}</span></a></li>`,
            )
            .join("\n          ")}
        </ul>
      </details>
      ${themeMenuHtml(chrome)}
      <a class="button button-primary button-small" href="/app/">${escapeHtml(chrome.open)}</a>
    </nav>
  </div>
</header>
<main id="main" class="wrap">
${page.body}
</main>
<footer class="site-foot">
  <div class="wrap foot-row">
    <p>${escapeHtml(chrome.footerNote)}</p>
    <nav aria-label="Footer">
      <a href="/how-it-works/">${escapeHtml(chrome.howItWorks)}</a>
      <a href="/guides/">${escapeHtml(chrome.guides)}</a>
      <a href="/about/">${escapeHtml(chrome.about)}</a>
      <a href="/privacy/">${escapeHtml(chrome.privacy)}</a>
      <a href="/terms/">${escapeHtml(chrome.terms)}</a>
      <a href="${REPO}">GitHub</a>
    </nav>
  </div>
</footer>
</body>
</html>
`;
}

export function renderNotFoundPage(assets: SeoAssets = DEFAULT_ASSETS): string {
  return `<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found — JobJade</title>
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0b0d0e">
<script src="${escapeHtml(assets.theme)}"></script>
<link rel="icon" href="/favicon-mirror.svg" type="image/svg+xml">
<link rel="stylesheet" href="${escapeHtml(assets.css)}">
</head>
<body>
<header class="site-head">
  <div class="wrap head-row">
    <a class="brand" href="/"><img src="/favicon-mirror.svg" width="36" height="36" alt="" /><span>JobJade</span></a>
    <div class="head-actions">
      ${themeMenuHtml(CHROME.en)}
      <a class="button button-primary button-small" href="/app/">Open JobJade</a>
    </div>
  </div>
</header>
<main id="main" class="wrap">
  <section class="page-head">
    <p class="eyebrow">404</p>
    <h1>That page is not here</h1>
    <p class="lede">The address may have changed, or the page never existed. Start from the home page or open the app.</p>
    <div class="actions">
      <a class="button button-primary" href="/">Go to the home page</a>
      <a class="button button-quiet" href="/app/">Open JobJade</a>
    </div>
  </section>
</main>
</body>
</html>
`;
}

export function renderSitemap(pages: SeoPage[] = SEO_PAGES, lastModified = UPDATED): string {
  const urls = pages
    .filter((page) => page.indexable && page.reviewed)
    .map(
      (page) =>
        `  <url>\n    <loc>${escapeXml(absolute(page.path))}</loc>\n    <lastmod>${lastModified}</lastmod>\n  </url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** Output file paths relative to dist/web for the build script and tests. */
export function outputPathForPage(path: string): string {
  if (path === "/") return "index.html";
  return `${path.replace(/^\//, "")}index.html`;
}
