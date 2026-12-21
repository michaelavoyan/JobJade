import { test } from "node:test";
import assert from "node:assert/strict";
import * as discovery from "../src/engine/discovery.ts";

test("search providers are removed from the engine", () => {
  assert.equal("search" in discovery, false);
  assert.equal("searchConfigured" in discovery, false);
  assert.equal("discoverCompanies" in discovery, false);
  assert.equal("buildQueries" in discovery, false);
});
