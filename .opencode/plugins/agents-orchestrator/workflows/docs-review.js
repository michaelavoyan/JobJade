// Documentation review mission using the generic agent runtime.

import { createRunStore, requireOrchestratorCaller, currentGitScope, startOrContinueRun } from "../runtime.js";

const WORKFLOW = "docs-review";
const AGENT = "docs-reviewer";

export function normalizeTarget(value) {
  const target =
    typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  return (target || "current").slice(0, 300);
}

export function buildInitialPrompt(state, extra = "") {
  const lines = [
    `Documentation review target: ${state.target}`,
    "",
    "Task / acceptance criteria:",
    state.task,
    "",
    "Work locally and read-only. Do not use GitHub, network services, or edit anything.",
    "Review documentation changes and affected active docs against actual code, tests, workflows and decisions: accuracy, contradictions, stale commands/paths/counts, broken links, duplicates, missing updates, and the repository's public-content rule.",
  ];
  if (extra.trim()) lines.push("", "Additional context from the implementer:", extra.trim());
  lines.push(
    "",
    "Return APPROVE, REQUEST_CHANGES, or NEEDS_INFO with blocking inaccuracies/contradictions (file/line + evidence), non-blocking suggestions, and what you verified and did not verify.",
  );
  return lines.join("\n");
}

export function buildFollowUpPrompt(state, round, message) {
  return [
    `Documentation review round ${round} for ${state.target}`,
    "",
    "Current task / acceptance criteria:",
    state.task,
    "",
    "Implementer response / changes for this round:",
    message.trim() || "Please re-review the current documentation changes and prior findings.",
    "",
    "Re-check the current docs against the code/tests locally and read-only. Return an updated APPROVE, REQUEST_CHANGES, or NEEDS_INFO verdict with evidence.",
  ].join("\n");
}

export async function registerDocsReviewWorkflow(ctx) {
  const store = createRunStore(ctx);

  await ctx.tool.transform((editor) => {
    editor.add({
      name: "docs_review",
      description:
        "Start or continue an independent local documentation accuracy/consistency review. Pass target/task for scope; message sends a follow-up round; repeat until APPROVE/no blocking issues.",
      input: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: "Scope/run key such as branch, PR, path or 'current' (default: current git branch, or detached@sha)",
          },
          task: { type: "string", description: "Scope, task and acceptance criteria" },
          message: {
            type: "string",
            description: "Changes or evidence for a follow-up review round",
          },
        },
        additionalProperties: false,
      },
      options: { codemode: true },
      execute: async (input, context) => {
        requireOrchestratorCaller(context);
        let target = normalizeTarget(input?.target);
        if (target === "current") {
          target = normalizeTarget(await currentGitScope(ctx.location.directory, context.signal));
        }
        const task = String(input?.task ?? "");
        const message = String(input?.message ?? "");
        const state = await startOrContinueRun(ctx, {
          store,
          workflow: WORKFLOW,
          key: target,
          agent: AGENT,
          parentSessionID: context.sessionID,
          task,
          defaultTask: `Review documentation for ${target === "current" ? "the current changes and affected active docs" : target}.`,
          message,
          metadata: { target },
          title: `Docs review: ${target}`,
          buildInitialPrompt,
          buildFollowUpPrompt,
          context,
        });
        return {
          content: JSON.stringify({
            ok: true,
            workflow: WORKFLOW,
            target,
            round: state.rounds,
            sessionID: state.sessionID,
            state: state.status,
          }),
        };
      },
    });
  });
}
