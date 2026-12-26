/**
 * Read-only production smoke check for the live JobJade site.
 *
 * Verifies public routes, headers, redirects, metadata, signed company
 * indexes, API contracts and the browser UI shell. It never uploads a CV,
 * enters keys, starts a run or sends mutating/paid requests.
 *
 * Fixed origin: https://jobjade.com (PRODUCTION_URL must match it).
 * Browser mode assumes automatic Cloudflare Web Analytics injection is
 * disabled; edge-injected third-party scripts are blocked and fail the check.
 * Usage: node scripts/production-smoke.ts [--no-browser]
 */
import { chromium, type Page } from "playwright";
import { CANONICAL_ORIGIN, INDEXABLE_PATHS } from "../src/shared/seo-routes.ts";

const PRODUCTION_ORIGIN = CANONICAL_ORIGIN;
const configuredBase = (process.env.PRODUCTION_URL ?? PRODUCTION_ORIGIN).replace(/\/+$/, "");
let parsedBase: URL;
try {
  parsedBase = new URL(configuredBase);
} catch {
  throw new Error(`PRODUCTION_URL must be ${PRODUCTION_ORIGIN}`);
}
if (parsedBase.protocol !== "https:" || parsedBase.origin !== PRODUCTION_ORIGIN) {
  throw new Error(`PRODUCTION_URL must be ${PRODUCTION_ORIGIN}`);
}
const base = parsedBase.origin;
const noBrowser = process.argv.includes("--no-browser");
const maxIndexAgeHours = Number(process.env.MAX_INDEX_AGE_HOURS ?? "192");
if (!Number.isFinite(maxIndexAgeHours) || maxIndexAgeHours <= 0) {
  throw new Error("MAX_INDEX_AGE_HOURS must be a positive number");
}

interface Result {
  name: string;
  ok: boolean;
  detail: string;
}

const results: Result[] = [];

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "ok" : "FAIL"} ${name}: ${detail}`);
}

async function get(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  if (method !== "GET") throw new Error("production-smoke only allows GET requests");
  return fetch(`${base}${path}`, {
    ...init,
    redirect: "manual",
    method: "GET",
    headers: {
      accept: "text/html,application/json;q=0.9,*/*;q=0.8",
      "user-agent": "jobjade-production-smoke/1.0",
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
}

async function checkRoot(): Promise<void> {
  try {
    const res = await get("/");
    const body = await res.text();
    const headersOk =
      (res.headers.get("x-robots-tag") ?? "").includes("noindex") &&
      res.headers.get("cross-origin-opener-policy") === "same-origin" &&
      res.headers.get("cross-origin-embedder-policy") === "require-corp";
    const bodyOk = body.includes('<div id="root">') && /theme\.js\?v=[a-f0-9]{10}/.test(body);
    record("root", res.status === 200 && headersOk && bodyOk, `status=${res.status} headers=${headersOk} body=${bodyOk}`);
  } catch (error) {
    record("root", false, (error as Error).message);
  }
}

async function checkHealth(): Promise<void> {
  try {
    const res = await get("/api/health");
    const body = (await res.json().catch(() => null)) as { ok?: unknown; release?: unknown } | null;
    const ok =
      res.status === 200 &&
      body?.ok === true &&
      typeof body.release === "string" &&
      body.release.length > 0 &&
      res.headers.get("cache-control") === "no-store";
    record("health", ok, `status=${res.status} release=${String(body?.release ?? "none")}`);
  } catch (error) {
    record("health", false, (error as Error).message);
  }
}

async function checkGeo(): Promise<void> {
  try {
    const res = await get("/api/geo");
    const body = (await res.json().catch(() => null)) as { country?: unknown } | null;
    const countryOk = body?.country === null || (typeof body?.country === "string" && /^[A-Z]{2}$/.test(body.country));
    record("geo", res.status === 200 && countryOk, `status=${res.status} country=${String(body?.country ?? "none")}`);
  } catch (error) {
    record("geo", false, (error as Error).message);
  }
}

async function checkIndex(market: "IL" | "US"): Promise<void> {
  try {
    const res = await get(`/api/companies?market=${market}`);
    const body = (await res.json().catch(() => null)) as { payload?: unknown; signature?: unknown } | null;
    const payload = typeof body?.payload === "string" ? body.payload : "";
    const signature = typeof body?.signature === "string" ? body.signature : "";
    let ok = res.status === 200 && Boolean(payload && signature);
    let detail = `status=${res.status}`;
    if (ok) {
      const index = JSON.parse(payload) as { version?: unknown; market?: unknown; builtAt?: unknown; boards?: unknown };
      const builtAt = typeof index.builtAt === "string" ? Date.parse(index.builtAt) : NaN;
      const boards = Array.isArray(index.boards) ? index.boards.length : 0;
      const ageHours = Number.isFinite(builtAt) ? (Date.now() - builtAt) / 3_600_000 : Infinity;
      ok =
        index.version === 2 &&
        index.market === market &&
        boards > 0 &&
        Number.isFinite(ageHours) &&
        ageHours <= maxIndexAgeHours;
      detail += ` market=${String(index.market ?? "none")} boards=${boards} ageHours=${Number.isFinite(ageHours) ? ageHours.toFixed(1) : "invalid"} maxHours=${maxIndexAgeHours}`;
    }
    record(`company-index-${market}`, ok, detail);
  } catch (error) {
    record(`company-index-${market}`, false, (error as Error).message);
  }
}

async function checkStaticPages(): Promise<void> {
  for (const path of INDEXABLE_PATHS) {
    try {
      const res = await get(path);
      const body = await res.text();
      const expected =
        path.startsWith("/he/")
          ? { lang: "he", dir: "rtl" }
          : path.startsWith("/ru/")
            ? { lang: "ru", dir: "ltr" }
            : path.startsWith("/ka/")
              ? { lang: "ka", dir: "ltr" }
              : { lang: "en", dir: "ltr" };
      const htmlOk =
        body.includes(`<html lang="${expected.lang}" dir="${expected.dir}">`) &&
        /<meta name="robots" content="index,follow,max-image-preview:large">/.test(body);
      record(`page ${path}`, res.status === 200 && htmlOk, `status=${res.status} html=${htmlOk}`);
    } catch (error) {
      record(`page ${path}`, false, (error as Error).message);
    }
  }
}

async function checkMetadata(): Promise<void> {
  try {
    const robots = await get("/robots.txt");
    const robotsText = await robots.text();
    const robotsOk =
      robots.status === 200 &&
      robotsText.includes("Disallow: /api/") &&
      robotsText.includes(`Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`);
    record("robots", robotsOk, `status=${robots.status}`);

    const sitemap = await get("/sitemap.xml");
    const sitemapText = await sitemap.text();
    const missing = INDEXABLE_PATHS.filter((path) => !sitemapText.includes(`<loc>${CANONICAL_ORIGIN}${path}</loc>`));
    const excludesRoot = !sitemapText.includes(`<loc>${CANONICAL_ORIGIN}/</loc>`) && !sitemapText.includes("/app/");
    record(
      "sitemap",
      sitemap.status === 200 && missing.length === 0 && excludesRoot,
      `status=${sitemap.status} missing=${missing.join(",") || "none"} excludesRoot=${excludesRoot}`,
    );

    const manifest = await get("/manifest.webmanifest");
    const manifestJson = (await manifest.json().catch(() => null)) as { name?: unknown } | null;
    record(
      "manifest",
      manifest.status === 200 && typeof manifestJson?.name === "string" && manifestJson.name.includes("JobJade"),
      `status=${manifest.status} name=${String(manifestJson?.name ?? "none")}`,
    );
  } catch (error) {
    record("metadata", false, (error as Error).message);
  }
}

async function checkRedirectsAnd404(): Promise<void> {
  const redirects = ["/app", "/app/", "/app/index.html", "/how-it-works/", "/about/", "/privacy/", "/terms/"];
  for (const path of redirects) {
    try {
      const res = await get(path);
      const location = res.headers.get("location") ?? "";
      const toRoot = location === "/" || location === `${CANONICAL_ORIGIN}/` || location === `${base}/`;
      record(`redirect ${path}`, res.status === 301 && toRoot, `status=${res.status} location=${location || "none"}`);
    } catch (error) {
      record(`redirect ${path}`, false, (error as Error).message);
    }
  }
  try {
    const res = await get("/not-a-real-page-production-smoke");
    const body = await res.text();
    record("404", res.status === 404 && body.includes("That page is not here"), `status=${res.status}`);
  } catch (error) {
    record("404", false, (error as Error).message);
  }
}

async function checkApiContracts(): Promise<void> {
  try {
    const analytics = await get("/api/analytics");
    const analyticsOk =
      analytics.status === 405 && (analytics.headers.get("content-type") ?? "").includes("application/json");
    record("analytics-contract", analyticsOk, `status=${analytics.status}`);

    const removed = await get("/api/search");
    record("search-removed", removed.status === 404, `status=${removed.status}`);
  } catch (error) {
    record("api-contracts", false, (error as Error).message);
  }
}

async function checkBrowserUi(): Promise<void> {
  if (noBrowser) {
    console.log("skip browser: --no-browser");
    return;
  }
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(() => {
      const g = globalThis as unknown as {
        navigator?: Record<string, unknown>;
        doNotTrack?: string;
      };
      const nav = g.navigator;
      if (nav) {
        Object.defineProperty(nav, "doNotTrack", { get: () => "1", configurable: true });
        Object.defineProperty(nav, "msDoNotTrack", { get: () => "1", configurable: true });
        Object.defineProperty(nav, "globalPrivacyControl", { get: () => true, configurable: true });
      }
      Object.defineProperty(g, "doNotTrack", { get: () => "1", configurable: true });
    });
    const baseOrigin = new URL(base).origin;
    const blockedRequests: string[] = [];
    const blockedPaths = new Set(["/api/analytics", "/api/llm", "/api/adzuna", "/api/jooble"]);
    await context.route("**/*", async (route) => {
      const request = route.request();
      let target: URL;
      try {
        target = new URL(request.url());
      } catch {
        blockedRequests.push(`${request.method()} ${request.url()}`);
        await route.abort();
        return;
      }
      if (
        request.method() !== "GET" ||
        target.origin !== baseOrigin ||
        blockedPaths.has(target.pathname)
      ) {
        blockedRequests.push(`${request.method()} ${request.url()}`);
        await route.abort();
        return;
      }
      await route.continue();
    });
    const wsContext = context as unknown as {
      routeWebSocket?: (
        url: string,
        handler: (ws: { url(): string; close(): void }) => void,
      ) => Promise<void>;
    };
    if (wsContext.routeWebSocket) {
      await wsContext.routeWebSocket("**/*", (ws) => {
        blockedRequests.push(`WS ${ws.url()}`);
        ws.close();
      });
    }
    const page: Page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    const response = await page.goto(`${base}/`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector("#search, #drop", { state: "attached", timeout: 45_000 });
    const steps = await page.locator(".guide-inline .guide-flow-step").count();
    const autoDialogs = await page.getByRole("dialog").count();
    record("browser-root", response?.status() === 200, `status=${response?.status() ?? "none"}`);
    record("browser-guide", steps === 4 && autoDialogs === 0, `steps=${steps} autoDialogs=${autoDialogs}`);

    await page.getByRole("button", { name: "Settings" }).click();
    await page.waitForSelector(".settings-dialog", { timeout: 15_000 });
    const settingsTitle = await page.locator(".settings-dialog h2").innerText();
    record("browser-settings", settingsTitle.includes("Settings"), `title=${settingsTitle}`);
    await page.getByRole("button", { name: "Close" }).click();
    record(
      "browser-network-safety",
      blockedRequests.length === 0,
      blockedRequests.length ? blockedRequests.slice(0, 5).join(" | ") : "no blocked requests",
    );
    record("browser-errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | ") || "none");
    await context.close();
  } catch (error) {
    record("browser", false, (error as Error).message);
  } finally {
    await browser?.close();
  }
}

await checkRoot();
await checkHealth();
await checkGeo();
await checkIndex("IL");
await checkIndex("US");
await checkStaticPages();
await checkMetadata();
await checkRedirectsAnd404();
await checkApiContracts();
await checkBrowserUi();

const failed = results.filter((result) => !result.ok);
if (failed.length) {
  console.error(`production smoke failed (${failed.length}/${results.length}): ${failed.map((f) => f.name).join(", ")}`);
  process.exit(1);
}
console.log(`production smoke green (${results.length}/${results.length})`);
