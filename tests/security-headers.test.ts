import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { type Env } from "../src/worker/index.ts";
import { API_HEADERS, APP_ISOLATION_HEADERS, CONTENT_SECURITY_POLICY, SECURITY_HEADERS } from "../src/shared/security-headers.ts";

function env(): Env {
  return { ASSETS: { fetch: async () => new Response("asset", { status: 200 }) } };
}

test("app and API responses carry CSP, frame, HSTS and nosniff headers", async () => {
  const app = await worker.fetch(new Request("https://jobjade.com/"), env());
  assert.equal(app.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
  assert.match(app.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(app.headers.get("x-frame-options"), "DENY");
  assert.match(app.headers.get("strict-transport-security") ?? "", /max-age=63072000/);
  assert.equal(app.headers.get("x-content-type-options"), "nosniff");
  assert.equal(app.headers.get("cross-origin-opener-policy"), "same-origin");

  const api = await worker.fetch(new Request("https://jobjade.com/api/health"), env());
  assert.equal(api.headers.get("x-content-type-options"), "nosniff");
  assert.match(api.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.match(api.headers.get("strict-transport-security") ?? "", /max-age=63072000/);
});

function parseHeadersFile(text: string): Map<string, Map<string, string>> {
  const blocks = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!raw.startsWith(" ")) {
      current = new Map();
      blocks.set(line.trim(), current);
      continue;
    }
    if (!current) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    current.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  return blocks;
}

test("static _headers file mirrors every shared security header by block", () => {
  const text = readFileSync(new URL("../src/web/public/_headers", import.meta.url), "utf8");
  const blocks = parseHeadersFile(text);
  const all = blocks.get("/*");
  const api = blocks.get("/api/*");
  const root = blocks.get("/");
  const assets = blocks.get("/assets/*");
  assert.ok(all && api && root && assets, "expected header blocks");
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(all.get(name), value, `/* missing exact ${name}`);
  }
  for (const [name, value] of Object.entries(API_HEADERS)) {
    assert.equal(api.get(name), value, `/api/* missing exact ${name}`);
  }
  for (const [name, value] of Object.entries(APP_ISOLATION_HEADERS)) {
    assert.equal(root.get(name), value, `/ missing exact ${name}`);
    assert.equal(assets.get(name), value, `/assets/* missing exact ${name}`);
  }
  assert.match(all.get("Content-Security-Policy") ?? "", /'wasm-unsafe-eval'/);
  assert.match(CONTENT_SECURITY_POLICY, /'wasm-unsafe-eval'/);
  assert.match(all.get("Content-Security-Policy") ?? "", /https:\/\/\*\.supabase\.co/);
  assert.match(all.get("Content-Security-Policy") ?? "", /https:\/\/\*\.comeet\.com/);
  assert.equal(APP_ISOLATION_HEADERS["Cross-Origin-Opener-Policy"], "same-origin");
});
