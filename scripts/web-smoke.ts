/**
 * End-to-end check of the local-first site: real browser, real worker, real
 * OPFS database, with only the external providers stubbed.
 *
 * Needs `npm run build:web` and Playwright's Chromium. Run: npm run test:web
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";

const PORT = 5180;
const BASE = `http://127.0.0.1:${PORT}`;

if (!existsSync("dist/web/index.html")) {
  throw new Error("dist/web is missing. Run: npm run build:web");
}
if (existsSync("dist/web/assets")) {
  const maps = readdirSync("dist/web/assets").filter((file) => file.endsWith(".map"));
  assert.deepEqual(maps, [], "production web build must not publish source maps");
}

let serverOutput = "";
const server = spawn(
  process.execPath,
  ["scripts/serve-web.ts", "--port", String(PORT)],
  { stdio: ["ignore", "pipe", "pipe"] },
);
server.stdout?.on("data", (chunk: Buffer) => (serverOutput += chunk.toString()));
server.stderr?.on("data", (chunk: Buffer) => (serverOutput += chunk.toString()));

async function waitForServer(): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt++) {
    try {
      const response = await fetch(BASE);
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the preview server did not start: ${serverOutput.slice(0, 500)}`);
}

const PROFILE = {
  name: "Jane Doe",
  headline: "Engineering leader",
  experience: { total_years: 19, management_years: 9 },
  domains: ["platform"],
  stack: ["TypeScript"],
  previous_titles: [],
  ai_practice: [],
  people_management: [],
  languages: { English: "fluent" },
  citizenship: [],
};

/** Mobile dialogs: each action group paints as one full-width column in LTR/RTL. */
async function assertDialogActionsFillWidth(page: Page): Promise<void> {
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    for (const dialog of document.querySelectorAll(".onboarding")) {
      const groups = dialog.querySelectorAll(
        ".data-actions, .settings-import, .onboarding-actions, .onboarding-actions .inline",
      );
      for (const group of groups) {
        const buttons = [...group.querySelectorAll(":scope > button")];
        if (!buttons.length) continue;
        const rect = group.getBoundingClientRect();
        const style = getComputedStyle(group);
        const contentLeft = rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
        const contentRight = rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
        const contentWidth = contentRight - contentLeft;
        let previousTop = -Infinity;
        for (const button of buttons) {
          const label = button.textContent?.trim() ?? "";
          const box = button.getBoundingClientRect();
          if (Math.abs(box.width - contentWidth) > 1) {
            out.push(`${label}: width ${box.width.toFixed(1)} != ${contentWidth.toFixed(1)}`);
          }
          if (Math.abs(box.left - contentLeft) > 1) {
            out.push(`${label}: left ${box.left.toFixed(1)} != ${contentLeft.toFixed(1)}`);
          }
          if (Math.abs(box.right - contentRight) > 1) {
            out.push(`${label}: right ${box.right.toFixed(1)} != ${contentRight.toFixed(1)}`);
          }
          if (box.top <= previousTop) out.push(`${label}: actions are not stacked`);
          previousTop = box.top;
        }
      }
    }
    return out;
  });
  assert.deepEqual(problems, [], `dialog actions are misaligned: ${problems.join("; ")}`);
}

const browser = await chromium.launch();
// Context-level routes: the site's engine runs in a Web Worker, and a page
// route does not reliably intercept the worker's own fetches. A scan test needs
// them intercepted, or it waits on the real internet.
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
let page = await context.newPage();
const pageErrors: string[] = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));

try {
  await waitForServer();

  // The app opens at /; static docs pages still work without an app bundle,
  // with real 404s, redirects, robots/sitemap and noindex on the app shell.
  const noJs = await browser.newContext({ javaScriptEnabled: false });
  const landing = await noJs.newPage();
  await landing.goto(`${BASE}/guides/`, { waitUntil: "domcontentloaded" });
  assert.equal(await landing.title(), "Job search guides — JobJade");
  assert.equal(await landing.locator("h1").innerText(), "Job search guides");
  assert.equal(await landing.locator('a[href="/"]').count() > 0, true);
  const landingScripts = await landing
    .locator("script[src]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src")));
  assert.equal(landingScripts.length, 1, "only the tiny theme script runs on static pages");
  assert.match(landingScripts[0] ?? "", /^\/theme\.js\?v=[a-f0-9]{10}$/);
  const stylesheetHref = await landing.locator('link[rel="stylesheet"]').getAttribute("href");
  assert.match(stylesheetHref ?? "", /^\/site\.css\?v=[a-f0-9]{10}$/);
  assert.equal(
    await landing.locator('script:not([src]):not([type="application/ld+json"])').count(),
    0,
    "no inline executable JavaScript on docs pages",
  );
  assert.equal(await landing.locator(".lang-button .lang-code").innerText(), "EN");
  await landing.locator(".lang-menu summary").click();
  assert.ok(await landing.locator(".lang-option").first().isVisible(), "language menu opens without JavaScript");
  assert.equal(await landing.locator(".lang-option").count(), 4);
  await noJs.close();

  // Static docs pages share the app's theme preference key and offer System,
  // Light and Dark in a no-JS-friendly menu with the tiny theme script.
  const themeContext = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: "dark" });
  const themePage = await themeContext.newPage();
  await themePage.goto(`${BASE}/guides/`, { waitUntil: "domcontentloaded" });
  assert.equal(await themePage.evaluate(() => document.documentElement.dataset.theme), "dark");
  assert.equal(await themePage.locator(".theme-label").innerText(), "System");
  await themePage.locator(".theme-menu summary").click();
  assert.deepEqual(
    await themePage
      .locator(".theme-option")
      .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").replace(/\s+/g, ""))),
    ["◐System", "☀Light", "☾Dark"],
  );
  await themePage.locator('[data-theme-choice="light"]').click();
  assert.equal(await themePage.evaluate(() => document.documentElement.dataset.theme), "light");
  assert.equal(await themePage.evaluate(() => localStorage.getItem("jobjade.theme.v1")), "light");
  assert.equal(await themePage.locator(".theme-label").innerText(), "Light");
  assert.equal(await themePage.locator('meta[name="theme-color"]').getAttribute("content"), "#eff2f1");
  await themePage.reload({ waitUntil: "domcontentloaded" });
  assert.equal(await themePage.evaluate(() => document.documentElement.dataset.theme), "light");
  assert.equal(await themePage.locator(".theme-label").innerText(), "Light");
  await themePage.locator(".theme-menu summary").click();
  await themePage.locator('[data-theme-choice="system"]').click();
  assert.equal(await themePage.evaluate(() => document.documentElement.dataset.theme), "dark");
  assert.equal(await themePage.evaluate(() => localStorage.getItem("jobjade.theme.v1")), "system");
  await themeContext.close();

  const robots = await fetch(`${BASE}/robots.txt`);
  assert.equal(robots.status, 200);
  const robotsText = await robots.text();
  assert.match(robotsText, /Disallow: \/api\//);
  assert.match(robotsText, /Sitemap: https:\/\/jobjade\.com\/sitemap\.xml/);

  const sitemap = await fetch(`${BASE}/sitemap.xml`);
  assert.equal(sitemap.status, 200);
  const sitemapText = await sitemap.text();
  assert.match(sitemapText, /<loc>https:\/\/jobjade\.com\/guides\/<\/loc>/);
  for (const retired of ["/how-it-works/", "/about/", "/privacy/", "/terms/"]) {
    assert.ok(!sitemapText.includes(retired), `the retired ${retired} page is not in the sitemap`);
  }
  assert.ok(!sitemapText.includes("<loc>https://jobjade.com/</loc>"), "the app root is noindex");
  assert.ok(!sitemapText.includes("/app/"), "the old app path must not be in the sitemap");
  for (const localized of ["/en/", "/he/", "/ru/", "/ka/"]) {
    assert.ok(sitemapText.includes(`<loc>https://jobjade.com${localized}</loc>`), `${localized} is in the sitemap`);
  }

  for (const retired of [
    "/how-it-works", "/how-it-works/", "/about", "/about/",
    "/privacy", "/privacy/", "/terms", "/terms/",
  ]) {
    const legacy = await fetch(`${BASE}${retired}`, { redirect: "manual" });
    assert.equal(legacy.status, 301, retired);
    assert.equal(legacy.headers.get("location"), "/", retired);
  }
  for (const oldApp of ["/app", "/app/", "/app/index.html"]) {
    const legacy = await fetch(`${BASE}${oldApp}`, { redirect: "manual" });
    assert.equal(legacy.status, 301, oldApp);
    assert.equal(legacy.headers.get("location"), "/", oldApp);
  }
  const legacyStatic = await fetch(`${BASE}/app/how-it-works/`, { redirect: "manual" });
  assert.equal(legacyStatic.status, 301);
  assert.equal(legacyStatic.headers.get("location"), "/");

  const missing = await fetch(`${BASE}/not-a-real-page`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /That page is not here/);

  const appShell = await fetch(`${BASE}/`);
  assert.equal(appShell.status, 200);
  assert.equal(appShell.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(appShell.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(appShell.headers.get("cross-origin-embedder-policy"), "require-corp");
  const appShellHtml = await appShell.text();
  assert.match(appShellHtml, /<script src="\/theme\.js\?v=[a-f0-9]{10}"><\/script>/);
  assert.match(appShellHtml, /<div id="root">/);
  const en = await fetch(`${BASE}/en/`);
  assert.equal(en.status, 200);
  assert.equal(en.headers.get("x-robots-tag"), null, "the English landing page is indexable");
  const enHtml = await en.text();
  assert.match(enHtml, /<html lang="en" dir="ltr">/);
  assert.match(enHtml, /<meta name="robots" content="index,follow,max-image-preview:large">/);
  assert.ok(enHtml.includes('<link rel="alternate" hreflang="x-default" href="https://jobjade.com/en/">'));
  const he = await fetch(`${BASE}/he/`);
  assert.equal(he.status, 200);
  const heHtml = await he.text();
  assert.match(heHtml, /<html lang="he" dir="rtl">/);
  assert.match(heHtml, /<meta name="robots" content="index,follow,max-image-preview:large">/);
  const ru = await fetch(`${BASE}/ru/`);
  assert.equal(ru.status, 200);
  const ruHtml = await ru.text();
  assert.match(ruHtml, /<html lang="ru" dir="ltr">/);
  assert.match(ruHtml, /<meta name="robots" content="index,follow,max-image-preview:large">/);
  const ka = await fetch(`${BASE}/ka/`);
  assert.equal(ka.status, 200);
  const kaHtml = await ka.text();
  assert.match(kaHtml, /<html lang="ka" dir="ltr">/);
  assert.match(kaHtml, /<meta name="robots" content="index,follow,max-image-preview:large">/);

  const PLAN = {
    field: {
      id: "it",
      label: "Hi-Tech & Software",
      context: "software and platform leadership",
      excludeTitles: ["sales", "recruiter"],
    },
    tracks: [
      {
        key: "b_senior_em",
        label: "Engineering Manager",
        weight: 1,
        brief: "Leads a product engineering team.",
        title_include: ["engineering manager", "team lead"],
        title_exclude: ["junior"],
      },
    ],
    segments: ["tech"],
    filters: { locationPolicy: "Israel", seniorityPolicy: "none", payPolicy: "none" },
    sources: ["greenhouse", "lever", "ashby", "comeet", "remoteok", "workable"],
    discovery: { queries: [] },
  };

  const contentFor = (body: string) =>
    body.includes("You plan one job-search run")
      ? JSON.stringify(PLAN)
      : body.includes("Extract the profile")
      ? JSON.stringify(PROFILE)
      : JSON.stringify({
          results: [
            { i: 0, scores: { b_senior_em: { score: 84, reasons: ["platform fit"], flags: [] } } },
          ],
        });

  await context.route("https://api.deepseek.com/**", async (route) => {
    const content = contentFor(route.request().postData() ?? "");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 100, completion_tokens: 50 },
        model: "deepseek-chat",
      }),
    });
  });

  // First-run market detection: the preview server has no /api/geo, so route
  // the edge hint to Israel to keep this smoke flow deterministic.
  await context.route("**/api/geo", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ country: "IL" }),
    });
  });
  // Owner mode calls the Worker proxy; Vite preview has none, so answer it.
  await context.route("**/api/llm", async (route) => {
    const content = contentFor(route.request().postData() ?? "");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        text: content,
        model: "owner-model",
        tokensIn: 100,
        tokensOut: 50,
      }),
    });
  });
  // The public company-directory probe is a production enhancement; this
  // browser check has no budget for thousands of outside requests.
  await context.route("https://www.israelhightech.com/**", async (route) => {
    // Keep the scan visibly in flight long enough to assert the page-level
    // progress panel is shown after Settings closes.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.abort();
  });

  await context.route("https://api.lever.co/v0/postings/example?mode=json", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });
  await context.route("https://jobs.workable.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobs: [] }) }),
  );

  await context.route("https://remoteok.com/api", async (route) => {
    const postings = [
      {
        position: "Engineering Manager",
        company: "Acme",
        location: "Remote - Israel",
        url: "https://example.com/1",
        description: "Platform engineering leadership role. TypeScript.",
        date: "2026-11-30",
      },
    ];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ legal: "notice" }, ...postings]),
    });
  });
  // A second board discovered later supplies one fresh posting even though the
  // first board and feeds are still inside their freshness window.
  await context.route(
    "https://api.lever.co/v0/postings/example-two?mode=json",
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            text: "Backend Team Lead",
            categories: { location: "Herzliya" },
            hostedUrl: "https://jobs.lever.co/example-two/1",
            descriptionPlain: "Own the API.",
            additionalPlain: "Hybrid, three days.",
            createdAt: 1767225600000,
          },
        ]),
      });
    },
  );

  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#search, #drop", { state: "attached" });
  // Before a CV the guide is inline with the animated pipeline; no popup opens.
  assert.equal(await page.locator(".guide-inline .guide-flow-step").count(), 4);
  assert.equal(await page.getByRole("dialog").count(), 0);
  const guideBox = await page.locator(".guide-inline").boundingBox();
  const mainBox = await page.locator("main").boundingBox();
  assert.ok(guideBox && mainBox && guideBox.width > mainBox.width * 0.8, "inline guide spans the page width");

  // Some browsers host module workers from blob: URLs. SQLite asset URLs and
  // worker startup must not resolve relative to import.meta.url.
  const workerPath = await page.evaluate(() =>
    performance.getEntriesByType("resource").map((entry) => entry.name).find((url) => /\/assets\/worker-[^/]+\.js$/.test(url)),
  );
  assert.ok(workerPath, "worker asset was requested");
  const blobState = await page.evaluate(async (path) => {
    const code = await fetch(path).then((response) => response.text());
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    try {
      return await new Promise<{ ok: boolean; status?: number; message?: string }>((resolve) => {
        const worker = new Worker(url, { type: "module" });
        worker.onmessage = (event) => {
          if (event.data.type === "response") {
            worker.terminate();
            resolve({ ok: true, status: event.data.status });
          } else if (event.data.type === "failed") {
            worker.terminate();
            resolve({ ok: false, message: event.data.message });
          }
        };
        worker.onerror = () => resolve({ ok: false, message: "worker error" });
        worker.postMessage({ type: "request", id: 1, url: "/api/state", method: "GET" });
        setTimeout(() => resolve({ ok: false, message: "timeout" }), 15000);
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }, workerPath);
  assert.equal(blobState.ok, true, `blob worker failed: ${blobState.message ?? blobState.status}`);
  // Per-user mode has Settings; owner mode hides it and calls the proxy.
  await page.getByRole("button", { name: "Settings" }).click();
  if (await page.locator("#provider").count()) {
    await page.selectOption("#provider", "deepseek");
    await page.fill('input[aria-label="Model"]', "deepseek-chat");
    await page.press('input[aria-label="Model"]', "Tab");
    await page.fill('input[aria-label="AI key"]', "test-key");
    await page.press('input[aria-label="AI key"]', "Tab");
    await page.waitForSelector(".settings-status");
  }
  await page.getByRole("button", { name: "Close" }).click();

  await page.setInputFiles("#cv", {
    name: "jane.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Jane Doe\n\nEngineering leader with 19 years in platform teams. ".repeat(5)),
  });
  await page.waitForFunction(
    () => document.querySelector("#subtitle")?.textContent?.includes("jane.md"),
    { timeout: 30_000 },
  );

  // Consecutive interest labels keep focus in the text field and queue saves.
  const interestInput = page.locator("#interestInput");
  await interestInput.click();
  await page.keyboard.type("platform engineering,");
  await page.waitForFunction(
    () => document.querySelectorAll("#tokenField .tag").length === 1,
    null,
    { timeout: 15_000 },
  );
  assert.equal(await page.evaluate(() => document.activeElement?.id), "interestInput");
  await page.keyboard.type("developer tooling,");
  await page.waitForFunction(
    () => document.querySelectorAll("#tokenField .tag").length === 2,
    null,
    { timeout: 15_000 },
  );
  assert.equal(await page.evaluate(() => document.activeElement?.id), "interestInput");
  await page.waitForFunction(
    async () => {
      const state = await fetch("/api/state").then((response) => response.json());
      return (
        Array.isArray(state.interests) &&
        state.interests.includes("platform engineering") &&
        state.interests.includes("developer tooling")
      );
    },
    null,
    { timeout: 15_000 },
  );

  // Remote-abroad is an unchecked opt-in saved in the profile; verify it
  // survives a reload and can be turned back off through the web-worker route.
  const remoteAbroad = page.locator("#remote-abroad");
  await remoteAbroad.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await remoteAbroad.isChecked(), false, "remote-area preference is off by default");
  await remoteAbroad.click();
  await page.waitForFunction(
    async () => {
      const state = await fetch("/api/state").then((response) => response.json());
      return state.remoteAbroad === true;
    },
    null,
    { timeout: 15_000 },
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  const remoteAbroadAfterReload = page.locator("#remote-abroad");
  await remoteAbroadAfterReload.waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForFunction(
    () => (document.querySelector("#remote-abroad") as HTMLInputElement | null)?.checked === true,
    null,
    { timeout: 15_000 },
  );
  await remoteAbroadAfterReload.click();
  await page.waitForFunction(
    async () => {
      const state = await fetch("/api/state").then((response) => response.json());
      return state.remoteAbroad === false;
    },
    null,
    { timeout: 15_000 },
  );
  await page.waitForFunction(() => !(document.querySelector("#remote-abroad") as HTMLInputElement | null)?.disabled, null, {
    timeout: 15_000,
  });

  // Area chips go through the real web-worker /api/regions route; verify they
  // save, survive a reload, and clear again.
  const centerChip = page.getByRole("button", { name: "Center" });
  await centerChip.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await centerChip.getAttribute("aria-pressed"), "false");
  await centerChip.click();
  await page.waitForFunction(
    () => document.querySelector('.region-chip[aria-pressed="true"]')?.textContent?.trim() === "Center",
    null,
    { timeout: 15_000 },
  );
  // Wait for the worker to persist the selection before reloading.
  await page.waitForFunction(
    async () => {
      const state = await fetch("/api/state").then((response) => response.json());
      return state.regions?.includes("center");
    },
    null,
    { timeout: 15_000 },
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  const centerAfterReload = page.getByRole("button", { name: "Center" });
  await centerAfterReload.waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForFunction(
    () => document.querySelector('.region-chip[aria-pressed="true"]')?.textContent?.trim() === "Center",
    null,
    { timeout: 15_000 },
  );
  await centerAfterReload.click();
  await page.waitForFunction(
    () => document.querySelector('.region-chip[aria-pressed="true"]') === null,
    null,
    { timeout: 15_000 },
  );
  await page.waitForFunction(
    async () => {
      const state = await fetch("/api/state").then((response) => response.json());
      return Array.isArray(state.regions) && state.regions.length === 0;
    },
    null,
    { timeout: 15_000 },
  );

  // US is owner-debug only; in the owner/Debug smoke build the searchable
  // grouped state picker saves through the web-worker route and survives reload.
  await page.locator("#market").click();
  await page.getByRole("option", { name: /United States/ }).click();
  await page.waitForFunction(
    () => document.querySelector("#marketStatus")?.textContent?.includes("USD"),
    null,
    { timeout: 15_000 },
  );
  const regionTrigger = page.locator("#region-trigger");
  await regionTrigger.waitFor({ state: "visible", timeout: 20_000 });
  assert.match((await regionTrigger.textContent()) ?? "", /All areas/);
  await regionTrigger.click();
  const regionMenu = page.getByRole("dialog", { name: "Area" });
  await regionMenu.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await regionMenu.getByRole("checkbox").count(), 51);
  const regionSearch = regionMenu.getByRole("searchbox", { name: "Search areas" });
  await regionSearch.fill("cal");
  await page.waitForFunction(
    () => document.querySelectorAll('#region-menu input[type="checkbox"]').length === 1,
    null,
    { timeout: 15_000 },
  );
  assert.equal(await regionMenu.getByRole("checkbox", { name: "California", exact: true }).count(), 1);
  await regionSearch.fill("");
  await page.waitForFunction(
    () => document.querySelectorAll('#region-menu input[type="checkbox"]').length === 51,
    null,
    { timeout: 15_000 },
  );
  await regionMenu.getByRole("checkbox", { name: "California", exact: true }).click();
  await page.waitForFunction(
    async () => {
      const state = await fetch("/api/state").then((response) => response.json());
      return state.regions?.length === 1 && state.regions[0] === "ca";
    },
    null,
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: "Remove California", exact: true }).waitFor({
    state: "visible",
    timeout: 15_000,
  });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector("#region-menu") === null, null, {
    timeout: 15_000,
  });
  assert.match((await regionTrigger.textContent()) ?? "", /1 area selected/);
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".region-selected-chip")].some((chip) =>
        chip.textContent?.includes("California"),
      ),
    null,
    { timeout: 15_000 },
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  const triggerAfterReload = page.locator("#region-trigger");
  await triggerAfterReload.waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForFunction(
    () =>
      document.querySelector("#region-trigger")?.textContent?.includes("1 area selected") &&
      [...document.querySelectorAll(".region-selected-chip")].some((chip) =>
        chip.textContent?.includes("California"),
      ),
    null,
    { timeout: 15_000 },
  );
  await triggerAfterReload.click();
  const menuAfterReload = page.getByRole("dialog", { name: "Area" });
  await menuAfterReload.waitFor({ state: "visible", timeout: 15_000 });
  await menuAfterReload.getByRole("button", { name: "Select all West", exact: true }).click();
  await page.waitForFunction(
    async () => {
      const state = await fetch("/api/state").then((response) => response.json());
      return state.regions?.length === 13 && state.regions.includes("ca") && state.regions.includes("wy");
    },
    null,
    { timeout: 15_000 },
  );
  await menuAfterReload.getByRole("button", { name: "Clear West", exact: true }).click();
  await page.waitForFunction(
    async () => {
      const state = await fetch("/api/state").then((response) => response.json());
      return Array.isArray(state.regions) && state.regions.length === 0;
    },
    null,
    { timeout: 15_000 },
  );
  await page.waitForFunction(() => document.querySelectorAll(".region-selected-chip").length === 0, null, {
    timeout: 15_000,
  });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector("#region-menu") === null, null, {
    timeout: 15_000,
  });

  // Switch back to Israel for the scoring flow below.
  await page.locator("#market").click();
  await page.getByRole("option", { name: /^Israel/ }).click();
  await page.waitForFunction(
    () => document.querySelector("#marketStatus")?.textContent?.includes("ILS"),
    null,
    { timeout: 15_000 },
  );
  await page.getByRole("group", { name: "Area" }).waitFor({ state: "visible", timeout: 20_000 });

  // The site now requires a company list before Find jobs. Seed one board via
  // the operator/API route, then reload so the state sees it.
  await page.evaluate(async () => {
    await fetch("/api/discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://jobs.lever.co/example", name: "Example" }),
    });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => {
      const button = document.querySelector("#search") as HTMLButtonElement | null;
      return Boolean(button && !button.disabled);
    },
    { timeout: 30_000 },
  );

  await page.click("#search");
  await page.waitForFunction(
    () =>
      /1 collected · 1 checked · 1 scored/.test(
        document.querySelector("#searchStatus")?.textContent ?? "",
      ),
    null,
    { timeout: 90_000 },
  );

  await page.waitForSelector(".job", { timeout: 20_000 });
  const cards = await page.locator(".job").count();
  if (cards !== 1) throw new Error(`expected one match, saw ${cards}`);
  const score = (await page.locator(".job .score").first().textContent())?.trim();
  if (score !== "84%") throw new Error(`expected score 84%, saw ${score}`);
  const minFit = page.getByLabel("min fit");
  assert.equal(await minFit.inputValue(), "", "min fit stays blank at the 20% floor");
  assert.equal(await minFit.getAttribute("min"), "20");

  // Work-mode filters: Hybrid hides the remote posting, clearing it brings it back.
  const controls = page.locator(".controls");
  await controls.getByRole("button", { name: "Remote", exact: true }).waitFor({ state: "visible" });
  const hybridFilter = controls.getByRole("button", { name: "Hybrid", exact: true });
  await hybridFilter.click();
  await page.waitForFunction(() => window.location.search.includes("hybrid=1"));
  await page.waitForFunction(() => document.querySelectorAll(".job").length === 0, null, {
    timeout: 15_000,
  });
  await hybridFilter.click();
  await page.waitForFunction(() => !window.location.search.includes("hybrid="));
  await page.waitForSelector(".job", { timeout: 15_000 });

  await page.locator(".job button.skipped").first().click();
  await page.waitForSelector("[role=status]");
  await page.waitForFunction(
    () => document.querySelector("#hiddenSummary")?.textContent === "1 hidden",
    { timeout: 10_000 },
  );
  // The hidden search matches posting content, not only title/company.
  await page.locator("#hiddenSummary").click();
  await page.locator("#hiddenSearch").fill("typescript");
  await page.waitForFunction(() => document.querySelectorAll(".hidden-row").length === 1, null, {
    timeout: 15_000,
  });
  await page.waitForFunction(
    () => {
      const marks = Array.from(document.querySelectorAll(".hidden-row mark")).map((mark) =>
        (mark.textContent ?? "").toLowerCase(),
      );
      const context = document.querySelector(".hidden-row .hidden-context")?.textContent ?? "";
      return (
        marks.includes("typescript") &&
        context.includes("Platform engineering leadership role")
      );
    },
    null,
    { timeout: 15_000 },
  );

  await page.waitForTimeout(800);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#hiddenSummary");
  const hidden = (await page.locator("#hiddenSummary").textContent())?.trim();
  if (hidden !== "1 hidden") throw new Error(`the decision did not survive a reload: ${hidden}`);

  // A newly discovered board is due for collection even while existing boards
  // and feeds are fresh, so its posting forces a fresh scoring call for the
  // stop scenario below.
  await page.evaluate(async () => {
    await fetch("/api/discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://jobs.lever.co/example-two", name: "Example Two" }),
    });
  });

  // Stop: a slow model call must be cancelled, not waited out. The route holds
  // every scoring request for eight seconds; a stop that works finishes first.
  let slowScoring = true;
  const holdScoring = async (route: import("playwright").Route) => {
    const body = route.request().postData() ?? "";
    if (slowScoring && body.includes("# JOBS")) {
      await new Promise((resolve) => setTimeout(resolve, 8_000));
    }
    const content = contentFor(body);
    const deepseek = route.request().url().includes("api.deepseek.com");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        deepseek
          ? {
              choices: [{ message: { content }, finish_reason: "stop" }],
              usage: { prompt_tokens: 100, completion_tokens: 50 },
              model: "deepseek-chat",
            }
          : { text: content, model: "owner-model", tokensIn: 100, tokensOut: 50 },
      ),
    });
  };
  // Both key modes: per-user calls the provider, owner mode the proxy.
  await context.route("**/api/llm", holdScoring);
  await context.route("https://api.deepseek.com/**", holdScoring);

  await page.click("#search");
  // The filter line is logged immediately before the scoring call, which the
  // route holds open; a previous run's line must not be mistaken for this one.
  await page.waitForFunction(
    () => /evaluated/.test(document.querySelector("#searchStatus")?.textContent ?? ""),
    null,
    { timeout: 60_000 },
  );
  await page.waitForTimeout(300);
  const stopBegan = Date.now();
  await page.getByRole("button", { name: "Stop" }).click();
  await page.waitForFunction(
    () => /Stopped/.test(document.querySelector("#searchStatus")?.textContent ?? ""),
    null,
    { timeout: 5_000 },
  );
  const stopTook = Date.now() - stopBegan;
  if (stopTook > 5_000) throw new Error(`stopping took ${stopTook}ms`);
  slowScoring = false;

  // The engine really exited: a new run goes through and finishes.
  await page.click("#search");
  await page.waitForFunction(
    () => /scored/.test(document.querySelector("#searchStatus")?.textContent ?? ""),
    null,
    { timeout: 90_000 },
  );
  await page.waitForFunction(
    () => {
      const button = document.querySelector("#search") as HTMLButtonElement | null;
      return Boolean(button && !button.disabled) && !document.querySelector(".run-progress");
    },
    null,
    { timeout: 90_000 },
  );

  // Closing the tab mid-collection keeps completed batches on disk and the
  // next search resumes the remaining board instead of starting over.
  let releaseLastResumeBoard!: () => void;
  const lastResumeBoardGate = new Promise<void>((resolve) => {
    releaseLastResumeBoard = resolve;
  });
  let resume26Entered!: () => void;
  const resume26Started = new Promise<void>((resolve) => {
    resume26Entered = resolve;
  });
  let resumedFetches: string[] = [];
  let recordingResume = false;
  let heldResume26 = false;
  await context.route(
    /https:\/\/api\.lever\.co\/v0\/postings\/resume-/,
    async (route) => {
      const slug = new URL(route.request().url()).pathname.split("/").pop() ?? "";
      if (recordingResume) resumedFetches.push(slug);
      if (slug === "resume-26" && !heldResume26) {
        heldResume26 = true;
        resume26Entered();
        await lastResumeBoardGate;
      }
      try {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([
            {
              text: "Engineering Manager",
              categories: { location: "Tel Aviv" },
              hostedUrl: `https://jobs.lever.co/${slug}/1`,
              descriptionPlain: "Lead the team.",
              createdAt: 1767225600000,
            },
          ]),
        });
      } catch {
        /* the tab was closed before the held response */
      }
    },
  );
  await page.evaluate(async () => {
    for (let i = 1; i <= 26; i++) {
      const slug = `resume-${String(i).padStart(2, "0")}`;
      const response = await fetch("/api/discover", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: `https://jobs.lever.co/${slug}`,
          name: `Resume ${String(i).padStart(2, "0")}`,
        }),
      });
      if (!response.ok) throw new Error(`could not seed ${slug}: ${response.status}`);
    }
  });
  await page.click("#search");
  await page.waitForFunction(
    () => document.querySelector(".run-progress")?.textContent?.includes("25 of 26"),
    null,
    { timeout: 90_000 },
  );
  let resumeWait: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      resume26Started,
      new Promise<never>((_, reject) => {
        resumeWait = setTimeout(
          () => reject(new Error("the held resume-26 board request never started")),
          30_000,
        );
      }),
    ]);
  } finally {
    if (resumeWait) clearTimeout(resumeWait);
  }
  const midState = await page.evaluate(async () =>
    (await fetch("/api/state")).json() as Promise<{
      staleBoards: number;
      neverCollected: number;
      lastCollectionAt: string | null;
    }>,
  );
  if (midState.neverCollected !== 1 || midState.staleBoards !== 0) {
    throw new Error(`unexpected mid-run freshness: ${JSON.stringify(midState)}`);
  }
  if (!midState.lastCollectionAt) throw new Error("batch one did not record a collection time");
  await page.close();
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#search", { state: "attached" });
  await page.waitForFunction(
    () => {
      const button = document.querySelector("#search") as HTMLButtonElement | null;
      return Boolean(button && !button.disabled);
    },
    null,
    { timeout: 30_000 },
  );
  const reopened = await page.evaluate(async () =>
    (await fetch("/api/state")).json() as Promise<{ neverCollected: number; staleBoards: number }>,
  );
  if (reopened.neverCollected !== 1 || reopened.staleBoards !== 0) {
    throw new Error(`resume state did not survive reopen: ${JSON.stringify(reopened)}`);
  }
  recordingResume = true;
  try {
    await page.click("#search");
    await page.waitForFunction(
      async () => {
        const state = (await (await fetch("/api/state")).json()) as {
          neverCollected: number;
          staleBoards: number;
        };
        return state.neverCollected === 0 && state.staleBoards === 0;
      },
      null,
      { timeout: 90_000 },
    );
    await page.waitForFunction(
      () => !document.querySelector(".run-progress"),
      null,
      { timeout: 90_000 },
    );
    assert.deepEqual(
      resumedFetches,
      ["resume-26"],
      "the resumed search fetched only the remaining board",
    );
  } finally {
    releaseLastResumeBoard();
  }

  // A scan started from Settings closes the dialog, but not the run: progress
  // and Stop are page-level, and the status must report the result.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Refresh company list" }).click();
  await page.waitForSelector(".run-progress", { timeout: 20_000 });
  await page.waitForSelector(".run-progress", { state: "detached", timeout: 90_000 });
  await page.waitForFunction(
    () => /Discovery failed: Could not build the company list/.test(document.querySelector("#searchStatus")?.textContent ?? ""),
    null,
    { timeout: 30_000 },
  );

  // The reset wipes this browser: the CV is gone and the empty state is back.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Clear data" }).click();
  await page.getByRole("button", { name: "Clear everything" }).click();
  await page.waitForFunction(
    () => /find your next role/.test(document.querySelector("#subtitle")?.textContent ?? ""),
    null,
    { timeout: 60_000 },
  );
  await page.waitForFunction(
    () => /Add your CV to begin/.test(document.querySelector(".wizard h2")?.textContent ?? ""),
    null,
    { timeout: 10_000 },
  );

  // Mobile dialogs: generic LTR and RTL action alignment. Settings groups and
  // the nested reset confirmation must stack as full-width, aligned buttons.
  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobilePage = await mobileContext.newPage();
  const mobileErrors: string[] = [];
  mobilePage.on("pageerror", (error) => mobileErrors.push(String(error)));
  await mobilePage.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await mobilePage.waitForSelector("#search, #drop", { state: "attached" });
  await mobilePage.getByRole("button", { name: "Settings" }).click();
  await mobilePage.waitForSelector(".settings-dialog");
  await assertDialogActionsFillWidth(mobilePage);
  await mobilePage.getByRole("button", { name: "Clear data" }).click();
  await mobilePage.waitForSelector(".onboarding.reset");
  await assertDialogActionsFillWidth(mobilePage);
  await mobilePage.getByRole("button", { name: "Cancel" }).click();
  await mobilePage.getByRole("button", { name: "Close" }).click();

  await mobilePage.evaluate(() => localStorage.setItem("jobjade.locale.v1", "he"));
  await mobilePage.reload({ waitUntil: "domcontentloaded" });
  await mobilePage.waitForSelector("#search, #drop", { state: "attached" });
  assert.equal(await mobilePage.evaluate(() => document.documentElement.dir), "rtl");
  await mobilePage.getByRole("button", { name: "הגדרות" }).click();
  await mobilePage.waitForSelector(".settings-dialog");
  await assertDialogActionsFillWidth(mobilePage);
  await mobilePage.getByRole("button", { name: "נקה נתונים" }).click();
  await mobilePage.waitForSelector(".onboarding.reset");
  await assertDialogActionsFillWidth(mobilePage);
  if (mobileErrors.length) throw new Error(`mobile page errors: ${mobileErrors.join(" | ")}`);
  await mobileContext.close();

  if (pageErrors.length) throw new Error(`page errors: ${pageErrors.join(" | ")}`);
  console.log("web: settings, CV, area filter, field, run, stop, decision, reload, resume and reset are green");
} finally {
  await browser.close();
  server.kill("SIGTERM");
}
