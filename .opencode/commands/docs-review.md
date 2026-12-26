---
description: Run a fresh local documentation review
agent: docs-reviewer
subagent: true
---

Perform a local documentation accuracy and consistency review.

Scope / task: $ARGUMENTS

Verify docs against the actual code, tests, workflows and decisions. Return
`APPROVE`, `REQUEST_CHANGES`, or `NEEDS_INFO` with evidence.
