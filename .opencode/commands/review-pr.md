---
description: Launch a fresh local project-architect review of the current PR
agent: code-reviewer
subagent: true
---

Review the current branch/PR locally as the project architect and independent
code reviewer.

Task and acceptance criteria: $ARGUMENTS

Inspect the diff against `main`, surrounding code, tests, docs and architecture.
Treat design best practices and architecture as primary review areas: SOLID,
abstractions/dependency inversion, separation of concerns, package boundaries,
dependency direction, file placement, consolidation and consistency; for UI
changes apply the `AGENTS.md` frontend/React practices (feature boundaries,
composition/hooks, state ownership, network boundary, strict types,
accessibility and tests). Require refactoring of bad patterns rather than
copying existing ones, and make sure nothing breaks the rules in `AGENTS.md`.
Do not use GitHub or edit anything. Return `APPROVE`, `REQUEST_CHANGES`, or
`NEEDS_INFO` with evidence.
