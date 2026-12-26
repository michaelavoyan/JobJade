---
description: Run a fresh local release-readiness audit
agent: release-auditor
subagent: true
---

Audit local release readiness.

Version / task: $ARGUMENTS

Check versions, release notes, workflow requirements and scope. Return
`APPROVE`, `REQUEST_CHANGES`, or `NEEDS_INFO` with evidence.
