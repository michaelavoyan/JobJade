import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { type Env } from "../src/worker/index.ts";
import { CONTENT_SECURITY_POLICY } from "../src/shared/security-headers.ts";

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

test("static _headers file mirrors the CSP and frame/HSTS headers", () => {
  const headers = readFileSync("src/web/public/_headers", "utf8");
  assert.match(headers, /X-Frame-Options: DENY/);
  assert.match(headers, /Strict-Transport-Security: max-age=63072000/);
  assert.match(headers, /Content-Security-Policy: default-src 'self'/);
  assert.match(headers, /frame-ancestors 'none'/);
});
