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

test("static _headers file mirrors every shared security header exactly", () => {
  const headers = readFileSync(new URL("../src/web/public/_headers", import.meta.url), "utf8");
  for (const [name, value] of Object.entries({ ...SECURITY_HEADERS, ...API_HEADERS })) {
    assert.ok(headers.includes(`${name}: ${value}`), `_headers missing exact ${name}`);
  }
  assert.match(CONTENT_SECURITY_POLICY, /'wasm-unsafe-eval'/);
  assert.equal(APP_ISOLATION_HEADERS["Cross-Origin-Opener-Policy"], "same-origin");
});
