---
description: Launch a fresh local team-lead review of the current PR
agent: code-reviewer
subagent: true
---

Review the current branch/PR locally as an independent team lead.

Task and acceptance criteria: $ARGUMENTS

Inspect the diff against `main`, surrounding code, tests and docs.
Do not use GitHub or edit anything. Return `APPROVE`, `REQUEST_CHANGES`, or
`NEEDS_INFO` with evidence.
