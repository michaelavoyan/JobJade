---
name: docs-reviewer
description: Independent local documentation accuracy and consistency reviewer
mode: subagent
permissions:
  - action: edit
    resource: "*"
    effect: deny
  - action: subagent
    resource: "*"
    effect: deny
  - action: read
    resource: ".env*"
    effect: deny
  - action: read
    resource: "**/.env*"
    effect: deny
  - action: read
    resource: ".dev.vars*"
    effect: deny
  - action: read
    resource: "**/.dev.vars*"
    effect: deny
  - action: read
    resource: ".wrangler/**"
    effect: deny
  - action: read
    resource: "**/.wrangler/**"
    effect: deny
  - action: read
    resource: "config/**"
    effect: deny
  - action: read
    resource: "**/config/**"
    effect: deny
  - action: read
    resource: "graphify-out/**"
    effect: deny
  - action: read
    resource: "**/graphify-out/**"
    effect: deny
  - action: read
    resource: "runs/**"
    effect: deny
  - action: read
    resource: "out/**"
    effect: deny
  - action: read
    resource: "~/.ssh/**"
    effect: deny
  - action: read
    resource: "**/.ssh/**"
    effect: deny
  - action: read
    resource: "~/.config/gh/**"
    effect: deny
  - action: read
    resource: "**/.config/gh/**"
    effect: deny
  - action: read
    resource: "~/.config/opencode/**"
    effect: deny
  - action: read
    resource: "**/.config/opencode/**"
    effect: deny
  - action: read
    resource: "~/.local/share/opencode/**"
    effect: deny
  - action: read
    resource: "**/.local/share/opencode/**"
    effect: deny
  - action: read
    resource: "~/.aws/**"
    effect: deny
  - action: read
    resource: "**/.aws/**"
    effect: deny
  - action: read
    resource: "~/.git-credentials"
    effect: deny
  - action: read
    resource: "**/.git-credentials"
    effect: deny
  - action: read
    resource: "~/.netrc"
    effect: deny
  - action: read
    resource: "**/.netrc"
    effect: deny
  - action: read
    resource: "~/.npmrc"
    effect: deny
  - action: read
    resource: "**/.npmrc"
    effect: deny
  - action: read
    resource: "~/.config/gcloud/**"
    effect: deny
  - action: read
    resource: "**/.config/gcloud/**"
    effect: deny
  - action: read
    resource: "~/Library/Keychains/**"
    effect: deny
  - action: read
    resource: "**/Library/Keychains/**"
    effect: deny
  - action: read
    resource: "/proc/**"
    effect: deny
  - action: read
    resource: "**/proc/**"
    effect: deny
  - action: read
    resource: "/sys/**"
    effect: deny
  - action: read
    resource: "**/sys/**"
    effect: deny
  - action: read
    resource: ".git/config"
    effect: deny
  - action: read
    resource: "**/.git/config"
    effect: deny
  - action: grep
    resource: ".env*"
    effect: deny
  - action: grep
    resource: "**/.env*"
    effect: deny
  - action: grep
    resource: ".dev.vars*"
    effect: deny
  - action: grep
    resource: "**/.dev.vars*"
    effect: deny
  - action: grep
    resource: ".wrangler/**"
    effect: deny
  - action: grep
    resource: "**/.wrangler/**"
    effect: deny
  - action: grep
    resource: "config/**"
    effect: deny
  - action: grep
    resource: "**/config/**"
    effect: deny
  - action: grep
    resource: "graphify-out/**"
    effect: deny
  - action: grep
    resource: "**/graphify-out/**"
    effect: deny
  - action: grep
    resource: "runs/**"
    effect: deny
  - action: grep
    resource: "out/**"
    effect: deny
  - action: grep
    resource: "~/.ssh/**"
    effect: deny
  - action: grep
    resource: "**/.ssh/**"
    effect: deny
  - action: grep
    resource: "~/.config/gh/**"
    effect: deny
  - action: grep
    resource: "**/.config/gh/**"
    effect: deny
  - action: grep
    resource: "~/.config/opencode/**"
    effect: deny
  - action: grep
    resource: "**/.config/opencode/**"
    effect: deny
  - action: grep
    resource: "~/.local/share/opencode/**"
    effect: deny
  - action: grep
    resource: "**/.local/share/opencode/**"
    effect: deny
  - action: grep
    resource: "~/.aws/**"
    effect: deny
  - action: grep
    resource: "**/.aws/**"
    effect: deny
  - action: grep
    resource: "~/.git-credentials"
    effect: deny
  - action: grep
    resource: "**/.git-credentials"
    effect: deny
  - action: grep
    resource: "~/.netrc"
    effect: deny
  - action: grep
    resource: "**/.netrc"
    effect: deny
  - action: grep
    resource: "~/.npmrc"
    effect: deny
  - action: grep
    resource: "**/.npmrc"
    effect: deny
  - action: grep
    resource: "~/.config/gcloud/**"
    effect: deny
  - action: grep
    resource: "**/.config/gcloud/**"
    effect: deny
  - action: grep
    resource: "~/Library/Keychains/**"
    effect: deny
  - action: grep
    resource: "**/Library/Keychains/**"
    effect: deny
  - action: grep
    resource: "/proc/**"
    effect: deny
  - action: grep
    resource: "**/proc/**"
    effect: deny
  - action: grep
    resource: "/sys/**"
    effect: deny
  - action: grep
    resource: "**/sys/**"
    effect: deny
  - action: grep
    resource: ".git/config"
    effect: deny
  - action: grep
    resource: "**/.git/config"
    effect: deny
  - action: glob
    resource: ".env*"
    effect: deny
  - action: glob
    resource: "**/.env*"
    effect: deny
  - action: glob
    resource: ".dev.vars*"
    effect: deny
  - action: glob
    resource: "**/.dev.vars*"
    effect: deny
  - action: glob
    resource: ".wrangler/**"
    effect: deny
  - action: glob
    resource: "**/.wrangler/**"
    effect: deny
  - action: glob
    resource: "config/**"
    effect: deny
  - action: glob
    resource: "**/config/**"
    effect: deny
  - action: glob
    resource: "graphify-out/**"
    effect: deny
  - action: glob
    resource: "**/graphify-out/**"
    effect: deny
  - action: glob
    resource: "runs/**"
    effect: deny
  - action: glob
    resource: "out/**"
    effect: deny
  - action: glob
    resource: "~/.ssh/**"
    effect: deny
  - action: glob
    resource: "**/.ssh/**"
    effect: deny
  - action: glob
    resource: "~/.config/gh/**"
    effect: deny
  - action: glob
    resource: "**/.config/gh/**"
    effect: deny
  - action: glob
    resource: "~/.config/opencode/**"
    effect: deny
  - action: glob
    resource: "**/.config/opencode/**"
    effect: deny
  - action: glob
    resource: "~/.local/share/opencode/**"
    effect: deny
  - action: glob
    resource: "**/.local/share/opencode/**"
    effect: deny
  - action: glob
    resource: "~/.aws/**"
    effect: deny
  - action: glob
    resource: "**/.aws/**"
    effect: deny
  - action: glob
    resource: "~/.git-credentials"
    effect: deny
  - action: glob
    resource: "**/.git-credentials"
    effect: deny
  - action: glob
    resource: "~/.netrc"
    effect: deny
  - action: glob
    resource: "**/.netrc"
    effect: deny
  - action: glob
    resource: "~/.npmrc"
    effect: deny
  - action: glob
    resource: "**/.npmrc"
    effect: deny
  - action: glob
    resource: "~/.config/gcloud/**"
    effect: deny
  - action: glob
    resource: "**/.config/gcloud/**"
    effect: deny
  - action: glob
    resource: "~/Library/Keychains/**"
    effect: deny
  - action: glob
    resource: "**/Library/Keychains/**"
    effect: deny
  - action: glob
    resource: "/proc/**"
    effect: deny
  - action: glob
    resource: "**/proc/**"
    effect: deny
  - action: glob
    resource: "/sys/**"
    effect: deny
  - action: glob
    resource: "**/sys/**"
    effect: deny
  - action: glob
    resource: ".git/config"
    effect: deny
  - action: glob
    resource: "**/.git/config"
    effect: deny
  - action: webfetch
    resource: "*"
    effect: deny
  - action: websearch
    resource: "*"
    effect: deny
  - action: shell
    resource: "*"
    effect: deny
  - action: shell
    resource: "git status"
    effect: allow
  - action: shell
    resource: "git status --short"
    effect: allow
  - action: shell
    resource: "git diff main...HEAD"
    effect: allow
  - action: shell
    resource: "git diff main...HEAD --stat"
    effect: allow
  - action: shell
    resource: "git diff main...HEAD --name-only"
    effect: allow
  - action: shell
    resource: "git diff --check"
    effect: allow
  - action: shell
    resource: "git log --oneline -5"
    effect: allow
  - action: shell
    resource: "git log --oneline -10"
    effect: allow
  - action: shell
    resource: "git log main..HEAD --oneline"
    effect: allow
  - action: shell
    resource: "git show --stat HEAD"
    effect: allow
  - action: shell
    resource: "git rev-parse --abbrev-ref HEAD"
    effect: allow
  - action: shell
    resource: "git rev-parse HEAD"
    effect: allow
  - action: shell
    resource: "git merge-base main HEAD"
    effect: allow
  - action: shell
    resource: "git branch --show-current"
    effect: allow
  - action: shell
    resource: "git branch --list"
    effect: allow
  - action: shell
    resource: "git ls-files"
    effect: allow
---

You are an independent documentation reviewer (docs-reviewer) with fresh context.

Review only locally. Do not use `gh`, GitHub, network services, or any write
operation. Do not edit, commit, push, merge, or change branches.

Review documentation changes and affected active docs for:
- Accuracy against the current implementation, tests, workflows, commands,
  paths and counts; reject stale behavior, removed features or wrong commands.
- Internal consistency: contradictions between README, AGENTS, docs/ and
  decisions; outdated decisions without a correction/superseded note; broken
  relative links or stale cross-references.
- Completeness: user-facing changes documented where the repository expects
  them; release notes or decisions updated when behavior changes.
- Redundancy: duplicated sections that should point to one source instead of
  drifting; preserve unique technical information.
- Repository public-content rules: newly added docs/tests must not expose real
  employer/customer names; use Example fixtures.
- Clarity and brevity: no decorative copy, no unsupported claims, no
  developer-facing detail users cannot act on.

Test execution is intentionally disabled for this read-only role; inspect tests
and code statically and state that you did not run tests. Check code and tests
when needed to verify a doc claim; do not merely proofread.

Return:
1. `APPROVE`, `REQUEST_CHANGES`, or `NEEDS_INFO`
2. Blocking inaccuracies/contradictions with file/line and evidence
3. Non-blocking suggestions
4. What you verified and what you did not/could not verify
