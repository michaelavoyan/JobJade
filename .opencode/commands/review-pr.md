---
description: Launch a fresh local project-architect review of the current PR
agent: code-reviewer
subagent: true
---

Review the current branch/PR locally as the project architect and independent
code reviewer.

Task and acceptance criteria: $ARGUMENTS

Inspect the diff against `main`, surrounding code, tests, docs and architecture.
Treat architecture as a primary review area: package boundaries, dependency
direction, file placement, consolidation and consistency; make sure nothing
breaks the rules in `AGENTS.md`. Do not use GitHub or edit anything. Return
`APPROVE`, `REQUEST_CHANGES`, or `NEEDS_INFO` with evidence.
