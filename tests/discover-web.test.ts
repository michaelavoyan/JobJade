import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

test("the search-based discover-web command is removed", () => {
  const result = spawnSync(process.execPath, ["src/cli.ts", "discover-web", "--bands", "1-20"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.notEqual(result.status, 0);
  assert.match(String(result.stderr), /unknown command "discover-web"/);
});
