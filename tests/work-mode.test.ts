import { test } from "node:test";
import assert from "node:assert/strict";
import { workMode, workModeLabel } from "../src/shared/work-mode.ts";

test("work mode prefers remote and otherwise gives hybrid or none", () => {
  assert.equal(workMode({ remote: false, hybrid: false }), null);
  assert.equal(workMode({ remote: true, hybrid: false }), "remote");
  assert.equal(workMode({ remote: false, hybrid: true }), "hybrid");
  assert.equal(workMode({ remote: true, hybrid: true }), "remote");
  assert.equal(workModeLabel({ remote: false, hybrid: false }), null);
  assert.equal(workModeLabel({ remote: true, hybrid: false }), "Remote");
  assert.equal(workModeLabel({ remote: false, hybrid: true }), "Hybrid");
  assert.equal(workModeLabel({ remote: true, hybrid: true }), "Remote");
});
