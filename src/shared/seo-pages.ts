/**
 * Static SEO pages for https://jobjade.com. Content is plain data plus small
 * hand-written HTML fragments; `renderSeoPage` wraps it in one consistent
 * document with canonical, Open Graph, hreflang and JSON-LD.
 *
 * Keep every claim here backed by the product or the docs. No invented review
 * counts, job counts, employers or salary figures.
 */
import { CANONICAL_ORIGIN, INDEXABLE_PATHS } from "./seo-routes.ts";

export type SeoLocale = "en" | "he" | "ru" | "ka";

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

/** Versioned public asset URLs; build-seo passes content hashes. */
export interface SeoAssets {
  css: string;
  theme: string;
  /** Optional public Cloudflare Web Analytics token for static pages. */
  analytics?: string;
}

const DEFAULT_ASSETS: SeoAssets = { css: "/site.css", theme: "/theme.js" };

const PUBLISHED = "2026-12-17";
const UPDATED = "2027-01-01";
const REPO = "https://github.com/michaelavoyan/JobJade";
const GITHUB = "https://github.com/michaelavoyan";
const OG_IMAGE = "/og/jobjade-1200x630.png";
const ICON_512 = "/icons/icon-512.png";

const AUTHOR = {
  "@type": "Person",
  name: "Michael Avoyan",
  url: GITHUB,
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

function organizationLd(): Record<string, unknown> {
  return {
    "@type": "Organization",
    "@id": `${CANONICAL_ORIGIN}/#organization`,
    name: "JobJade",
    url: `${CANONICAL_ORIGIN}/`,
    logo: {
      "@type": "ImageObject",
      url: `${CANONICAL_ORIGIN}${ICON_512}`,
      width: 512,
      height: 512,
    },
    sameAs: [GITHUB],
  };
}

function landingLd(
  path: string,
  description: string,
  locale: SeoLocale,
): Record<string, unknown>[] {
  return [
    {
      "@type": "WebApplication",
      name: "JobJade",
      url: `${CANONICAL_ORIGIN}${path}`,
      description,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Any modern browser",
      browserRequirements: "Requires JavaScript, WebAssembly and browser storage",
      inLanguage: locale,
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      publisher: { "@id": `${CANONICAL_ORIGIN}/#organization` },
    },
    organizationLd(),
  ];
}

function articleLd(
  page: Pick<SeoPage, "title" | "description" | "path">,
  section: string,
): Record<string, unknown> {
  return {
    "@type": "Article",
    headline: page.title,
    description: page.description,
    datePublished: PUBLISHED,
    dateModified: UPDATED,
    inLanguage: "en",
    articleSection: section,
    author: AUTHOR,
    publisher: organizationLd(),
    mainEntityOfPage: { "@type": "WebPage", "@id": `${CANONICAL_ORIGIN}${page.path}` },
  };
}

const CTA = `
<section class="cta-band" aria-labelledby="cta-title">
  <div>
    <h2 id="cta-title">Put your next search to work</h2>
    <p>Open JobJade, drop in your CV and let it find the companies worth reading first. No account, local-first, free to use.</p>
  </div>
  <a class="button button-primary" href="/">Open JobJade</a>
</section>`;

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
      <p class="eyebrow">${escapeHtml(guide.kicker)}</p>
      <h3><a href="${escapeHtml(guide.path)}">${escapeHtml(guide.title)}</a></h3>
      <p>${escapeHtml(guide.summary)}</p>
      <p class="section-link"><a href="${escapeHtml(guide.path)}" aria-label="Read ${escapeHtml(guide.title)}">Read the guide →</a></p>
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
    ["Home", "/en/"],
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
    <li><h3>Ask what leaves your browser</h3><p>A local-first tool should state which requests go to the model provider, what is stored locally, and how to export or delete it. Look for a privacy notice, not a vague “we value privacy” line.</p></li>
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
  <a href="/guides/">Job search guides</a>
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
  <p>“Local-first” does not mean nothing leaves. A model cannot score a posting without reading text. In JobJade there are two kinds of feature request, and only when a feature needs them:</p>
  <ul class="ticks">
    <li><strong>Model provider.</strong> When you add a CV or score postings, the CV text, your profile and posting text go to the provider configured in Settings (or supplied by the deployment in owner mode).</li>
    <li><strong>Public job sources.</strong> Searching for jobs or refreshing companies requests public job boards and company directories. Those sites receive the request and your IP address, but not your CV or keys. Boards that block browser requests go through a Cloudflare relay with an allowlist.</li>
  </ul>
  <p>The page also asks Cloudflare for request metadata and may set a security cookie during a bot challenge. There are no advertising cookies and no sale of personal data. When enabled by the site operator, Cloudflare Web Analytics and a first-party endpoint count page views and anonymous aggregate events, and sanitized error reports are sent to Sentry. Local storage keeps the theme, language choice and support-prompt timestamps in your browser; session storage keeps the scroll position. Theme, support-prompt timestamps and scroll position are never sent to us; when analytics is enabled, the language code is included in anonymous aggregate events.</p>

  <h2 id="check-title">A checklist for any job-search tool</h2>
  <ol class="steps">
    <li><h3>Find the data statement</h3><p>Read what is stored, where it is stored, and how to delete it. “We respect your privacy” is not an answer about data location.</p></li>
    <li><h3>List the third parties</h3><p>A provider list should name model, hosting and job sources, and say what each receives.</p></li>
    <li><h3>Check for analytics and ad pixels</h3><p>Job-search pages that track you across sites are the opposite of private. Inspect the page source or your browser network panel.</p></li>
    <li><h3>Ensure deletion and export are real</h3><p>You should be able to export a backup and clear all local data without emailing support.</p></li>
    <li><h3>Mind the limits</h3><p>A browser can evict storage, and any script on the page can read local keys. Export before clearing site data, and understand that privacy claims are about the operator's data flow, not a guarantee against every risk.</p></li>
  </ol>

  <h2 id="jobjade-privacy-title">How JobJade fits</h2>
  <p>JobJade is free, has no account and no tracking cookies, and clears its database, config and cached settings from Settings → Clear data after a confirmation dialog. Export produces a zip backup that deliberately excludes API keys. The full wording is in the Privacy notice dialog in the app.</p>
  <p>Next: <a href="/guides/ai-job-search/">using AI without losing judgement</a> or <a href="/guides/cv-job-matching/">how CV-to-job matching works</a>.</p>
</section>

<section class="related" aria-label="Related pages">
  <a href="/guides/">Job search guides</a>
  <a href="/guides/ai-job-search/">AI job search guide</a>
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
  <p>Before any model call, a small set of rules drops postings that are clearly not for this search: wrong country, title excluded by the plan, duplicate postings, clearance or citizenship requirements, and below-floor pay where a floor exists. Each dropped posting is recorded with its reason so the funnel is visible in diagnostics. The prefilter is deliberately narrow; it does not decide whether a plausible posting is a good fit.</p>

  <h2 id="score-title">Model scoring, 0–100</h2>
  <p>Every posting that survives the prefilter goes through scoring with your profile and the active tracks. The model returns a 0–100 fit score per track with reasons in plain words. Scores below 20 are stored but never shown. A failed score is never turned into a zero because that would look like a confident verdict. Postings at 20% or above are listed best first, with cards flowing into columns on desktop.</p>
  <p>A repeat run with the same profile, tracks, prompt and model reuses stored scores and sends only new or changed postings to the model; changing any of those inputs clears and recomputes scores. Scores from different learning rules are not averaged as if they measured the same thing.</p>

  <h2 id="learn-title">How your decisions teach it</h2>
  <p>Marking a job <strong>Applied</strong> or <strong>Skip</strong> records a decision; Undo restores it without erasing the log that the choice was made. Once there are at least 5 applied and 10 skipped decisions, later scoring includes those examples with their scores so the model calibrates to where your bar actually sits. This is calibration in the prompt, not training or fine-tuning the model.</p>
  <p>When you write a note while skipping — “too far”, “no more adtech” — JobJade can propose a lexical rule. The proposal dies with the decision and nothing changes until you confirm the rule. Rejected decisions stay in the history for evaluation, including old scores that are counted as stale rather than averaged.</p>

  <h2 id="limits-match-title">What the score cannot tell you</h2>
  <p>A score is a suggestion from one model reading limited posting text. It can be wrong, incomplete or biased, and a posting filtered before scoring is not judged at all. Verify the company, location, requirements and pay on the original posting; JobJade never applies on your behalf and promises no interview or offer.</p>
</section>

<section class="related" aria-label="Related pages">
  <a href="/guides/">Job search guides</a>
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

const EN_HOME_PAGE = {
  title: "JobJade — local-first AI job search with clear reasons",
  description:
    "JobJade reads your CV, finds matching companies and scores open roles with plain reasons — local-first, private, no account.",
  path: "/en/",
};

const EN_HOME_BODY = `
<section class="page-head">
  <p class="eyebrow">JobJade · Local-first AI job search</p>
  <h1>Find the roles worth reading — with your CV in your browser</h1>
  <p class="lede">JobJade reads your CV, finds companies hiring for your kind of role, and scores their open postings with plain-language reasons. It learns from what you apply to or skip. No account, no server-side CV, and no advertising cookies.</p>
  <div class="actions">
    <a class="button button-primary" href="/">Open JobJade</a>
    <a class="button button-quiet" href="/guides/">Read the guides</a>
  </div>
</section>

<section class="section" aria-labelledby="features-title">
  <h2 id="features-title">What JobJade does</h2>
  <div class="grid three">
    <article class="card">
      <h3>Reads your CV into a search plan</h3>
      <p>A model extracts your field, level and role tracks from your CV. The plan drives which title words, companies and tracks matter for this search — there is no fixed keyword catalog to maintain.</p>
    </article>
    <article class="card">
      <h3>Finds companies and scores postings</h3>
      <p>JobJade checks public company directories and job boards, filters to your selected market country, then scores surviving postings 0–100 against your profile with reasons in plain words. Scores below 20 stay hidden.</p>
    </article>
    <article class="card">
      <h3>Learns from your decisions</h3>
      <p>Applied and Skip decisions anchor later scoring to your own bar. When a note suggests a rule, nothing changes until you confirm it.</p>
    </article>
  </div>
</section>

<section class="section" aria-labelledby="privacy-title">
  <h2 id="privacy-title">Local-first by design</h2>
  <div class="split">
    <div>
      <p class="section-lede">Your CV file, parsed profile, job history, scores and decisions live in your browser using SQLite in OPFS and browser storage. There is no JobJade account and no server-side database of CVs or results.</p>
      <p>Model calls send only the text a model needs to read, to the provider you configure (or the deployment's proxy). Public job boards receive requests but never your CV or keys. You can export a backup and clear everything from Settings.</p>
    </div>
    <ul class="ticks">
      <li><strong>No account.</strong> Open the app and drop in your CV.</li>
      <li><strong>No advertising cookies.</strong> Only optional cookieless aggregate analytics when enabled.</li>
      <li><strong>You stay in control.</strong> Verify every posting at its source; JobJade never applies for you.</li>
    </ul>
  </div>
</section>

<section class="section" aria-labelledby="steps-title">
  <h2 id="steps-title">How JobJade works</h2>
  <ol class="steps">
    <li><h3>Add your CV.</h3><p>JobJade extracts a profile and plans your search. The file stays in this browser.</p></li>
    <li><h3>Choose your market.</h3><p>Set the country and optional areas. Only roles with positive evidence of that country pass; Remote and Hybrid are separate work-mode filters.</p></li>
    <li><h3>Search and score.</h3><p>Open postings are scored against your CV with reasons. Anything below 20% is stored for diagnostics but never shown.</p></li>
    <li><h3>Decide and improve.</h3><p>Mark Applied or Skip, undo mistakes, and let later scoring calibrate to your choices.</p></li>
  </ol>
</section>

<section class="section" aria-labelledby="guides-title">
  <h2 id="guides-title">Go deeper</h2>
  <div class="grid three">
    <article class="card">
      <p class="eyebrow">Guide</p>
      <h3><a href="/guides/ai-job-search/">AI job search without losing judgement</a></h3>
      <p>Where AI helps, where it can mislead you, and how to evaluate an AI job-search tool.</p>
    </article>
    <article class="card">
      <p class="eyebrow">Guide</p>
      <h3><a href="/guides/private-job-search/">Private job search</a></h3>
      <p>What leaves your browser in a local-first tool and how to verify privacy claims.</p>
    </article>
    <article class="card">
      <p class="eyebrow">Guide</p>
      <h3><a href="/guides/cv-job-matching/">CV-to-job matching</a></h3>
      <p>How a CV becomes a search plan, how filtering differs from scoring, and how decisions calibrate later runs.</p>
    </article>
  </div>
</section>

${CTA}
`;

const HE_HOME_PAGE = {
  title: "JobJade — חיפוש עבודה חכם",
  description: "JobJade קורא את קורות החיים שלך, מוצא חברות מתאימות ומנקד משרות פתוחות — בלי חשבון, עם הנתונים בדפדפן.",
  path: "/he/",
};

const RU_HOME_PAGE = {
  title: "JobJade — умный поиск работы",
  description: "JobJade читает ваше резюме, находит подходящие компании и оценивает открытые вакансии — без аккаунта, данные остаются в браузере.",
  path: "/ru/",
};

const KA_HOME_PAGE = {
  title: "JobJade — ჭკვიანი ვაკანსიების ძიება",
  description: "JobJade კითხულობს თქვენს რეზიუმეს, პოულობს შესაბამის კომპანიებს და აფასებს ღია ვაკანსიებს — ანგარიშის გარეშე, მონაცემები ბრაუზერში რჩება.",
  path: "/ka/",
};

const HE_HOME_BODY = `
<section class="page-head">
  <p class="eyebrow">JobJade</p>
  <h1>מקורות חיים ועד רשימה קצרה</h1>
  <p class="lede">JobJade מוצאת חברות שמגייסות לתפקידים דומים, מנקדת את המשרות הפתוחות שלהן מול קורות החיים שלך ומציגה קודם את המתאימות ביותר.</p>
  <div class="actions">
    <a class="button button-primary" href="/">התחל</a>
    <a class="button button-quiet" href="/en/">English</a>
  </div>
</section>

<section class="section" aria-labelledby="he-steps-title">
  <h2 id="he-steps-title">איך זה עובד</h2>
  <ol class="steps">
    <li><h3>הוסף את קורות החיים שלך.</h3><p>JobJade קורא מהם את התחום, הרמה והתפקידים שלך. הקובץ נשאר בדפדפן הזה.</p></li>
    <li><h3>מצא חברות.</h3><p>הוא בודק ספריות חברות ציבוריות ולוחות משרות אחרי חברות שמגייסות לתפקידים האלה.</p></li>
    <li><h3>חפש ונקד.</h3><p>משרות פתוחות מקבלות ניקוד מול קורות החיים שלך, עם הסבר לכל ניקוד. אתה מחליט על מה להגיש בקשה.</p></li>
  </ol>
  <p class="fineprint">קורות החיים, המשרות וההחלטות שלך נשארים בדפדפן הזה. רק הטקסט שהמודל קורא והשאילתות שלך נשלחים לספק שתבחר.</p>
</section>

`;

const RU_HOME_BODY = `
<section class="page-head">
  <p class="eyebrow">JobJade</p>
  <h1>От резюме до короткого списка</h1>
  <p class="lede">JobJade находит компании, которые нанимают на похожие роли, оценивает их открытые вакансии по вашему резюме и сначала показывает самые подходящие.</p>
  <div class="actions">
    <a class="button button-primary" href="/">Начать</a>
    <a class="button button-quiet" href="/en/">English</a>
  </div>
</section>

<section class="section" aria-labelledby="ru-steps-title">
  <h2 id="ru-steps-title">Как это работает</h2>
  <ol class="steps">
    <li><h3>Добавьте резюме.</h3><p>JobJade считывает из него вашу сферу, уровень и роли. Файл остаётся в этом браузере.</p></li>
    <li><h3>Найдите компании.</h3><p>Он проверяет публичные каталоги компаний и доски вакансий в поисках компаний, которые нанимают на такие роли.</p></li>
    <li><h3>Ищите и оценивайте.</h3><p>Открытые вакансии оцениваются по вашему резюме с объяснением каждой оценки. Вы сами решаете, на какие вакансии откликаться.</p></li>
  </ol>
  <p class="fineprint">Ваше резюме, вакансии и решения остаются в этом браузере. Провайдеру, которого вы выберете, отправляются только текст, который читает модель, и ваши поисковые запросы.</p>
</section>

`;

const KA_HOME_BODY = `
<section class="page-head">
  <p class="eyebrow">JobJade</p>
  <h1>რეზიუმედან მოკლე სიამდე</h1>
  <p class="lede">JobJade პოულობს კომპანიებს, რომლებიც მსგავს როლებზე ასაქმებენ, აფასებს მათ ღია ვაკანსიებს თქვენი რეზიუმეს მიხედვით და ჯერ ყველაზე შესაბამისებს აჩვენებს.</p>
  <div class="actions">
    <a class="button button-primary" href="/">დაწყება</a>
    <a class="button button-quiet" href="/en/">English</a>
  </div>
</section>

<section class="section" aria-labelledby="ka-steps-title">
  <h2 id="ka-steps-title">როგორ მუშაობს</h2>
  <ol class="steps">
    <li><h3>დაამატეთ რეზიუმე.</h3><p>JobJade მისგან კითხულობს თქვენს სფეროს, დონესა და როლებს. ფაილი ამ ბრაუზერში რჩება.</p></li>
    <li><h3>იპოვეთ კომპანიები.</h3><p>ის ამოწმებს საჯარო კომპანიების სიებსა და ვაკანსიების დაფებს კომპანიებისთვის, რომლებიც ამ როლებზე ასაქმებენ.</p></li>
    <li><h3>მოძებნეთ და შეაფასეთ.</h3><p>ღია ვაკანსიები იღებენ შესაბამისობის ქულას თქვენი რეზიუმეს მიხედვით, თითოეული ქულის მიზეზით. თქვენ წყვეტთ, სად მიმართოთ.</p></li>
  </ol>
  <p class="fineprint">თქვენი რეზიუმე, ვაკანსიები და გადაწყვეტილებები ამ ბრაუზერში რჩება. მხოლოდ ტექსტი, რომელსაც მოდელი კითხულობს, და თქვენი საძიებო მოთხოვნები მიდის თქვენ მიერ არჩეულ პროვაიდერთან.</p>
</section>

`;

export const SEO_PAGES: SeoPage[] = [
  {
    id: "home",
    locale: "en",
    path: EN_HOME_PAGE.path,
    title: EN_HOME_PAGE.title,
    description: EN_HOME_PAGE.description,
    indexable: true,
    reviewed: true,
    heading: "Find the roles worth reading — with your CV in your browser",
    body: EN_HOME_BODY,
    jsonLd: landingLd(EN_HOME_PAGE.path, EN_HOME_PAGE.description, "en"),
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
        ["Home", "/en/"],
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
        ["Home", "/en/"],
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
        ["Home", "/en/"],
        ["Guides", "/guides/"],
        ["CV-to-job matching", CV_GUIDE_PAGE.path],
      ]),
    ],
  },
  {
    id: "home",
    locale: "he",
    path: HE_HOME_PAGE.path,
    title: HE_HOME_PAGE.title,
    description: HE_HOME_PAGE.description,
    indexable: true,
    reviewed: true,
    heading: "מקורות חיים ועד רשימה קצרה",
    body: HE_HOME_BODY,
    jsonLd: landingLd(HE_HOME_PAGE.path, HE_HOME_PAGE.description, "he"),
  },
  {
    id: "home",
    locale: "ru",
    path: RU_HOME_PAGE.path,
    title: RU_HOME_PAGE.title,
    description: RU_HOME_PAGE.description,
    indexable: true,
    reviewed: true,
    heading: "От резюме до короткого списка",
    body: RU_HOME_BODY,
    jsonLd: landingLd(RU_HOME_PAGE.path, RU_HOME_PAGE.description, "ru"),
  },
  {
    id: "home",
    locale: "ka",
    path: KA_HOME_PAGE.path,
    title: KA_HOME_PAGE.title,
    description: KA_HOME_PAGE.description,
    indexable: true,
    reviewed: true,
    heading: "რეზიუმედან მოკლე სიამდე",
    body: KA_HOME_BODY,
    jsonLd: landingLd(KA_HOME_PAGE.path, KA_HOME_PAGE.description, "ka"),
  },
];

export { INDEXABLE_PATHS };

interface Chrome {
  lang: string;
  dir: "ltr" | "rtl";
  skip: string;
  home: string;
  guides: string;
  open: string;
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
    guides: "Guides",
    open: "Open JobJade",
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
    guides: "מדריכים",
    open: "התחל",
    navLabel: "ניווט ראשי",
    footerNote: "חיפוש עבודה מקומי. קורות החיים וההחלטות שלך נשארים בדפדפן.",
    languagesLabel: "שפה",
    appearance: "מראה",
    themeSystem: "מערכת",
    themeLight: "בהיר",
    themeDark: "כהה",
  },
  ru: {
    lang: "ru",
    dir: "ltr",
    skip: "Перейти к содержимому",
    home: "JobJade",
    guides: "Руководства",
    open: "Начать",
    navLabel: "Основная навигация",
    footerNote: "Локальный поиск работы. Ваше резюме и решения остаются в браузере.",
    languagesLabel: "Язык",
    appearance: "Внешний вид",
    themeSystem: "Система",
    themeLight: "Светлая",
    themeDark: "Тёмная",
  },
  ka: {
    lang: "ka",
    dir: "ltr",
    skip: "გადასვლა შიგთავსზე",
    home: "JobJade",
    guides: "გზამკვლევები",
    open: "დაწყება",
    navLabel: "მთავარი ნავიგაცია",
    footerNote: "ლოკალური AI ვაკანსიების ძიება. თქვენი რეზიუმე და გადაწყვეტილებები ბრაუზერში რჩება.",
    languagesLabel: "ენა",
    appearance: "გარეგნობა",
    themeSystem: "სისტემა",
    themeLight: "ღია",
    themeDark: "მუქი",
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

const OG_LOCALES: Record<SeoLocale, string> = {
  en: "en_US",
  he: "he_IL",
  ru: "ru_RU",
  ka: "ka_GE",
};

/** Reciprocal hreflang links among reviewed translations of the same page. */
function alternatesFor(page: SeoPage, pages: SeoPage[] = SEO_PAGES): SeoPage[] {
  if (!page.indexable) return [];
  return pages.filter(
    (candidate) => candidate.id === page.id && candidate.indexable && candidate.reviewed,
  );
}

function xDefaultPath(alternates: SeoPage[]): string {
  const preferred = alternates.find((alt) => alt.locale === "en") ?? alternates[0];
  if (!preferred) throw new Error("x-default requires an indexable alternate");
  return preferred.path;
}

function analyticsMeta(assets: SeoAssets): string {
  return assets.analytics
    ? `\n<meta name="jobjade-analytics-token" content="${escapeHtml(assets.analytics)}">`
    : "";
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
              absolute(xDefaultPath(alternates)),
            )}">`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const alternateLocaleMeta = indexable
    ? alternates
        .filter((alt) => alt.locale !== page.locale)
        .map(
          (alt) => `<meta property="og:locale:alternate" content="${OG_LOCALES[alt.locale]}">`,
        )
        .join("\n")
    : "";
  const isArticle = page.id.startsWith("guide-");
  const articleMeta = isArticle
    ? [
        `<meta property="article:published_time" content="${PUBLISHED}T00:00:00Z">`,
        `<meta property="article:modified_time" content="${UPDATED}T00:00:00Z">`,
        `<meta name="author" content="Michael Avoyan">`,
      ].join("\n")
    : "";
  const jsonLd =
    page.jsonLd.length > 0
      ? `<script type="application/ld+json">${JSON.stringify(
          page.jsonLd.length === 1
            ? { "@context": "https://schema.org", ...page.jsonLd[0] }
            : { "@context": "https://schema.org", "@graph": page.jsonLd },
        ).replaceAll("</", "<\\/")}</script>`
      : "";
  const homePath = (locale: SeoLocale) =>
    SEO_PAGES.find((entry) => entry.id === "home" && entry.locale === locale)?.path ??
    `/${locale}/`;
  const langLinks = [
    { code: "en", label: "English", short: "EN", flag: "🇺🇸", path: homePath("en") },
    { code: "he", label: "עברית", short: "HE", flag: "🇮🇱", path: homePath("he") },
    { code: "ru", label: "Русский", short: "RU", flag: "🇷🇺", path: homePath("ru") },
    { code: "ka", label: "ქართული", short: "KA", flag: "🇬🇪", path: homePath("ka") },
  ];
  const currentLang = langLinks.find((link) => link.code === page.locale) ?? langLinks[0];
  const brandHref = homePath(page.locale);

  return `<!doctype html>
<html lang="${chrome.lang}" dir="${chrome.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<meta name="description" content="${escapeHtml(page.description)}">
<meta name="robots" content="${robots}">
<link rel="canonical" href="${escapeHtml(canonical)}">
${alternateLinks}
<meta name="theme-color" content="#0b0d0e">
<script src="${escapeHtml(assets.theme)}"></script>${analyticsMeta(assets)}
<link rel="icon" href="/favicon-mirror.svg" type="image/svg+xml">
<link rel="icon" href="/icons/icon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="${escapeHtml(assets.css)}">
<meta property="og:type" content="${isArticle ? "article" : "website"}">
<meta property="og:site_name" content="JobJade">
<meta property="og:title" content="${escapeHtml(page.title)}">
<meta property="og:description" content="${escapeHtml(page.description)}">
<meta property="og:url" content="${escapeHtml(canonical)}">
<meta property="og:image" content="${escapeHtml(absolute(OG_IMAGE))}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="JobJade — AI job search that learns you">
<meta property="og:locale" content="${OG_LOCALES[page.locale]}">
${alternateLocaleMeta ? `${alternateLocaleMeta}\n` : ""}${articleMeta ? `${articleMeta}\n` : ""}<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(page.title)}">
<meta name="twitter:description" content="${escapeHtml(page.description)}">
<meta name="twitter:image" content="${escapeHtml(absolute(OG_IMAGE))}">
<meta name="twitter:image:alt" content="JobJade — AI job search that learns you">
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
      <a href="/guides/">${escapeHtml(chrome.guides)}</a>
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
                `<li><a class="lang-option${link.code === page.locale ? " active" : ""}" href="${link.path}" hreflang="${link.code}" lang="${link.code}"${link.path === page.path ? ' aria-current="page"' : link.code === page.locale ? ' aria-current="true"' : ""}><span class="lang-flag" aria-hidden="true">${link.flag}</span><span>${escapeHtml(link.label)}</span></a></li>`,
            )
            .join("\n          ")}
        </ul>
      </details>
      ${themeMenuHtml(chrome)}
      <a class="button button-primary button-small" href="/">${escapeHtml(chrome.open)}</a>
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
      <a href="/guides/">${escapeHtml(chrome.guides)}</a>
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
<script src="${escapeHtml(assets.theme)}"></script>${analyticsMeta(assets)}
<link rel="icon" href="/favicon-mirror.svg" type="image/svg+xml">
<link rel="stylesheet" href="${escapeHtml(assets.css)}">
</head>
<body>
<header class="site-head">
  <div class="wrap head-row">
    <a class="brand" href="/"><img src="/favicon-mirror.svg" width="36" height="36" alt="" /><span>JobJade</span></a>
    <div class="head-actions">
      ${themeMenuHtml(CHROME.en)}
      <a class="button button-primary button-small" href="/">Open JobJade</a>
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
      <a class="button button-quiet" href="/">Open JobJade</a>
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
    .map((page) => {
      const alternates = alternatesFor(page, pages);
      const links =
        alternates.length > 1
          ? [
              ...alternates.map(
                (alt) =>
                  `    <xhtml:link rel="alternate" hreflang="${alt.locale}" href="${escapeXml(absolute(alt.path))}"/>`,
              ),
              `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(
                absolute(xDefaultPath(alternates)),
              )}"/>`,
            ].join("\n")
          : "";
      return `  <url>\n    <loc>${escapeXml(absolute(page.path))}</loc>\n    <lastmod>${escapeXml(lastModified)}</lastmod>${links ? `\n${links}` : ""}\n  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
}

/** Output file paths relative to dist/web for the build script and tests. */
export function outputPathForPage(path: string): string {
  if (path === "/") return "index.html";
  return `${path.replace(/^\//, "")}index.html`;
}
