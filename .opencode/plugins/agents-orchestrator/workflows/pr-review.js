// PR creation + code-review workflow built on the generic agent runtime.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  continueRun,
  createRunStore,
  makeRunState,
  requireOrchestratorCaller,
  saveRun,
  startRun,
} from "../runtime.js";

const execFileAsync = promisify(execFile);
const WORKFLOW = "pr-review";
const REVIEW_AGENT = "code-reviewer";
const PR_URL = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)$/;
const PR_URL_IN_TEXT = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/;

export function normalizePrUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return PR_URL.test(trimmed) ? trimmed : null;
}

export function parsePrUrl(text) {
  if (typeof text !== "string") return null;
  const match = PR_URL_IN_TEXT.exec(text);
  return match ? match[0] : null;
}

export function buildInitialReviewPrompt(state, extra = "") {
  const lines = [
    `Review PR #${state.number} locally as the project architect and independent code reviewer: ${state.url}`,
    `Title: ${state.title}`,
    `Branch: ${state.branch} (base ${state.base})`,
    "",
    "Original task / acceptance criteria:",
    state.task,
  ];
  if (extra.trim()) {
    lines.push("", "Additional context from the implementer:", extra.trim());
  }
  lines.push(
    "",
    "Work locally and read-only. Do not use GitHub or edit anything. Inspect git diff against main, surrounding code, tests and docs using the allowed read-only git metadata; test execution is intentionally disabled, so state that you did not run tests.",
    "Act as project architect as well as code reviewer: enforce software design best practices (SOLID, separation of concerns, dependency inversion/abstractions, DRY/single source of truth, provider-specific logic in provider modules, generic orchestration depending on abstractions) and, for UI changes, the AGENTS.md frontend/React practices (feature boundaries, composition/hooks, correct state ownership, network boundary/AbortSignal, runtime validation, worker/leaf/virtualization/code splitting, strict discriminated-union types, accessibility and unit/component/browser coverage), not only package boundaries. Existing bad patterns are not precedent; require refactoring the cause if the change copies or extends one. Verify package boundaries, file placement, dependency direction, consolidation without duplicate implementations, and that architecture rules, tests and docs remain consistent and enforced. Any architecture or design-practice violation is blocking.",
    "Return APPROVE, REQUEST_CHANGES, or NEEDS_INFO with blocking issues (file/line and evidence), architecture assessment, non-blocking suggestions, and what you verified and did not verify.",
  );
  return lines.join("\n");
}

export function buildFollowUpPrompt(state, round, message) {
  return [
    `Review round ${round} for PR #${state.number}: ${state.url}`,
    `Branch: ${state.branch} (base ${state.base})`,
    "",
    "Current task / acceptance criteria:",
    state.task,
    "",
    "Implementer response / changes for this round:",
    message.trim() || "Please re-review the current branch changes and prior findings.",
    "",
    "Re-review the current diff against the base branch and previous findings as the project architect. Check correctness, design best practices (SOLID, abstractions/dependency inversion, separation of concerns, provider-specific logic in provider modules, refactoring instead of copying bad patterns), AGENTS.md frontend/React practices when UI changes, package boundaries and consolidation, and whether rules/tests/docs stay consistent. Work locally and read-only; do not use GitHub or edit anything. Return an updated APPROVE, REQUEST_CHANGES, or NEEDS_INFO verdict with evidence.",
  ].join("\n");
}

async function gitBranch(cwd, signal) {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      signal,
      maxBuffer: 100_000,
    });
    return stdout.trim() || "unknown";
  } catch {
    return "unknown";
  }
}

function prState(input) {
  return makeRunState({
    workflow: WORKFLOW,
    key: input.url,
    agent: REVIEW_AGENT,
    parentSessionID: input.parentSessionID,
    status: input.status ?? "pending",
    metadata: {
      url: input.url,
      number: input.number,
      title: input.title,
      branch: input.branch,
      base: input.base,
      draft: input.draft,
      task: input.task,
    },
  });
}

export async function registerPrReviewWorkflow(ctx) {
  const store = createRunStore(ctx);
  const tool = ctx.tool;

  await tool.transform((editor) => {
    editor.add({
      name: "open_pr",
      description:
        "Create a GitHub PR with gh, persist its review state, and automatically start a fresh read-only code-reviewer (project architect) child session. Use this instead of shell `gh pr create` for implementation PRs; pass the original task/acceptance criteria.",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "PR title" },
          body: { type: "string", description: "PR description with changes and verification" },
          task: {
            type: "string",
            description: "Original user task and acceptance criteria for the reviewer",
          },
          base: { type: "string", description: "Base branch (only main is supported)" },
          draft: { type: "boolean", description: "Create as draft; skips automatic review" },
          review: {
            type: "boolean",
            description: "Set false to skip automatic review (default: true)",
          },
        },
        required: ["title", "body", "task"],
        additionalProperties: false,
      },
      options: { codemode: true },
      execute: async (input, context) => {
        requireOrchestratorCaller(context);
        const title = String(input?.title ?? "").trim();
        const body = String(input?.body ?? "").trim();
        const task = String(input?.task ?? "").trim();
        const base = String(input?.base ?? "main").trim() || "main";
        const draft = input?.draft === true;
        if (!title || !body || !task) {
          throw new Error("open_pr requires non-empty title, body and task");
        }
        if (base !== "main") {
          throw new Error("open_pr: only base main is supported (code-reviewer diffs main)");
        }

        await context.progress?.({ status: "creating PR" });
        const branch = await gitBranch(ctx.location.directory, context.signal);
        if (!branch || branch === "main" || branch === "HEAD") {
          throw new Error(`open_pr: cannot create a PR from branch "${branch || "unknown"}"; check out the feature branch first`);
        }
        const args = ["pr", "create", "--base", base, "--title", title, "--body", body];
        if (draft) args.push("--draft");

        let output = "";
        try {
          const result = await execFileAsync("gh", args, {
            cwd: ctx.location.directory,
            signal: context.signal,
            maxBuffer: 1_000_000,
          });
          output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
        } catch (error) {
          const detail = error?.stderr || error?.stdout || error?.message || String(error);
          throw new Error(`gh pr create failed: ${String(detail).slice(-1000)}`);
        }

        const url = parsePrUrl(output);
        if (!url) throw new Error(`gh pr create returned no PR URL: ${output.slice(-500)}`);
        const number = Number(PR_URL.exec(url)[1]);
        const shouldReview = input?.review !== false && !draft;
        let state = prState({
          url,
          number,
          title,
          branch,
          base,
          draft,
          task,
          parentSessionID: context.sessionID,
          status: shouldReview ? "pending" : "skipped",
        });

        if (shouldReview) {
          await context.progress?.({ status: "starting code-reviewer" });
          try {
            state = await startRun(ctx, {
              store,
              state,
              title: `Code review: PR #${number}`,
              prompt: buildInitialReviewPrompt(state),
            });
          } catch (error) {
            state = await saveRun(store, state, {
              status: "review_failed",
              rounds: 0,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        } else {
          state = await saveRun(store, state);
        }

        return {
          content: JSON.stringify({
            ok: true,
            url,
            number,
            branch,
            state: state.status,
            reviewSessionID: state.sessionID,
            ...(state.error ? { error: state.error } : {}),
            ...(shouldReview ? {} : { skippedReason: draft ? "draft PR" : "review:false" }),
          }),
        };
      },
    });

    editor.add({
      name: "request_pr_review",
      description:
        "Start or continue the local code-reviewer (project architect) for a PR URL. Use when open_pr failed, the PR was created outside OpenCode, or after fixing requested changes. Requires task for a PR without stored state; repeats until the reviewer reports no blocking issues (APPROVE) or the user intervenes.",
      input: {
        type: "object",
        properties: {
          url: { type: "string", description: "GitHub PR URL" },
          task: {
            type: "string",
            description: "Original task/acceptance criteria (required if no state exists)",
          },
          message: {
            type: "string",
            description: "Changes or evidence for a follow-up review round",
          },
        },
        required: ["url"],
        additionalProperties: false,
      },
      options: { codemode: true },
      execute: async (input, context) => {
        requireOrchestratorCaller(context);
        const url = normalizePrUrl(input?.url);
        if (!url) throw new Error("request_pr_review requires a GitHub PR URL");
        const suppliedTask = String(input?.task ?? "").trim();
        const message = String(input?.message ?? "").trim();
        let state = await store.get(WORKFLOW, url);
        const currentBranch = await gitBranch(ctx.location.directory, context.signal);

        if (!state) {
          if (!suppliedTask) {
            throw new Error("request_pr_review: task is required when no PR state exists");
          }
          if (!currentBranch || currentBranch === "main" || currentBranch === "HEAD") {
            throw new Error(`request_pr_review: cannot infer the PR branch from current branch "${currentBranch || "unknown"}"; check out the PR branch first`);
          }
          const number = Number(PR_URL.exec(url)[1]);
          state = prState({
            url,
            number,
            title: `PR #${number}`,
            branch: currentBranch,
            base: "main",
            draft: false,
            task: suppliedTask,
            parentSessionID: context.sessionID,
            status: "pending",
          });
        } else {
          if (suppliedTask) state = { ...state, task: suppliedTask };
          if (
            !currentBranch ||
            currentBranch === "main" ||
            currentBranch === "HEAD" ||
            !state.branch ||
            currentBranch !== state.branch
          ) {
            throw new Error(
              `request_pr_review: checked-out branch "${currentBranch || "unknown"}" does not match stored PR branch "${state.branch ?? "unknown"}"`,
            );
          }
          if (!state.sessionID) state = { ...state, parentSessionID: context.sessionID };
        }

        if (state.sessionID) {
          state = await continueRun(ctx, {
            store,
            state,
            prompt: buildFollowUpPrompt(
              state,
              Number(state.rounds ?? 0) + 1,
              message,
            ),
          });
        } else {
          state = await startRun(ctx, {
            store,
            state,
            title: `Code review: PR #${state.number}`,
            prompt: buildInitialReviewPrompt(state, message),
          });
        }

        return {
          content: JSON.stringify({
            ok: true,
            url,
            round: state.rounds,
            reviewSessionID: state.sessionID,
            state: state.status,
          }),
        };
      },
    });
  });
}
