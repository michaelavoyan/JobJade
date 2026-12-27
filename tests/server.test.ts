import { test } from "node:test";
import assert from "node:assert/strict";
import {
  API_ROUTES,
  RUN_ACTIONS,
  apiRoute,
  isRunAction,
} from "../src/shared/api-routes.ts";

test("the canonical route contract has unique method/path pairs", () => {
  const keys = API_ROUTES.map((route) => `${route.method} ${route.path}`);
  assert.equal(new Set(keys).size, keys.length);
  for (const path of [
    "/api/state",
    "/api/settings",
    "/api/export",
    "/api/import",
    "/api/cv",
    "/api/companies/sync",
    "/api/run",
  ]) {
    assert.ok(API_ROUTES.some((route) => route.path === path), `${path} is in the contract`);
  }
});

test("body kinds describe how each adapter reads the request", () => {
  assert.equal(apiRoute("GET", "/api/export")?.kind, "download");
  assert.equal(apiRoute("GET", "/api/run")?.kind, "stream");
  assert.equal(apiRoute("POST", "/api/import")?.kind, "raw");
  assert.equal(apiRoute("POST", "/api/cv")?.kind, "raw");
  assert.equal(apiRoute("POST", "/api/settings")?.kind, "json");
  assert.equal(apiRoute("POST", "/api/settings")?.method, "POST");
  assert.equal(apiRoute("GET", "/api/settings")?.method, "GET");
  assert.equal(apiRoute("POST", "/api/state"), undefined);
});

test("only the three UI run actions are allowed", () => {
  assert.deepEqual([...RUN_ACTIONS], ["scan", "follow", "run"]);
  for (const action of RUN_ACTIONS) assert.equal(isRunAction(action), true);
});

test("unknown actions and shell metacharacters never reach a run", () => {
  for (const value of [
    "rm -rf /",
    "discover-web",
    "profile",
    "run; rm -rf /",
    "collect",
    "stats",
    "eval",
    "init",
  ]) {
    assert.equal(isRunAction(value), false, value);
  }
});
