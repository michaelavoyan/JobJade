import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  SEO_PAGES,
  escapeHtml,
  outputPathForPage,
  renderNotFoundPage,
  renderSeoPage,
  renderSitemap,
} from "../src/shared/seo-pages.ts";
import {
  DRAFT_PATHS,
  INDEXABLE_PATHS,
  staticPathRedirect,
} from "../src/shared/seo-routes.ts";
const ROOT = resolve(import.meta.dirname, "..");
const PUBLIC = join(ROOT, "src", "web", "public");

test("every declared static route has a rendered page", () => {
  const paths = new Set(SEO_PAGES.map((page) => page.path));
  for (const path of [...INDEXABLE_PATHS, ...DRAFT_PATHS]) {
    assert.ok(paths.has(path), `missing SEO page for ${path}`);
  }
  assert.equal(paths.size, SEO_PAGES.length, "one page per path");
});

test("indexable pages have unique titles and useful descriptions", () => {
  const indexable = SEO_PAGES.filter((page) => page.indexable);
  assert.equal(new Set(indexable.map((page) => page.title)).size, indexable.length);
  assert.equal(new Set(indexable.map((page) => page.description)).size, indexable.length);
  for (const page of SEO_PAGES) {
    assert.ok(page.title.length >= 10 && page.title.length <= 60, `${page.path}: title ${page.title.length}`);
    assert.ok(
      page.description.length >= 70 && page.description.length <= 160,
      `${page.path}: description ${page.description.length}`,
    );
    assert.ok(page.heading.length > 0, `${page.path}: heading`);
  }
});

test("indexable English pages carry canonical, social, hreflang and JSON-LD", () => {
  for (const page of SEO_PAGES.filter((entry) => entry.locale === "en" && entry.indexable)) {
    const html = renderSeoPage(page);
    const url = `https://jobjade.com${page.path}`;
    assert.match(html, /<html lang="en" dir="ltr">/);
    assert.match(html, new RegExp(`<title>${page.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</title>`));
    assert.match(html, new RegExp(`<meta name="description" content="[^"]+">`));
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`), `${page.path}: canonical`);
    assert.ok(html.includes(`<meta name="robots" content="index,follow,max-image-preview:large">`));
    assert.ok(html.includes(`<link rel="alternate" hreflang="en" href="${url}">`));
    assert.ok(html.includes(`<link rel="alternate" hreflang="x-default" href="${url}">`));
    assert.ok(html.includes(`<meta property="og:url" content="${url}">`));
    assert.ok(html.includes(`<meta property="og:image" content="https://jobjade.com/og/jobjade-1200x630.png">`));
    assert.ok(html.includes(`<meta property="og:image:width" content="1200">`));
    assert.ok(html.includes(`<meta property="og:image:height" content="630">`));
    assert.ok(html.includes(`<meta name="twitter:card" content="summary_large_image">`));
    assert.ok(html.includes(`<link rel="manifest" href="/manifest.webmanifest">`));
    assert.deepEqual(
      [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((match) => match[1]),
      ["/theme.js"],
      `${page.path}: only the tiny shared theme script runs on static pages`,
    );
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.equal(blocks.length, 1, `${page.path}: one JSON-LD block`);
    const parsed = JSON.parse(blocks[0][1]) as { "@context": string };
    assert.equal(parsed["@context"], "https://schema.org");
  }
});

test("rendered pages can use content-versioned theme and stylesheet URLs", () => {
  const assets = { css: "/site.css?v=abc123", theme: "/theme.js?v=abc123" };
  const html = renderSeoPage(SEO_PAGES[0], assets);
  assert.ok(html.includes('<script src="/theme.js?v=abc123"></script>'));
  assert.ok(html.includes('<link rel="stylesheet" href="/site.css?v=abc123">'));
  const notFound = renderNotFoundPage(assets);
  assert.ok(notFound.includes('<script src="/theme.js?v=abc123"></script>'));
  assert.ok(notFound.includes('<link rel="stylesheet" href="/site.css?v=abc123">'));
  const withAnalytics = renderSeoPage(SEO_PAGES[0], { ...assets, analytics: "site-token" });
  assert.ok(withAnalytics.includes('<meta name="jobjade-analytics-token" content="site-token">'));
  const plain = renderSeoPage(SEO_PAGES[0], assets);
  assert.ok(!plain.includes("jobjade-analytics-token"), "analytics stays off unless configured");
});

test("retired info pages are gone and their old URLs redirect to the app", () => {
  const retiredPages = ["/how-it-works/", "/about/", "/privacy/", "/terms/"];
  const sitemap = renderSitemap();
  for (const path of retiredPages) {
    assert.ok(!SEO_PAGES.some((page) => page.path === path), `${path} removed`);
    assert.ok(!(INDEXABLE_PATHS as readonly string[]).includes(path), `${path} not indexable`);
    assert.ok(!sitemap.includes(path), `${path} not in sitemap`);
  }
  for (const path of [
    "/how-it-works", "/how-it-works/", "/app/how-it-works", "/app/how-it-works/",
    "/about", "/about/", "/privacy", "/privacy/", "/terms", "/terms/",
    "/app/about", "/app/about/", "/app/privacy/", "/app/terms/",
  ]) {
    assert.equal(staticPathRedirect(path), "/", path);
  }
  for (const page of SEO_PAGES) {
    const html = renderSeoPage(page);
    for (const path of retiredPages) {
      assert.ok(!html.includes(`href="${path}"`), `${page.path}: no dead ${path} link`);
    }
    assert.ok(!html.includes(">How it works<"), `${page.path}: no how-it-works nav link`);
    assert.ok(!html.includes(">About<"), `${page.path}: no About nav link`);
    assert.ok(!html.includes(">Privacy<"), `${page.path}: no Privacy nav link`);
    assert.ok(!html.includes(">Terms<"), `${page.path}: no Terms nav link`);
  }
});

test("the static language menu matches the app picker: flag, code, caret and native names", () => {
  const page = renderSeoPage(SEO_PAGES.find((entry) => entry.path === "/guides/")!);
  assert.ok(page.includes('<details class="lang-menu">'));
  assert.ok(page.includes('class="lang-button" aria-label="Language: English"'));
  assert.ok(page.includes('<span class="lang-flag" aria-hidden="true">🇺🇸</span>'));
  assert.ok(page.includes('<span class="lang-code" aria-hidden="true">EN</span>'));
  assert.ok(page.includes('<span class="lang-caret" aria-hidden="true">▾</span>'));
  for (const name of ["English", "עברית", "Русский", "ქართული"]) {
    assert.ok(page.includes(`<span>${name}</span>`), `language option: ${name}`);
  }
  assert.ok(page.includes('href="/en/" hreflang="en" lang="en" aria-current="true"'));
  assert.ok(page.includes('href="/he/" hreflang="he" lang="he"'));
  assert.ok(page.includes('href="/ru/" hreflang="ru" lang="ru"'));
  assert.ok(page.includes('href="/ka/" hreflang="ka" lang="ka"'));

  const he = renderSeoPage(SEO_PAGES.find((page) => page.path === "/he/")!);
  assert.ok(he.includes('class="lang-button" aria-label="שפה: עברית"'));
  assert.ok(he.includes('<span class="lang-code" aria-hidden="true">HE</span>'));
  assert.ok(he.includes('href="/he/" hreflang="he" lang="he" aria-current="page"'));

  const ru = renderSeoPage(SEO_PAGES.find((page) => page.path === "/ru/")!);
  assert.ok(ru.includes('class="lang-button" aria-label="Язык: Русский"'));
  assert.ok(ru.includes('<span class="lang-code" aria-hidden="true">RU</span>'));

  const ka = renderSeoPage(SEO_PAGES.find((page) => page.path === "/ka/")!);
  assert.ok(ka.includes('class="lang-button" aria-label="ენა: ქართული"'));
  assert.ok(ka.includes('<span class="lang-code" aria-hidden="true">KA</span>'));
  assert.ok(ka.includes('href="/ka/" hreflang="ka" lang="ka" aria-current="page"'));
});

test("every static page offers the same System, Light and Dark theme picker as the app", () => {
  for (const page of SEO_PAGES) {
    const html = renderSeoPage(page);
    assert.ok(html.includes('<details class="theme-menu">'), `${page.path}: theme menu`);
    assert.ok(html.includes('data-theme-choice="system"'), `${page.path}: system option`);
    assert.ok(html.includes('data-theme-choice="light"'), `${page.path}: light option`);
    assert.ok(html.includes('data-theme-choice="dark"'), `${page.path}: dark option`);
    assert.ok(html.includes('<script src="/theme.js"></script>'), `${page.path}: shared theme script`);
  }
  const page = renderSeoPage(SEO_PAGES.find((entry) => entry.path === "/guides/")!);
  assert.ok(page.includes('class="theme-button" aria-label="Appearance: System"'));
  assert.ok(page.includes('<span class="theme-option-label">System</span>'));
  assert.ok(page.includes('<span class="theme-option-label">Light</span>'));
  assert.ok(page.includes('<span class="theme-option-label">Dark</span>'));
  const he = renderSeoPage(SEO_PAGES.find((page) => page.path === "/he/")!);
  assert.ok(he.includes('aria-label="מראה: מערכת"'));
  assert.ok(he.includes('<span class="theme-option-label">בהיר</span>'));
  const ru = renderSeoPage(SEO_PAGES.find((page) => page.path === "/ru/")!);
  assert.ok(ru.includes('aria-label="Внешний вид: Система"'));
  assert.ok(ru.includes('<span class="theme-option-label">Тёмная</span>'));
  const notFound = renderNotFoundPage();
  assert.ok(notFound.includes('<details class="theme-menu">'));
  assert.ok(notFound.includes('data-theme-choice="dark"'));
  assert.ok(notFound.includes('<script src="/theme.js"></script>'));
});

test("the guide hub carries CollectionPage and BreadcrumbList structured data", () => {
  const html = renderSeoPage(SEO_PAGES.find((entry) => entry.path === "/guides/")!);
  const parsed = JSON.parse(
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1],
  ) as { "@graph": { "@type": string }[] };
  const types = parsed["@graph"].map((entry) => entry["@type"]);
  assert.ok(types.includes("CollectionPage"));
  assert.ok(types.includes("BreadcrumbList"));
  assert.ok(JSON.stringify(parsed).includes("https://jobjade.com/en/"), "breadcrumb Home is the English landing");
});

test("English-only guides do not claim locale alternates they do not have", () => {
  for (const page of SEO_PAGES.filter((entry) => entry.locale === "en" && entry.path.startsWith("/guides/"))) {
    const html = renderSeoPage(page);
    assert.ok(!html.includes("og:locale:alternate"), `${page.path}: no locale alternates`);
  }
});

test("guides carry Article and BreadcrumbList structured data", () => {
  for (const page of SEO_PAGES.filter((entry) => entry.path.startsWith("/guides/") && entry.path !== "/guides/")) {
    const html = renderSeoPage(page);
    const parsed = JSON.parse(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1],
    ) as { "@graph": { "@type": string }[] };
    const types = parsed["@graph"].map((entry) => entry["@type"]);
    assert.ok(types.includes("Article"), `${page.path}: Article`);
    assert.ok(types.includes("BreadcrumbList"), `${page.path}: BreadcrumbList`);
    assert.ok(html.includes(`<meta property="og:type" content="article">`));
  }
});

test("the CV guide reflects prompt-identity score reuse instead of a stale every-run claim", () => {
  const html = renderSeoPage(SEO_PAGES.find((entry) => entry.path === "/guides/cv-job-matching/")!);
  assert.ok(html.includes("reuses stored scores"));
  assert.ok(!html.includes("Scores are recomputed on every run, never reused"));
});

test("reviewed landing pages are indexable, cross-linked and in the sitemap", () => {
  assert.equal(DRAFT_PATHS.length, 0);
  const homePaths = ["/en/", "/he/", "/ru/", "/ka/"];
  const localized = homePaths.map((path) => {
    const page = SEO_PAGES.find((entry) => entry.path === path);
    assert.ok(page, `missing page ${path}`);
    assert.equal(page.indexable, true, `${path}: indexable`);
    assert.equal(page.reviewed, true, `${path}: reviewed`);
    return page;
  });
  const sitemap = renderSitemap();
  for (const page of localized) {
    const html = renderSeoPage(page);
    assert.ok(html.includes(`<meta name="robots" content="index,follow,max-image-preview:large">`), `${page.path}: indexable robots meta`);
    assert.ok(!html.includes("noindex"), `${page.path}: no noindex`);
    assert.ok(!/draft awaiting native review/i.test(html), `${page.path}: no draft notice`);
    assert.ok(html.includes(`<link rel="canonical" href="https://jobjade.com${page.path}">`));
    for (const alt of homePaths) {
      const lang = alt.replaceAll("/", "");
      assert.ok(html.includes(`<link rel="alternate" hreflang="${lang}" href="https://jobjade.com${alt}">`), `${page.path}: hreflang ${lang}`);
    }
    assert.ok(html.includes('<link rel="alternate" hreflang="x-default" href="https://jobjade.com/en/">'), `${page.path}: x-default`);
    assert.ok(sitemap.includes(`<loc>https://jobjade.com${page.path}</loc>`), `${page.path} in sitemap`);
    assert.ok(sitemap.includes(`hreflang="${page.locale}" href="https://jobjade.com${page.path}"`), `${page.path}: sitemap alternate`);
  }
  assert.match(renderSeoPage(localized[0]), /<html lang="en" dir="ltr">/);
  assert.match(renderSeoPage(localized[1]), /<html lang="he" dir="rtl">/);
  assert.match(renderSeoPage(localized[2]), /<html lang="ru" dir="ltr">/);
  assert.match(renderSeoPage(localized[3]), /<html lang="ka" dir="ltr">/);

  for (const path of INDEXABLE_PATHS) {
    assert.ok(sitemap.includes(`<loc>https://jobjade.com${path}</loc>`), `${path} in sitemap`);
  }
  assert.ok(!sitemap.includes("<loc>https://jobjade.com/</loc>"), "the app root is noindex");
  assert.ok(!sitemap.includes("/app/"));
  assert.ok(!sitemap.includes("/api/"));
});

test("landing pages carry WebApplication and Organization structured data", () => {
  for (const path of ["/en/", "/he/", "/ru/", "/ka/"]) {
    const page = SEO_PAGES.find((entry) => entry.path === path)!;
    const html = renderSeoPage(page);
    const parsed = JSON.parse(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1],
    ) as { "@graph": { "@type": string; inLanguage?: string }[] };
    const types = parsed["@graph"].map((entry) => entry["@type"]);
    assert.ok(types.includes("WebApplication"), `${path}: WebApplication`);
    assert.ok(types.includes("Organization"), `${path}: Organization`);
    const app = parsed["@graph"].find((entry) => entry["@type"] === "WebApplication");
    assert.equal(app?.inLanguage, page.locale, `${path}: inLanguage`);
  }
});

test("social and article metadata are complete", () => {
  const home = renderSeoPage(SEO_PAGES.find((entry) => entry.path === "/he/")!);
  assert.ok(home.includes('<meta property="og:locale" content="he_IL">'));
  assert.ok(home.includes('<meta property="og:locale:alternate" content="en_US">'));
  assert.ok(home.includes('<meta property="og:locale:alternate" content="ru_RU">'));
  assert.ok(home.includes('<meta property="og:locale:alternate" content="ka_GE">'));
  assert.ok(home.includes('<meta name="twitter:image:alt" content="JobJade — AI job search that learns you">'));
  const guide = renderSeoPage(SEO_PAGES.find((entry) => entry.path === "/guides/ai-job-search/")!);
  assert.ok(guide.includes('<meta property="article:published_time" content="2026-12-17T00:00:00Z">'));
  assert.ok(guide.includes('<meta property="article:modified_time" content="2027-01-02T00:00:00Z">'));
  assert.ok(guide.includes('<meta name="author" content="Michael Avoyan">'));
  const hub = renderSeoPage(SEO_PAGES.find((entry) => entry.path === "/guides/")!);
  assert.ok(!hub.includes("article:published_time"));
});

test("sitemap declares hreflang alternates for the landing group", () => {
  const sitemap = renderSitemap();
  assert.match(sitemap, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  for (const path of ["/en/", "/he/", "/ru/", "/ka/"]) {
    const entry = sitemap.slice(sitemap.indexOf(`<loc>https://jobjade.com${path}</loc>`)).split("</url>")[0];
    assert.ok(entry.includes('href="https://jobjade.com/en/"') && entry.includes('hreflang="x-default"'), `${path}: x-default`);
    assert.ok(entry.includes('hreflang="he" href="https://jobjade.com/he/"'), `${path}: he alternate`);
  }
  const guide = sitemap.slice(sitemap.indexOf("<loc>https://jobjade.com/guides/</loc>")).split("</url>")[0];
  assert.ok(!guide.includes("xhtml:link"), "single-language guide needs no alternate links");
});

test("x-default never falls back to the noindex app root for a non-English group", () => {
  const localized = SEO_PAGES.filter((page) => page.id === "home" && page.locale !== "en");
  const sitemap = renderSitemap(localized);
  assert.ok(!sitemap.includes('hreflang="x-default" href="https://jobjade.com/"'));
  assert.ok(sitemap.includes('hreflang="x-default" href="https://jobjade.com/he/"'));
});

test("the 404 page and all output carry no old brand names", () => {
  const everything = [
    ...SEO_PAGES.map((page) => renderSeoPage(page)),
    renderNotFoundPage(),
    renderSitemap(),
  ].join("\n");
  const oldNames = [["Job", "Pilot"].join(""), ["Job", "Deneb"].join("")];
  assert.ok(
    !new RegExp(oldNames.join("|"), "i").test(everything),
    "old brand names must not appear",
  );
  const notFound = renderNotFoundPage();
  assert.match(notFound, /<meta name="robots" content="noindex">/);
  assert.match(notFound, /That page is not here/);
  assert.ok(notFound.includes('href="/"'));
});

test("FAQ pages expose exactly matching visible questions and FAQPage structured data", () => {
  const expectedFaqPaths = [
    "/en/",
    "/guides/",
    "/guides/ai-job-search/",
    "/guides/private-job-search/",
    "/guides/cv-job-matching/",
    "/guides/job-search-without-uploading-cv/",
    "/guides/ats-job-search/",
  ].sort();
  const faqPages = SEO_PAGES.filter((page) => page.faq && page.faq.length > 0);
  assert.deepEqual(
    faqPages.map((page) => page.path).sort(),
    expectedFaqPaths,
    "FAQ data covers the English landing, hub and all five guides",
  );
  for (const page of SEO_PAGES.filter((entry) => entry.locale !== "en")) {
    assert.equal(page.faq, undefined, `${page.path}: localized pages have no FAQ yet`);
    assert.ok(!renderSeoPage(page).includes('"@type":"FAQPage"'), `${page.path}: no FAQPage`);
  }
  for (const page of faqPages) {
    const html = renderSeoPage(page);
    const parsed = JSON.parse(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1],
    ) as {
      "@graph": {
        "@type": string;
        mainEntity?: { "@type": string; name: string; acceptedAnswer: { "@type": string; text: string } }[];
      }[];
    };
    const faq = parsed["@graph"].find((entry) => entry["@type"] === "FAQPage");
    assert.ok(faq?.mainEntity, `${page.path}: FAQPage mainEntity`);
    assert.equal(faq.mainEntity.length, page.faq!.length, `${page.path}: all FAQ items in schema`);
    assert.ok(faq.mainEntity.length >= 3, `${page.path}: enough questions`);
    const questions = faq.mainEntity.map((item) => item.name);
    assert.equal(new Set(questions).size, questions.length, `${page.path}: unique questions`);
    for (const item of faq.mainEntity) {
      assert.equal(item["@type"], "Question");
      assert.equal(item.acceptedAnswer["@type"], "Answer");
      assert.ok(item.name.length >= 10 && item.acceptedAnswer.text.length >= 40);
    }
    const visible = [
      ...html.matchAll(/<details>\s*<summary>([\s\S]*?)<\/summary>\s*<p>([\s\S]*?)<\/p>\s*<\/details>/g),
    ].map((match) => ({ question: match[1], answer: match[2] }));
    assert.equal(visible.length, faq.mainEntity.length, `${page.path}: exact visible FAQ count`);
    faq.mainEntity.forEach((item, index) => {
      assert.equal(visible[index].question, escapeHtml(item.name), `${page.path}: visible question ${index}`);
      assert.equal(
        visible[index].answer,
        escapeHtml(item.acceptedAnswer.text),
        `${page.path}: visible answer ${index}`,
      );
    });
  }
});

test("new content guides are indexable, linked and described consistently", () => {
  const newPaths = [
    "/guides/job-search-without-uploading-cv/",
    "/guides/ats-job-search/",
  ];
  const sitemap = renderSitemap();
  const hub = renderSeoPage(SEO_PAGES.find((page) => page.path === "/guides/")!);
  const home = renderSeoPage(SEO_PAGES.find((page) => page.path === "/en/")!);
  for (const path of newPaths) {
    assert.ok((INDEXABLE_PATHS as readonly string[]).includes(path));
    const page = SEO_PAGES.find((entry) => entry.path === path);
    assert.ok(page, path);
    assert.equal(page.indexable, true);
    assert.equal(page.reviewed, true);
    const html = renderSeoPage(page);
    assert.ok(html.includes('content="index,follow,max-image-preview:large"'));
    assert.ok(html.includes(`<link rel="canonical" href="https://jobjade.com${path}">`));
    assert.ok(sitemap.includes(`<loc>https://jobjade.com${path}</loc>`));
    assert.ok(hub.includes(`href="${path}"`), `${path} linked from guide hub`);
    assert.ok(home.includes(`href="${path}"`), `${path} linked from English landing`);
    const types = (
      JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1]) as {
        "@graph": { "@type": string; articleSection?: string }[];
      }
    )["@graph"].map((entry) => entry["@type"]);
    assert.ok(types.includes("Article"));
    assert.ok(types.includes("BreadcrumbList"));
    assert.ok(types.includes("FAQPage"));
    for (const other of newPaths.filter((candidate) => candidate !== path)) {
      assert.ok(html.includes(`href="${other}"`), `${path} related link to ${other}`);
    }
  }
  assert.ok(home.includes('"@type":"FAQPage"'));
  assert.ok(hub.includes('"@type":"FAQPage"'));
});

test("every guide links to the guide hub and every sibling guide", () => {
  const guides = SEO_PAGES.filter(
    (page) => page.path.startsWith("/guides/") && page.path !== "/guides/",
  );
  for (const page of guides) {
    const html = renderSeoPage(page);
    const related = /<section class="related"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
    assert.ok(related.includes('href="/guides/"'), `${page.path}: guide hub link`);
    for (const sibling of guides.filter((entry) => entry.path !== page.path)) {
      assert.ok(
        related.includes(`href="${sibling.path}"`),
        `${page.path}: related link to ${sibling.path}`,
      );
    }
  }
});

test("sitemap lastmod and article dates come from per-page content dates", () => {
  const sitemap = renderSitemap();
  for (const page of SEO_PAGES) {
    assert.match(page.published, /^\d{4}-\d{2}-\d{2}$/, `${page.path}: published`);
    assert.match(page.modified, /^\d{4}-\d{2}-\d{2}$/, `${page.path}: modified`);
    assert.ok(page.published <= page.modified, `${page.path}: dates ordered`);
    if (!page.indexable || !page.reviewed) continue;
    const entry = sitemap
      .slice(sitemap.indexOf(`<loc>https://jobjade.com${page.path}</loc>`))
      .split("</url>")[0];
    assert.ok(entry.includes(`<lastmod>${page.modified}</lastmod>`), `${page.path}: sitemap lastmod`);
    if (page.id.startsWith("guide-")) {
      const html = renderSeoPage(page);
      assert.ok(html.includes(`content="${page.published}T00:00:00Z"`), `${page.path}: article published`);
      assert.ok(html.includes(`content="${page.modified}T00:00:00Z"`), `${page.path}: article modified`);
    }
  }
});

test("internal links on static pages resolve to the app or an indexable page", () => {
  const routes = new Set<string>(["/", ...INDEXABLE_PATHS]);
  for (const page of SEO_PAGES) {
    const html = renderSeoPage(page);
    const hrefs = [...html.matchAll(/<a[^>]+href="([^"]+)"/g)].map((match) => match[1]);
    for (const href of hrefs) {
      if (!href.startsWith("/")) continue;
      assert.ok(routes.has(href), `${page.path}: unresolved internal link ${href}`);
    }
  }
});

test("public copy does not claim the original CV file is stored or plain-text CVs are supported", () => {
  const rendered = SEO_PAGES.map((page) => renderSeoPage(page)).join("\n");
  for (const forbidden of [
    "Your CV file",
    "file is read and stored",
    "plain-text CVs",
    "הקובץ נשאר",
    "Файл остаётся",
    "ფაილი ამ ბრაუზერში რჩება",
  ]) {
    assert.ok(!rendered.includes(forbidden), `public copy still says: ${forbidden}`);
  }
  assert.ok(rendered.includes("PDF, DOCX or Markdown CVs"));
  assert.ok(rendered.includes("not kept"));
});

test("output paths map directories to index.html", () => {
  assert.equal(outputPathForPage("/"), "index.html");
  assert.equal(outputPathForPage("/guides/ai-job-search/"), "guides/ai-job-search/index.html");
  assert.equal(outputPathForPage("/en/"), "en/index.html");
  assert.equal(outputPathForPage("/he/"), "he/index.html");
  assert.equal(outputPathForPage("/ka/"), "ka/index.html");
});

test("canonical redirects cover trailing slashes, index files and the app", () => {
  assert.equal(staticPathRedirect("/index.html"), "/");
  assert.equal(staticPathRedirect("/app"), "/");
  assert.equal(staticPathRedirect("/app/"), "/");
  assert.equal(staticPathRedirect("/app/index.html"), "/");
  assert.equal(staticPathRedirect("/app//evil.example"), "/", "no protocol-relative redirect");
  assert.equal(staticPathRedirect("/app/\\evil.example"), "/");
  assert.equal(staticPathRedirect("/app/\t/evil.example"), "/");
  assert.equal(staticPathRedirect("/app/\n/evil.example"), "/");
  assert.equal(staticPathRedirect("/app/how-it-works/"), "/");
  assert.equal(staticPathRedirect("/how-it-works"), "/");
  assert.equal(staticPathRedirect("/guides"), "/guides/");
  assert.equal(staticPathRedirect("/en"), "/en/");
  assert.equal(staticPathRedirect("/he"), "/he/");
  assert.equal(staticPathRedirect("/ka"), "/ka/");
  assert.equal(staticPathRedirect("/how-it-works/"), "/");
  assert.equal(staticPathRedirect("/unknown"), null);
  assert.equal(staticPathRedirect("/guides/ai-job-search/extra"), null);
});

test("required public assets are present", () => {
  for (const file of [
    "favicon-mirror.svg",
    "robots.txt",
    "manifest.webmanifest",
    "site.css",
    "theme.js",
    "_headers",
    "icons/icon-32.png",
    "icons/apple-touch-icon.png",
    "icons/icon-192.png",
    "icons/icon-512.png",
    "og/jobjade-1200x630.png",
  ]) {
    assert.ok(existsSync(join(PUBLIC, file)), `missing public asset: ${file}`);
  }
  const robots = readFileSync(join(PUBLIC, "robots.txt"), "utf8");
  assert.match(robots, /Disallow: \/api\//);
  assert.match(robots, /Disallow: \/debug/);
  assert.match(robots, /Sitemap: https:\/\/jobjade\.com\/sitemap\.xml/);
  assert.ok(!/Disallow: \/app\//.test(robots), "the app is crawlable so its noindex header is seen");
  const manifest = JSON.parse(readFileSync(join(PUBLIC, "manifest.webmanifest"), "utf8")) as {
    start_url: string;
    icons: { src: string; sizes: string }[];
  };
  assert.equal(manifest.start_url, "/");
  for (const icon of manifest.icons) {
    assert.ok(existsSync(join(PUBLIC, icon.src.replace(/^\//, ""))), `manifest icon: ${icon.src}`);
  }
  const appHtml = readFileSync(join(ROOT, "src", "web", "index.html"), "utf8");
  assert.ok(!appHtml.includes('name="robots"'), "root noindex is an HTTP header, not a meta tag");
  assert.match(appHtml, /<script src="\/theme.js"><\/script>/);
  assert.match(appHtml, /<meta property="og:title" content="JobJade — AI job search that learns you" \/>/);
  assert.match(appHtml, /<meta property="og:url" content="https:\/\/jobjade\.com\/" \/>/);
  assert.match(appHtml, /<meta property="og:image" content="https:\/\/jobjade\.com\/og\/jobjade-1200x630\.png" \/>/);
  assert.match(appHtml, /<meta property="og:image:secure_url" content="https:\/\/jobjade\.com\/og\/jobjade-1200x630\.png" \/>/);
  assert.match(appHtml, /<meta property="og:locale" content="en_US" \/>/);
  assert.match(appHtml, /<meta property="og:image:width" content="1200" \/>/);
  assert.match(appHtml, /<meta property="og:image:height" content="630" \/>/);
  assert.match(appHtml, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.ok(existsSync(join(PUBLIC, "og", "jobjade-1200x630.png")));
  assert.ok(existsSync(join(ROOT, "docs", "heart.svg")));
  assert.ok(existsSync(join(ROOT, "docs", "support-button.svg")));
  assert.ok(existsSync(join(ROOT, "docs", "readme-hero.svg")));
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  assert.match(readme, /docs\/heart\.svg/);
  assert.match(readme, /docs\/support-button\.svg/);
  assert.match(readme, /docs\/readme-hero\.svg/);
  const hero = readFileSync(join(ROOT, "docs", "readme-hero.svg"), "utf8");
  assert.match(hero, /width="1200" height="340" viewBox="0 0 1200 340"/);
  assert.match(hero, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(hero, /<animate|<script|@import|(?:href|src)="https?:/);
  assert.doesNotMatch(hero, /url\(["']?https?:/);
});
