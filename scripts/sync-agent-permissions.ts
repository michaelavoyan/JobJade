/**
 * Regenerate `.opencode/agents/*.md` permissions from scripts/agent-policy.ts.
 * Pass `--check` in CI/tests to fail when any agent file drifts.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AGENT_NAMES, updateAgentFile } from "./agent-policy.ts";

const ROOT = resolve(import.meta.dirname, "..");
const agentsDir = join(ROOT, ".opencode", "agents");
const check = process.argv.includes("--check");

let drift = false;
for (const agent of AGENT_NAMES) {
  const path = join(agentsDir, `${agent}.md`);
  const before = readFileSync(path, "utf8");
  const after = updateAgentFile(before, agent);
  if (after === before) continue;
  drift = true;
  if (check) {
    console.error(`${agent}: permissions drifted from scripts/agent-policy.ts`);
  } else {
    writeFileSync(path, after);
    console.log(`updated ${agent}`);
  }
}
if (check && drift) process.exit(1);
