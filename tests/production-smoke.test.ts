import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertGetMethod,
  blockedProductionRequest,
  checkCompanyIndexPayload,
  PRODUCTION_ORIGIN,
  resolveMaxIndexAgeHours,
  resolveProductionOrigin,
} from "../scripts/production-smoke-lib.ts";

test("production smoke pins the canonical HTTPS origin and root path", () => {
  assert.equal(resolveProductionOrigin(), PRODUCTION_ORIGIN);
  assert.equal(resolveProductionOrigin("https://jobjade.com/"), "https://jobjade.com");
  for (const bad of [
    "http://jobjade.com",
    "https://www.jobjade.com",
    "https://example.com",
    "https://jobjade.com/guides/",
    "https://jobjade.com?x=1",
    "https://jobjade.com#frag",
    "https://user:pass@jobjade.com",
    "https://jobjade.com:8443",
    "not-a-url",
  ]) {
    assert.throws(() => resolveProductionOrigin(bad), /PRODUCTION_URL must be/, bad);
  }
});

test("production smoke only allows GET methods and valid index age bounds", () => {
  assert.doesNotThrow(() => assertGetMethod());
  assert.doesNotThrow(() => assertGetMethod("GET"));
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.throws(() => assertGetMethod(method), /only allows GET/);
  }
  assert.equal(resolveMaxIndexAgeHours(), 192);
  assert.equal(resolveMaxIndexAgeHours("48"), 48);
  for (const bad of ["0", "-1", "abc", "Infinity", "NaN"]) {
    assert.throws(() => resolveMaxIndexAgeHours(bad), /positive number/, bad);
  }
});

test("production smoke browser guard allows only safe same-origin GETs", () => {
  const baseOrigin = PRODUCTION_ORIGIN;
  for (const url of [
    "https://jobjade.com/",
    "https://jobjade.com/guides/",
    "https://jobjade.com/api/health",
    "https://jobjade.com/api/geo",
    "https://jobjade.com/api/companies?market=IL",
  ]) {
    assert.equal(blockedProductionRequest({ url, method: "GET", baseOrigin }), null, url);
  }
  for (const url of [
    "https://jobjade.com/api/analytics",
    "https://jobjade.com/api/llm",
    "https://jobjade.com/api/adzuna",
    "https://jobjade.com/api/jooble",
    "https://jobjade.com/api/usajobs?keyword=x&page=1",
    "https://jobjade.com/api/ats",
    "https://jobjade.com/api/search",
  ]) {
    assert.match(blockedProductionRequest({ url, method: "GET", baseOrigin }) ?? "", /blocked API/, url);
  }
  assert.match(
    blockedProductionRequest({ url: "https://jobjade.com/", method: "POST", baseOrigin }) ?? "",
    /^POST/,
  );
  assert.match(
    blockedProductionRequest({ url: "https://example.com/", method: "GET", baseOrigin }) ?? "",
    /off-origin/,
  );
  assert.match(
    blockedProductionRequest({ url: "://bad", method: "GET", baseOrigin }) ?? "",
    /invalid URL/,
  );
});

test("production smoke validates signed index payloads and freshness", () => {
  const now = Date.parse("2026-12-26T12:00:00.000Z");
  const fresh = JSON.stringify({
    version: 2,
    market: "IL",
    builtAt: "2026-12-26T00:00:00.000Z",
    boards: [{ ats: "lever", ident: "example" }],
  });
  assert.equal(checkCompanyIndexPayload(fresh, "IL", 192, now).ok, true);
  assert.equal(checkCompanyIndexPayload(fresh, "US", 192, now).ok, false);
  assert.equal(checkCompanyIndexPayload(fresh, "IL", 6, now).ok, false);
  assert.equal(
    checkCompanyIndexPayload(
      JSON.stringify({ version: 1, market: "IL", builtAt: "2026-12-26T00:00:00.000Z", boards: [{}] }),
      "IL",
      192,
      now,
    ).ok,
    false,
  );
  assert.equal(
    checkCompanyIndexPayload(
      JSON.stringify({ version: 2, market: "IL", builtAt: "2026-12-26T00:00:00.000Z", boards: [] }),
      "IL",
      192,
      now,
    ).ok,
    false,
  );
  assert.equal(checkCompanyIndexPayload("not json", "IL", 192, now).ok, false);
  assert.equal(
    checkCompanyIndexPayload(
      JSON.stringify({ version: 2, market: "IL", builtAt: "not-a-date", boards: [{}] }),
      "IL",
      192,
      now,
    ).ok,
    false,
  );
});
