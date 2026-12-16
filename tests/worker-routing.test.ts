import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { type Env } from "../src/worker/index.ts";

type AssetHandler = string | ((request: Request) => Response);

function assetEnv(routes: Record<string, AssetHandler>, extra: Partial<Env> = {}): {
  env: Env;
  seen: string[];
} {
  const seen: string[] = [];
  const env: Env = {
    ASSETS: {
      fetch: async (request: Request) => {
        const pathname = new URL(request.url).pathname;
        seen.push(pathname);
        const hit = routes[pathname];
        if (hit === undefined) return new Response("not found", { status: 404 });
        if (typeof hit === "function") return hit(request);
        return new Response(hit, {
          status: 200,
          headers: { "content-type": pathname.endsWith(".js") ? "text/javascript" : "text/html" },
        });
      },
    },
    ...extra,
  };
  return { env, seen };
}

const PAGE_ROUTES: Record<string, AssetHandler> = {
  "/": "<h1>JobJade</h1>",
  "/how-it-works/": "<h1>How it works</h1>",
  "/he/": '<html lang="he" dir="rtl">דף</html>',
  "/app/": '<div id="root">app</div>',
  "/app/index.html": '<div id="root">app index</div>',
  "/app/assets/index-abc.js": "console.log('app')",
  "/404.html": "<h1>That page is not here</h1>",
  "/site.css": "body{}",
  "/theme.js": "/* theme */",
  "/favicon-mirror.svg": "<svg/>",
  "/robots.txt": "User-agent: *\nAllow: /",
  "/sitemap.xml": "<urlset/>",
};

test("static landing pages are served with canonical cache headers", async () => {
  const { env } = assetEnv(PAGE_ROUTES);
  const response = await worker.fetch(new Request("https://jobjade.com/"), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "<h1>JobJade</h1>");
  assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(response.headers.get("x-robots-tag"), null, "the home page is indexable");
  assert.equal(response.headers.get("cross-origin-opener-policy"), null, "landing pages do not need isolation");
});

test("missing trailing slashes redirect permanently and keep the query", async () => {
  const { env, seen } = assetEnv(PAGE_ROUTES);
  for (const [input, expected] of [
    ["https://jobjade.com/how-it-works", "/how-it-works/"],
    ["https://jobjade.com/how-it-works?ref=docs", "/how-it-works/?ref=docs"],
    ["https://jobjade.com/he", "/he/"],
    ["https://jobjade.com/index.html", "/"],
    ["https://jobjade.com/app", "/app/"],
    ["https://jobjade.com/app/index.html", "/app/"],
  ] as const) {
    const response = await worker.fetch(new Request(input), env);
    assert.equal(response.status, 301, input);
    assert.equal(response.headers.get("location"), `https://jobjade.com${expected}`, input);
  }
  assert.deepEqual(seen, [], "redirects happen before touching assets");
});

test("the app shell is noindex, isolated and cached differently for hashed assets", async () => {
  const { env } = assetEnv(PAGE_ROUTES);
  const shell = await worker.fetch(new Request("https://jobjade.com/app/"), env);
  assert.equal(shell.status, 200);
  assert.equal(shell.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(shell.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(shell.headers.get("cross-origin-embedder-policy"), "require-corp");
  assert.equal(shell.headers.get("cache-control"), "public, max-age=0, must-revalidate");

  const asset = await worker.fetch(new Request("https://jobjade.com/app/assets/index-abc.js"), env);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
});

test("client routes under /app/ fall back to the app shell, missing files do not", async () => {
  const { env, seen } = assetEnv(PAGE_ROUTES);
  const route = await worker.fetch(new Request("https://jobjade.com/app/client/route"), env);
  assert.equal(route.status, 200);
  assert.equal(await route.text(), '<div id="root">app index</div>');
  assert.equal(route.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.deepEqual(seen, ["/app/client/route", "/app/index.html"]);

  seen.length = 0;
  const missing = await worker.fetch(new Request("https://jobjade.com/app/missing.js"), env);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.deepEqual(seen, ["/app/missing.js"], "a missing asset never gets the HTML shell");
});

test("unknown URLs return the real 404 page with status 404 and noindex", async () => {
  const { env, seen } = assetEnv(PAGE_ROUTES);
  const response = await worker.fetch(new Request("https://jobjade.com/not-a-page"), env);
  assert.equal(response.status, 404);
  assert.match(await response.text(), /That page is not here/);
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.deepEqual(seen, ["/not-a-page", "/404.html"]);
});

test("API routes stay JSON and noindex, and unknown API paths never touch assets", async () => {
  const { env, seen } = assetEnv(PAGE_ROUTES);
  const missing = await worker.fetch(new Request("https://jobjade.com/api/unknown"), env);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "not found" });
  assert.equal(missing.headers.get("x-robots-tag"), "noindex");
  assert.deepEqual(seen, []);

  const companies = await worker.fetch(new Request("https://jobjade.com/api/companies"), env);
  assert.equal(companies.status, 200);
  assert.deepEqual(await companies.json(), { payload: null, signature: null });
  assert.equal(companies.headers.get("x-robots-tag"), "noindex");

  const debug = await worker.fetch(new Request("https://jobjade.com/debug"), env);
  assert.equal(debug.status, 200);
  assert.equal(debug.headers.get("x-robots-tag"), "noindex");
  assert.equal(debug.headers.get("cache-control"), "no-store");
});

test("draft landing pages carry a noindex header; static assets are served normally", async () => {
  const { env } = assetEnv(PAGE_ROUTES);
  const he = await worker.fetch(new Request("https://jobjade.com/he/"), env);
  assert.equal(he.status, 200);
  assert.equal(he.headers.get("x-robots-tag"), "noindex, nofollow");

  const robots = await worker.fetch(new Request("https://jobjade.com/robots.txt"), env);
  assert.equal(robots.status, 200);
  assert.equal(robots.headers.get("x-robots-tag"), null);
  assert.equal(robots.headers.get("x-content-type-options"), "nosniff");

  const missingAsset = await worker.fetch(new Request("https://jobjade.com/missing.css"), env);
  assert.equal(missingAsset.status, 404);
  assert.match(await missingAsset.text(), /That page is not here/);
});

test("unversioned static CSS and theme.js revalidate; versioned URLs are immutable", async () => {
  const { env } = assetEnv(PAGE_ROUTES);
  const plain = await worker.fetch(new Request("https://jobjade.com/site.css"), env);
  assert.equal(plain.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  const versioned = await worker.fetch(new Request("https://jobjade.com/site.css?v=abc123"), env);
  assert.equal(versioned.headers.get("cache-control"), "public, max-age=31536000, immutable");
  const theme = await worker.fetch(new Request("https://jobjade.com/theme.js?v=abc123"), env);
  assert.equal(theme.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(theme.headers.get("x-robots-tag"), null);
});

test("plain HTTP on a production host redirects to HTTPS", async () => {
  const { env } = assetEnv(PAGE_ROUTES);
  const response = await worker.fetch(new Request("http://jobjade.com/how-it-works/"), env);
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), "https://jobjade.com/how-it-works/");
});
