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
  "/": () =>
    new Response('<div id="root">app</div>', {
      status: 200,
      headers: { "content-type": "text/html", "x-robots-tag": "noindex, nofollow" },
    }),
  "/index.html": '<div id="root">app index</div>',
  "/assets/index-abc.js": "console.log('app')",
  "/guides/": "<h1>Job search guides</h1>",
  "/en/": '<html lang="en" dir="ltr">landing</html>',
  "/he/": '<html lang="he" dir="rtl">דף</html>',
  "/ru/": '<html lang="ru" dir="ltr">страница</html>',
  "/ka/": '<html lang="ka" dir="ltr">გვერდი</html>',
  "/404.html": "<h1>That page is not here</h1>",
  "/site.css": "body{}",
  "/theme.js": "/* theme */",
  "/favicon-mirror.svg": "<svg/>",
  "/robots.txt": "User-agent: *\nAllow: /",
  "/sitemap.xml": "<urlset/>",
};

test("static docs pages are served with canonical cache headers and are indexable", async () => {
  const { env } = assetEnv(PAGE_ROUTES);
  const response = await worker.fetch(new Request("https://jobjade.com/guides/"), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "<h1>Job search guides</h1>");
  assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(response.headers.get("x-robots-tag"), null, "docs pages are indexable");
  assert.equal(response.headers.get("cross-origin-opener-policy"), null, "docs pages do not need isolation");
});

test("missing trailing slashes redirect permanently and keep the query", async () => {
  const { env, seen } = assetEnv(PAGE_ROUTES);
  for (const [input, expected] of [
    ["https://jobjade.com/how-it-works", "/"],
    ["https://jobjade.com/how-it-works/", "/"],
    ["https://jobjade.com/how-it-works?ref=docs", "/?ref=docs"],
    ["https://jobjade.com/about", "/"],
    ["https://jobjade.com/about/", "/"],
    ["https://jobjade.com/privacy", "/"],
    ["https://jobjade.com/privacy/", "/"],
    ["https://jobjade.com/terms", "/"],
    ["https://jobjade.com/terms/", "/"],
    ["https://jobjade.com/guides", "/guides/"],
    ["https://jobjade.com/en", "/en/"],
    ["https://jobjade.com/he", "/he/"],
    ["https://jobjade.com/index.html", "/"],
    ["https://jobjade.com/app", "/"],
    ["https://jobjade.com/app/", "/"],
    ["https://jobjade.com/app/index.html", "/"],
    ["https://jobjade.com/app/?q=dev", "/?q=dev"],
    ["https://jobjade.com/app/how-it-works/", "/"],
    ["https://jobjade.com/app/about/", "/"],
    ["https://jobjade.com/app/privacy/", "/"],
    ["https://jobjade.com/app/terms/", "/"],
  ] as const) {
    const response = await worker.fetch(new Request(input), env);
    assert.equal(response.status, 301, input);
    assert.equal(response.headers.get("location"), `https://jobjade.com${expected}`, input);
  }
  assert.deepEqual(seen, [], "redirects happen before touching assets");
});

test("the root app shell is noindex, isolated, and hashed assets are immutable", async () => {
  const { env } = assetEnv(PAGE_ROUTES);
  const shell = await worker.fetch(new Request("https://jobjade.com/"), env);
  assert.equal(shell.status, 200);
  assert.equal(await shell.text(), '<div id="root">app</div>');
  assert.equal(shell.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(shell.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(shell.headers.get("cross-origin-embedder-policy"), "require-corp");
  assert.equal(shell.headers.get("cache-control"), "public, max-age=0, must-revalidate");

  const asset = await worker.fetch(new Request("https://jobjade.com/assets/index-abc.js"), env);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");

  const linkedin = await worker.fetch(
    new Request("https://jobjade.com/", { headers: { "user-agent": "LinkedInBot/1.0" } }),
    env,
  );
  assert.equal(linkedin.status, 200);
  assert.equal(linkedin.headers.get("x-robots-tag"), null, "social preview crawlers can read the root metadata");
  const google = await worker.fetch(
    new Request("https://jobjade.com/", { headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" } }),
    env,
  );
  assert.equal(google.headers.get("x-robots-tag"), "noindex, nofollow", "search engines still see noindex");
});

test("a missing root index falls back to /index.html; unknown paths stay 404", async () => {
  const { env, seen } = assetEnv({ "/index.html": PAGE_ROUTES["/index.html"], "/404.html": PAGE_ROUTES["/404.html"] });
  const root = await worker.fetch(new Request("https://jobjade.com/"), env);
  assert.equal(root.status, 200);
  assert.equal(await root.text(), '<div id="root">app index</div>');
  assert.equal(root.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.deepEqual(seen, ["/", "/index.html"]);

  const missing = await worker.fetch(new Request("https://jobjade.com/missing.js"), env);
  assert.equal(missing.status, 404);
  assert.deepEqual(seen, ["/", "/index.html", "/missing.js", "/404.html"]);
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

test("landing pages are indexable; static assets are served normally", async () => {
  const { env } = assetEnv(PAGE_ROUTES);
  for (const path of ["/en/", "/he/", "/ru/", "/ka/"]) {
    const response = await worker.fetch(new Request(`https://jobjade.com${path}`), env);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("x-robots-tag"), null, `${path} is indexable`);
  }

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
  const response = await worker.fetch(new Request("http://jobjade.com/guides/"), env);
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), "https://jobjade.com/guides/");
});

test("the company index is served per market with a legacy IL fallback", async () => {
  const objects: Record<string, string> = {
    "companies/il/current.json": JSON.stringify({ payload: "IL", signature: "il" }),
    "companies/us/current.json": JSON.stringify({ payload: "US", signature: "us" }),
  };
  const env: Env = {
    ASSETS: { fetch: async () => new Response("asset") },
    COMPANIES: { get: async (key: string) => (objects[key] ? { text: async () => objects[key] } : null) },
  };
  const il = await worker.fetch(new Request("https://jobjade.com/api/companies?market=IL"), env);
  assert.deepEqual(await il.json(), { payload: "IL", signature: "il" });
  const us = await worker.fetch(new Request("https://jobjade.com/api/companies?market=us"), env);
  assert.deepEqual(await us.json(), { payload: "US", signature: "us" });
  const unknown = await worker.fetch(new Request("https://jobjade.com/api/companies?market=FR"), env);
  assert.deepEqual(await unknown.json(), { payload: null, signature: null });
  // An older bucket with only the root key still serves Israel.
  const legacy: Env = {
    ...env,
    COMPANIES: { get: async (key: string) => (key === "companies/current.json" ? { text: async () => '{"payload":"old","signature":"s"}' } : null) },
  };
  const old = await worker.fetch(new Request("https://jobjade.com/api/companies"), legacy);
  assert.deepEqual(await old.json(), { payload: "old", signature: "s" });
});
