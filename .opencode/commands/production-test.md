---
description: Run a fresh read-only production smoke test of jobjade.com
agent: production-tester
subagent: true
---

Test production functionality read-only.

Scope / task: $ARGUMENTS

Run the repository production checks and never mutate production or spend
provider quota. Return `PASS`, `FAIL`, or `NEEDS_INFO` with evidence.
